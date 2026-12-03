import { PROTOCOL_VERSION } from '@agentclientprotocol/sdk';
import type { Auggie } from '@augmentcode/auggie-sdk';
import { acpLog } from './acpLog';
import type { SessionConfigOption } from './configOptions';
import type { TaskTerminalService } from './taskTerminal';

export interface PermissionOption {
  optionId: string;
  name: string;
  kind: 'allow_once' | 'allow_always' | 'reject_once' | 'reject_always' | string;
}

export interface PermissionRequest {
  sessionId?: string;
  options: PermissionOption[];
  toolCall?: {
    toolCallId?: string;
    title?: string | null;
    name?: string | null;
    kind?: string | null;
    rawInput?: unknown;
    locations?: unknown;
  };
}

export type PermissionHandler = (
  request: PermissionRequest,
) => Promise<{ outcome: { outcome: 'selected'; optionId: string } | { outcome: 'cancelled' } }>;

type RuntimeClient = {
  requestPermission?: PermissionHandler;
  sessionUpdate?: (params: unknown) => Promise<void>;
  createTerminal?: (params: {
    command: string;
    args?: string[];
    cwd?: string;
    env?: Array<{ name: string; value: string }>;
  }) => Promise<{ terminalId: string }>;
  terminalOutput?: (params: { terminalId: string }) => Promise<{
    output: string;
    exitCode: number | null;
    truncated: boolean;
  }>;
  waitForTerminalExit?: (params: { terminalId: string }) => Promise<{ exitCode: number }>;
  killTerminal?: (params: { terminalId: string }) => Promise<Record<string, never>>;
  releaseTerminal?: (params: { terminalId: string }) => Promise<Record<string, never>>;
  [key: string]: unknown;
};

type RuntimePrototype = {
  createClient(agent: unknown): RuntimeClient;
  initializeConnection(): Promise<void>;
  createSession(tools?: unknown): Promise<string>;
  __auggieLocalChatPatched?: boolean;
  connection?: {
    initialize: (params: unknown) => Promise<unknown>;
    newSession: (params: unknown) => Promise<{
      sessionId: string;
      configOptions?: SessionConfigOption[];
      modes?: unknown;
    }>;
  };
  workspaceRoot?: string;
  sessionId?: string | null;
  initializeResponse?: unknown;
  __configOptions?: SessionConfigOption[];
};

let handlerForNextClient: PermissionHandler | undefined;
let terminalServiceForNextClient: TaskTerminalService | undefined;
let lastConfigOptions: SessionConfigOption[] = [];

export function getLastSessionConfigOptions(): SessionConfigOption[] {
  return lastConfigOptions.slice();
}

/**
 * Upstream SDK auto-selects the first ACP permission option and does not
 * advertise terminal client capabilities or expose session/new configOptions.
 * Patch the runtime so the extension can:
 * - surface Allow/Deny
 * - advertise + handle terminal/*
 * - capture configOptions for live model/thought_level switches
 */
function installBridge(AuggieClass: typeof import('@augmentcode/auggie-sdk').Auggie): void {
  const proto = AuggieClass.prototype as unknown as RuntimePrototype;
  if (proto.__auggieLocalChatPatched) {
    return;
  }

  const originalCreateClient = proto.createClient;
  proto.createClient = function patchedCreateClient(agent: unknown): RuntimeClient {
    const client = originalCreateClient.call(this, agent);
    const capturedHandler = handlerForNextClient;
    const terminals = terminalServiceForNextClient;
    if (capturedHandler) {
      client.requestPermission = capturedHandler;
    }
    if (terminals) {
      client.createTerminal = async (params) => terminals.createAcpTerminal(params);
      client.terminalOutput = async (params) => terminals.acpTerminalOutput(params.terminalId);
      client.waitForTerminalExit = async (params) => terminals.waitAcpTerminal(params.terminalId);
      client.killTerminal = async (params) => terminals.killAcpTerminal(params.terminalId);
      client.releaseTerminal = async (params) => terminals.releaseAcpTerminal(params.terminalId);
    }
    return client;
  };

  const originalInit = proto.initializeConnection;
  proto.initializeConnection = async function patchedInitialize(): Promise<void> {
    const self = this as RuntimePrototype;
    if (!self.connection) {
      throw new Error('Not connected. Call connect() first.');
    }
    const originalInitialize = self.connection.initialize.bind(self.connection);
    self.connection.initialize = async (params: unknown) => {
      const base = (params && typeof params === 'object' ? params : {}) as Record<string, unknown>;
      const caps =
        base.clientCapabilities && typeof base.clientCapabilities === 'object'
          ? { ...(base.clientCapabilities as Record<string, unknown>) }
          : {};
      caps.terminal = true;
      const next = {
        ...base,
        protocolVersion: base.protocolVersion ?? PROTOCOL_VERSION,
        clientInfo: {
          name: 'auggie-local-chat',
          version: '2.1.2',
        },
        clientCapabilities: caps,
      };
      acpLog.info('initialize →', {
        protocolVersion: next.protocolVersion,
        clientCapabilities: caps,
      });
      const response = await originalInitialize(next);
      acpLog.info('initialize ←', redactInit(response));
      return response;
    };
    try {
      await originalInit.call(this);
    } finally {
      self.connection.initialize = originalInitialize;
    }
  };

  const originalCreateSession = proto.createSession;
  proto.createSession = async function patchedCreateSession(tools?: unknown): Promise<string> {
    const self = this as RuntimePrototype;
    if (!self.connection) {
      throw new Error('Not connected. Call connect() first.');
    }
    const originalNewSession = self.connection.newSession.bind(self.connection);
    self.connection.newSession = async (params: unknown) => {
      const response = await originalNewSession(params);
      const options = Array.isArray(response.configOptions) ? response.configOptions : [];
      self.__configOptions = options;
      lastConfigOptions = options;
      acpLog.info('session/new ←', {
        sessionId: response.sessionId,
        configOptions: options.map((o) => ({
          id: o.configId ?? o.id,
          category: o.category,
          currentValue: o.currentValue,
          name: o.name,
        })),
      });
      return response;
    };
    try {
      return await originalCreateSession.call(this, tools);
    } finally {
      self.connection.newSession = originalNewSession;
    }
  };

  proto.__auggieLocalChatPatched = true;
}

export async function createAuggieWithPermissionHandler(
  options: Parameters<typeof import('@augmentcode/auggie-sdk').Auggie.create>[0],
  handler: PermissionHandler,
  terminalService?: TaskTerminalService,
): Promise<Auggie> {
  const { Auggie: AuggieClass } = await import('@augmentcode/auggie-sdk');
  installBridge(AuggieClass);
  handlerForNextClient = handler;
  terminalServiceForNextClient = terminalService;
  try {
    return await AuggieClass.create(options);
  } finally {
    handlerForNextClient = undefined;
    terminalServiceForNextClient = undefined;
  }
}

function redactInit(response: unknown): unknown {
  if (!response || typeof response !== 'object') {
    return response;
  }
  const r = response as Record<string, unknown>;
  return {
    protocolVersion: r.protocolVersion,
    agentCapabilities: r.agentCapabilities,
    agentInfo: r.agentInfo,
  };
}
