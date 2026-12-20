import { PROTOCOL_VERSION } from '@agentclientprotocol/sdk';
import type { Auggie } from '@augmentcode/auggie-sdk';
import { acpLog } from './acpLog';
import type { SessionConfigOption } from './configOptions';
import type { PermissionPreset } from './permissions';
import type { TaskTerminalService } from './taskTerminal';

/**
 * Active/target tab permission mode — set by ChatViewProvider.
 * Must resolve from openTabControls.get(threadId).permissionMode, falling back
 * to Global Settings default only when no tab entry exists — never read Global
 * over an existing open tab.
 */
let activePermissionModeGetter: (() => PermissionPreset) | undefined;

/** Register the getter used for Assisted/Strict/Autopilot without respawning ACP. */
export function setActivePermissionModeGetter(getter: (() => PermissionPreset) | undefined): void {
  activePermissionModeGetter = getter;
}

/**
 * Read the active/target tab's permissionMode for session/request_permission.
 * Falls back to assisted only if the getter is unset or throws.
 */
export function getActivePermissionMode(): PermissionPreset {
  try {
    const mode = activePermissionModeGetter?.();
    if (
      mode === 'strict' ||
      mode === 'autopilot' ||
      mode === 'assisted' ||
      mode === 'interactive_plus'
    ) {
      return mode;
    }
  } catch {
    // ignore
  }
  return 'assisted';
}

export interface PermissionOption {
  optionId: string;
  name: string;
  kind: 'allow_once' | 'allow_always' | 'reject_once' | 'reject_always' | string;
}

/**
 * Pick the Deny optionId even when Auggie 1.2.3 labels both Yes/No as `allow_once`.
 * Match kind starting with `reject` OR name `/^(no|deny|reject|decline)/i` before cancelling.
 */
export function pickDenyOptionId(options: PermissionOption[]): string | undefined {
  const deny = options.find((o) => {
    const kind = (o.kind ?? '').toLowerCase();
    const name = (o.name ?? '').trim();
    return kind.startsWith('reject') || /^(no|deny|reject|decline)/i.test(name);
  });
  return deny?.optionId;
}

/**
 * ACP `session/request_permission` toolCall is a ToolCallUpdate — fields like
 * title/kind/rawInput/locations/content may be omitted when they already arrived
 * on an earlier `session/update` (`tool_call` / `tool_call_update`) with the same id.
 * Callers must merge against the per-session toolCall cache before display/policy.
 */
export interface PermissionRequest {
  sessionId?: string;
  options: PermissionOption[];
  toolCall?: {
    toolCallId?: string;
    toolCallID?: string;
    title?: string | null;
    name?: string | null;
    kind?: string | null;
    status?: string | null;
    rawInput?: unknown;
    locations?: unknown;
    content?: unknown;
    _meta?: unknown;
  };
}

export type PermissionHandler = (
  request: PermissionRequest,
) => Promise<{ outcome: { outcome: 'selected'; optionId: string } | { outcome: 'cancelled' } }>;

/** How the next Auggie.create()/createSession should bootstrap the ACP session. */
export type SessionBootstrap =
  | { mode: 'new' }
  | { mode: 'resume'; sessionId: string }
  | { mode: 'load'; sessionId: string };

export type AcpFsBridge = {
  readTextFile: (params: {
    path: string;
    line?: number;
    limit?: number;
  }) => Promise<{ content: string }>;
  writeTextFile: (params: { path: string; content: string }) => Promise<Record<string, never>>;
};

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
  readTextFile?: AcpFsBridge['readTextFile'];
  writeTextFile?: AcpFsBridge['writeTextFile'];
  [key: string]: unknown;
};

type SessionBootstrapResponse = {
  sessionId?: string;
  configOptions?: SessionConfigOption[] | null;
  modes?: unknown;
};

type RuntimeConnection = {
  initialize: (params: unknown) => Promise<unknown>;
  newSession: (params: unknown) => Promise<SessionBootstrapResponse & { sessionId: string }>;
  resumeSession?: (params: {
    sessionId: string;
    cwd: string;
    mcpServers?: unknown[];
  }) => Promise<SessionBootstrapResponse>;
  loadSession?: (params: {
    sessionId: string;
    cwd: string;
    mcpServers: unknown[];
  }) => Promise<SessionBootstrapResponse & { sessionId?: string }>;
};

type RuntimePrototype = {
  createClient(agent: unknown): RuntimeClient;
  initializeConnection(): Promise<void>;
  createSession(tools?: unknown): Promise<string>;
  __auggieLocalChatPatched?: boolean;
  connection?: RuntimeConnection;
  workspaceRoot?: string;
  sessionId?: string | null;
  initializeResponse?: unknown;
  __configOptions?: SessionConfigOption[];
};

let handlerForNextClient: PermissionHandler | undefined;
let terminalServiceForNextClient: TaskTerminalService | undefined;
let tabIdForNextClient: string | undefined;

export type ElicitationHandler = (
  params: unknown,
  tabId: string | undefined,
) => Promise<unknown>;

let elicitationHandler: ElicitationHandler | undefined;

export function setElicitationHandler(handler: ElicitationHandler | undefined): void {
  elicitationHandler = handler;
}
let fsBridgeForNextClient: AcpFsBridge | undefined;
let pendingBootstrap: SessionBootstrap = { mode: 'new' };
let lastConfigOptions: SessionConfigOption[] = [];
let lastBootstrapMode: SessionBootstrap['mode'] = 'new';
/** ACP initialize `agentInfo.version` from the last successful handshake. */
let lastAgentVersion: string | undefined;

export function getLastSessionConfigOptions(): SessionConfigOption[] {
  return lastConfigOptions.slice();
}

export function getLastBootstrapMode(): SessionBootstrap['mode'] {
  return lastBootstrapMode;
}

/** Installed Auggie CLI version advertised by the last ACP `initialize` response. */
export function getLastAgentVersion(): string | undefined {
  return lastAgentVersion;
}

export function clearLastAgentVersion(): void {
  lastAgentVersion = undefined;
}

/** Set before Auggie.create() so patched createSession resumes/loads instead of always session/new. */
export function setPendingSessionBootstrap(bootstrap: SessionBootstrap): void {
  pendingBootstrap = bootstrap;
}

/**
 * Upstream SDK auto-selects the first ACP permission option and does not
 * advertise terminal client capabilities or expose session/new configOptions.
 * Patch the runtime so the extension can:
 * - surface Allow/Deny
 * - advertise + handle terminal/*
 * - capture configOptions for live model/thought_level switches
 * - bootstrap via session/resume or session/load when switching chats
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
    const tabId = tabIdForNextClient;
    const fsBridge = fsBridgeForNextClient;
    if (capturedHandler) {
      // Assisted/Strict/Autopilot come from getActivePermissionMode() (per open tab).
      // Path-gated file ops / MCP ask-user are enforced in AcpTransport → shouldAutoAllowPermission.
      client.requestPermission = capturedHandler;
    }
    if (terminals) {
      client.createTerminal = async (params) =>
        terminals.createAcpTerminal({ ...params, tabId });
      client.terminalOutput = async (params) => terminals.acpTerminalOutput(params.terminalId);
      client.waitForTerminalExit = async (params) => terminals.waitAcpTerminal(params.terminalId);
      client.killTerminal = async (params) => terminals.killAcpTerminal(params.terminalId);
      client.releaseTerminal = async (params) => terminals.releaseAcpTerminal(params.terminalId);
    }
    client.unstable_createElicitation = async (params: unknown) => {
      if (!elicitationHandler) return { action: 'cancel' };
      return elicitationHandler(params, tabId);
    };
    if (fsBridge) {
      client.readTextFile = (params) => fsBridge.readTextFile(params);
      client.writeTextFile = async (params) => fsBridge.writeTextFile(params);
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
      caps.fs = { readTextFile: true, writeTextFile: true };
      caps.elicitation = { form: {} };
      const next = {
        ...base,
        protocolVersion: base.protocolVersion ?? PROTOCOL_VERSION,
        clientInfo: {
          name: 'auggie-local-chat',
          version: '2.3.10',
        },
        clientCapabilities: caps,
      };
      acpLog.info('initialize →', {
        protocolVersion: next.protocolVersion,
        clientCapabilities: caps,
      });
      const response = await originalInitialize(next);
      lastAgentVersion = readAgentVersion(response) ?? lastAgentVersion;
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

    const bootstrap = pendingBootstrap;
    pendingBootstrap = { mode: 'new' };

    // Prefer ACP resume/load when switching back to an existing chat.
    if (bootstrap.mode === 'resume' || bootstrap.mode === 'load') {
      const cwd = self.workspaceRoot ? self.workspaceRoot : process.cwd();
      const mcpServers: unknown[] = [];
      const tried = await tryResumeOrLoad(self, bootstrap, cwd, mcpServers);
      if (tried) {
        return tried;
      }
      acpLog.warn('ACP resume/load failed; falling through to session/new', {
        wanted: bootstrap,
      });
    }

    const originalNewSession = self.connection.newSession.bind(self.connection);
    self.connection.newSession = async (params: unknown) => {
      const response = await originalNewSession(params);
      captureConfigOptions(self, response.configOptions);
      lastBootstrapMode = 'new';
      acpLog.info('session/new ←', {
        sessionId: response.sessionId,
        configOptions: summarizeOptions(response.configOptions),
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

async function tryResumeOrLoad(
  self: RuntimePrototype,
  bootstrap: Extract<SessionBootstrap, { mode: 'resume' | 'load' }>,
  cwd: string,
  mcpServers: unknown[],
): Promise<string | undefined> {
  const conn = self.connection;
  if (!conn) {
    return undefined;
  }

  const caps = readAgentSessionCaps(self.initializeResponse);
  const order: Array<'resume' | 'load'> =
    bootstrap.mode === 'load' ? ['load', 'resume'] : ['resume', 'load'];

  for (const mode of order) {
    if (mode === 'resume') {
      if (caps.resume === false) {
        continue;
      }
      if (typeof conn.resumeSession !== 'function') {
        continue;
      }
      try {
        acpLog.info('session/resume →', { sessionId: bootstrap.sessionId });
        const response = await conn.resumeSession({
          sessionId: bootstrap.sessionId,
          cwd,
          mcpServers,
        });
        captureConfigOptions(self, response.configOptions);
        self.sessionId = bootstrap.sessionId;
        lastBootstrapMode = 'resume';
        acpLog.info('session/resume ←', {
          sessionId: bootstrap.sessionId,
          configOptions: summarizeOptions(response.configOptions),
        });
        return bootstrap.sessionId;
      } catch (err) {
        acpLog.warn('session/resume failed', {
          sessionId: bootstrap.sessionId,
          error: err instanceof Error ? err.message : String(err),
        });
      }
      continue;
    }

    if (caps.loadSession === false) {
      continue;
    }
    if (typeof conn.loadSession !== 'function') {
      continue;
    }
    try {
      acpLog.info('session/load →', { sessionId: bootstrap.sessionId });
      const response = await conn.loadSession({
        sessionId: bootstrap.sessionId,
        cwd,
        mcpServers,
      });
      captureConfigOptions(self, response.configOptions);
      const id = response.sessionId || bootstrap.sessionId;
      self.sessionId = id;
      lastBootstrapMode = 'load';
      acpLog.info('session/load ←', {
        sessionId: id,
        configOptions: summarizeOptions(response.configOptions),
      });
      return id;
    } catch (err) {
      acpLog.warn('session/load failed', {
        sessionId: bootstrap.sessionId,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
  return undefined;
}

function readAgentSessionCaps(initializeResponse: unknown): {
  loadSession?: boolean;
  resume?: boolean;
} {
  if (!initializeResponse || typeof initializeResponse !== 'object') {
    return {};
  }
  const caps = (initializeResponse as { agentCapabilities?: Record<string, unknown> })
    .agentCapabilities;
  if (!caps || typeof caps !== 'object') {
    return {};
  }
  const session = caps.session;
  const resume =
    typeof session === 'object' && session
      ? Boolean((session as { resume?: unknown }).resume)
      : undefined;
  return {
    loadSession: typeof caps.loadSession === 'boolean' ? caps.loadSession : undefined,
    resume,
  };
}

function captureConfigOptions(
  self: RuntimePrototype,
  options: SessionConfigOption[] | null | undefined,
): void {
  const list = Array.isArray(options) ? options : [];
  self.__configOptions = list;
  lastConfigOptions = list;
}

function summarizeOptions(options: SessionConfigOption[] | null | undefined) {
  return (Array.isArray(options) ? options : []).map((o) => ({
    id: o.configId ?? o.id,
    category: o.category,
    currentValue: o.currentValue,
    name: o.name,
  }));
}

export async function createAuggieWithPermissionHandler(
  options: Parameters<typeof import('@augmentcode/auggie-sdk').Auggie.create>[0],
  handler: PermissionHandler,
  terminalService?: TaskTerminalService,
  bootstrap: SessionBootstrap = { mode: 'new' },
  fsBridge?: AcpFsBridge,
  tabId?: string,
): Promise<Auggie> {
  const { Auggie: AuggieClass } = await import('@augmentcode/auggie-sdk');
  installBridge(AuggieClass);
  handlerForNextClient = handler;
  terminalServiceForNextClient = terminalService;
  tabIdForNextClient = tabId;
  fsBridgeForNextClient = fsBridge;
  setPendingSessionBootstrap(bootstrap);
  try {
    return await AuggieClass.create(options);
  } finally {
    handlerForNextClient = undefined;
    terminalServiceForNextClient = undefined;
    tabIdForNextClient = undefined;
    fsBridgeForNextClient = undefined;
    pendingBootstrap = { mode: 'new' };
  }
}

/**
 * Resume an existing ACP session on a live client connection (no process respawn).
 * Returns true when the runtime sessionId is bound to the requested id.
 */
export async function resumeSessionOnClient(
  client: Auggie,
  sessionId: string,
  cwd: string,
): Promise<boolean> {
  const runtime = client as unknown as RuntimePrototype;
  if (!runtime.connection) {
    return false;
  }
  const id = await tryResumeOrLoad(
    runtime,
    { mode: 'resume', sessionId },
    cwd,
    [],
  );
  return Boolean(id);
}

function readAgentVersion(response: unknown): string | undefined {
  if (!response || typeof response !== 'object') {
    return undefined;
  }
  const info = (response as { agentInfo?: unknown }).agentInfo;
  if (!info || typeof info !== 'object') {
    return undefined;
  }
  const version = (info as { version?: unknown }).version;
  return typeof version === 'string' && version.trim() ? version.trim() : undefined;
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
