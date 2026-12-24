/**
 * Shared Host ↔ Webview message contract for Auggie Local Chat V2.
 * All postMessage traffic must use these discriminated unions — no ad-hoc shapes.
 */

import type { ThinkingEffort } from './defaults';
import type { PermissionPreset, ToolDecision } from './permissions';
import type { StepKind, StepSummary } from './stepSummary';

export type { ThinkingEffort, StepKind, StepSummary, PermissionPreset, ToolDecision };

// ─── Shared primitives ───────────────────────────────────────────────────────

export type TurnStatus = 'idle' | 'running';

/** Serializable live-task row for the expandable running-task bar. */
export interface LiveTaskView {
  id: string;
  tabId: string;
  toolCallId?: string;
  terminalId?: string;
  command: string;
  status: 'running' | 'exited';
  output: string;
  startedAt: number;
  needsInteractiveTerminal?: boolean;
}

export interface LiveTaskStateView {
  tabId: string;
  tasks: LiveTaskView[];
  backgroundAgents: Array<{
    id: string;
    tabId: string;
    label: string;
    startedAt: number;
  }>;
  visible: boolean;
  keepExpanded: boolean;
}

export type StepStatus = 'running' | 'done' | 'error' | 'pending_approval';

/** Serializable subagent inspect-drawer payload (host → webview). */
export interface SubagentRunView {
  subagentId: string;
  agentType: string;
  delegatedPrompt: string;
  status: 'running' | 'completed' | 'failed';
  startedAt: number;
  completedAt?: number;
  streamLines: string[];
  subSteps: Array<{
    id: string;
    kind: string;
    label: string;
    status: StepStatus;
    at?: string;
  }>;
  outputMarkdown: string;
  latestLine?: string;
  childJsonlPath?: string;
  /** Assisted ask-user blocked write/shell inside a non-interactive subagent. */
  permissionHint?: string;
  /** Set when the spawn returned immediately and the agent is still running. */
  background?: {
    agentId: string;
    description: string;
    outputFile?: string;
  };
}

export type ReviewFileStatus = 'added' | 'modified' | 'deleted';

export type SessionOp = 'list' | 'new' | 'resume' | 'fork' | 'compact' | 'clear' | 'export';

/** Serializable slash menu row for the webview popover. */
export interface SlashCommandView {
  id: string;
  name: string;
  description: string;
  group: 'actions' | 'commands';
  action?: LocalSlashAction;
  takesArgs?: boolean;
  argumentHint?: string;
  /** `local` = 0 credits (GUI-only); `llm` = may use credits via ACP. */
  creditTag: 'local' | 'llm';
}

export type ThreadOp = 'rename' | 'delete' | 'open' | 'closeTab';

export type ReviewOp = 'keep' | 'undo' | 'diff';

/** Built-in slash actions. `restart-mcp` and `mcp` never reach session/prompt. */
export type LocalSlashAction =
  | 'new'
  | 'clear'
  | 'compact'
  | 'fork'
  | 'terminal'
  | 'export'
  | 'restart-mcp'
  | 'mcp'
  | 'models'
  | 'stats'
  | 'diagnostics'
  | 'open-config'
  | 'refresh-models'
  | 'worktree'
  | 'ro'
  | 'bot';

export type McpOp = 'refresh' | 'openConfig' | 'reloadSession';

/** `@` mention / Attach file hit (workspace-relative or absolute). */
export interface FileMentionHit {
  path: string;
  label: string;
  detail?: string;
  badge?: string;
  external?: boolean;
  open?: boolean;
  active?: boolean;
}

export type SettingsOp =
  | 'get'
  | 'setDefaultModel'
  | 'setDefaultEffort'
  | 'setPermissionPreset'
  | 'setCompaction'
  | 'deleteLocalPermission'
  | 'openHomeSettings'
  | 'openLocalSettings'
  | 'setRouterExcludedModels'
  | 'setRouterExcludedVendors'
  | 'toggleRouterExcludedVendor'
  | 'toggleRouterExcludedModel'
  | 'resetRouterExclusions'
  | 'setRouterInclude500k'
  | 'setRouterStickyFollowUps'
  | 'setRouterIncludeLongContext'
  | 'setRouterStickiness'
  | 'checkCliUpdate'
  | 'updateCli'
  | 'dismissCliUpdate'
  | 'setChatFontSize'
  | 'resetSpend';

export interface ReviewFile {
  path: string;
  status: ReviewFileStatus;
  additions?: number;
  deletions?: number;
  /** True when the file lives outside the workspace root. */
  external?: boolean;
  /** Canonical absolute path (set for external rows; optional for workspace). */
  absPath?: string;
  /** Short display path (`~/…/file` for external). */
  displayPath?: string;
}

export interface SessionSummary {
  id: string;
  title: string;
  updatedAt: string;
}

export type McpOrigin = 'User' | 'Local' | 'Project';

export interface McpServerStatus {
  name: string;
  status: string;
  /** Where the server name was defined (never includes secrets). */
  origin?: McpOrigin;
  /** stdio (command) or http (url). Never includes the command or URL itself. */
  transport?: 'stdio' | 'http';
  /** Active `--config` TOML source labels, e.g. `postgres (local)`. */
  sources?: string[];
}

export interface CatalogModelInfo {
  id: string;
  label: string;
  provider?: string;
  effortLevels?: string[];
  is500k?: boolean;
}

/** Path/metadata-only attachment chip (never base64). */
export interface MessageAttachmentView {
  id: string;
  path: string;
  name: string;
  kind: 'image' | 'file';
  mimeType?: string;
}

export interface ThreadMessageView {
  role: 'user' | 'assistant';
  text: string;
  turnId?: string;
  at: string;
  /** Assistant-turn model id (persisted for badges). */
  model?: string;
  /** Assistant-turn effort (persisted for badges). */
  effort?: string;
  routeReason?: string;
  /** Auto profile label when routed via Auto (e.g. "Auto Regular"). */
  routeProfile?: string;
  /** Display-only tool/command steps for this assistant turn (never sent to Auggie). */
  steps?: StepSummary[];
  /** Intermediate narration shown inside the collapsed turn-activity block. */
  activityNotes?: import('./turnActivity').ActivityNoteEntry[];
  /** Estimated per-turn cost label (e.g. `~$0.012`) for the response footer. */
  costLabel?: string;
  /** User-message attachment chips (disk paths + metadata only). */
  attachments?: MessageAttachmentView[];
}

export interface ThreadSummary {
  id: string;
  title: string;
  updatedAt: string;
  nativeSessionId?: string;
  messages: ThreadMessageView[];
  /** In-memory blank tab — omitted from History until the first prompt. */
  isDraft?: boolean;
  /** Optional workspace root for History filter matching. */
  workspacePath?: string;
  /** Last known context % for History metadata (`52 messages · 6.6% ctx`). */
  lastContextPct?: number;
  /** Read-only task tab (auggie --tools read,grep,find,ls). */
  isReadOnly?: boolean;
  worktreeSlug?: string;
  planMode?: boolean;
  /** Bot backing this thread (bot DM tabs only; in-memory binding). */
  botId?: string;
  botName?: string;
}

/** Per-tab attention flags for inactive tab pills. */
export interface TabAttentionFlags {
  streaming: boolean;
  approval: boolean;
  readOnly: boolean;
  /** Running background sub-agents in this tab (0 when none). */
  backgroundAgents?: number;
}

export interface ToolPermissionView {
  toolName: string;
  permissionType: string;
  source: 'home' | 'workspace' | 'local';
  removable: boolean;
}

export interface SettingsView {
  defaultModel?: string;
  defaultEffort?: string;
  permissionPreset: PermissionPreset;
  compactionEnabled: boolean;
  toolPermissions: ToolPermissionView[];
  indexingAllowDirs: string[];
  homeSettingsPath: string;
  localSettingsPath?: string;
  /** Muted warning when committed project settings define mcpServers / shellCommandPrefix. */
  projectConfigWarning?: string;
  /** Extension-only Auto default (`auto:efficient` / `auto:regular` / `auto:max`). */
  autoRouterDefault?: string;
  routerExcludedModels?: string[];
  routerExcludedVendors?: string[];
  routerInclude500k?: boolean;
  routerStickyFollowUps?: boolean;
  /** @deprecated alias of routerInclude500k */
  routerIncludeLongContext?: boolean;
  /** @deprecated alias of routerStickyFollowUps */
  routerStickiness?: boolean;
  /** Live Auto-eligible count after exclusions (Prism / -500k rules applied). */
  allowedAutoCandidateCount?: number;
  /** Set when allowedAutoCandidateCount === 0 with a non-empty catalog. */
  routerBlockedReason?: string;
  /** New / unreviewed catalog ids kept out of Auto (`newModelsMode: "off"`). */
  unreviewedModels?: string[];
  /** Installed Auggie CLI semver (ACP agentInfo or `auggie --version`). */
  cliInstalledVersion?: string;
  /** Latest eligible npm version (stable or matching prerelease channel). */
  cliLatestVersion?: string;
  /** True when latest > installed (never set for downgrades). */
  cliUpdateAvailable?: boolean;
  /** True when the npm registry lookup failed (offline / timeout). */
  cliCheckFailed?: boolean;
  /** Latest-column label: `vX.Y.Z` | `Up to date` | `Offline — check failed`. */
  cliLatestLabel?: string;
  /** True while a forced/manual check is in flight. */
  cliChecking?: boolean;
  /** Subtle gear badge — false when dismissed for this latest version. */
  cliShowUpdateBadge?: boolean;
  /** Sidebar chat font size in px (clamped 10–18). */
  chatFontSize?: number;
  /** Estimated-spend card payload (this month / workspace / last month). */
  spend?: import('./spendLedger').SpendView;
}

/** Interactive approval prompt — independent of step-card classification. */
export interface PendingApproval {
  requestId: string;
  callId: string;
  /** UI thread that owned the turn when the prompt was raised. */
  threadId: string;
  label: string;
  detail: string;
  command?: string;
  path?: string;
  toolName?: string;
  /** ACP tool kind when known (read/edit/bash/…). */
  kind?: string;
  /** Raw tool title (may include synthetic approval echo — display helper strips it). */
  title?: string;
  argsPreview?: string;
  /**
   * True for bash/file tools with native broad allows.
   * False for generic execute-tool unless `mcpAllowActions` is set.
   */
  allowBroad: boolean;
  /**
   * MCP / execute-tool: show Allow similar (session) + Always allow even when
   * ACP only emitted allow_once Yes/No options.
   */
  mcpAllowActions?: boolean;
  /** Resolved MCP server id when known. */
  mcpServer?: string;
  /** Resolved MCP tool name (e.g. browser_navigate). */
  mcpTool?: string;
  /** Canonical toolPermissions rule name for Always allow. */
  mcpRuleName?: string;
  /** Session allowlist pattern (`playwright:*` / `execute-tool:…`). */
  mcpSessionKey?: string;
  /** Host-computed plain-English headline (display-only). */
  headline?: string;
  /** Host-computed monospace body: raw command or JSON args (display-only). */
  body?: string;
}

// ─── Webview → Host ──────────────────────────────────────────────────────────

export type WebviewToHostMessage =
  | {
      type: 'turn:send';
      text: string;
      attachedFiles: string[];
      manualModel?: string;
      thinkingEffort?: ThinkingEffort;
      /** Client submit id for host-side dedupe of rapid Enter races. */
      submitId?: string;
      retryStronger?: boolean;
      continuation?: boolean;
      /** Tab that owns this prompt. Queued prompts name their tab explicitly. */
      tabId?: string;
    }
  | {
      type: 'turn:stop';
      tabId?: string;
    }
  | {
      type: 'queue:action';
      tabId: string;
      action:
        | { op: 'enqueue'; item: import('./tabQueue').TabQueueEntry }
        | { op: 'editQueued'; id: string; text?: string }
        | { op: 'moveQueued'; id: string; direction: 'up' | 'down' }
        | { op: 'removeQueued'; id: string }
        | { op: 'clear' }
        | { op: 'pause' }
        | { op: 'resume' }
        | { op: 'sendNow'; id: string };
    }
  | {
      type: 'draft:update';
      tabId: string;
      text: string;
      selectionStart?: number;
      selectionEnd?: number;
      source?: string;
    }
  | {
      type: 'draft:request';
    }
  | {
      type: 'turn:retryStronger';
      tabId?: string;
    }
  | {
      type: 'session:stats';
    }
  | {
      type: 'clipboard:write';
      text: string;
    }
  | {
      type: 'mcp:restartDismiss';
      tabId?: string;
    }
  | {
      type: 'mcp:restartContinue';
      tabId?: string;
      external?: boolean;
    }
  | {
      /** Restart the active tab's auggie --acp process + MCP servers (session retained). */
      type: 'agent:restart';
    }
  | {
      /** Restart every tab's auggie --acp process so MCP config reloads. */
      type: 'agent:restartAll';
    }
  | {
      /** Open a new read-only task tab. */
      type: 'thread:newReadOnly';
    }
  | {
      type: 'tool:approve';
      callId: string;
      decision: ToolDecision;
      toolName?: string;
      mcpSessionKey?: string;
      mcpRuleName?: string;
    }
  | {
      type: 'session:action';
      op: SessionOp;
      sessionId?: string;
    }
  | {
      type: 'thread:action';
      op: ThreadOp;
      threadId: string;
      title?: string;
    }
  | {
      type: 'review:action';
      op: ReviewOp;
      paths?: string[];
    }
  | {
      /** Persist the active tab's files-changed drawer expanded flag. */
      type: 'review:expanded';
      expanded: boolean;
    }
  | {
      type: 'mcp:action';
      op: McpOp;
    }
  | {
      type: 'settings:action';
      op: SettingsOp;
      value?: string | boolean | string[] | number;
      toolName?: string;
      /** toggleRouterExcludedVendor */
      vendorId?: string;
      /** toggleRouterExcludedModel */
      modelId?: string;
      /** true = exclude / add to list; false = enable / remove from list */
      excluded?: boolean;
    }
  | {
      type: 'files:search';
      query: string;
      /** Monotonic id so stale webview responses can be ignored. */
      requestId?: number;
    }
  | {
      type: 'files:pick';
    }
  | {
      type: 'terminal:focus';
      callId?: string;
    }
  | {
      /** Open a dedicated replay Pseudoterminal for an ACP/tool command. */
      type: 'openCommandTerminal';
      terminalId: string;
    }
  | {
      /** Kill stalled child and open interactive VS Code terminal. */
      type: 'openStallTerminal';
      terminalId: string;
    }
  | {
      /** Open a dedicated MCP replay Pseudoterminal. */
      type: 'openMcpLog';
      toolCallId: string;
    }
  | {
      /** Focus (or recreate) the shared Auggie: Log terminal. */
      type: 'terminal:showLog';
    }
  | {
      /** Open an attachment in a VS Code preview tab. */
      type: 'openAttachment';
      filePath: string;
    }
  | {
      /** Request Current File / Selection / workspace search for +/@ attach. */
      type: 'attach:quick';
      op: 'menu' | 'currentFile' | 'currentSelection' | 'search';
      query?: string;
      tabId?: string;
    }
  | {
      /** Open native vscode.diff for a pending review file. */
      type: 'review:openDiff';
      path: string;
    }
  | {
      /** Clipboard image paste → host stages under os.tmpdir()/auggie-attachments. */
      type: 'stagePastedImage';
      mimeType: string;
      base64: string;
      filename?: string;
      tabId?: string;
    }
  | {
      /** Drag/drop file paths (Explorer uri-list or Finder). */
      type: 'stageDroppedFiles';
      files: Array<{
        filePath?: string;
        name?: string;
        mimeType?: string;
        base64?: string;
      }>;
      tabId?: string;
    }
  | {
      /** Unlink an ephemeral staged attachment (queue Remove / chip dismiss). */
      type: 'attachment:remove';
      id: string;
      filePath?: string;
      ephemeral?: boolean;
    }
  | {
      /** Open active session in integrated terminal (TUI handoff). */
      type: 'terminal:handoff';
      /** Currently visible webview tab — never trust a stale host global. */
      activeTabId?: string;
    }
  | {
      /** Immediate tab-focus sync (before resume finishes). */
      type: 'tab:focus';
      threadId: string;
    }
  | {
      /** Reload session transcript after Terminal handoff. */
      type: 'terminal:refresh';
    }
  | {
      /** Request merged slash command catalog. */
      type: 'slash:list';
    }
  | {
      /** Execute a built-in GUI slash action. */
      type: 'slash:action';
      action: LocalSlashAction;
    }
  | {
      type: 'config:set';
      permissionPreset?: PermissionPreset;
      manualModel?: string;
      thinkingEffort?: ThinkingEffort;
    }
  | {
      /** Live task drawer open/closed for the active tab. */
      type: 'liveTask:expanded';
      tabId?: string;
      expanded: boolean;
    }
  | {
      type: 'subscribeSubagentOutput';
      tabId: string;
      agentId: string;
    }
  | {
      type: 'unsubscribeSubagentOutput';
      tabId: string;
      agentId?: string;
    }
  | {
      /** Open the raw background-agent .output file in an editor tab. */
      type: 'subagent:openFile';
      filePath: string;
    }
  | { type: 'worktree:new' }
  | { type: 'history:browse' }
  | { type: 'bubble:editFork'; text: string; threadId?: string; userIndex?: number }
  | {
      /** User clicked Edit & Rewind on a message — host replies with rewind:state. */
      type: 'rewind:request';
      threadId?: string;
      turnId: string;
      userIndex?: number;
      text: string;
    }
  | {
      /** Confirmed inline edit card — restore files (optional) + resend edited prompt. */
      type: 'rewind:confirm';
      threadId?: string;
      turnId: string;
      userIndex?: number;
      text: string;
      restoreFiles: boolean;
      attachedFiles?: string[];
    }
  | { type: 'rewind:cancel'; threadId?: string }
  | { type: 'plan:toggle'; enabled: boolean; tabId?: string }
  | { type: 'plan:approve'; tabId?: string }
  | { type: 'view:ready' }
  | { type: 'agentsPanel:open' }
  | { type: 'agents:new'; kind: 'agent' | 'worktree' | 'readonly' }
  | { type: 'agents:quickSwitch' }
  | { type: 'agents:openSubagent'; tabId: string; agentId: string }
  | {
      type: 'agents:action';
      tabId: string;
      action: 'pin' | 'unpin' | 'rename' | 'fork' | 'export' | 'close' | 'closeConfirm';
    }
  | { type: 'agents:recent' }
  | { type: 'agents:resume'; sessionId: string; title: string }
  | { type: 'bot:open'; botId: string }
  | { type: 'bot:new' }
  | {
      type: 'bot:action';
      botId: string;
      action: 'newThread' | 'edit' | 'editRules' | 'delete';
    }
  | { type: 'bot:handoff'; threadId?: string }
  | {
      /** Dispatch a confirmed handoff message to a bot's DM-like tab. */
      type: 'bot:handoffSend';
      botId: string;
      text: string;
      sourceThreadId?: string;
    }
  | {
      type: 'worktree:action';
      tabId: string;
      action: 'copyBranch' | 'openFolder' | 'merge' | 'remove';
    }
  | { type: 'preview:openDiff'; path: string; tabId?: string; beside?: boolean }
  | { type: 'preview:openImage'; filePath: string }
  | { type: 'review:openDiffBeside'; path: string }
  | { type: 'context:insert'; provider: 'problems' | 'git' | 'git:log' | 'terminal' | 'url' }
  | {
      type: 'elicitation:respond';
      requestId: string;
      action: 'accept' | 'decline' | 'cancel';
      content?: Record<string, unknown>;
    };

// ─── Host → Webview ──────────────────────────────────────────────────────────

export type HostToWebviewMessage =
  | {
      type: 'stream:chunk';
      turnId: string;
      delta: string;
      /** Owning UI thread (live chunks are only posted for the visible tab). */
      threadId?: string;
    }
  | {
      type: 'step:update';
      turnId?: string;
      /** Owning UI thread (live updates are only posted for the visible tab). */
      threadId?: string;
      callId: string;
      status: StepStatus;
      label: string;
      command?: string;
      path?: string;
      kind?: StepKind;
      diffCounts?: { additions?: number; deletions?: number };
      toolName?: string;
      /** Live approval UI only — redacted JSON args; never persisted to threadStore. */
      argsPreview?: string;
      /** ACP/tool terminal id for click-to-inspect replay (same as callId when local). */
      terminalId?: string;
      /** True when the shell appears stalled waiting for interactive stdin. */
      stalledOnInput?: boolean;
      /** Persist Open in Terminal after TTY/auth fast-fail (survives process exit). */
      needsInteractiveTerminal?: boolean;
      subagent?: StepSummary['subagent'];
    }
  | {
      type: 'attachment:staged';
      tabId?: string;
      attachment: {
        id: string;
        name: string;
        filePath: string;
        kind: 'image' | 'file';
        ephemeral: boolean;
      };
    }
  | {
      type: 'attachments:staged';
      tabId?: string;
      attachments: Array<{
        id: string;
        name: string;
        filePath: string;
        kind: 'image' | 'file';
        ephemeral: boolean;
      }>;
    }
  | {
      /** Full subagent run for the click-to-inspect drawer (live + historical). */
      type: 'subagent:update';
      turnId?: string;
      threadId?: string;
      run: SubagentRunView;
    }
  | {
      /** Replace historical subagent runs for the active tab (jsonl rehydrate). */
      type: 'subagent:sync';
      runs: SubagentRunView[];
    }
  | {
      type: 'mcp:warning';
      message: string;
    }
  | {
      type: 'approval:request';
      approval: PendingApproval;
    }
  | {
      type: 'approval:resolved';
      requestId: string;
    }
  | {
      type: 'approval:clear';
    }
  | {
      /** Sync one tab's composer permission mode (escalation or dropdown). */
      type: 'permission:mode';
      tabId: string;
      permissionPreset: PermissionPreset;
    }
  | {
      type: 'liveTask:state';
      tabId: string;
      expanded?: boolean;
      /** Ring-buffer snapshot. Omitted on incremental updates. */
      output?: string;
      task?: {
        id: string;
        kind: 'shell' | 'mcp' | 'tool';
        fullCommand: string;
        displayLabel: string;
        startedAt: number;
        extraCount: number;
        needsInteractiveTerminal?: boolean;
        sticky?: boolean;
      } | null;
      tasks?: LiveTaskView[];
      backgroundAgents?: LiveTaskStateView['backgroundAgents'];
      visible?: boolean;
      keepExpanded?: boolean;
    }
  | {
      type: 'liveTask:chunk';
      tabId: string;
      taskId: string;
      text: string;
    }
  | {
      type: 'subagent:tail';
      tabId: string;
      agentId: string;
      text: string;
      mode: 'replace' | 'append';
      status?: 'running' | 'completed' | 'failed';
      finishedAt?: number;
    }
  | {
      /** Streaming / approval / read-only flags per tab (inactive-tab pills). */
      type: 'tabs:attention';
      attention: Record<string, TabAttentionFlags>;
    }
  | {
      /** Full replace of the active thread's pending approval cards. */
      type: 'approvals:sync';
      threadId: string;
      approvals: PendingApproval[];
      /** Every open/known thread that still has unanswered approvals (amber tab dots). */
      pendingApprovalThreadIds: string[];
    }
  | {
      type: 'turn:state';
      status: TurnStatus;
      activeModel: string;
      activeEffort?: string;
      routeReason?: string;
      /** Concrete model answering this turn when activeModel is an Auto profile. */
      resolvedModel?: string;
      routeProfile?: string;
      /** Effort for the turn badge only when ACP thought_level was applied. */
      badgeEffort?: string;
      contextPct?: number;
      contextUsed?: number;
      contextSize?: number;
      /** e.g. `17.6k / 1.0M (1.8%)` */
      contextLabel?: string;
      /** Formatted credits/cost when reported; omit when N/A. */
      cost?: string;
      /** Native `detailedContextUsage` breakdown from the latest assistant turn. */
      contextBreakdown?: {
        systemPromptTokens?: number;
        toolDefinitionsTokens?: number;
        chatHistoryTokens?: number;
        toolResultTokens?: number;
        assistantResponseTokens?: number;
        currentMessageTokens?: number;
      };
      /** Summed assistant usage across the `.jsonl` (TUI session totals). */
      sessionTotals?: {
        input: number;
        output: number;
        cacheRead: number;
        cacheWrite: number;
      };
      /** Preformatted `↑5.8k (R 83k · W 86k) ↓3.0k` */
      sessionTotalsLabel?: string;
      cliVersion?: string;
      freshContext?: boolean;
      activeThreadId?: string;
      /** Thread that owns the in-flight ACP turn (may differ from activeThreadId). */
      runningThreadId?: string;
    }
  | {
      type: 'review:files';
      files: ReviewFile[];
      /** Owning tab. Webview ignores the payload when this is not the visible tab. */
      tabId?: string;
      /** Mirrors TabSession.filesChangedExpanded (default collapsed). */
      expanded?: boolean;
    }
  | {
      type: 'sessions:list';
      activeSessionId?: string;
      sessions: SessionSummary[];
    }
  | {
      type: 'mcp:status';
      servers: McpServerStatus[];
      /** Compact bottom-bar label, e.g. `MCP: postgres(local), playwright`. */
      label?: string;
    }
  | {
      /** Local system card (restart notice or /mcp status). Not an LLM turn. */
      type: 'feed:system';
      tabId?: string;
      kind: 'notice' | 'mcp';
      text: string;
      servers?: Array<{
        name: string;
        transport: 'stdio' | 'http';
        sources: string[];
      }>;
    }
  | {
      type: 'files:results';
      files: FileMentionHit[];
      /** Echo of files:search.requestId when provided. */
      requestId?: number;
    }
  | {
      type: 'files:picked';
      files: string[];
      tabId?: string;
    }
  | {
      type: 'error:banner';
      message: string;
      recoverable: boolean;
      /** Owning tab. Omitted banners apply to the active tab only. */
      tabId?: string;
      /** Restore composer draft after an aborted send (optimistic clear). */
      restoreComposerText?: string;
      /** Show an "Open Settings" action on the banner. */
      openSettings?: boolean;
      /** Show a "Reset Exclusions" action on the banner. */
      resetExclusions?: boolean;
    }
  | {
      /** Clear the sticky error banner (e.g. after exclusions unblock Auto). */
      type: 'error:clear';
      tabId?: string;
    }
  | {
      /** Subtle non-blocking hint above the composer (e.g. unsaved editor). */
      type: 'composer:hint';
      message?: string;
    }
  | {
      type: 'composer:prefill';
      text: string;
      append?: boolean;
    }
  | {
      type: 'session:statsCard';
      tabId: string;
      text: string;
      rows?: Array<{ label: string; value: string }>;
    }
  | {
      type: 'plan:state';
      tabId: string;
      enabled: boolean;
      showApprove: boolean;
    }
  | {
      type: 'elicitation:request';
      requestId: string;
      tabId?: string;
      message: string;
      fields: Array<{
        key: string;
        type: 'enum' | 'boolean' | 'number' | 'string';
        title: string;
        description?: string;
        options?: string[];
        required: boolean;
        default?: unknown;
      }>;
    }
  | { type: 'elicitation:clear'; requestId: string }
  | {
      type: 'mcp:restartBanner';
      tabId: string;
      message: string;
      canRestart: boolean;
      /** External edit: manual restart only, without sending Continue. */
      external?: boolean;
    }
  | {
      type: 'queue:drain';
      tabId: string;
    }
  | {
      type: 'queueUpdated';
      tabId: string;
      items: import('./tabQueue').TabQueueEntry[];
      paused: boolean;
    }
  | {
      type: 'queue:dispatched';
      tabId: string;
      item: import('./tabQueue').TabQueueEntry;
    }
  | {
      type: 'draft:state';
      tabId: string;
      text: string;
      selectionStart?: number;
      selectionEnd?: number;
      source?: string;
      closed?: boolean;
    }
  | {
      type: 'streamEnded';
      tabId: string;
    }
  | {
      /** Cmd/Ctrl+L selection attachment: chip + selected line slice only. */
      type: 'composer:attachSelection';
      chip: string;
      selectedText: string;
      lineCount: number;
      tabId?: string;
    }
  | {
      type: 'models:catalog';
      models: CatalogModelInfo[];
      defaultModelId?: string;
      thinkingEffort?: ThinkingEffort;
      permissionPreset?: PermissionPreset;
      /** When true, webview model/effort picks reset to these defaults (new tab / settings). */
      applyDefaults?: boolean;
    }
  | {
      type: 'threads:list';
      activeThreadId?: string;
      openThreadIds: string[];
      threads: ThreadSummary[];
    }
  | {
      type: 'thread:show';
      thread: ThreadSummary;
      freshContext?: boolean;
    }
  | {
      type: 'settings:state';
      settings: SettingsView;
    }
  | {
      type: 'feed:divider';
      tabId?: string;
      text: string;
      reason?: string;
    }
  | {
      type: 'slash:commands';
      commands: SlashCommandView[];
    }
  | {
      /** Subtle Terminal handoff banner — scoped to one tab only. */
      type: 'terminal:banner';
      tabId?: string;
      message?: string;
      showRefresh?: boolean;
      /** Full per-tab handoff map so the webview never leaks banners across tabs. */
      handedOffTabIds?: string[];
    }
  | {
      type: 'plan:entries';
      tabId: string;
      entries: import('./planEntries').PlanEntry[];
    }
  | {
      type: 'agents:state';
      activeTabId?: string;
      agents: AgentRailItem[];
      /** Named Specialist Bots (merged global + workspace registry). */
      bots?: BotRailItem[];
    }
  | {
      type: 'view:layout';
      mode: 'sidebar' | 'panel';
    }
  | {
      type: 'agents:recent';
      sessions: Array<{ id: string; title: string; updatedAt: string }>;
      error?: string;
    }
  | {
      /** Open a specific sub-agent's output view on its parent tab. */
      type: 'subagent:open';
      tabId: string;
      agentId: string;
      title: string;
      outputFile?: string;
      startedAt?: number;
      status: 'running' | 'completed' | 'failed';
    }
  | {
      /** Webview URI for a local image shown inside a tool row. */
      type: 'preview:image';
      tabId: string;
      callId: string;
      images: Array<{ filePath: string; uri: string }>;
    }
  | {
      /** Monthly/session spend rollup for the Settings Estimated Spend card. */
      type: 'spend:state';
      spend: import('./spendLedger').SpendView;
    }
  | {
      /** Response to rewind:request — drives the inline edit card on the user bubble. */
      type: 'rewind:state';
      threadId?: string;
      turnId: string;
      userIndex?: number;
      /** Files modified in turns >= target (restore candidates). */
      files: ReviewFile[];
      /** Other open tabs that also touched these paths (cross-tab warning). */
      overlappingTabs: Array<{ tabId: string; title: string; paths: string[] }>;
      /** True when the target is the first user turn (fresh session, no fork needed). */
      isFirstTurn: boolean;
      /** True when a session jsonl fork-point could keep earlier turns in context. */
      canForkSession: boolean;
    }
  | { type: 'rewind:clear'; threadId?: string };

/** Named Specialist Bot row in the Agents Panel rail. */
export interface BotRailItem {
  id: string;
  name: string;
  role?: string;
  description?: string;
  avatarGlyph?: string;
  /** Short scope pill, e.g. `Global`, `Workspace`, `RO`, `WT`, `docs/**`. */
  scopeLabel: string;
  accessLabel: string;
  /** 'Working' | 'Needs Approval' | 'Unread' | 'Idle' */
  status: string;
  unread?: boolean;
  /** Open tab backing this bot's DM thread, when one exists. */
  tabId?: string;
  allowDelegation?: boolean;
}

export interface AgentRailItem {
  id: string;
  title: string;
  status: 'Streaming' | 'Needs Approval' | 'Sub-Agent Running' | 'Hibernated' | 'Idle';
  badge: string;
  worktree?: string;
  active: boolean;
  pinned?: boolean;
  elicitation?: boolean;
  model?: string;
  cost?: string;
  changedFiles?: number;
  additions?: number;
  deletions?: number;
  lastActivityAt?: number;
  startedAt?: number;
  snippet?: string;
  sessionId?: string;
  worktreeVerified?: boolean;
  subagents: Array<{ id: string; title: string; status: string }>;
}

export type ExtensionMessage = WebviewToHostMessage | HostToWebviewMessage;
