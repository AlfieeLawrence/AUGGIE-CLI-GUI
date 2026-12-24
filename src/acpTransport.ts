import type { Auggie } from '@augmentcode/auggie-sdk';
import { acpLog } from './acpLog';
import {
  formatDisconnectError,
  isCurrentTransportGeneration,
  isProcessAlive,
  shouldRetryClosedConnection,
  isClosedConnectionError as isConnectionFailure,
  isTurnBusyError,
  type ProcessLivenessLike,
} from './acpRecovery';
import { bindChildProcessWatch, shouldNotifyChildDisconnect } from './acpChildWatch';
import { guardTransportHandlers } from './tabHandlers';
import { buildAuggieAcpArgs } from './auggieArgs';
import { resolveAuggiePath } from './auggiePath';
import { escalateKillProcessTree, killProcessTree, terminateProcessTree } from './cli';
import { shellTouchedPaths } from './changeMonitor';
import {
  fallbackModelConfigIds,
  fallbackThoughtConfigIds,
  flattenSelectValues,
  optionId,
  resolveConfigTargets,
  resolveSelectValue,
  selectValueMatches,
  type SessionConfigOption,
} from './configOptions';
import {
  createAuggieWithPermissionHandler,
  getActivePermissionMode,
  getLastBootstrapMode,
  getLastSessionConfigOptions,
  resumeSessionOnClient,
  type AcpFsBridge,
  type PermissionRequest,
  type SessionBootstrap,
} from './sdkPermissionBridge';
import { parseSubagentResultCall } from './backgroundAgent';
import { isPlanMutationBlocked } from './planBuild';
import { botAccessBlockReason, type BotAccessPolicy } from './permissionPolicy';
import { buildInlineDiff, findToolImages } from './inlinePreview';
import { parsePlanUpdate } from './planEntries';
import { isSessionFilePath, isSessionUuid, sessionFileHasContent } from './sessionFiles';
import { formatToolArgsPreview, isExecuteToolMeta, redactSecrets } from './mcpGuardrails';
import {
  formatMcpStepLabel,
  formatMcpStepPill,
  formatMcpStepPrimary,
  formatMcpToolCall,
  matchesMcpSessionAllow,
  type ToolCallSnapshot,
} from './mcpToolFormatter';
import {
  listHomeMcpServerNames,
  listHomeToolPermissions,
  listLocalToolPermissions,
} from './augmentSettings';
import {
  permissionCliArgs,
  shouldAutoAllowPermission,
  type PermissionPreset,
  type ToolDecision,
} from './permissions';
import { rejectAllPendingPermissionWaiters } from './pendingApprovals';
import { classifyStepKind, isSyntheticApprovalEcho, type StepKind } from './stepSummary';
import type { TaskTerminalService } from './taskTerminal';
import { ToolCallCache, type MergedToolCall } from './toolCallCache';
import { canonicalToolName, workspaceAllowedToolSet } from './toolIdentity';
import { isVirtualAutoModel } from './modelRouter';
import type { PendingApproval, StepStatus } from './types';
import {
  extractDetailFromApprovalTitle,
  formatApprovalDisplay,
  parseToolNameFromApprovalTitle,
} from './approvalDisplay';
import { pickPermissionOptionIds } from './permissionOptions';
import { pickDenyOptionId } from './sdkPermissionBridge';
import { shouldSkipSessionResume } from './sessionBind';
import {
  formatSubagentOutlineLabel,
  SubagentTracker,
} from './subagentTracker';
import { parseAcpUsageFields } from './usageParse';
import { resolveAttachmentPath } from './fileMentions';
import { extractLinkedTerminalId } from './liveTasks';

export { shouldSkipSessionResume } from './sessionBind';
export { pickPermissionOptionIds } from './permissionOptions';

export { rejectAllPendingPermissionWaiters };

export type { PermissionPreset, ToolDecision };

export interface AcpTransportOptions {
  workspaceRoot: string;
  auggiePath?: string;
  enableToolSearch?: boolean;
  model?: string;
  thinking?: string;
  /** Native session id or pinned `--session` file path. */
  sessionId?: string;
  /** Fork from session id/path (`--fork`). */
  forkFrom?: string;
  /** Git worktree slug for `--worktree`. Empty string uses an auto-generated slug. */
  worktree?: string;
  /** Plan mode rejects writes and mutating commands. */
  planMode?: () => boolean;
  /** Bundled Plan-mode rule passed with `--rule` while Plan mode is enabled. */
  planRulePath?: string;
  /** CLI-native --permission preset. */
  permissionPreset?: PermissionPreset;
  /** `"off" | "auto"` → `--discover-workspaces` when auto. */
  discoverWorkspaces?: 'off' | 'auto';
  extraRules?: string[];
  extraSkills?: string[];
  pluginDirs?: string[];
  /** Secondary workspace folders → `--add-workspace`. */
  additionalWorkspaces?: string[];
  /** Restrict built-in tools (e.g. read-only tab). */
  tools?: string[];
  /** Named-bot access policy enforced in the permission flow (fail closed). */
  botAccess?: BotAccessPolicy;
  /** Owning tab id for Log prefixes / multi-session. */
  tabId?: string;
  /** Default true → `--allow-indexing`. */
  allowIndexing?: boolean;
  /** Default true → keep `--permission bash:ask-user`. */
  enforceCliAskPermissions?: boolean;
  tabTitle?: string;
}

export interface AcpStepEvent {
  callId: string;
  status: StepStatus;
  label: string;
  command?: string;
  path?: string;
  kind?: StepKind;
  toolName?: string;
  /** Redacted args for live approval UI only — never write to threadStore. */
  argsPreview?: string;
  /** ACP/tool terminal id for clickable command replay. */
  terminalId?: string;
  /** Live tool output used to classify background sub-agents. */
  output?: string;
  /** Present for ACP subagent (`agent` / Task) tool calls. */
  subagent?: import('./stepSummary').StepSubagentMeta;
  diffPreview?: import('./inlinePreview').InlineDiffPreview;
  /** Image sources from tool results; the host turns them into local files. */
  images?: import('./inlinePreview').ToolImageSource[];
}

export type AcpSubagentEvent = import('./subagentTracker').SubagentRun;

export interface ModelSwitchResult {
  switched: boolean;
  respawned: boolean;
  reason?: string;
  /** True only when thought_level was advertised and set_config_option succeeded. */
  thoughtApplied?: boolean;
  /** Error text returned by session/set_config_option, when the call failed. */
  error?: string;
}

export interface AcpTransportHandlers {
  onChunk: (turnId: string, delta: string) => void;
  onStep: (event: AcpStepEvent) => void;
  /** Full subagent run snapshot for the inspect drawer (live updates). */
  onSubagent?: (run: AcpSubagentEvent) => void;
  /** Dedicated approval UI — never rely on step-card classification for Allow/Deny. */
  onPermission: (approval: PendingApproval) => void;
  onPermissionResolved?: (requestId: string) => void;
  onPermissionsCleared?: () => void;
  onUsage?: (info: {
    contextPct?: number;
    cost?: string;
    contextUsed?: number;
    contextSize?: number;
  }) => void;
  onError: (message: string, recoverable: boolean) => void;
  /** The ACP child exited or its connection closed. */
  onDisconnect?: (info: { message: string; exitCode?: number | null; signalCode?: string | null; stderrTail?: string }) => void;
  /** Generation assigned by the owning tab. Callbacks from older transports are ignored. */
  transportGeneration?: number;
  isGenerationCurrent?: (generation: number) => boolean;
  onReady?: (sessionId: string | undefined) => void;
  /** Native `--session` failed and ACP was restarted fresh (UI history unchanged). */
  onSoftResume?: () => void;
  /** Model/effort change forced a respawn without guaranteed continuity. */
  onContextBreak?: (reason: string) => void;
  /** Running shell/MCP/tool activity for the live task bar (not background agents). */
  onToolActivity?: (event: {
    callId: string;
    kind: 'shell' | 'mcp' | 'tool';
    fullCommand: string;
    output?: string;
    /** ACP content is a full replacement; child stdout is an append. */
    outputMode?: 'append' | 'snapshot';
    ended: boolean;
    needsInteractiveTerminal?: boolean;
  }) => void;
  /** Hint WorkspaceReview about file mutations (external-safe tracking). */
  onFileMutationHint?: (hint: {
    path: string;
    phase: 'start' | 'diff' | 'done';
    kind?: string;
    oldText?: string | null;
    newText?: string | null;
  }) => void;
  /** Native ACP plan / todo checklist update. */
  onPlan?: (entries: import('./planEntries').PlanEntry[]) => void;
  /** ACP `available_commands_update` — feed the slash menu COMMANDS group. */
  onAvailableCommands?: (
    commands: Array<{ name?: string; description?: string; input?: { hint?: string } | null }>,
  ) => void;
}

interface PendingPermission {
  resolve: (optionId: string | null) => void;
  allowId?: string;
  allowAlwaysId?: string;
  denyId?: string;
  label?: string;
  command?: string;
  path?: string;
  kind?: StepKind;
  toolName?: string;
}

/** Virtual Auto picker ids — never pass these to ACP `--model` (closes the session). */
export { isVirtualAutoModel };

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
  /** True while Stop/forceStop is tearing the child down. */
  private suppressDisconnectNotify = false;
  /** True during sendTurn so a pre-output death can be retried without a host idle reset. */
  private holdDisconnectForRetry = false;
  private readonly pendingPermissions = new Map<string, PendingPermission>();
  /** In-memory "Allow for session" tool names — cleared on New Chat / dispose. */
  private readonly sessionAllowedTools = new Set<string>();
  private readonly seenToolCalls = new Set<string>();
  /** Per-session merge of tool_call / tool_call_update fields by toolCallId. */
  private readonly toolCallCache = new ToolCallCache();
  /** Recent tool_call updates for correlating mismatched permission toolCallIds. */
  private readonly recentToolCalls: RecentToolCallHint[] = [];
  /**
   * toolCallId → display callId aliases. A permission card and its
   * tool_call/tool_call_update stream can arrive under different ids; once
   * correlated, every later update must keep updating the SAME step row.
   */
  private readonly stepCallIdAliases = new Map<string, string>();
  /** Recently resolved approvals — lets late tool_call_updates find their step row. */
  private readonly recentResolvedPermissions: Array<{
    callId: string;
    command?: string;
    path?: string;
  }> = [];
  private startGeneration = 0;
  private closed = false;
  private stderrTail = '';
  private lastExitCode: number | null | undefined;
  private lastExitSignal: string | null | undefined;
  private turnSawOutput = false;
  private lastPromptError: string | undefined;
  /** stopReason from the most recent session/prompt result ('cancelled', 'end_turn', …). */
  private lastPromptStopReason: string | undefined;
  private lifecycleQueue: Promise<void> = Promise.resolve();
  private configOptions: SessionConfigOption[] = [];
  private terminals: TaskTerminalService | undefined;
  /** ACP runtime session UUID from session/new (distinct from pinned --session file). */
  private runtimeAcpSessionId?: string;
  /** Non-text session/update kinds observed during the current turn (usage probe). */
  private turnUpdateKinds = new Set<string>();
  private usageReportedThisTurn = false;
  /** Absolute paths the user attached via `@` / paperclip for the in-flight turn. */
  private attachedReadAllowlist: string[] = [];
  /** Interactive+ explicit attachment allowlist (per-tab, absolute paths). */
  private explicitlyAllowedPaths = new Set<string>();
  /** Allow for Session — aliased to the owning TabSession sets when bound. */
  private sessionApprovedMcpTools = new Set<string>();
  private sessionApprovedCommandPrefixes = new Set<string>();
  private reviewFsBridge: AcpFsBridge | undefined;
  /** Live subagent runs for the current ACP session/turn. */
  private readonly subagents = new SubagentTracker();

  get isTurning(): boolean {
    return this.turning;
  }

  /** stopReason reported by the latest session/prompt ('cancelled' etc.). */
  get lastStopReason(): string | undefined {
    return this.lastPromptStopReason;
  }

  private childProcess(): (ProcessLivenessLike & {
    pid?: number;
    on?: (event: string, listener: (...args: any[]) => void) => unknown;
    stderr?: { on?: (event: string, listener: (chunk: unknown) => void) => unknown } | null;
  }) | null {
    const runtime = this.client as unknown as {
      auggieProcess?: ProcessLivenessLike & {
        pid?: number;
        on?: (event: string, listener: (...args: any[]) => void) => unknown;
        stderr?: { on?: (event: string, listener: (chunk: unknown) => void) => unknown } | null;
      };
    } | null;
    return runtime?.auggieProcess ?? null;
  }

  /** True while the ACP child can still accept writes on stdin. */
  isAlive(): boolean {
    return isProcessAlive({
      closed: this.closed,
      hasClient: Boolean(this.client),
      proc: this.childProcess(),
    });
  }

  private async waitForExitDetails(): Promise<void> {
    for (let i = 0; i < 10; i++) {
      const details = this.exitDetails;
      if (details.exitCode != null || details.signalCode) return;
      await sleep(20);
    }
  }

  get exitDetails(): { exitCode?: number | null; signalCode?: string | null; stderrTail: string } {
    const proc = this.childProcess();
    return {
      exitCode: proc?.exitCode ?? this.lastExitCode,
      signalCode: proc?.signalCode ?? this.lastExitSignal,
      stderrTail: this.stderrTail,
    };
  }

  private generationIsCurrent(): boolean {
    const generation = this.handlers?.transportGeneration;
    if (generation === undefined || !this.handlers?.isGenerationCurrent) return true;
    return isCurrentTransportGeneration(generation, this.handlers.isGenerationCurrent(generation) ? generation : generation + 1);
  }

  private watchChild(client: Auggie, generation: number): void {
    const runtime = client as unknown as {
      auggieProcess?: {
        exitCode?: number | null;
        signalCode?: string | null;
        on?: (event: string, listener: (...args: any[]) => void) => unknown;
        stderr?: { on?: (event: string, listener: (chunk: unknown) => void) => unknown } | null;
      };
      connection?: { closed?: Promise<unknown> };
    };
    const proc = runtime.auggieProcess;
    bindChildProcessWatch({
      proc,
      connectionClosed: runtime.connection?.closed,
      isCurrent: () => generation === this.startGeneration && this.client === client && this.generationIsCurrent(),
      onStderr: (chunk) => {
        this.stderrTail = `${this.stderrTail}${chunk}`.slice(-2000);
      },
      onEnded: (info) => {
        this.lastExitCode = info.exitCode ?? proc?.exitCode ?? null;
        this.lastExitSignal = info.signalCode ?? proc?.signalCode ?? null;
        this.closed = true;
        this.turning = false;
        if (
          shouldNotifyChildDisconnect({
            cancelRequested: this.cancelRequested,
            suppressDisconnectNotify: this.suppressDisconnectNotify,
            holdDisconnectForRetry: this.holdDisconnectForRetry,
            sawOutput: this.turnSawOutput,
          })
        ) {
          this.handlers?.onDisconnect?.({
            message: 'ACP connection closed',
            exitCode: this.lastExitCode,
            signalCode: this.lastExitSignal,
            stderrTail: this.stderrTail,
          });
        }
      },
    });
  }

  /** Respawn `auggie --acp` and attach it to the existing session. */
  async reconnect(sessionId?: string): Promise<void> {
    const keep = nativeSessionRef(sessionId) || this.pinnedSessionRef() || nativeSessionRef(this.options?.sessionId);
    if (this.options && keep) {
      this.options = { ...this.options, sessionId: keep, forkFrom: undefined };
    }
    this.closed = false;
    await this.respawn('reconnect');
    if (!this.isAlive()) {
      throw new Error(formatDisconnectError({ message: 'ACP connection closed', ...this.exitDetails }));
    }
  }

  /** Stop without waiting for a dead process to acknowledge cancellation. */
  async stopDead(): Promise<void> {
    this.cancelRequested = true;
    this.suppressDisconnectNotify = true;
    this.cancelAllPendingPermissions();
    this.turning = false;
    this.currentTurnId = null;
    if (!this.isAlive()) {
      this.cancelRequested = false;
      this.suppressDisconnectNotify = false;
      return;
    }
    await this.stop();
  }

  setReviewFsBridge(bridge: AcpFsBridge | undefined): void {
    this.reviewFsBridge = bridge;
  }

  /** Set before `sendTurn` so Assisted can auto-allow read on exact attached externals. */
  setAttachedReadAllowlist(paths: ReadonlyArray<string> | undefined): void {
    const root = this.options?.workspaceRoot;
    this.attachedReadAllowlist = (paths || [])
      .map((p) => resolveAttachmentPath(String(p || ''), root))
      .filter(Boolean);
  }

  clearAttachedReadAllowlist(): void {
    this.attachedReadAllowlist = [];
  }

  setExplicitlyAllowedPaths(paths: ReadonlyArray<string> | ReadonlySet<string> | undefined): void {
    this.explicitlyAllowedPaths = new Set(
      [...(paths ?? [])].map((p) => String(p || '').trim()).filter(Boolean),
    );
  }

  addExplicitlyAllowedPath(filePath: string): void {
    const p = String(filePath || '').trim();
    if (p) this.explicitlyAllowedPaths.add(p);
  }

  /** Share the tab's session allowlists so a respawn keeps the same rules. */
  bindSessionAllowlists(state: {
    explicitlyAllowedPaths: Set<string>;
    sessionApprovedMcpTools: Set<string>;
    sessionApprovedCommandPrefixes: Set<string>;
  }): void {
    this.explicitlyAllowedPaths = state.explicitlyAllowedPaths;
    this.sessionApprovedMcpTools = state.sessionApprovedMcpTools;
    this.sessionApprovedCommandPrefixes = state.sessionApprovedCommandPrefixes;
  }

  clearSessionAllowlists(): void {
    this.explicitlyAllowedPaths.clear();
    this.sessionApprovedMcpTools.clear();
    this.sessionApprovedCommandPrefixes.clear();
  }

  sealBackgroundAgent(
    agentId: string,
    status: 'completed' | 'failed',
    now = Date.now(),
  ): import('./subagentTracker').SubagentRun | undefined {
    const updated = this.subagents.completeByBackgroundAgentId(agentId, status, now);
    if (updated) this.handlers?.onSubagent?.(updated);
    return updated;
  }

  get didReportUsageThisTurn(): boolean {
    return this.usageReportedThisTurn;
  }

  get nativeSessionId(): string | undefined {
    // Prefer the live ACP UUID — empty pin files must never masquerade as a session.
    if (this.runtimeAcpSessionId) {
      return this.runtimeAcpSessionId;
    }
    const runtime = this.client as unknown as { sessionId?: string | null } | null;
    const id = runtime?.sessionId;
    if (id) {
      return String(id);
    }
    const pinned = this.options?.sessionId?.trim();
    if (pinned && isSessionUuid(pinned)) {
      return pinned;
    }
    if (pinned && isSessionFilePath(pinned) && sessionFileHasContent(pinned)) {
      return pinned;
    }
    return undefined;
  }

  setHandlers(handlers: AcpTransportHandlers): void {
    this.handlers = guardTransportHandlers(handlers);
  }

  setWorkspaceRoot(root: string): void {
    if (this.options && root) this.options = { ...this.options, workspaceRoot: root };
  }

  setTerminalService(service: TaskTerminalService): void {
    this.terminals = service;
  }

  async start(options: AcpTransportOptions): Promise<void> {
    this.options = {
      ...options,
      model: concreteModel(options.model),
    };
    await this.enqueueLifecycle(() => this.respawnUnlocked({ reason: 'start' }));
  }

  async respawn(reason = 'respawn'): Promise<void> {
    await this.enqueueLifecycle(() => this.respawnUnlocked({ reason }));
  }

  async setSessionBinding(binding: { sessionId?: string; forkFrom?: string }): Promise<void> {
    await this.enqueueLifecycle(async () => {
      if (!this.options) {
        throw new Error('ACP transport has not been started.');
      }

      const target = nativeSessionRef(binding.sessionId);
      // Already bound to this session — skip redundant session/resume RPCs on UI refresh.
      if (
        shouldSkipSessionResume({
          runtimeAcpSessionId: this.runtimeAcpSessionId,
          targetSessionId: target,
          forkFrom: binding.forkFrom,
          hasClient: Boolean(this.client),
        })
      ) {
        acpLog.info('setSessionBinding no-op (already bound)', { sessionId: target });
        return;
      }

      // Prefer in-process ACP resume when switching back to an existing chat UUID.
      // Avoids killing the CLI and starting a blank session/new by mistake.
      if (
        target &&
        !binding.forkFrom &&
        isSessionUuid(target) &&
        this.client &&
        this.options.workspaceRoot
      ) {
        const ok = await resumeSessionOnClient(
          this.client,
          target,
          this.options.workspaceRoot,
        );
        if (ok) {
          this.runtimeAcpSessionId = target;
          this.options = {
            ...this.options,
            sessionId: target,
            forkFrom: undefined,
          };
          this.configOptions = getLastSessionConfigOptions();
          acpLog.info('setSessionBinding live resume ok', { sessionId: target });
          this.handlers?.onReady?.(target);
          return;
        }
        acpLog.warn('setSessionBinding live resume failed; will not fall through to another session', {
          sessionId: target,
        });
        throw new Error(
          `Failed to resume ACP session ${target}. Refusing to send into a different session.`,
        );
      }

      this.options = {
        ...this.options,
        sessionId: binding.sessionId,
        forkFrom: binding.forkFrom,
      };
      await this.respawnUnlocked({ reason: 'setSessionBinding' });
      if (
        target &&
        isSessionUuid(target) &&
        this.runtimeAcpSessionId &&
        this.runtimeAcpSessionId !== target
      ) {
        acpLog.warn('setSessionBinding respawn bound wrong session', {
          wanted: target,
          got: this.runtimeAcpSessionId,
        });
        throw new Error(
          `ACP bound to ${this.runtimeAcpSessionId} instead of ${target}. Prompt blocked.`,
        );
      }
    });
  }

  /**
   * Best-effort ACP `session/close` so a warm process releases its in-memory copy
   * before Terminal TUI takes the same session. Fail-silent when unsupported.
   */
  async tryCloseSession(sessionId?: string): Promise<boolean> {
    const client = this.client as unknown as {
      connection?: {
        closeSession?: (params: { sessionId: string }) => Promise<unknown>;
      };
      sessionId?: string | null;
    } | null;
    if (!client?.connection) return false;
    const id =
      (sessionId || client.sessionId || this.runtimeAcpSessionId || '').trim() || undefined;
    if (!id || typeof client.connection.closeSession !== 'function') {
      return false;
    }
    try {
      acpLog.info('session/close →', { sessionId: id });
      await client.connection.closeSession({ sessionId: id });
      if (this.runtimeAcpSessionId === id) {
        this.runtimeAcpSessionId = undefined;
      }
      acpLog.info('session/close ←', { sessionId: id });
      return true;
    } catch (err) {
      acpLog.warn('session/close failed (best-effort)', {
        sessionId: id,
        error: err instanceof Error ? err.message : String(err),
      });
      return false;
    }
  }

  /**
   * Force disk→RAM alignment: close (best-effort), clear bound id, recycle the
   * idle `auggie --acp` subprocess, then resume the UUID from `.jsonl`.
   * Call only when no turn is streaming.
   */
  async recycleAndResumeSession(sessionId: string): Promise<{ recycled: boolean }> {
    const target = nativeSessionRef(sessionId);
    if (!target) {
      return { recycled: false };
    }
    if (this.isTurning) {
      throw new Error('Cannot recycle ACP while a turn is in progress.');
    }
    await this.enqueueLifecycle(async () => {
      await this.tryCloseSession(target);
      // Clear so the next spawn cannot no-op via shouldSkipSessionResume.
      this.runtimeAcpSessionId = undefined;
      if (!this.options) {
        throw new Error('ACP transport has not been started.');
      }
      this.options = {
        ...this.options,
        sessionId: target,
        forkFrom: undefined,
      };
      await this.respawnUnlocked({ reason: 'session.refresh_sync' });
      if (isSessionUuid(target) && this.runtimeAcpSessionId && this.runtimeAcpSessionId !== target) {
        throw new Error(
          `ACP rebound to ${this.runtimeAcpSessionId} instead of ${target} after refresh sync.`,
        );
      }
    });
    return { recycled: true };
  }

  /**
   * Before every session/prompt: assert the live ACP session matches the target thread.
   * Draft / unbound threads must use a fresh session (caller should have called newSession).
   */
  async ensureBoundForPrompt(targetSessionId: string | undefined): Promise<void> {
    const wanted = nativeSessionRef(targetSessionId);
    const current = this.runtimeAcpSessionId;
    acpLog.info('ensureBoundForPrompt', { wanted: wanted ?? '(new)', current: current ?? '(none)' });
    if (wanted) {
      if (current === wanted) {
        return;
      }
      await this.setSessionBinding({ sessionId: wanted });
      if (this.runtimeAcpSessionId !== wanted) {
        throw new Error(
          `ACP session mismatch after bind (wanted ${wanted}, got ${this.runtimeAcpSessionId ?? 'none'}).`,
        );
      }
      return;
    }
    // No target UUID — must not reuse another thread's live session.
    if (current) {
      acpLog.info('ensureBoundForPrompt starting fresh session (draft/unbound thread)');
      await this.newSession();
    }
  }

  /**
   * Start a brand-new Auggie conversation.
   * Critical: do NOT pass --session / --fork / --continue. Empty pin files previously
   * caused Auggie to fall back to the workspace's last session (history bleed).
   */
  async newSession(_sessionFile?: string): Promise<void> {
    await this.enqueueLifecycle(async () => {
      if (!this.options) {
        throw new Error('ACP transport has not been started.');
      }
      this.runtimeAcpSessionId = undefined;
      this.sessionAllowedTools.clear();
      this.toolCallCache.clear();
      this.recentToolCalls.length = 0;
      this.stepCallIdAliases.clear();
      this.recentResolvedPermissions.length = 0;
      this.options = {
        ...this.options,
        sessionId: undefined,
        forkFrom: undefined,
      };
      await this.respawnUnlocked({ reason: 'newSession' });
    });
  }

  /** Remember a tool as allowed for the remainder of this ACP session. */
  allowToolForSession(toolName: string): void {
    const key = toolName.trim();
    if (key) {
      this.sessionAllowedTools.add(key);
    }
  }

  clearSessionAllowances(): void {
    this.sessionAllowedTools.clear();
  }

  /**
   * Record the active tab's permission preset for in-process policy.
   * Warm ACP is always spawned with edit/write/bash ask-user argv — switching
   * Assisted/Strict/Autopilot must NOT respawn auggie --acp.
   */
  async setPermissionPreset(preset: PermissionPreset): Promise<void> {
    if (this.options) {
      this.options = {
        ...this.options,
        permissionPreset: preset,
      };
    }
  }

  /**
   * Switch model/effort on the live ACP session before a turn.
   * Prefer session/set_config_option using advertised configIds/values.
   * Respawn only when the *model* cannot be switched live — then --fork the
   * runtime session (or pinned file) so conversation history is preserved.
   */
  async setModelBeforeTurn(
    model: string,
    thinking?: string,
    opts?: {
      allowRespawn?: boolean;
      /**
       * When false (Auto turns), never stash advisory effort into options.thinking
       * unless thought_level was actually applied via ACP.
       */
      persistThinkingHint?: boolean;
    },
  ): Promise<ModelSwitchResult> {
    this.lastConfigError = undefined;
    if (this.options && !this.turning && !this.isAlive()) {
      try {
        await this.reconnect();
      } catch (err) {
        acpLog.warn('reconnect before set_config_option failed', {
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
    const concrete = concreteModel(model);
    if (!concrete || this.turning) {
      return { switched: false, respawned: false, reason: 'busy or invalid model' };
    }
    const allowRespawn = opts?.allowRespawn !== false;
    const persistThinkingHint = opts?.persistThinkingHint !== false;
    let result: ModelSwitchResult = { switched: false, respawned: false, thoughtApplied: false };

    await this.enqueueLifecycle(async () => {
      if (this.turning) {
        result = { switched: false, respawned: false, thoughtApplied: false, reason: 'turn in progress' };
        return;
      }
      const prevModel = concreteModel(this.options?.model);
      const prevThinking = (this.options?.thinking || '').trim();
      const wantThinking = (thinking || '').trim();
      const modelChanged = Boolean(concrete && concrete !== prevModel);
      const thinkingRequested = Boolean(wantThinking);
      const thinkingChanged = Boolean(thinkingRequested && wantThinking !== prevThinking);
      if (this.options) {
        // Model always updates; thinking hint only when allowed / later if applied.
        this.options = {
          ...this.options,
          model: concrete,
          ...(persistThinkingHint && wantThinking ? { thinking: wantThinking } : {}),
        };
      }
      if (!this.client) {
        result = { switched: false, respawned: false, thoughtApplied: false, reason: 'no client' };
        return;
      }

      // Already on the requested model — still try thought_level when requested & advertised.
      let modelOk = !modelChanged;
      if (modelChanged) {
        modelOk = await this.trySetLiveModel(concrete);
      } else {
        modelOk = true;
      }

      let thoughtApplied = false;
      if (thinkingRequested && wantThinking) {
        const targets = resolveConfigTargets(this.configOptions);
        const thoughtValues = flattenSelectValues(targets.thoughtOption);
        const thoughtId = targets.thoughtConfigId || optionId(targets.thoughtOption);
        const mapped = resolveSelectValue(targets.thoughtOption, wantThinking);
        if (!thoughtId || thoughtValues.length === 0 || !mapped) {
          acpLog.info('thought_level unavailable; skipping set_config_option (no respawn)', {
            model: concrete,
            thinking: wantThinking,
            hasThoughtOption: Boolean(targets.thoughtOption),
            thoughtId: thoughtId || null,
            valueCount: thoughtValues.length,
            mapped: mapped || null,
          });
          thoughtApplied = false;
        } else if (!thinkingChanged && selectValueMatches(targets.thoughtOption?.currentValue, mapped)) {
          thoughtApplied = true;
        } else {
          thoughtApplied = await this.trySetLiveThought(wantThinking);
        }
        if (thoughtApplied && this.options) {
          this.options = { ...this.options, thinking: wantThinking };
        }
      }

      // Never respawn solely for effort — model-ok is enough to continue the turn.
      if (modelOk) {
        acpLog.info('set_config_option live switch ok', {
          model: concrete,
          thinking: wantThinking || undefined,
          modelChanged,
          thinkingChanged,
          thoughtApplied,
        });
        result = {
          switched: true,
          respawned: false,
          thoughtApplied,
          reason: thoughtApplied || !thinkingRequested
            ? undefined
            : 'model switched live; thought_level not applied',
        };
        return;
      }

      if (!allowRespawn) {
        acpLog.warn('live model switch failed; respawn disallowed', {
          modelOk,
          thoughtApplied,
          model: concrete,
          thinking: wantThinking || undefined,
        });
        result = {
          switched: false,
          respawned: false,
          thoughtApplied,
          reason: 'live model switch failed (respawn disallowed)',
          error: this.lastConfigError,
        };
        return;
      }

      // Prefer forking the live ACP UUID (has history). Fall back to pinned file.
      // Effort-only gaps never reach here — respawn is model-switch failure only.
      const forkSource =
        this.runtimeAcpSessionId ||
        this.pinnedSessionRef() ||
        nativeSessionRef(this.options?.sessionId);
      acpLog.warn('live model switch failed; forking session into new ACP process', {
        model: concrete,
        thinking: wantThinking || undefined,
        forkSource,
        runtimeAcpSessionId: this.runtimeAcpSessionId,
        pinned: this.pinnedSessionRef(),
        modelOk,
        thoughtApplied,
      });

      if (this.options) {
        const destSession = this.pinnedSessionRef() || this.options.sessionId;
        this.options = {
          ...this.options,
          // Fork preserves history. Keep the durable pin file in options for binding;
          // respawnUnlocked only adds --session when it differs from the fork source.
          forkFrom: forkSource,
          sessionId: destSession,
          model: concrete,
          ...(persistThinkingHint && wantThinking ? { thinking: wantThinking } : {}),
        };
        await this.respawnUnlocked({
          reason: 'model-switch-fork',
          // Soft notice only — fork is expected to keep agent memory.
          contextBreakReason: forkSource
            ? `Switched model via session fork (${forkSource})`
            : 'Switched model via ACP respawn (no session to fork)',
        });
        result = {
          switched: true,
          respawned: true,
          thoughtApplied,
          reason: 'forked after live model switch failure',
        };
      }
    });

    return result;
  }

  private async enqueueLifecycle(task: () => Promise<void>): Promise<void> {
    const run = this.lifecycleQueue.then(task, task);
    this.lifecycleQueue = run.then(
      () => undefined,
      () => undefined,
    );
    await run;
  }

  private pinnedSessionRef(): string | undefined {
    // Resume/fork targets: runtime UUID first, then a non-empty session file / uuid pin.
    if (this.runtimeAcpSessionId) {
      return this.runtimeAcpSessionId;
    }
    const pinned = nativeSessionRef(this.options?.sessionId);
    if (pinned && isSessionUuid(pinned)) {
      return pinned;
    }
    if (pinned && isSessionFilePath(pinned) && sessionFileHasContent(pinned)) {
      return pinned;
    }
    return nativeSessionRef(this.nativeSessionId);
  }

  private async respawnUnlocked(meta: {
    reason: string;
    contextBreakReason?: string;
  }): Promise<void> {
    const options = this.options;
    if (!options?.workspaceRoot) {
      throw new Error('Open a workspace folder before starting Auggie.');
    }
    // closeClient() bumps startGeneration to invalidate watchers of the previous child.
    // Snapshot AFTER that bump so this spawn is not treated as stale and immediately closed.
    await this.closeClient();
    const generation = this.startGeneration;

    // Native Auggie --permission flags only (no prompt-stuffed modes).
    const preset: PermissionPreset =
      options.permissionPreset === 'strict'
        ? 'strict'
        : options.permissionPreset === 'autopilot'
          ? 'autopilot'
          : 'assisted';
    let permissionArgs = permissionCliArgs(preset);
    if (
      options.enforceCliAskPermissions === false &&
      (options.permissionPreset === 'assisted' || options.permissionPreset === 'interactive_plus' || !options.permissionPreset)
    ) {
      permissionArgs = permissionArgs.filter((arg, index, all) => {
        if (arg === 'bash:ask-user') return false;
        if (arg === '--permission' && all[index + 1] === 'bash:ask-user') return false;
        return true;
      });
    }
    acpLog.info('acp --permission flags', {
      preset,
      flags: permissionArgs.filter((_, i, arr) => arr[i - 1] === '--permission' || _ === '--permission'),
      rules: permissionArgs.filter((_, i, arr) => arr[i - 1] === '--permission'),
    });

    const forkFrom = nativeSessionRef(options.forkFrom);
    const sessionId = nativeSessionRef(options.sessionId);
    // --fork copies history from source; optional --session pins where the fork is written.
    // For UUID resumes we prefer ACP session/resume (see bootstrap below) over CLI --session,
    // which paired with session/new was starting blank conversations.
    const resumeUuid = !forkFrom && sessionId && isSessionUuid(sessionId) ? sessionId : undefined;
    const sessionPathForCli =
      forkFrom && sessionId && sessionId !== forkFrom && isSessionFilePath(sessionId)
        ? sessionId
        : !forkFrom && sessionId && isSessionFilePath(sessionId) && sessionFileHasContent(sessionId)
          ? sessionId
          : undefined;

    const cliArgs = buildAuggieAcpArgs({
      acp: false,
      noCloud: true,
      allowIndexing: options.allowIndexing !== false,
      // Default false per v2.6.0 setting; callers pass explicit true when enabled.
      enableToolSearch: options.enableToolSearch === true,
      discoverWorkspaces: options.discoverWorkspaces === 'auto' ? 'auto' : 'off',
      extraRules: options.extraRules,
      planMode: Boolean(options.planMode?.()),
      planRulePath: options.planRulePath,
      extraSkills: options.extraSkills,
      pluginDirs: options.pluginDirs,
      additionalWorkspaces: options.additionalWorkspaces,
      tools: options.tools,
      permissionArgs,
      forkFrom: forkFrom || undefined,
      worktree: options.worktree,
      sessionPath: sessionPathForCli,
      thinking: options.thinking?.trim() || undefined,
    });

    const startupModel = concreteModel(options.model) ?? '';

    acpLog.info('acp respawn', {
      reason: meta.reason,
      cwd: options.workspaceRoot,
      model: startupModel || '(account default)',
      thinking: options.thinking,
      session: sessionId || forkFrom || '(new)',
    });

    const bootstrap: SessionBootstrap = resumeUuid
      ? { mode: 'resume', sessionId: resumeUuid }
      : { mode: 'new' };

    try {
      const client = await this.createClientWithOptionalSessionRetry(
        {
          auggiePath: resolveAuggiePath(options.auggiePath || 'auggie'),
          workspaceRoot: options.workspaceRoot,
          allowIndexing: options.allowIndexing !== false,
          model: startupModel,
          cliArgs,
        },
        Boolean(sessionId || forkFrom),
        bootstrap,
      );

      if (generation !== this.startGeneration) {
        await client.close();
        return;
      }

      client.onSessionUpdate((notification) => {
        this.handleSessionUpdate(notification as { update?: Record<string, unknown> });
      });

      this.client = client;
      this.closed = false;
      this.watchChild(client, generation);
      const runtime = client as unknown as { sessionId?: string | null };
      // If we resumed a UUID, keep that id even if the runtime field is briefly unset.
      this.runtimeAcpSessionId =
        (runtime.sessionId ? String(runtime.sessionId) : undefined) ||
        resumeUuid ||
        undefined;
      // Clear one-shot fork source after successful spawn.
      if (this.options?.forkFrom) {
        this.options = { ...this.options, forkFrom: undefined };
      }
      this.configOptions = getLastSessionConfigOptions();
      const targets = resolveConfigTargets(this.configOptions);
      acpLog.info('config targets', {
        modelConfigId: targets.modelConfigId,
        thoughtConfigId: targets.thoughtConfigId,
        modelValues: targets.modelOption
          ? flattenSelectValuesForLog(targets.modelOption)
          : [],
        thoughtValues: targets.thoughtOption
          ? flattenSelectValuesForLog(targets.thoughtOption)
          : [],
        runtimeAcpSessionId: this.runtimeAcpSessionId,
        bootstrapMode: getLastBootstrapMode(),
      });

      if (this.options && !nativeSessionRef(this.options.sessionId) && this.options.sessionId) {
        this.options = { ...this.options, sessionId: undefined };
      }

      if (meta.contextBreakReason) {
        this.handlers?.onContextBreak?.(meta.contextBreakReason);
      }

      this.handlers?.onReady?.(this.nativeSessionId);
      if (!this.client || !this.isAlive()) {
        throw new Error(formatDisconnectError({ message: 'ACP connection closed', ...this.exitDetails }));
      }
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
    bootstrap: SessionBootstrap = { mode: 'new' },
  ): Promise<Auggie> {
    try {
      this.terminals?.setOwnerTab(this.options?.tabId);
      return await createAuggieWithPermissionHandler(
        createOptions,
        (request) => this.handlePermissionRequest(request),
        this.terminals,
        bootstrap,
        this.reviewFsBridge,
        this.options?.tabId,
      );
    } catch (err) {
      const text = err instanceof Error ? err.message : String(err);
      // Explicit resume/load must never silently fall through to another session.
      if (bootstrap.mode === 'resume' || bootstrap.mode === 'load') {
        acpLog.warn('session/load|resume failed; refusing soft-new fallback', {
          mode: bootstrap.mode,
          sessionId: bootstrap.sessionId,
          error: text,
        });
        throw new Error(
          `Failed to ${bootstrap.mode} ACP session ${bootstrap.sessionId}: ${text}`,
        );
      }
      if (!hadSessionBinding || !/ACP connection closed|connection closed/i.test(text)) {
        throw err;
      }
      acpLog.warn('session resume failed; starting fresh ACP session', { error: text });
      // Do NOT clear options.sessionId UUID here — caller may retry later.
      // Soft-resume only drops CLI --session/--fork for this process spawn.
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
      this.handlers?.onSoftResume?.();
      this.handlers?.onContextBreak?.(
        'Native session resume failed; started a fresh ACP session',
      );
      this.terminals?.setOwnerTab(this.options?.tabId);
      return await createAuggieWithPermissionHandler(
        { ...createOptions, cliArgs },
        (request) => this.handlePermissionRequest(request),
        this.terminals,
        { mode: 'new' },
        this.reviewFsBridge,
        this.options?.tabId,
      );
    }
  }

  async sendTurn(
    turnId: string,
    text: string,
    opts?: { expectedSessionId?: string },
  ): Promise<void> {
    if (this.turning) {
      throw new Error('Turn already in progress.');
    }
    if (!this.isAlive()) {
      if (!this.options) throw new Error('Auggie ACP is not ready.');
      await this.reconnect(opts?.expectedSessionId);
    }

    await this.ensureBoundForPrompt(opts?.expectedSessionId);

    this.cancelRequested = false;
    this.suppressDisconnectNotify = false;
    this.holdDisconnectForRetry = true;
    this.turning = true;
    this.currentTurnId = turnId;
    this.seenToolCalls.clear();
    this.subagents.clear();
    this.turnUpdateKinds.clear();
    this.usageReportedThisTurn = false;
    this.turnSawOutput = false;
    this.lastPromptError = undefined;
    this.lastPromptStopReason = undefined;

    let retries = 0;
    try {
      for (;;) {
        let failure: string | undefined;
        try {
          if (!this.client || !this.isAlive()) {
            throw new Error('ACP connection closed');
          }
          const result = await this.client.prompt(text);
          this.lastPromptStopReason = readPromptStopReason(result);
          this.logUsageProbe(result);
          this.ingestPromptUsage(result);
          if (!this.usageReportedThisTurn) {
            // Auggie 1.2.3 often omits usage over ACP — keep UI at — (no fake estimates).
            acpLog.info('acp.usage_probe.none', {
              note: 'No native context/cost fields mapped this turn',
            });
          }
        } catch (err) {
          failure = err instanceof Error ? err.message : String(err);
        }
        if (!failure) break;
        if (this.cancelRequested || /cancel|abort/i.test(failure)) break;
        // Spurious CLI ghost: auggie still thinks a previous turn is running.
        // Recycle the process once (same 1-retry budget as a dropped connection).
        const turnBusy = isTurnBusyError(failure);
        const mayRetry = turnBusy
          ? retries === 0 && !this.turnSawOutput
          : shouldRetryClosedConnection({
              message: failure,
              attempts: retries,
              assistantOutput: this.turnSawOutput,
              cancelled: this.cancelRequested,
            });
        if (mayRetry) {
          retries += 1;
          acpLog.warn(
            turnBusy
              ? 'CLI reported turn already in progress; respawning once'
              : 'ACP connection closed before output; respawning once',
            { turnId, failure },
          );
          try {
            this.turning = false;
            await this.reconnect(opts?.expectedSessionId);
            await this.ensureBoundForPrompt(opts?.expectedSessionId);
            this.turning = true;
            continue;
          } catch (retryErr) {
            failure = retryErr instanceof Error ? retryErr.message : String(retryErr);
          }
        }
        if (isConnectionFailure(failure)) {
          await this.waitForExitDetails();
        }
        const message = isConnectionFailure(failure)
          ? formatDisconnectError({ message: failure, ...this.exitDetails })
          : failure;
        this.lastPromptError = message;
        this.holdDisconnectForRetry = false;
        this.handlers?.onError(message, true);
        this.handlers?.onDisconnect?.({ message, ...this.exitDetails });
        break;
      }
    } finally {
      this.turning = false;
      this.currentTurnId = null;
      this.cancelRequested = false;
      this.holdDisconnectForRetry = false;
      this.turnUpdateKinds.clear();
      this.clearAttachedReadAllowlist();
    }
  }

  /**
   * Resolve/reject every in-flight requestPermission promise so Stop/Reload/dispose
   * can never leave ACP wedged waiting on a hidden approval card.
   */
  cancelAllPendingPermissions(): void {
    rejectAllPendingPermissionWaiters(this.pendingPermissions, (requestId) => {
      this.handlers?.onPermissionResolved?.(requestId);
    });
    this.handlers?.onPermissionsCleared?.();
  }

  async stop(): Promise<void> {
    this.cancelRequested = true;
    this.suppressDisconnectNotify = true;
    this.cancelAllPendingPermissions();

    const pid = this.readChildPid();
    let cancelDone = false;

    if (!this.isAlive()) {
      if (pid) killProcessTree(pid);
      this.turning = false;
      this.currentTurnId = null;
      this.cancelRequested = false;
      this.suppressDisconnectNotify = false;
      return;
    }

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
      if (this.options) {
        this.options = {
          ...this.options,
          sessionId: this.pinnedSessionRef() ?? this.options.sessionId,
          forkFrom: undefined,
        };
        try {
          await this.respawn('stop-watchdog');
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          this.handlers?.onError(`Stopped; failed to respawn ACP (${message}).`, true);
        }
      }
    }

    this.turning = false;
    this.currentTurnId = null;
    this.cancelRequested = false;
    this.suppressDisconnectNotify = false;
  }

  /**
   * User-interrupt Stop: send session/cancel and wait up to 1500ms for the
   * in-flight session/prompt to settle. If the CLI ignores cancel (or is
   * already dead), SIGTERM → SIGKILL the child and close the client WITHOUT
   * respawning — the host hibernates the tab so the next send starts a clean
   * `auggie --acp` attached to the same sessionId.
   */
  async stopAndRecycle(): Promise<void> {
    this.cancelRequested = true;
    this.suppressDisconnectNotify = true;
    this.cancelAllPendingPermissions();

    const pid = this.readChildPid();
    if (!this.isAlive()) {
      if (pid) killProcessTree(pid);
      this.turning = false;
      this.currentTurnId = null;
      this.cancelRequested = false;
      this.suppressDisconnectNotify = false;
      return;
    }

    let cancelDone = false;
    const cancelPromise = (async () => {
      if (this.client) {
        try {
          await withTimeout(this.client.cancel(), 1500, 'Cancel');
        } catch {
          // settle check below decides whether the CLI is wedged
        }
      }
      cancelDone = true;
    })();

    // Grace window: the in-flight session/prompt should settle after cancel.
    await Promise.race([cancelPromise, sleep(1500)]);

    if (!cancelDone || this.turning || !this.isAlive()) {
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
      this.closed = true;
    }

    this.turning = false;
    this.currentTurnId = null;
    this.cancelRequested = false;
    this.suppressDisconnectNotify = false;
  }

  resolvePermission(callId: string, decision: ToolDecision): void {
    const pending = this.pendingPermissions.get(callId);
    if (!pending) {
      return;
    }
    this.pendingPermissions.delete(callId);
    this.recentResolvedPermissions.push({
      callId,
      command: pending.command,
      path: pending.path,
    });
    while (this.recentResolvedPermissions.length > 8) {
      this.recentResolvedPermissions.shift();
    }
    this.handlers?.onPermissionResolved?.(callId);
    const escalation =
      decision === 'allow_for_session' ||
      decision === 'allow_interactive_plus' ||
      decision === 'allow_autopilot';
    const allow =
      decision === 'allow' ||
      decision === 'allow_session' ||
      decision === 'allow_workspace' ||
      decision === 'allow_always' ||
      escalation;
    // Narrow escalations approve once. They must not wildcard the tool name.
    if (allow && pending.toolName && !escalation) {
      if (
        decision === 'allow_session' ||
        decision === 'allow_workspace' ||
        decision === 'allow_always'
      ) {
        this.sessionAllowedTools.add(pending.toolName);
      }
    }
    // ACP execute-tool only emits allow_once — always respond with allowOnceId for Yes.
    const optionId = allow
      ? pending.allowId ?? pending.allowAlwaysId
      : pending.denyId;
    pending.resolve(optionId ?? null);
    const detail = pending.command || pending.path || pending.label || 'Tool';
    this.handlers?.onStep({
      callId,
      status: allow ? 'running' : 'done',
      // Keep the real command/path visible — "Approved" alone is useless in the step list.
      label: allow ? detail : `Denied · ${detail}`,
      command: pending.command,
      path: pending.path,
      kind: pending.kind ?? 'command',
      toolName: pending.toolName,
    });
  }

  /**
   * If a tool_call update arrives under a new id while a pending approval for the
   * same command/path is waiting, reuse the approval callId so the UI card updates
   * in place instead of leaving a stuck Allow? duplicate.
   */
  private resolveStepCallId(
    callId: string,
    command: string | undefined,
    filePath: string | undefined,
  ): string {
    const alias = this.stepCallIdAliases.get(callId);
    if (alias) {
      return alias;
    }
    if (this.pendingPermissions.has(callId)) {
      return callId;
    }
    for (const [pendingId, pending] of this.pendingPermissions) {
      const sameCommand =
        Boolean(command?.trim()) && pending.command?.trim() === command?.trim();
      const samePath =
        Boolean(filePath) &&
        pending.path?.replace(/\\/g, '/') === filePath?.replace(/\\/g, '/');
      if (sameCommand || samePath) {
        // Remember the mapping — after the approval resolves, later
        // tool_call_update events under `callId` must keep updating the same
        // step row instead of spawning a duplicate "Ran …" entry.
        this.stepCallIdAliases.set(callId, pendingId);
        return pendingId;
      }
    }
    // Approval already resolved — a late tool_call_update under a fresh id can
    // still belong to that invocation; fold it into the same step row.
    for (const resolved of this.recentResolvedPermissions) {
      const sameCommand =
        Boolean(command?.trim()) && resolved.command?.trim() === command?.trim();
      const samePath =
        Boolean(filePath) &&
        resolved.path?.replace(/\\/g, '/') === filePath?.replace(/\\/g, '/');
      if (sameCommand || samePath) {
        this.stepCallIdAliases.set(callId, resolved.callId);
        return resolved.callId;
      }
    }
    return callId;
  }

  /**
   * SIGTERM the auggie child, then SIGKILL after `graceMs` if it is still alive.
   * Does not respawn. Session id stays on the host TabSession, not this process.
   */
  async forceStop(graceMs = 2000): Promise<void> {
    await this.enqueueLifecycle(async () => {
      this.cancelRequested = true;
      this.suppressDisconnectNotify = true;
      this.cancelAllPendingPermissions();
      const pid = this.readChildPid();
      if (pid) {
        await terminateProcessTree(pid, { graceMs });
      }
      await this.closeClient();
      this.turning = false;
      this.currentTurnId = null;
      this.cancelRequested = false;
      this.suppressDisconnectNotify = false;
      this.options = null;
    });
  }

  async dispose(): Promise<void> {
    this.startGeneration += 1;
    this.closed = true;
    this.sessionAllowedTools.clear();
    this.toolCallCache.clear();
    this.subagents.clear();
    this.recentToolCalls.length = 0;
    this.stepCallIdAliases.clear();
    this.recentResolvedPermissions.length = 0;
    try {
      await this.stop();
    } catch {
      // ignore
    }
    await this.closeClient();
    this.handlers = null;
  }

  private async closeClient(): Promise<void> {
    this.startGeneration += 1;
    const client = this.client;
    this.client = null;
    // Keep runtimeAcpSessionId until a successful respawn replaces it — callers may
    // have already copied it into forkFrom before close.
    this.cancelAllPendingPermissions();
    this.toolCallCache.clear();
    this.recentToolCalls.length = 0;
    this.stepCallIdAliases.clear();
    this.recentResolvedPermissions.length = 0;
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

  private async trySetLiveModel(value: string): Promise<boolean> {
    const targets = resolveConfigTargets(this.configOptions);
    const mapped = resolveSelectValue(targets.modelOption, value) ?? value;
    if (selectValueMatches(targets.modelOption?.currentValue, mapped)) {
      acpLog.info('model already active', { value, mapped });
      return true;
    }
    const ids = [
      targets.modelConfigId,
      ...fallbackModelConfigIds(),
    ].filter((v, i, arr): v is string => Boolean(v) && arr.indexOf(v) === i);
    for (const configId of ids) {
      if (await this.trySetLiveSessionConfig(configId, mapped)) {
        return true;
      }
    }
    acpLog.warn('trySetLiveModel exhausted', {
      value,
      mapped,
      available: flattenSelectValuesForLog(targets.modelOption),
    });
    return false;
  }

  private async trySetLiveThought(value: string): Promise<boolean> {
    const targets = resolveConfigTargets(this.configOptions);
    const mapped = resolveSelectValue(targets.thoughtOption, value) ?? value;
    if (selectValueMatches(targets.thoughtOption?.currentValue, mapped)) {
      acpLog.info('thought already active', { value, mapped });
      return true;
    }
    const ids = [
      targets.thoughtConfigId,
      ...fallbackThoughtConfigIds(),
    ].filter((v, i, arr): v is string => Boolean(v) && arr.indexOf(v) === i);
    for (const configId of ids) {
      if (await this.trySetLiveSessionConfig(configId, mapped)) {
        return true;
      }
    }
    acpLog.warn('trySetLiveThought exhausted', {
      value,
      mapped,
      available: flattenSelectValuesForLog(targets.thoughtOption),
    });
    return false;
  }

  private lastConfigError: string | undefined;

  private async trySetLiveSessionConfig(configId: string, value: string): Promise<boolean> {
    const runtime = this.client as unknown as {
      connection?: {
        setSessionConfigOption?: (params: {
          sessionId: string;
          configId: string;
          value: string;
        }) => Promise<{
          configOptions?: SessionConfigOption[];
        }>;
      };
      sessionId?: string | null;
    };
    if (!runtime?.connection?.setSessionConfigOption || !runtime.sessionId) {
      acpLog.warn('set_config_option unavailable', {
        configId,
        hasConnection: Boolean(runtime?.connection),
        hasMethod: Boolean(runtime?.connection?.setSessionConfigOption),
        sessionId: runtime?.sessionId ?? null,
      });
      return false;
    }
    try {
      acpLog.info('set_config_option →', { configId, value, sessionId: runtime.sessionId });
      // ACP select values: { sessionId, configId, value } (type:"id" optional / default).
      const response = await runtime.connection.setSessionConfigOption({
        sessionId: runtime.sessionId,
        configId,
        value,
      });
      if (Array.isArray(response.configOptions) && response.configOptions.length) {
        this.configOptions = response.configOptions;
      }
      const option = (response.configOptions ?? this.configOptions).find(
        (entry) =>
          entry.configId === configId ||
          entry.id === configId ||
          entry.category === configId,
      );
      const applied = option
        ? selectValueMatches(option.currentValue, value)
        : true; // resolved without options payload — treat as applied
      acpLog.info('set_config_option ←', {
        configId,
        value,
        ok: applied,
        currentValue: option?.currentValue,
      });
      return applied;
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err);
      this.lastConfigError = error;
      acpLog.warn('set_config_option failed', {
        configId,
        value,
        error,
      });
      return false;
    }
  }

  private async handlePermissionRequest(
    request: PermissionRequest,
  ): Promise<{ outcome: { outcome: 'selected'; optionId: string } | { outcome: 'cancelled' } }> {
    const options = request.options ?? [];
    const picked = pickPermissionOptionIds(options);
    const allow = picked.allowOnceId || picked.allowAlwaysId
      ? { optionId: picked.allowOnceId ?? picked.allowAlwaysId! }
      : undefined;
    // Auggie 1.2.3: both Yes/No may be allow_once — prefer reject* kind or No/Deny name.
    const denyOptionId = picked.denyId ?? pickDenyOptionId(options);
    const deny = denyOptionId ? { optionId: denyOptionId } : undefined;

    // Sparse ToolCallUpdate — hydrate from earlier session/update tool_call* by id.
    const sparse = (request.toolCall ?? {}) as Record<string, unknown>;
    let merged = this.toolCallCache.mergeForPermission(sparse);
    merged = this.correlateRecentToolCall(merged);
    const built = this.buildApprovalFromMerged(merged, { options });

    this.logPermissionDiagnostic(sparse, merged, request);

    const {
      callId,
      kind,
      title,
      toolName,
      command,
      filePath,
      argsPreview,
      display,
      stepKind,
    } = built;

    if (
      isPlanMutationBlocked({
        planMode: Boolean(this.options?.planMode?.()),
        toolKind: String(kind || toolName || ''),
        command: command || undefined,
      })
    ) {
      if (deny) return { outcome: { outcome: 'selected', optionId: deny.optionId } };
      return { outcome: { outcome: 'cancelled' } };
    }

    // MCP identity is needed by both the bot access gate and preset policy.
    const mcpServers = listHomeMcpServerNames();
    const mcpIdentity = formatMcpToolCall(merged as ToolCallSnapshot, {
      toolName,
      title,
      kind,
      mcpServers,
    });

    // Named-bot access policy: read_only / subpaths fail closed before any
    // preset auto-allow or approval card can approve the mutation.
    const botBlock = botAccessBlockReason({
      policy: this.options?.botAccess,
      kind: String(kind || ''),
      toolName: String(toolName || ''),
      title: String(title || ''),
      filePath: filePath || undefined,
      workspaceRoot: this.options?.workspaceRoot,
      mcpServer: mcpIdentity?.server,
      mcpTool: mcpIdentity?.tool,
      rawInput: merged.rawInput,
    });
    if (botBlock) {
      if (deny) return { outcome: { outcome: 'selected', optionId: deny.optionId } };
      return { outcome: { outcome: 'cancelled' } };
    }

    // Per-transport permission: this tab's preset owns concurrent multi-session
    // policy. Global getter is only a fallback for legacy single-transport use.
    const boundPreset = this.options?.permissionPreset;
    const liveMode =
      this.options?.tabId &&
      (boundPreset === 'strict' ||
        boundPreset === 'autopilot' ||
        boundPreset === 'assisted' ||
        boundPreset === 'interactive_plus')
        ? boundPreset
        : getActivePermissionMode();
    const preset: PermissionPreset =
      liveMode === 'strict' ||
      liveMode === 'autopilot' ||
      liveMode === 'assisted' ||
      liveMode === 'interactive_plus'
        ? liveMode
        : this.options?.permissionPreset === 'strict'
          ? 'strict'
          : this.options?.permissionPreset === 'autopilot'
            ? 'autopilot'
            : this.options?.permissionPreset === 'interactive_plus'
              ? 'interactive_plus'
              : 'assisted';

    const workspaceAllowed = this.options?.workspaceRoot
      ? workspaceAllowedToolSet(listLocalToolPermissions(this.options.workspaceRoot))
      : undefined;
    const homeAllowed = workspaceAllowedToolSet(listHomeToolPermissions());

    // Path-gated Assisted / Interactive+ policy — evaluate AFTER merge.
    const auto = allow
      ? shouldAutoAllowPermission({
          preset,
          kind,
          toolName: mcpIdentity?.ruleName || toolName,
          title,
          filePath,
          workspaceRoot: this.options?.workspaceRoot,
          sessionAllowed: this.sessionAllowedTools,
          workspaceAllowed,
          homeAllowed,
          attachedReadAllowlist: this.attachedReadAllowlist,
          explicitlyAllowedPaths: this.explicitlyAllowedPaths,
          sessionApprovedMcpTools: this.sessionApprovedMcpTools,
          sessionApprovedCommandPrefixes: this.sessionApprovedCommandPrefixes,
          command: command || undefined,
          mcpSessionMatch: mcpIdentity
            ? (set) => matchesMcpSessionAllow(set, mcpIdentity)
            : undefined,
          mcpToolName: mcpIdentity?.tool || toolName,
          mcpServer: mcpIdentity?.server,
          mcpRawInput: merged.rawInput,
        })
      : undefined;

    if (auto && allow) {
      // Still render a live step card (running) — Autopilot/Assisted file ops skip the Allow UI.
      if (command) {
        this.terminals?.announceCommand(callId, command, this.options?.tabTitle, this.options?.tabId);
      }
      this.handlers?.onStep({
        callId,
        status: 'running',
        label: display.headline,
        command: command || undefined,
        path: filePath,
        kind: stepKind,
        toolName: toolName || undefined,
        argsPreview,
        terminalId: command ? callId : undefined,
      });
      return { outcome: { outcome: 'selected', optionId: allow.optionId } };
    }

    if (command) {
      this.terminals?.announceCommand(callId, command, this.options?.tabTitle, this.options?.tabId);
      this.terminals?.ensureTask({
        callId,
        command,
        status: 'pending_approval',
        tabLabel: this.options?.tabTitle,
      });
    }

    const stepLabel = mcpIdentity ? formatMcpStepLabel(mcpIdentity) : display.headline;
    const stepPill = mcpIdentity ? formatMcpStepPill(mcpIdentity) : undefined;
    // Step feed shows the real command as running — approval buttons live in pendingApprovals UI.
    this.handlers?.onStep({
      callId,
      status: 'running',
      label: stepLabel,
      command: command || undefined,
      path: filePath,
      kind: command ? 'command' : stepKind === 'read' ? 'other' : stepKind,
      toolName: mcpIdentity?.ruleName || toolName || undefined,
      argsPreview: stepPill || argsPreview,
      terminalId: command ? callId : undefined,
    });

    const approval = this.toPendingApproval(built);
    this.handlers?.onPermission(approval);

    const selected = await new Promise<string | null>((resolve) => {
      this.pendingPermissions.set(callId, {
        resolve,
        allowId: picked.allowOnceId ?? allow?.optionId,
        allowAlwaysId: picked.allowAlwaysId,
        denyId: picked.denyId,
        label: display.headline,
        command: command || undefined,
        path: filePath,
        kind: command ? 'command' : stepKind,
        toolName,
      });
    });

    if (selected) {
      return { outcome: { outcome: 'selected', optionId: selected } };
    }
    // Prefer an explicit reject optionId; otherwise JSON-RPC cancel (never pick a second allow_once).
    if (deny) {
      return { outcome: { outcome: 'selected', optionId: deny.optionId } };
    }
    return { outcome: { outcome: 'cancelled' } };
  }

  /**
   * Auggie 1.2.x sometimes uses a different toolCallId on request_permission than
   * the preceding tool_call update. Correlate by tool name/kind within ~2s.
   */
  private correlateRecentToolCall(merged: MergedToolCall): MergedToolCall {
    const hasDetails =
      !isEmptyUnknown(merged.rawInput) ||
      !isEmptyUnknown(merged.locations) ||
      !isEmptyUnknown(merged.content);
    if (hasDetails) {
      return merged;
    }
    const titleName = parseToolNameFromApprovalTitle(merged.title);
    const wantName = (merged.name || titleName || merged.kind || '').toLowerCase();
    if (!wantName) {
      return merged;
    }
    const now = Date.now();
    const candidates = this.recentToolCalls.filter((h) => now - h.at <= 2000);
    const match = [...candidates].reverse().find((h) => {
      const hName = (
        h.name ||
        parseToolNameFromApprovalTitle(h.title) ||
        h.kind ||
        ''
      ).toLowerCase();
      return hName === wantName && h.toolCallId !== merged.toolCallId;
    });
    if (!match) {
      return merged;
    }
    if (isEmptyUnknown(match.rawInput) && isEmptyUnknown(match.locations) && isEmptyUnknown(match.content)) {
      return merged;
    }
    acpLog.info('correlated sparse permission with recent tool_call', {
      permissionId: merged.toolCallId,
      recentId: match.toolCallId,
      tool: wantName,
    });
    return {
      ...merged,
      kind: merged.kind || match.kind,
      name: merged.name || match.name,
      title: merged.title || match.title,
      rawInput: isEmptyUnknown(merged.rawInput) ? match.rawInput : merged.rawInput,
      locations: isEmptyUnknown(merged.locations) ? match.locations : merged.locations,
      content: isEmptyUnknown(merged.content) ? match.content : merged.content,
    };
  }

  private rememberRecentToolCall(update: Record<string, unknown>): void {
    const toolCallId = String(update.toolCallId ?? update.toolCallID ?? '').trim();
    if (!toolCallId) {
      return;
    }
    this.recentToolCalls.push({
      at: Date.now(),
      toolCallId,
      kind: typeof update.kind === 'string' ? update.kind : undefined,
      name: typeof update.name === 'string' ? update.name : undefined,
      title: typeof update.title === 'string' ? update.title : undefined,
      rawInput: update.rawInput,
      locations: update.locations,
      content: update.content,
    });
    while (this.recentToolCalls.length > 12) {
      this.recentToolCalls.shift();
    }
  }

  private buildApprovalFromMerged(
    merged: MergedToolCall,
    extras?: { options?: unknown },
  ): {
    callId: string;
    kind: string;
    title: string;
    toolName: string;
    command?: string;
    filePath?: string;
    argsPreview?: string;
    display: ReturnType<typeof formatApprovalDisplay>;
    stepKind: StepKind;
    mcp?: ReturnType<typeof formatMcpToolCall>;
  } {
    const title = String(merged.title ?? merged.name ?? 'Tool request');
    const parsedFromTitle = parseToolNameFromApprovalTitle(title);
    const titleDetail = extractDetailFromApprovalTitle(title);
    const kind = String(merged.kind ?? parsedFromTitle ?? '');
    const rawToolName = String(merged.name ?? parsedFromTitle ?? '');
    let command = extractCommand(merged.rawInput);
    let filePath = extractFilePath(merged.rawInput, merged.locations);
    // Auggie 1.2.x: path/command may only appear between "requires approval:" and "Allow?".
    if (!command && titleDetail && /bash|shell|terminal/i.test(rawToolName || kind || title)) {
      command = titleDetail;
    }
    if (!filePath && titleDetail && !hasShellMetaQuick(titleDetail)) {
      const firstLine = titleDetail.split('\n')[0]?.trim();
      if (firstLine && (/[\\/]/.test(firstLine) || /\.\w{1,8}$/.test(firstLine))) {
        filePath = firstLine;
      }
    }
    const toolName = canonicalToolName({
      kind,
      toolName: rawToolName,
      title,
      command: command || undefined,
    });
    const callId = merged.toolCallId || `perm-${Date.now()}`;
    const mcpServers = listHomeMcpServerNames();
    const mcp = formatMcpToolCall(merged as ToolCallSnapshot, {
      toolName,
      title,
      kind,
      mcpServers,
    });
    const argsPreview = mcp
      ? undefined
      : formatToolArgsPreview(merged.rawInput);
    const display = formatApprovalDisplay({
      kind: kind || toolName,
      toolName,
      title,
      command: command || undefined,
      path: filePath,
      argsPreview,
      detail: titleDetail || title,
      workspaceRoot: this.options?.workspaceRoot,
      locations: merged.locations,
      content: merged.content,
      meta: merged._meta,
      rawInput: merged.rawInput,
      options: extras?.options,
      mcpServers,
    });
    const stepKind = classifyStepKind({
      kind: kind || toolName,
      toolName,
      title,
      command: command || undefined,
      path: filePath,
    });
    return {
      callId,
      kind: kind || toolName,
      title,
      toolName,
      command: command || undefined,
      filePath,
      argsPreview: mcp
        ? [formatMcpStepPrimary(mcp), formatMcpStepPill(mcp)].filter(Boolean).join(' · ')
        : argsPreview,
      display,
      stepKind,
      mcp,
    };
  }

  private toPendingApproval(
    built: ReturnType<AcpTransport['buildApprovalFromMerged']>,
  ): PendingApproval {
    const { callId, kind, title, toolName, command, filePath, argsPreview, display, mcp } =
      built;
    const executeMeta = isExecuteToolMeta(toolName, kind, title);
    return {
      requestId: callId,
      callId,
      // Host stamps the owning UI threadId before posting to the webview.
      threadId: '',
      label: display.headline,
      detail: display.body,
      command,
      path: filePath,
      toolName: mcp?.ruleName || toolName || undefined,
      kind: kind || undefined,
      title,
      argsPreview,
      headline: display.headline,
      body: display.body,
      allowBroad: !executeMeta,
      mcpAllowActions: Boolean(mcp) || executeMeta,
      mcpServer: mcp?.server,
      mcpTool: mcp?.tool,
      mcpRuleName: mcp?.ruleName,
      mcpSessionKey: mcp?.sessionKey,
    };
  }

  private logPermissionDiagnostic(
    sparse: Record<string, unknown>,
    merged: MergedToolCall,
    request: PermissionRequest,
  ): void {
    try {
      const recent = this.recentToolCalls.slice(-2);
      acpLog.info('session/request_permission (redacted)', {
        sparseKeys: Object.keys(sparse),
        sparseToolCallId: sparse.toolCallId ?? sparse.toolCallID,
        options: (request.options ?? []).map((o) => ({
          optionId: o.optionId,
          name: o.name,
          kind: o.kind,
        })),
        recentToolCallIds: recent.map((h) => h.toolCallId),
        parsedToolName: parseToolNameFromApprovalTitle(
          typeof sparse.title === 'string' ? sparse.title : merged.title,
        ),
        merged: {
          toolCallId: merged.toolCallId,
          kind: merged.kind,
          title: merged.title,
          name: merged.name,
          rawInput: redactSecrets(merged.rawInput),
          locations: redactSecrets(merged.locations),
          contentKeys: summarizeContentKeys(merged.content),
          metaKeys:
            merged._meta && typeof merged._meta === 'object'
              ? Object.keys(merged._meta as object)
              : undefined,
        },
      });
    } catch {
      // never block approval on logging
    }
  }

  /** When a late tool_call_update enriches a pending approval, rebuild + re-emit. */
  private refreshPendingApprovalFromCache(toolCallId: string): void {
    if (!this.pendingPermissions.has(toolCallId)) {
      return;
    }
    const merged = this.toolCallCache.get(toolCallId);
    if (!merged) {
      return;
    }
    const built = this.buildApprovalFromMerged(merged);
    const pending = this.pendingPermissions.get(toolCallId);
    if (pending) {
      pending.label = built.display.headline;
      pending.command = built.command;
      pending.path = built.filePath;
      pending.toolName = built.toolName;
      pending.kind = built.command ? 'command' : built.stepKind;
    }
    this.handlers?.onPermission(this.toPendingApproval(built));
  }

  private handleSessionUpdate(notification: { update?: Record<string, unknown> }): void {
    const update = notification.update;
    if (!update || typeof update !== 'object') {
      return;
    }
    const turnId = this.currentTurnId ?? 'unknown';
    const kind = String(update.sessionUpdate ?? '');
    if (this.turning && kind && !/^(agent_message|agent_message_chunk)$/.test(kind)) {
      this.turnUpdateKinds.add(kind);
    }

    switch (kind) {
      case 'agent_message_chunk':
      case 'agent_message': {
        const text = extractTextContent(update.content ?? update);
        if (text) {
          if (text) this.turnSawOutput = true;
          this.handlers?.onChunk(turnId, text);
        }
        break;
      }
      case 'tool_call':
      case 'tool_call_update': {
        const rawCallId = String(update.toolCallId ?? update.toolCallID ?? '');
        if (!rawCallId) {
          break;
        }
        // Always merge into the per-session cache (even synthetic approval echoes),
        // so a later sparse request_permission can still hydrate details.
        this.toolCallCache.upsert(update as Record<string, unknown>);
        this.rememberRecentToolCall(update as Record<string, unknown>);
        this.refreshPendingApprovalFromCache(rawCallId);

        const cached = this.toolCallCache.get(rawCallId);
        const title = String(cached?.title ?? update.title ?? update.name ?? 'Tool call');
        const toolName = String(cached?.name ?? update.name ?? '');
        const toolKind = String(cached?.kind ?? update.kind ?? '');
        // Suppress synthetic "Tool … requires approval" echoes — they are not Read steps.
        if (isSyntheticApprovalEcho(title) || isSyntheticApprovalEcho(toolName)) {
          break;
        }
        const statusRaw = String(update.status ?? cached?.status ?? '');
        const command = extractCommand(cached?.rawInput ?? update.rawInput);
        const contentBlocks = cached?.content ?? update.content;
        const filePaths = collectToolFilePaths(
          cached?.rawInput ?? update.rawInput,
          cached?.locations ?? update.locations,
          contentBlocks,
        );
        const filePath = filePaths[0];
        const callId = this.resolveStepCallId(rawCallId, command, filePath);
        const label = command || filePath || title;
        const output = extractToolOutput(update);
        const stepKind = classifyStepKind({
          kind: toolKind,
          toolName,
          title,
          command: command || undefined,
          path: filePath,
        });

        const terminal =
          statusRaw === 'completed' ||
          statusRaw === 'failed' ||
          statusRaw === 'cancelled' ||
          statusRaw === 'error';
        const pendingLike =
          !terminal &&
          (/pending|in_progress|running/i.test(statusRaw) || !statusRaw);
        const mutating = isMutatingFileTool(toolKind, toolName, title, stepKind);

        if (mutating && pendingLike) {
          for (const p of filePaths) {
            this.handlers?.onFileMutationHint?.({
              path: p,
              phase: 'start',
              kind: toolKind || toolName,
            });
          }
        }
        const diffBlocks = collectDiffBlocks(contentBlocks);
        const diffPreview =
          terminal && diffBlocks[0]
            ? buildInlineDiff(diffBlocks[0].path, diffBlocks[0].oldText, diffBlocks[0].newText)
            : undefined;
        const images = terminal ? findToolImages(contentBlocks ?? update.rawOutput, output) : [];
        for (const diff of diffBlocks) {
          this.handlers?.onFileMutationHint?.({
            path: diff.path,
            phase: 'diff',
            kind: toolKind || toolName,
            oldText: diff.oldText,
            newText: diff.newText,
          });
        }

        let status: StepStatus = 'running';
        if (terminal) {
          status =
            statusRaw === 'failed' || statusRaw === 'error' || statusRaw === 'cancelled'
              ? 'error'
              : 'done';
        }

        if (command || output) {
          if (command) {
            this.terminals?.announceCommand(callId, command, this.options?.tabTitle, this.options?.tabId);
          }
          this.terminals?.ensureTask({
            callId,
            command: command || undefined,
            status,
            tabId: this.options?.tabId,
          });
        }
        if (output) {
          this.terminals?.appendOutput(callId, output, { echoLive: false });
        }
        if (terminal) {
          this.terminals?.markStatus(callId, status, status === 'error' ? 1 : 0);
          if (mutating) {
            for (const p of filePaths) {
              this.handlers?.onFileMutationHint?.({
                path: p,
                phase: 'done',
                kind: toolKind || toolName,
              });
            }
          }
          if (command) {
            const shellPaths = [
              ...filePaths,
              ...shellTouchedPaths(command),
            ];
            const seen = new Set<string>();
            for (const p of shellPaths) {
              if (!p || seen.has(p)) continue;
              seen.add(p);
              this.handlers?.onFileMutationHint?.({
                path: p,
                phase: 'done',
                kind: 'shell',
              });
            }
          }
        }

        this.seenToolCalls.add(callId);

        const rawInput = cached?.rawInput ?? update.rawInput;
        if (terminal) {
          const result = parseSubagentResultCall({
            name: toolName,
            title,
            rawInput,
            rawOutput: update.rawOutput ?? output,
            status: statusRaw,
          });
          if (result) {
            const sealed = this.subagents.completeByBackgroundAgentId(result.agentId, result.status);
            if (sealed) this.handlers?.onSubagent?.(sealed);
          }
        }
        const subagentRun = this.subagents.upsertFromToolCall({
          toolCallId: callId,
          name: toolName,
          title,
          rawInput,
          status: statusRaw,
          content: contentBlocks,
          rawOutput: update.rawOutput,
        });
        if (subagentRun) {
          const outline = formatSubagentOutlineLabel(subagentRun);
          this.handlers?.onSubagent?.(subagentRun);
          this.handlers?.onStep({
            callId,
            status:
              subagentRun.status === 'failed'
                ? 'error'
                : subagentRun.status === 'completed'
                  ? 'done'
                  : 'running',
            label: outline.text,
            command: command || undefined,
            path: filePath,
            kind: 'agent',
            toolName: toolName || 'agent',
            subagent: {
              agentType: subagentRun.agentType,
              runStatus: subagentRun.status,
              latestLine: subagentRun.background?.description || subagentRun.latestLine,
              description: subagentRun.background?.description,
              stepCount: outline.stepCount,
              elapsedMs: outline.elapsedMs,
              durationMs:
                subagentRun.completedAt != null
                  ? Math.max(0, subagentRun.completedAt - subagentRun.startedAt)
                  : undefined,
              startedAt: subagentRun.startedAt,
              backgroundAgentId: subagentRun.background?.agentId,
              outputFile: subagentRun.background?.outputFile,
            },
          });
          break;
        }

        const mcpIdentity = formatMcpToolCall(
          {
            toolCallId: rawCallId,
            title,
            name: toolName,
            kind: toolKind,
            rawInput,
            content: contentBlocks,
            _meta: cached?._meta ?? update._meta,
          },
          {
            toolName,
            title,
            kind: toolKind,
            mcpServers: listHomeMcpServerNames(),
          },
        );
        // Prefer human MCP labels over generic "Run MCP tool: execute-tool" titles.
        const stepLabel = mcpIdentity ? formatMcpStepLabel(mcpIdentity) : label;
        const stepPill = mcpIdentity ? formatMcpStepPill(mcpIdentity) : undefined;

        if (mcpIdentity) {
          if (status === 'running') {
            this.terminals?.beginMcpActivity({
              toolCallId: callId,
              server: mcpIdentity.server || 'mcp',
              toolName: mcpIdentity.tool,
              rawInput: rawInput,
              tabLabel: this.options?.tabTitle,
            });
          } else {
            this.terminals?.completeMcpActivity({
              toolCallId: callId,
              ok: status !== 'error',
              server: mcpIdentity.server || 'mcp',
              toolName: mcpIdentity.tool,
              rawInput,
              rawOutput: update.rawOutput ?? extractToolOutput(update),
            });
          }
        }

        if (!/pending_approval/i.test(statusRaw)) {
          const activityKind: 'shell' | 'mcp' | 'tool' = command
            ? 'shell'
            : mcpIdentity
              ? 'mcp'
              : 'tool';
          const fullCommand =
            command ||
            (mcpIdentity ? formatMcpStepPrimary(mcpIdentity) : '') ||
            label;
          this.handlers?.onToolActivity?.({
            callId,
            kind: activityKind,
            fullCommand,
            output: output || undefined,
            outputMode: 'snapshot',
            ended: terminal,
            needsInteractiveTerminal: Boolean(
              this.terminals?.getRecord(callId)?.needsInteractiveTerminal,
            ),
          });
        }

        this.handlers?.onStep({
          callId,
          status,
          label: stepLabel,
          command: command || undefined,
          path: filePath,
          kind: stepKind,
          toolName: mcpIdentity?.ruleName || toolName || undefined,
          argsPreview: stepPill,
          terminalId:
            extractLinkedTerminalId(update) ||
            extractLinkedTerminalId(cached) ||
            (command ? callId : undefined),
          output: output || undefined,
          ...(diffPreview?.lines.length && stepKind === 'edit' ? { diffPreview } : {}),
          ...(images.length ? { images } : {}),
        });
        break;
      }
      case 'plan':
      case 'plan_update':
      case 'todo_update': {
        const entries = parsePlanUpdate(update);
        if (entries) this.handlers?.onPlan?.(entries);
        break;
      }
      case 'usage_update':
      case 'context_usage':
      case 'context_usage_updated': {
        this.ingestUsageUpdate(update);
        break;
      }
      case 'available_commands_update': {
        const raw =
          (update as { availableCommands?: unknown }).availableCommands ??
          (update as { commands?: unknown }).commands ??
          (update as { available_commands?: unknown }).available_commands;
        if (Array.isArray(raw)) {
          this.handlers?.onAvailableCommands?.(
            raw as Array<{ name?: string; description?: string; input?: { hint?: string } | null }>,
          );
        }
        break;
      }
      default: {
        // Log unknown usage-shaped payloads once for verification.
        if (
          update.used != null ||
          update.size != null ||
          update.cost != null ||
          update._meta != null ||
          (update as { usage?: unknown }).usage != null
        ) {
          this.ingestUsageUpdate(update);
        }
        break;
      }
    }
  }

  private logUsageProbe(result: unknown): void {
    const root =
      result && typeof result === 'object' ? (result as Record<string, unknown>) : undefined;
    const nestedResult =
      root?.result && typeof root.result === 'object'
        ? (root.result as Record<string, unknown>)
        : undefined;
    const pickKeys = (obj: Record<string, unknown> | undefined): string[] =>
      obj ? Object.keys(obj).sort() : [];
    acpLog.info('acp.usage_probe', {
      resultKeys: pickKeys(root),
      nestedResultKeys: pickKeys(nestedResult),
      hasMeta: Boolean(root?._meta || nestedResult?._meta),
      hasUsage: Boolean(root?.usage || nestedResult?.usage || root?.tokenUsage),
      hasCost: root?.cost != null || nestedResult?.cost != null,
      updateKinds: [...this.turnUpdateKinds].sort(),
    });
  }

  private ingestPromptUsage(result: unknown): void {
    if (!result || typeof result !== 'object') {
      return;
    }
    const root = result as Record<string, unknown>;
    this.ingestUsageUpdate(root);
    if (root.result && typeof root.result === 'object') {
      this.ingestUsageUpdate(root.result as Record<string, unknown>);
    }
  }

  private ingestUsageUpdate(update: Record<string, unknown>): void {
    // Standard ACP: sessionUpdate === "usage_update" with { used, size, cost }.
    const info = parseAcpUsageFields(update);
    if (info.contextPct != null || info.cost) {
      this.usageReportedThisTurn = true;
      this.handlers?.onUsage?.({
        contextPct: info.contextPct,
        cost: info.cost,
        contextUsed: info.used,
        contextSize: info.size,
      });
    }
  }
}

function readPromptStopReason(result: unknown): string | undefined {
  if (!result || typeof result !== 'object') {
    return undefined;
  }
  const root = result as Record<string, unknown>;
  const nested =
    root.result && typeof root.result === 'object'
      ? (root.result as Record<string, unknown>)
      : undefined;
  const value =
    root.stopReason ?? nested?.stopReason ?? root.stop_reason ?? nested?.stop_reason;
  return typeof value === 'string' ? value : undefined;
}

function flattenSelectValuesForLog(option: SessionConfigOption | undefined): string[] {
  return flattenSelectValues(option)
    .map((v) => v.value)
    .slice(0, 40);
}

function concreteModel(model: string | undefined): string | undefined {
  const trimmed = model?.trim();
  if (!trimmed || isVirtualAutoModel(trimmed)) {
    return undefined;
  }
  return trimmed;
}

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

function extractToolOutput(update: Record<string, unknown>): string {
  const chunks: string[] = [];
  if (update.content !== undefined) {
    chunks.push(extractTextContent(update.content));
  }
  if (typeof update.rawOutput === 'string') {
    chunks.push(update.rawOutput);
  } else if (update.rawOutput) {
    chunks.push(extractTextContent(update.rawOutput));
  }
  if (typeof update.output === 'string') {
    chunks.push(update.output);
  }
  return chunks.filter(Boolean).join('');
}

interface RecentToolCallHint {
  at: number;
  toolCallId: string;
  kind?: string;
  name?: string;
  title?: string;
  rawInput?: unknown;
  locations?: unknown;
  content?: unknown;
}

function isEmptyUnknown(value: unknown): boolean {
  if (value == null) {
    return true;
  }
  if (typeof value === 'string') {
    return !value.trim();
  }
  if (Array.isArray(value)) {
    return value.length === 0;
  }
  if (typeof value === 'object') {
    return Object.keys(value as object).length === 0;
  }
  return false;
}

function hasShellMetaQuick(text: string): boolean {
  return /[|;<>`]|\$\(/.test(text);
}

function summarizeContentKeys(content: unknown): string[] | undefined {
  if (content == null) {
    return undefined;
  }
  if (typeof content === 'string') {
    return ['string'];
  }
  if (Array.isArray(content)) {
    return content.slice(0, 8).map((item, i) => {
      if (item && typeof item === 'object' && typeof (item as { type?: unknown }).type === 'string') {
        return String((item as { type: string }).type);
      }
      return `item${i}`;
    });
  }
  if (typeof content === 'object') {
    return Object.keys(content as object).slice(0, 12);
  }
  return [typeof content];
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
  return collectToolFilePaths(rawInput, locations, undefined)[0];
}

function collectToolFilePaths(
  rawInput: unknown,
  locations: unknown,
  content: unknown,
): string[] {
  const out: string[] = [];
  const push = (p: unknown) => {
    if (typeof p === 'string' && p.trim()) {
      const t = p.trim();
      if (!out.includes(t)) out.push(t);
    }
  };
  if (Array.isArray(locations)) {
    for (const loc of locations) {
      if (loc && typeof loc === 'object') {
        push((loc as { path?: string }).path);
      }
    }
  }
  if (rawInput && typeof rawInput === 'object') {
    const obj = rawInput as Record<string, unknown>;
    for (const key of [
      'path',
      'filePath',
      'file_path',
      'file',
      'filename',
      'target',
      'target_path',
      'destination',
    ]) {
      push(obj[key]);
    }
    if (Array.isArray(obj.files)) {
      for (const f of obj.files) {
        if (typeof f === 'string') push(f);
        else if (f && typeof f === 'object') {
          push((f as { path?: string }).path);
        }
      }
    }
  }
  for (const diff of collectDiffBlocks(content)) {
    push(diff.path);
  }
  return out;
}

function collectDiffBlocks(
  content: unknown,
): Array<{ path: string; oldText: string | null; newText: string | null }> {
  const out: Array<{ path: string; oldText: string | null; newText: string | null }> = [];
  if (!Array.isArray(content)) return out;
  for (const block of content) {
    if (!block || typeof block !== 'object') continue;
    const b = block as Record<string, unknown>;
    if (String(b.type ?? '') !== 'diff') continue;
    const p = typeof b.path === 'string' ? b.path.trim() : '';
    if (!p) continue;
    out.push({
      path: p,
      oldText: b.oldText == null ? null : String(b.oldText),
      newText: b.newText == null ? null : String(b.newText),
    });
  }
  return out;
}

function isMutatingFileTool(
  kind: string,
  toolName: string,
  title: string,
  stepKind?: string,
): boolean {
  const blob = `${kind} ${toolName} ${title} ${stepKind || ''}`.toLowerCase();
  if (/\b(edit|write|delete|remove|move|rename|str-replace|str_replace|save-file|save_file)\b/.test(blob)) {
    return true;
  }
  return kind.trim().toLowerCase() === 'edit' || stepKind === 'edit';
}
