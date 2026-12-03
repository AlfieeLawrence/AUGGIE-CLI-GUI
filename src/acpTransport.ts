import type { Auggie } from '@augmentcode/auggie-sdk';
import { resolveAuggiePath } from './auggiePath';
import { escalateKillProcessTree, killProcessTree } from './cli';
import { createAuggieWithPermissionHandler, type PermissionRequest } from './sdkPermissionBridge';
import type { StepStatus } from './types';

export interface AcpTransportOptions {
  workspaceRoot: string;
  auggiePath?: string;
  enableToolSearch?: boolean;
  model?: string;
  thinking?: string;
  /** Native session id/path to resume (`--session`). */
  sessionId?: string;
  /** Fork from session id/path (`--fork`). */
  forkFrom?: string;
}

export interface AcpStepEvent {
  callId: string;
  status: StepStatus;
  label: string;
  command?: string;
  path?: string;
}

export interface AcpTransportHandlers {
  onChunk: (turnId: string, delta: string) => void;
  onStep: (event: AcpStepEvent) => void;
  onPermission: (callId: string, label: string, detail: string) => void;
  onUsage?: (info: { contextPct?: number; cost?: string }) => void;
  onError: (message: string, recoverable: boolean) => void;
  onReady?: (sessionId: string | undefined) => void;
  /** Native `--session` failed and ACP was restarted fresh (UI history unchanged). */
  onSoftResume?: () => void;
}

interface PendingPermission {
  resolve: (optionId: string | null) => void;
  allowId?: string;
  denyId?: string;
}

/** Virtual Auto picker ids — never pass these to ACP `--model` (closes the session). */
const VIRTUAL_AUTO_MODELS = new Set(['auto', 'auto:efficient', 'auto:max']);

export function isVirtualAutoModel(modelId: string | undefined): boolean {
  return Boolean(modelId && VIRTUAL_AUTO_MODELS.has(modelId));
}

/**
 * Warm `auggie --acp` bridge.
 * Streaming, human-readable step updates, tool approvals, and bulletproof Stop.
 */
export class AcpTransport {
  private client: Auggie | null = null;
  private handlers: AcpTransportHandlers | null = null;
  private options: AcpTransportOptions | null = null;
  private currentTurnId: string | null = null;
  private turning = false;
  private cancelRequested = false;
  private readonly pendingPermissions = new Map<string, PendingPermission>();
  private readonly seenToolCalls = new Set<string>();
  private startGeneration = 0;
  private lifecycleQueue: Promise<void> = Promise.resolve();

  get isTurning(): boolean {
    return this.turning;
  }

  get nativeSessionId(): string | undefined {
    const runtime = this.client as unknown as { sessionId?: string | null } | null;
    const id = runtime?.sessionId;
    return id ? String(id) : this.options?.sessionId;
  }

  setHandlers(handlers: AcpTransportHandlers): void {
    this.handlers = handlers;
  }

  async start(options: AcpTransportOptions): Promise<void> {
    this.options = {
      ...options,
      model: concreteModel(options.model),
    };
    await this.enqueueLifecycle(() => this.respawnUnlocked());
  }

  async respawn(): Promise<void> {
    await this.enqueueLifecycle(() => this.respawnUnlocked());
  }

  async setSessionBinding(binding: { sessionId?: string; forkFrom?: string }): Promise<void> {
    await this.enqueueLifecycle(async () => {
      if (!this.options) {
        throw new Error('ACP transport has not been started.');
      }
      this.options = {
        ...this.options,
        sessionId: binding.sessionId,
        forkFrom: binding.forkFrom,
      };
      await this.respawnUnlocked();
    });
  }

  async newSession(): Promise<void> {
    await this.enqueueLifecycle(async () => {
      if (!this.options) {
        throw new Error('ACP transport has not been started.');
      }
      this.options = { ...this.options, sessionId: undefined, forkFrom: undefined };
      await this.respawnUnlocked();
    });
  }

  /**
   * Switch model/effort on the live ACP session before a turn.
   * Never mid-stream. When `allowRespawn` is false (Auto mode), only live config
   * switches are attempted — returns whether the model actually changed.
   */
  async setModelBeforeTurn(
    model: string,
    thinking?: string,
    opts?: { allowRespawn?: boolean },
  ): Promise<boolean> {
    const concrete = concreteModel(model);
    if (!concrete || this.turning) {
      return false;
    }
    const allowRespawn = opts?.allowRespawn !== false;
    let switched = false;
    await this.enqueueLifecycle(async () => {
      if (this.turning) {
        return;
      }
      if (this.options) {
        this.options = { ...this.options, model: concrete, thinking };
      }
      if (!this.client) {
        return;
      }
      const modelOk = await this.trySetLiveSessionConfig('model', concrete);
      if (thinking) {
        const effortOk =
          (await this.trySetLiveSessionConfig('thinking', thinking)) ||
          (await this.trySetLiveSessionConfig('thinking_effort', thinking));
        if (!effortOk && this.options) {
          this.options = { ...this.options, thinking: this.options.thinking };
        }
      }
      if (modelOk) {
        switched = true;
        return;
      }
      if (!allowRespawn) {
        // Auto: stay on the live session model — do not respawn ACP.
        return;
      }
      // Manual: native session resume — never reinject transcript buffers.
      if (this.options) {
        this.options = {
          ...this.options,
          sessionId: this.nativeSessionId ?? this.options.sessionId,
          forkFrom: undefined,
          model: concrete,
          thinking,
        };
        await this.respawnUnlocked();
        switched = true;
      }
    });
    return switched;
  }

  private async enqueueLifecycle(task: () => Promise<void>): Promise<void> {
    const run = this.lifecycleQueue.then(task, task);
    this.lifecycleQueue = run.then(
      () => undefined,
      () => undefined,
    );
    await run;
  }

  private async respawnUnlocked(): Promise<void> {
    const options = this.options;
    if (!options?.workspaceRoot) {
      throw new Error('Open a workspace folder before starting Auggie.');
    }
    const generation = ++this.startGeneration;
    await this.closeClient();

    const cliArgs: string[] = ['--no-cloud'];
    if (options.enableToolSearch !== false) {
      cliArgs.push('--enable-tool-search');
    }
    // Shell / MCP execute always asks; file edits apply in-place for Keep/Undo.
    cliArgs.push('--permission', 'bash:ask-user');
    cliArgs.push('--permission', 'execute-tool:ask-user');

    // Never pass UI thread ids (ui-…) to --session / --fork.
    const forkFrom = nativeSessionRef(options.forkFrom);
    const sessionId = nativeSessionRef(options.sessionId);
    if (forkFrom) {
      cliArgs.push('--fork', forkFrom);
    } else if (sessionId) {
      cliArgs.push('--session', sessionId);
    }

    if (options.thinking?.trim()) {
      cliArgs.push('--thinking', options.thinking.trim());
    }

    // IMPORTANT: SDK defaults model to "haiku4.5" when the option is omitted/undefined.
    // That alias closes ACP on many 1.x tenants. Pass "" so --model is not added.
    const startupModel = concreteModel(options.model) ?? '';

    try {
      const client = await this.createClientWithOptionalSessionRetry({
        auggiePath: resolveAuggiePath(options.auggiePath || 'auggie'),
        workspaceRoot: options.workspaceRoot,
        allowIndexing: true,
        model: startupModel,
        cliArgs,
      }, Boolean(sessionId || forkFrom));

      if (generation !== this.startGeneration) {
        await client.close();
        return;
      }

      client.onSessionUpdate((notification) => {
        this.handleSessionUpdate(notification as { update?: Record<string, unknown> });
      });

      this.client = client;
      // If we dropped a bad --session on retry, clear the stale binding.
      if (this.options && !nativeSessionRef(this.options.sessionId) && this.options.sessionId) {
        this.options = { ...this.options, sessionId: undefined };
      }
      this.handlers?.onReady?.(this.nativeSessionId);
    } catch (err) {
      if (generation !== this.startGeneration) {
        return;
      }
      throw new Error(
        formatAcpInitError(err, {
          model: startupModel || '(account default)',
          sessionId: sessionId || forkFrom,
        }),
      );
    }
  }

  private async createClientWithOptionalSessionRetry(
    createOptions: {
      auggiePath: string;
      workspaceRoot: string;
      allowIndexing: boolean;
      model: string;
      cliArgs: string[];
    },
    hadSessionBinding: boolean,
  ): Promise<Auggie> {
    try {
      return await createAuggieWithPermissionHandler(
        createOptions,
        (request) => this.handlePermissionRequest(request),
      );
    } catch (err) {
      const text = err instanceof Error ? err.message : String(err);
      if (!hadSessionBinding || !/ACP connection closed|connection closed/i.test(text)) {
        throw err;
      }
      // Stale/foreign --session often kills ACP on 1.x — retry once with a fresh session.
      if (this.options) {
        this.options = { ...this.options, sessionId: undefined, forkFrom: undefined };
      }
      const cliArgs = createOptions.cliArgs.filter((arg, i, arr) => {
        const prev = arr[i - 1];
        if (arg === '--session' || arg === '--fork') {
          return false;
        }
        if (prev === '--session' || prev === '--fork') {
          return false;
        }
        return true;
      });
      // Soft fallback — UI threads own visible history; skip the scary resume banner.
      this.handlers?.onSoftResume?.();
      return await createAuggieWithPermissionHandler(
        { ...createOptions, cliArgs },
        (request) => this.handlePermissionRequest(request),
      );
    }
  }

  async sendTurn(turnId: string, text: string): Promise<void> {
    if (!this.client) {
      throw new Error('Auggie ACP is not ready.');
    }
    if (this.turning) {
      throw new Error('Turn already in progress.');
    }

    this.cancelRequested = false;
    this.turning = true;
    this.currentTurnId = turnId;
    this.seenToolCalls.clear();

    try {
      // User message + @-file refs only — no custom prompt assembly.
      await this.client.prompt(text);
    } catch (err) {
      if (!this.cancelRequested) {
        const message = err instanceof Error ? err.message : String(err);
        if (!/cancel|abort/i.test(message)) {
          this.handlers?.onError(message, true);
        }
      }
    } finally {
      this.turning = false;
      this.currentTurnId = null;
      this.cancelRequested = false;
    }
  }

  /**
   * Bulletproof Stop:
   * 1) ACP cancel
   * 2) 2s watchdog
   * 3) SIGTERM/taskkill process tree → SIGKILL after 1s → respawn same session
   * 4) Always return to idle
   */
  async stop(): Promise<void> {
    this.cancelRequested = true;
    for (const pending of this.pendingPermissions.values()) {
      pending.resolve(null);
    }
    this.pendingPermissions.clear();

    const pid = this.readChildPid();
    let cancelDone = false;

    const cancelPromise = (async () => {
      if (this.client) {
        try {
          await withTimeout(this.client.cancel(), 2000, 'Cancel');
        } catch {
          // watchdog handles hard kill
        }
      }
      cancelDone = true;
    })();

    await Promise.race([cancelPromise, sleep(2000)]);

    if (!cancelDone || this.turning) {
      if (pid) {
        killProcessTree(pid);
        await sleep(1000);
        escalateKillProcessTree(pid);
      }
      try {
        await this.closeClient();
      } catch {
        // ignore
      }
      // Respawn attached to the same native session id.
      if (this.options) {
        this.options = {
          ...this.options,
          sessionId: this.options.sessionId ?? this.nativeSessionId,
          forkFrom: undefined,
        };
        try {
          await this.respawn();
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          this.handlers?.onError(`Stopped; failed to respawn ACP (${message}).`, true);
        }
      }
    }

    this.turning = false;
    this.currentTurnId = null;
    this.cancelRequested = false;
  }

  resolvePermission(callId: string, decision: 'allow' | 'deny'): void {
    const pending = this.pendingPermissions.get(callId);
    if (!pending) {
      return;
    }
    this.pendingPermissions.delete(callId);
    const optionId = decision === 'allow' ? pending.allowId : pending.denyId;
    pending.resolve(optionId ?? null);
    this.handlers?.onStep({
      callId,
      status: decision === 'allow' ? 'running' : 'done',
      label: decision === 'allow' ? 'Approved' : 'Denied',
    });
  }

  async dispose(): Promise<void> {
    this.startGeneration += 1;
    try {
      await this.stop();
    } catch {
      // ignore
    }
    await this.closeClient();
    this.handlers = null;
  }

  private async closeClient(): Promise<void> {
    const client = this.client;
    this.client = null;
    for (const pending of this.pendingPermissions.values()) {
      pending.resolve(null);
    }
    this.pendingPermissions.clear();
    if (!client) {
      return;
    }
    try {
      await client.close();
    } catch {
      // ignore
    }
  }

  private readChildPid(): number | undefined {
    const runtime = this.client as unknown as {
      auggieProcess?: { pid?: number; killed?: boolean };
    } | null;
    const pid = runtime?.auggieProcess?.pid;
    return typeof pid === 'number' && pid > 0 ? pid : undefined;
  }

  private async trySetLiveSessionConfig(configId: string, value: string): Promise<boolean> {
    const runtime = this.client as unknown as {
      connection?: {
        setSessionConfigOption?: (params: {
          sessionId: string;
          configId: string;
          value: string;
        }) => Promise<{
          configOptions?: Array<{ id: string; category?: string | null; currentValue?: string }>;
        }>;
      };
      sessionId?: string | null;
    };
    if (!runtime?.connection?.setSessionConfigOption || !runtime.sessionId) {
      return false;
    }
    try {
      const response = await runtime.connection.setSessionConfigOption({
        sessionId: runtime.sessionId,
        configId,
        value,
      });
      const option = response.configOptions?.find(
        (entry) =>
          entry.id === configId ||
          entry.category === configId ||
          entry.currentValue === value,
      );
      return Boolean(option && option.currentValue === value);
    } catch {
      return false;
    }
  }

  private async handlePermissionRequest(
    request: PermissionRequest,
  ): Promise<{ outcome: { outcome: 'selected'; optionId: string } | { outcome: 'cancelled' } }> {
    const options = request.options ?? [];
    const allow =
      options.find((o) => o.kind === 'allow_once') ??
      options.find((o) => o.kind === 'allow_always');
    const deny =
      options.find((o) => o.kind === 'reject_once') ??
      options.find((o) => o.kind === 'reject_always');

    const tool = (request.toolCall ?? {}) as Record<string, unknown>;
    const kind = String(tool.kind ?? '');
    const toolName = String(tool.name ?? '');
    const title = String(tool.title ?? tool.name ?? 'Tool request');
    const command = extractCommand(tool.rawInput);
    const filePath = extractFilePath(tool.rawInput, tool.locations);

    // Workspace file mutations apply in place — Keep/Undo covers them.
    if (allow && isWorkspaceFileMutation(kind, toolName, title)) {
      return { outcome: { outcome: 'selected', optionId: allow.optionId } };
    }

    const callId = String(tool.toolCallId ?? `perm-${Date.now()}`);
    const label = command || filePath || title;
    const detail = command
      ? `Run:\n${command}`
      : filePath
        ? `Affects ${filePath}`
        : title;

    this.handlers?.onStep({
      callId,
      status: 'pending_approval',
      label,
      command: command || undefined,
      path: filePath,
    });
    this.handlers?.onPermission(callId, label, detail);

    const selected = await new Promise<string | null>((resolve) => {
      this.pendingPermissions.set(callId, {
        resolve,
        allowId: allow?.optionId,
        denyId: deny?.optionId,
      });
    });

    if (selected) {
      return { outcome: { outcome: 'selected', optionId: selected } };
    }
    if (deny) {
      return { outcome: { outcome: 'selected', optionId: deny.optionId } };
    }
    return { outcome: { outcome: 'cancelled' } };
  }

  private handleSessionUpdate(notification: { update?: Record<string, unknown> }): void {
    const update = notification.update;
    if (!update || typeof update !== 'object') {
      return;
    }
    const turnId = this.currentTurnId ?? 'unknown';
    const kind = String(update.sessionUpdate ?? '');

    switch (kind) {
      case 'agent_message_chunk':
      case 'agent_message': {
        const text = extractTextContent(update.content ?? update);
        if (text) {
          this.handlers?.onChunk(turnId, text);
        }
        break;
      }
      case 'tool_call':
      case 'tool_call_update': {
        const callId = String(update.toolCallId ?? update.toolCallID ?? '');
        if (!callId) {
          break;
        }
        const title = String(update.title ?? update.name ?? 'Tool call');
        const statusRaw = String(update.status ?? '');
        const command = extractCommand(update.rawInput);
        const filePath = extractFilePath(update.rawInput, update.locations);
        const label = command || filePath || title;

        const terminal =
          statusRaw === 'completed' ||
          statusRaw === 'failed' ||
          statusRaw === 'cancelled' ||
          statusRaw === 'error';

        let status: StepStatus = 'running';
        if (terminal) {
          status =
            statusRaw === 'failed' || statusRaw === 'error' || statusRaw === 'cancelled'
              ? 'error'
              : 'done';
        }

        this.seenToolCalls.add(callId);
        this.handlers?.onStep({
          callId,
          status,
          label,
          command: command || undefined,
          path: filePath,
        });
        break;
      }
      case 'usage_update':
      case 'context_usage':
      case 'context_usage_updated': {
        const used = Number(
          update.used ??
            update.tokens ??
            (update as { contextUsage?: { tokens?: number } }).contextUsage?.tokens ??
            0,
        );
        const size = Number(
          update.size ??
            update.contextWindow ??
            (update as { contextUsage?: { contextWindow?: number } }).contextUsage?.contextWindow ??
            0,
        );
        if (size > 0) {
          this.handlers?.onUsage?.({
            contextPct: Math.round((used / size) * 1000) / 10,
          });
        }
        break;
      }
      default:
        break;
    }
  }
}

function concreteModel(model: string | undefined): string | undefined {
  const trimmed = model?.trim();
  if (!trimmed || isVirtualAutoModel(trimmed)) {
    return undefined;
  }
  return trimmed;
}

/** Reject UI thread ids and empty values — only native Auggie session refs. */
function nativeSessionRef(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  if (!trimmed || trimmed.startsWith('ui-')) {
    return undefined;
  }
  return trimmed;
}

function formatAcpInitError(
  err: unknown,
  detail?: { model?: string; sessionId?: string },
): string {
  const text = err instanceof Error ? err.message : String(err);
  if (/ENOENT|not recognized|not found|spawn/i.test(text)) {
    return [
      'Auggie CLI was not found on PATH.',
      'Install with: npm install -g @augmentcode/auggie',
      'Then run: auggie login',
      'Or set auggieChat.auggiePath in VS Code settings.',
    ].join('\n');
  }
  if (/auth|login|credential|unauthorized|401|403/i.test(text)) {
    return [
      'Auggie is not authenticated.',
      'Run `auggie login` (or `auggie auth login`) in a terminal, then Reload Session.',
    ].join('\n');
  }
  if (/ACP connection closed|connection closed/i.test(text)) {
    const bits = [
      'Failed to start Auggie: ACP connection closed.',
      detail?.model ? `Model attempted: ${detail.model}` : undefined,
      detail?.sessionId ? `Session attempted: ${detail.sessionId}` : undefined,
      'Common causes: invalid/stale --session, unknown --model, or overlapping restarts.',
      'Try Reload Session. If it keeps failing, run `auggie login` and pick a model from the live catalog.',
    ];
    return bits.filter(Boolean).join('\n');
  }
  return text;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
      }),
    ]);
  } finally {
    if (timer) {
      clearTimeout(timer);
    }
  }
}

function extractTextContent(content: unknown): string {
  if (!content) {
    return '';
  }
  if (typeof content === 'string') {
    return content;
  }
  if (Array.isArray(content)) {
    return content.map((part) => extractTextContent(part)).join('');
  }
  if (typeof content === 'object' && content !== null) {
    const c = content as { type?: string; text?: string; content?: unknown };
    if (typeof c.text === 'string') {
      return c.text;
    }
    if (c.content !== undefined) {
      return extractTextContent(c.content);
    }
  }
  return '';
}

function extractCommand(rawInput: unknown): string | undefined {
  if (typeof rawInput === 'string' && rawInput.trim()) {
    return rawInput.trim();
  }
  if (!rawInput || typeof rawInput !== 'object') {
    return undefined;
  }
  const obj = rawInput as Record<string, unknown>;
  for (const key of ['command', 'cmd', 'script', 'shell_command', 'shellCommand']) {
    const value = obj[key];
    if (typeof value === 'string' && value.trim()) {
      return value.trim();
    }
  }
  return undefined;
}

function extractFilePath(rawInput: unknown, locations: unknown): string | undefined {
  if (Array.isArray(locations)) {
    for (const loc of locations) {
      if (loc && typeof loc === 'object') {
        const p = (loc as { path?: string }).path;
        if (typeof p === 'string' && p.length > 0) {
          return p;
        }
      }
    }
  }
  if (rawInput && typeof rawInput === 'object') {
    const obj = rawInput as Record<string, unknown>;
    for (const key of ['path', 'filePath', 'file', 'filename', 'target']) {
      const v = obj[key];
      if (typeof v === 'string' && v.length > 0) {
        return v;
      }
    }
  }
  return undefined;
}

function isWorkspaceFileMutation(kind: string, toolName: string, title: string): boolean {
  const blob = `${kind} ${toolName} ${title}`.toLowerCase();
  if (/mcp|execute[-_ ]?tool|bash|terminal|shell|\bcommand\b/.test(blob)) {
    return false;
  }
  return (
    /^(edit|write|delete|create|move|rename)$/i.test(kind) ||
    /\b(edit|write|create[_-]?file|delete[_-]?file|apply[_-]?patch|str[_-]?replace)\b/i.test(toolName) ||
    /\b(edit|write|create|delete|remove|rename|move|patch|update)\b.*\b(file|folder|directory)\b/i.test(blob)
  );
}
