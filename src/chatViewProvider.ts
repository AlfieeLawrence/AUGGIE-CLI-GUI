import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import { acpLog } from './acpLog';
import { absFromReviewKey, toReviewKey } from './pathCanonical';
import { AcpTransport, isVirtualAutoModel, type AcpTransportHandlers } from './acpTransport';
import { readOnlyToolsArg } from './auggieArgs';
import { TabSessionManager } from './tabSessionManager';
import { ComposerDraftStore } from './composerDrafts';
import { applyTabQueueAction, drainTabQueue, queueSnapshotFor, type TabQueueAction, type TabQueueEntry } from './tabQueue';
import { formatDisconnectError, isClosedConnectionError } from './acpRecovery';
import { guardTransportHandlers } from './tabHandlers';
import { resolvePostedTurnStatus } from './turnStatePost';
import { killProcessTree } from './cli';
import {
  allowToolInHomeSettings,
  augmentSettingsPaths,
  allowToolInWorkspaceLocal,
  listLocalToolPermissions,
  loadAugmentSettings,
  parseJsonc,
  normalizeToolPermissions,
  readJsoncFile,
  removeLocalToolPermission,
  resolveNativeDefaults,
  setHomeCompactionEnabled,
  setHomeDefaultThinkingLevel,
  updateHomeAugmentSettings,
} from './augmentSettings';
import {
  isExecuteToolMeta,
  localSettingsRelPath,
  projectAugmentConfigRisk,
  resolveMcpServerOrigins,
  shouldWarnLocalSettingsNotGitignored,
} from './mcpGuardrails';
import {
  resolveDefaultEffort,
  resolveDefaultModel,
  shouldSeedComposerFromSettingsDefaults,
  type ThinkingEffort,
} from './defaults';
import { ModelCatalog } from './modelCatalog';
import {
  applyComposerModelEffortTransition,
  normalizeStoredEffort,
  shouldAcceptComposerEffortUpdate,
} from './composerEffort';
import { updateExtConfigIfChanged } from './extensionConfig';
import {
  buildSelectionAttachment,
  failedVendorForModel,
  formatSelectionPromptBlock,
  mergeFailoverTelemetry,
  shouldAttemptAutoFailover,
  type SelectionAttachment,
} from './autoTurnHelpers';
import { clampChatFontSize, CHAT_FONT_SIZE_DEFAULT } from './chatFontSize';
import {
  CrossVendorModelRouter,
  detectHasImages,
  evaluateSendRouteDecision,
  filterCatalogForAuto,
  normalizeAutoProfile,
  normalizeModelId,
  classifyModelCatalog,
  classifyOneModel,
  recordModelLatency,
  type ModelRouter,
  type ModelTier,
  type RouterExclusions,
  type RouterRuntimeConfig,
  type RouterTelemetrySnapshot,
  type TurnRouteDecision,
} from './modelRouter';
import {
  countAllowedAutoCandidates,
  normalizeExcludedModels,
  normalizeExcludedVendors,
  normalizeExclusions,
  toggleModelExclusion,
  toggleVendorExclusion,
} from './routerExclusions';
import { formatApprovalDisplay } from './approvalDisplay';
import {
  isAssistedFileOp,
  isBashOrShellTool,
  isMcpTool,
  type PermissionPreset,
  type ToolDecision,
} from './permissions';
import { mcpSessionToolId, recordSessionAllow } from './sessionEscalation';
import {
  collapsedTaskLabel,
  finishActiveTask,
  liveFlushEnabled,
  mergeTaskOutput,
  noteActiveTask,
  selectLiveTask,
  LiveOutputGate,
} from './activeTasks';
import { clearTabSessionScopedAllows } from './tabSession';
import { isAllowedOutputPath, startSubagentOutputTail } from './subagentOutputTail';
import { ThreadApprovalsRegistry } from './pendingApprovals';
import {
  OpenTabPrefsStore,
  hasPermissionPresetWorkspaceShadow,
  normalizePermissionPreset,
  resolvePermissionModeForThread,
  shouldApplyDefaultPermissionToTab,
  type OpenTabComposerPrefs,
} from './openTabPrefs';
import { parseCliJson, runAuggie } from './cli';
import {
  AUTO_TIERS_VIEW_PATH,
  STARTUP_DIAGNOSTICS_VIEW_PATH,
  getAuggieViewDocumentProvider,
} from './auggieViewDocuments';
import { EMPTY_SESSION_STATS_MESSAGE, formatSessionStatsRows } from './sessionStatsCard';
import { resumeTargetForThread } from './sessionFiles';
import {
  appendTaskOutput,
  completeActiveTask,
  isBackgroundAgentLaunch,
  linkTerminalId,
  markTaskInteractive,
  noteBackgroundAgent,
  noteShellToolCall,
  noteTerminalCreate,
  snapshotLiveTasks,
  sweepDeadTasks,
} from './liveTasks';
import { isChildProcessLive } from './processLifecycle';
import { hostAttachMenuShouldAutoAttach } from './attachMenu';
import { SessionService } from './sessionService';
import {
  buildModelRegistry,
  formatEstimatedCost,
  estimateCostUsd,
  expandModelsGuidePrompt,
  guideStaleness,
  guideMatchStats,
  isModelUnauthorizedError,
  loadModelsGuide,
  MODELS_GUIDE_UPDATE_PROMPT,
  isRegistryAutoEligible,
  isUnreviewedModel,
  nextFallbackAfterDisabled,
  pruneOrgDisabled,
  renderRegistryMarkdown,
  type AutoRoutingSettings,
  type OrgDisabledRecord,
  type PreferredFamily,
  type RegistryTier,
} from './modelRegistry';
import {
  clampEffortToSelectable,
  explainRoute,
  oneTierHigher,
  pickRegistryModel,
  shouldHoldWarmModel,
  stripRoutingNudge,
  tierForProfile,
  classifyPromptComplexity,
  type EffortIntent,
} from './autoRouter';
import {
  computeMcpConfigHash,
  decideMcpRestart,
  mcpHashChanged,
  type McpHashSource,
  isMcpCliMutation,
  isMcpConfigPath,
  noteAutoRestart,
  noteManualUserPrompt,
  validateJsonConfig,
} from './mcpRestart';
import { ensureTabLogDir, tabScopedLogPaths } from './tabSession';
import { flattenSelectValues, resolveConfigTargets } from './configOptions';
import { getLastSessionConfigOptions, setElicitationHandler } from './sdkPermissionBridge';
import {
  commandWatchDirectories,
  discoverCommandsFromDisk,
  expandDiscoveredInvocation,
  oneTurnModelOverride,
  type DiscoveredCommand,
} from './commandDiscovery';
import {
  formatGitContext,
  formatProblemsContext,
  formatTerminalContext,
  formatUrlContext,
  extractContextTokens,
  type DiagnosticInput,
} from './contextProviders';
import { approvePlan, enterPlanMode, isPlanMutationBlocked } from './planBuild';
import { truncateSessionBeforeUserMessage } from './sessionForkPoint';
import {
  matchWorktree,
  mergeHasConflicts,
  mergeWorktreeGuard,
  parseWorktreeList,
  realPathOrResolved,
  removeWorktreeAndRecover,
  removeWorktreeGuard,
  sameFilesystemPath,
  type GitResult,
} from './worktreeIsolation';
import { selectRecentSessions, snippetPreview } from './agentsRail';
import { readSessionUsageFromDisk } from './sessionUsageFile';
import { planRestartSessionId, requestPlanRestart, shouldRunPendingPlanRestart } from './planRestart';
import { ViewBridge } from './viewBridge';
import { PlanEntryStore } from './planEntries';
import { imageExtension } from './inlinePreview';
import {
  agentStatus,
  backgroundNotificationText,
  modeBadge,
  normalizeBackgroundNotifyMode,
  shouldNotifyBackgroundEvent,
} from './backgroundNotifications';
import {
  elicitationFields,
  serializeElicitationResponse,
  validateElicitationContent,
  type ElicitationRequest,
} from './elicitation';
import {
  checkAuggieCliUpdate,
  statusFromCache,
  upgradeAuggieCli,
  type CliVersionStatus,
} from './cliUpdater';
import {
  buildFileMentionHits,
  collectOpenTextTabFiles,
  resolveAttachmentPath,
} from './fileMentions';
import {
  clearLastAgentVersion,
  getLastAgentVersion,
  setActivePermissionModeGetter,
} from './sdkPermissionBridge';
import {
  jsonlStatDrifted,
  loadSessionTranscript,
  readJsonlStat,
  readJsonlStatAsync,
} from './sessionHistory';
import { reconstructSubagentRunsFromJsonl, type SubagentRun } from './subagentTracker';
import {
  findSessionJsonlPath,
  formatContextLabel,
  formatSessionTotalsLabel,
  getLearnedMaxContextByModel,
  rememberLearnedMaxContext,
  resolveSessionTelemetry,
  type ContextBreakdown,
  type SessionTokenTotals,
} from './sessionTelemetry';
import {
  discoverSlashCommands,
  isLocalSlashAction,
  parseLeadingSlashCommand,
  routeLocalSlash,
  setAcpAvailableCommands,
  type SlashCommand,
} from './slashCommands';
import {
  changedFilesToSnapshots,
  overlappingChangedPaths,
  refreshTrackedLineStats,
  snapshotsToChangedFiles,
  type CliRestartTab,
  planRestartAllAuggie,
} from './changeMonitor';
import {
  buildMcpInventory,
  collectConfigTomlRefs,
  formatMcpRestartNotice,
  formatMcpServerLine,
  type McpServerCard,
} from './mcpInventory';
import { extractActiveTomlSourceIds, formatMcpStatusLabel } from './tomlSources';
import {
  cleanupAllAttachmentTemp,
  cleanupTabAttachments,
  stageDroppedPath,
  stagePastedImage,
  unlinkEphemeralAttachment,
  type StagedAttachment,
} from './attachmentStaging';
import { sanitizeStepSummary, upsertStep, type StepSummary } from './stepSummary';
import { TaskTerminalService } from './taskTerminal';
import {
  FORK_BUSY_MESSAGE,
  TERMINAL_BUSY_MESSAGE,
  buildTerminalHandoffCommand,
  clearHandedOffTab,
  resolveTabSessionForHandoff,
  setHandedOffTab,
  type HandedOffTabState,
} from './terminalHandoff';
import {
  createDraftThread,
  focusOrCreateDraft,
  type DraftThreadRecord,
} from './threadDrafts';
import { ThreadStore, type SyncedJsonlStat, type ThreadMessageAttachment, type ThreadRecord } from './threadStore';
import type {
  HostToWebviewMessage,
  PendingApproval,
  ReviewFile,
  SettingsView,
  SlashCommandView,
  ThreadSummary,
  ToolPermissionView,
  WebviewToHostMessage,
} from './types';
import { setBaselineAuthority } from './beforeBaseline';
import {
  StaleHunkError,
  applyKeepChangeAtLine,
  applyKeepSelectedLinesToBefore,
  applyUndoChangeAtLine,
  applyUndoSelectedLinesToAfter,
} from './diffHunks';
import { bindReviewDiagLogger, logReviewBaselineEvent } from './reviewDiag';
import { lineDiffStats, normalizeRel, toWorkspaceRel, type TrackedChange } from './reviewTracker';
import { WorkspaceReview } from './workspaceReview';
import {
  SpendLedgerStore,
  sessionSpendUsd,
  workspaceKeyFor,
} from './spendLedger';
import {
  restoreCheckpointedFiles,
  rewindRestorePlan,
  turnKeysFromMessages,
  type RewindFs,
} from './turnRewind';
import {
  BotRegistry,
  loadBotTemplates,
  type BotConfig,
  type BotTemplate,
  type LoadedBot,
} from './botRegistry';
import {
  BOT_DELEGATION_MAX_HOPS,
  BOT_DELEGATION_RETURN_MAX,
  buildHandoffMessage,
  canDelegate,
  clipHandoffSummary,
  eligibleDelegationTargets,
  findBotByNameOrId,
  parseBotMention,
  parseDelegationDirective,
  stripDelegationDirectives,
} from './botDelegation';

function normalizeReviewRel(uriPath: string): string {
  return normalizeRel(uriPath.replace(/^\//, ''));
}

const OPEN_TABS_KEY = 'auggieChat.openTabs.v1';
const LOCAL_GITIGNORE_WARN_KEY = 'auggieChat.warnLocalSettingsGitignore.v1';
const READ_ONLY_TABS_KEY = 'auggieChat.readOnlyTabs.v1';

/** Per-tab in-flight turn bookkeeping — concurrent tabs never share these. */
interface TabTurnCtx {
  turnId: string;
  assistant: string;
  /** Text streamed since the last tool invocation — the final answer segment. */
  narration: string;
  /** Intermediate narration sealed before each new tool call (activity block). */
  activityNotes: import('./turnActivity').ActivityNoteEntry[];
  steps: Map<string, StepSummary>;
  editPaths: Set<string>;
  hasAssistantText: boolean;
  hasMutatingTool: boolean;
  startedAtMs: number;
  /** Route/badge snapshot taken at send time (finalize must not read mutable globals). */
  model?: string;
  effort?: string;
  routeReason?: string;
  routeProfile?: string;
  /** Estimated per-turn cost label — filled in after usage totals refresh. */
  costLabel?: string;
}

function newTabTurnCtx(turnId = ''): TabTurnCtx {
  return {
    turnId,
    assistant: '',
    narration: '',
    activityNotes: [],
    steps: new Map(),
    editPaths: new Set(),
    hasAssistantText: false,
    hasMutatingTool: false,
    startedAtMs: Date.now(),
  };
}

function csvCell(value: string): string {
  if (/[",\n]/.test(value)) return `"${value.replace(/"/g, '""')}"`;
  return value;
}

export class ChatViewProvider implements vscode.WebviewViewProvider {
  public static readonly viewType = 'auggieChat.sidebarView';

  private view?: vscode.WebviewView;
  private viewVisible = false;
  private agentsPanel?: vscode.WebviewPanel;
  private agentsPanelVisible = false;
  private readonly viewBridge = new ViewBridge<vscode.Webview>();
  private readonly planEntries = new PlanEntryStore();
  private readonly notifiedApprovals = new Set<string>();
  private imagePreviewCounter = 0;
  /** Per-tab ACP transports + lifecycle state (multi-session isolation). */
  private readonly tabSessions = new TabSessionManager();
  private readonly composerDrafts = new ComposerDraftStore();
  private readonly sendNowByTab = new Map<string, TabQueueEntry>();
  private readonly queueDraining = new Map<string, symbol>();
  private readonly backgroundSendTabs = new Map<
    string,
    { model: string; effort: ThinkingEffort }
  >();
  private readonly disconnectErrors = new Map<string, string>();
  private readonly tabErrorBanners = new Map<string, Extract<HostToWebviewMessage, { type: 'error:banner' }>>();
  private readonly pendingUserRecord = new Set<string>();
  /** Inert fallback transport — never started; used when the active tab has no transport yet. */
  private readonly legacyTransport = new AcpTransport();
  /** In-flight per-tab ACP start (dedupes concurrent ensureTabTransport calls). */
  private readonly tabStartPromises = new Map<string, Promise<AcpTransport>>();
  /** In-flight Stop recycle per tab — the next send waits so it never hits a zombie CLI turn. */
  private readonly pendingStops = new Map<string, Promise<void>>();
  /** Per-tab in-flight turn bookkeeping (assistant text, steps, edit paths). */
  private readonly tabTurns = new Map<string, TabTurnCtx>();
  /** Tabs opened as read-only tasks (auggie --tools read,grep,find,ls). */
  private readOnlyTabIds = new Set<string>();
  private attentionSig = '';

  /**
   * Active tab's transport (or the inert legacy shell). Tab-specific paths should use
   * tabSessions.getTransport(threadId) / ensureTabTransport(threadId) instead.
   */
  private get transport(): AcpTransport {
    const id = this.activeThreadId;
    return (id ? this.tabSessions.getTransport(id) : undefined) ?? this.legacyTransport;
  }

  /** Thread that owns an in-flight turn: the active tab when turning, else any turning tab. */
  private get runningThreadId(): string | undefined {
    const active = this.activeThreadId;
    if (active && this.tabSessions.getState(active)?.isTurning) return active;
    return this.tabSessions.listStates().find((s) => s.isTurning)?.tabId;
  }
  private readonly terminals = new TaskTerminalService();
  private readonly liveGate = new LiveOutputGate();
  private readonly subagentTails = new Map<string, { dispose: () => void }>();
  /** Ephemeral pasted/dropped attachments staged under os.tmpdir() (never base64 in session files). */
  private readonly stagedAttachments = new Map<string, StagedAttachment>();
  /** Interactive+ explicit attachment paths per tab. */
  private readonly explicitlyAllowedByTab = new Map<string, Set<string>>();
  /** Recent client submitIds to dedupe Enter races. */
  private readonly recentSubmitIds = new Set<string>();
  private sessions?: SessionService;
  private review?: WorkspaceReview;
  /**
   * Tab whose snapshots are currently loaded in `review`.
   * Watcher emits must persist here — never onto whichever tab happens to be visible.
   */
  private reviewOwnerTabId?: string;
  /** Unanswered ACP approvals keyed by UI thread — survives tab/sidebar switches. */
  private readonly approvalsByThread = new ThreadApprovalsRegistry();
  /** At most one blank in-memory tab — never written to History until first send. */
  private draftThread?: DraftThreadRecord;
  private readonly catalog = new ModelCatalog();
  private readonly threads: ThreadStore;
  private router: ModelRouter;
  private activeSessionId?: string;
  private activeThreadId?: string;
  /** Mirrors the active open tab's prefs (source of truth is openTabPrefs). */
  private activeModel = '';
  private activeEffort: ThinkingEffort = 'medium';
  private lastRouteReason?: string;
  /** Concrete model that answered the in-flight Auto turn (badge); tab stays on Auto. */
  private lastResolvedModelId?: string;
  private lastRouteProfile?: string;
  /** True when ACP thought_level was actually applied for the in-flight turn. */
  private lastThoughtApplied = false;
  /** Effort string for the turn badge only when thought_level was applied. */
  private lastBadgeEffort?: string;
  private permissionPreset: PermissionPreset = 'assisted';
  /** In-memory composer selections per open tab — deleted when the tab closes. */
  private readonly openTabPrefs = new OpenTabPrefsStore();
  private contextPct?: number;
  private contextUsed?: number;
  private contextSize?: number;
  private cost?: string;
  private contextLabel?: string;
  private contextBreakdown?: ContextBreakdown;
  private sessionTotals?: SessionTokenTotals;
  private sessionTotalsLabel?: string;
  private ready = false;
  private startPromise: Promise<void> | undefined;
  /** Native ACP resume fell back to a fresh session while UI history remains. */
  private freshContext = false;
  /** In-memory CLI version check result (non-blocking; never gates startup). */
  private cliStatus: CliVersionStatus | undefined;
  private cliChecking = false;
  private cliUpdating = false;
  /** Session-dismissed target version for the subtle gear badge. */
  private dismissedCliUpdateVersion: string | undefined;
  /** Terminals created by GUI → TUI handoff, keyed for close/refresh. */
  private readonly handoffTerminals = new Map<
    vscode.Terminal,
    { threadId: string; sessionPath?: string }
  >();
  /** Per-tab Terminal handoff banner state — never a global boolean. */
  private handedOffTabs: Record<string, HandedOffTabState> = {};
  private terminalCloseSub?: vscode.Disposable;
  /** Last assistant completion time (Cache-TTL stickiness). */
  private lastAssistantTimestampMs?: number;
  /** Pending Cmd/Ctrl+L selection slices awaiting the next send. */
  private pendingSelectionAttachments: SelectionAttachment[] = [];
  constructor(private readonly context: vscode.ExtensionContext) {
    this.threads = new ThreadStore(context);
    this.spendLedger = new SpendLedgerStore(
      path.join(context.globalStorageUri.fsPath, 'spend-ledger.json'),
    );
    this.botTemplatesPath = context.asAbsolutePath('resources/bots/templates.json');
    this.router = new CrossVendorModelRouter(this.catalog, () => this.readRouterRuntimeConfig());
    this.terminals.setStopHandler(() => {
      void this.transport.stop();
    });
    this.terminals.setActivityHandler((ev) => {
      if (!ev.tabId) return;
      this.ingestTaskActivity(ev.tabId, {
        callId: ev.callId,
        kind: ev.kind,
        fullCommand: ev.fullCommand,
        cwd: ev.cwd,
        output: ev.chunk,
        outputMode: 'append',
        ended: Boolean(ev.ended),
        needsInteractiveTerminal: ev.needsInteractiveTerminal,
      });
    });
    this.terminals.setStallHandler((info) => {
      const tabId = info.tabId;
      if (!tabId) return;
      if (info.needsInteractiveTerminal) {
        const state = this.tabSessions.getState(tabId);
        if (state) markTaskInteractive(state.liveTaskLedger, info.terminalId, true);
        this.pushLiveTaskState(tabId);
      }
      this.post({
        type: 'step:update',
        callId: info.terminalId,
        status: info.stalledOnInput
          ? 'running'
          : info.needsInteractiveTerminal
            ? 'error'
            : 'done',
        label: info.command || 'command',
        command: info.command,
        kind: 'command',
        terminalId: info.terminalId,
        stalledOnInput: info.stalledOnInput,
        needsInteractiveTerminal: info.needsInteractiveTerminal,
        threadId: tabId,
      });
    });
    this.terminals.setLifecycleHandler((event) => this.handleTerminalLifecycle(event));
    this.tabSessions.setOnHibernated((tabId) => this.sweepAndPushLiveTasks(tabId));
    this.watchModelGuidesAndMcpConfig();
    this.watchCommandDirectories();
    setElicitationHandler((params, tabId) => this.handleElicitationRequest(params, tabId));
    this.legacyTransport.setTerminalService(this.terminals);
    this.readOnlyTabIds = new Set(
      context.workspaceState.get<string[]>(READ_ONLY_TABS_KEY, []).filter(Boolean),
    );
    const savedWorktrees = context.workspaceState.get<Record<string, { slug: string; root: string }>>(
      'auggieChat.worktreeTabs.v1',
      {},
    );
    for (const [tabId, saved] of Object.entries(savedWorktrees)) {
      if (!saved?.root) continue;
      const state = this.tabSessions.ensureState({ tabId, workspaceRoot: saved.root });
      state.worktreeSlug = saved.slug;
      state.workspaceRoot = saved.root;
      if (!fs.existsSync(saved.root)) {
        state.worktreeUnresolved = true;
        state.permissionMode = 'assisted';
      }
    }
    // Every transport shell (first start, soft restart, post-hibernation) gets handlers.
    this.tabSessions.setOnTransportCreated((tabId, t) => this.configureTabTransport(tabId, t));
    this.tabSessions.startHibernateWatcher({
      idleHibernateMinutes: () => this.readIdleHibernateMinutes(),
      activeTabId: () => this.activeThreadId,
    });
    this.readSettingsIntoState();
    // Permission policy reads the running/active tab's mode without respawning ACP.
    setActivePermissionModeGetter(() => this.permissionModeForPolicy());
    // auggie-before:// reads ONLY the live tracker and per-tab changedFiles baselines.
    setBaselineAuthority((rel, threadId) => this.resolveBaselineAuthority(rel, threadId));
    bindReviewDiagLogger((event, detail) => acpLog.info(event, detail));
    this.terminalCloseSub = vscode.window.onDidCloseTerminal((term) => {
      const meta = this.handoffTerminals.get(term);
      if (!meta) return;
      this.handoffTerminals.delete(term);
      this.handedOffTabs = clearHandedOffTab(this.handedOffTabs, meta.threadId);
      this.pushTerminalHandoffBanner(meta.threadId);
      void this.refreshAfterTerminalHandoff(meta.threadId);
    });
  }

  private pushTerminalHandoffBanner(forTabId?: string): void {
    const tabId = forTabId || this.activeThreadId;
    const handedOff = Boolean(tabId && this.handedOffTabs[tabId]);
    this.post({
      type: 'terminal:banner',
      tabId,
      message: handedOff ? 'Session opened in Terminal · Refresh when done' : undefined,
      showRefresh: handedOff,
      handedOffTabIds: Object.keys(this.handedOffTabs),
    });
  }

  private clearTerminalHandoffForTab(tabId: string | undefined): void {
    if (!tabId) return;
    this.handedOffTabs = clearHandedOffTab(this.handedOffTabs, tabId);
    this.pushTerminalHandoffBanner(tabId);
  }

  private readSettingsIntoState(): void {
    const cfg = vscode.workspace.getConfiguration('auggieChat');
    const autoDefault = (cfg.get<string>('autoRouterDefault') || '').trim();
    const saved = (cfg.get<string>('defaultModel') || '').trim();
    // Composer may hold Auto profiles; ACP startup never receives them.
    if (normalizeAutoProfile(autoDefault) || normalizeAutoProfile(saved)) {
      this.activeModel = normalizeAutoProfile(autoDefault) || normalizeAutoProfile(saved) || 'auto:regular';
    } else {
      this.activeModel = saved;
    }
    this.activeEffort = this.readConfiguredEffort();
    this.permissionPreset = this.readPermissionPreset();
  }

  private readRouterInclude500k(): boolean {
    const cfg = vscode.workspace.getConfiguration('auggieChat');
    return Boolean(
      cfg.get<boolean>('routerInclude500k') ?? cfg.get<boolean>('routerIncludeLongContext'),
    );
  }

  private readRouterRuntimeConfig(): RouterRuntimeConfig {
    const cfg = vscode.workspace.getConfiguration('auggieChat');
    const includeLongContext = Boolean(
      cfg.get<boolean>('routerInclude500k') ?? cfg.get<boolean>('routerIncludeLongContext'),
    );
    const stickinessEnabled =
      cfg.get<boolean>('routerStickyFollowUps') ?? cfg.get<boolean>('routerStickiness') !== false;
    const normalized = normalizeExclusions(
      cfg.get<string[]>('routerExcludedVendors'),
      cfg.get<string[]>('routerExcludedModels'),
      this.catalogExclusionRefs(),
    );
    const exclusions: RouterExclusions = {
      excludedModels: normalized.excludedModels,
      excludedVendors: normalized.excludedVendors,
      includeLongContext,
      longContextModelIds: this.catalog.models.filter((m) => m.is500k).map((m) => m.id),
      unreviewedModels: this.unreviewedCatalogIds(),
    };
    return {
      exclusions,
      stickinessEnabled: stickinessEnabled !== false,
      fallbackModelId: this.catalog.defaultModelId,
    };
  }

  private readExtensionDefaultModelSelection(): string {
    const cfg = vscode.workspace.getConfiguration('auggieChat');
    const autoDefault = (cfg.get<string>('autoRouterDefault') || '').trim();
    if (normalizeAutoProfile(autoDefault)) {
      return normalizeAutoProfile(autoDefault)!;
    }
    const saved = (cfg.get<string>('defaultModel') || '').trim();
    if (normalizeAutoProfile(saved)) {
      return normalizeAutoProfile(saved)!;
    }
    return saved;
  }

  /** Global Settings default only — never the active tab's composer mode. */
  private readGlobalPermissionPreset(): PermissionPreset {
    const config = vscode.workspace.getConfiguration('auggieChat');
    const inspected = config.inspect<string>('permissionPreset');
    const alias = config.get<string>('defaultPermissionMode');
    // Prefer explicit Global so a stale workspace shadow cannot confuse Settings UI
    // after we clear it. Fall back to alias / effective get() then interactive_plus.
    return normalizePermissionPreset(
      inspected?.globalValue ??
        config.get<string>('permissionPreset') ??
        alias ??
        'interactive_plus',
    );
  }

  /** @deprecated Prefer readGlobalPermissionPreset. */
  private readPermissionPreset(): PermissionPreset {
    return this.readGlobalPermissionPreset();
  }

  /**
   * Persist Default Permission Mode to ConfigurationTarget.Global and clear any
   * stale Workspace / WorkspaceFolder shadows from earlier builds.
   */
  private async persistGlobalPermissionPreset(preset: PermissionPreset): Promise<void> {
    const config = vscode.workspace.getConfiguration('auggieChat');
    const inspected = config.inspect<string>('permissionPreset');
    if (hasPermissionPresetWorkspaceShadow(inspected)) {
      if (inspected?.workspaceValue !== undefined) {
        await config.update(
          'permissionPreset',
          undefined,
          vscode.ConfigurationTarget.Workspace,
        );
      }
      if (inspected?.workspaceFolderValue !== undefined) {
        await config.update(
          'permissionPreset',
          undefined,
          vscode.ConfigurationTarget.WorkspaceFolder,
        );
      }
    }
    await updateExtConfigIfChanged(
      'permissionPreset',
      preset,
      vscode.ConfigurationTarget.Global,
    );
  }

  /** VS Code override only — empty means defer to ~/.augment/settings.json. */
  private readConfiguredEffort(): ThinkingEffort {
    const cfg = vscode.workspace.getConfiguration('auggieChat');
    const preferred =
      (cfg.get<string>('defaultEffort') || '').trim() ||
      (cfg.get<string>('thinkingEffort') || '').trim();
    return (preferred || '') as ThinkingEffort;
  }

  /**
   * Resolve model + effort:
   * 1) non-empty VS Code override
   * 2) native Auggie settings.json
   * 3) live catalog fallback
   */
  private applyDefaultsFromCatalog(): void {
    const vsCodeEffort = this.readConfiguredEffort();
    const native = resolveNativeDefaults(loadAugmentSettings(this.workspaceRoot()));
    const preferredSelection = this.readExtensionDefaultModelSelection() || native.model || '';

    if (normalizeAutoProfile(preferredSelection)) {
      this.activeModel = normalizeAutoProfile(preferredSelection)!;
    } else {
      const resolvedModel = resolveDefaultModel(
        this.catalog.models,
        preferredSelection,
        this.catalog.defaultModelId,
      );
      if (resolvedModel) {
        this.activeModel = resolvedModel;
      }
    }
    const concreteForEffort = isVirtualAutoModel(this.activeModel)
      ? this.catalog.defaultModelId
      : this.activeModel;
    const modelInfo = this.catalog.models.find((m) => m.id === concreteForEffort);
    const preferredEffort = vsCodeEffort || native.effort || '';
    this.activeEffort = resolveDefaultEffort(modelInfo, preferredEffort);
  }

  /** In-memory open-tab ids — workspaceState.update is async and must not race pushThreads. */
  private openTabIdsCache: string[] | undefined;

  private getOpenTabIds(): string[] {
    if (!this.openTabIdsCache) {
      const raw = this.context.workspaceState.get<string[]>(OPEN_TABS_KEY, []);
      this.openTabIdsCache = Array.isArray(raw) ? raw.filter(Boolean) : [];
    }
    return [...this.openTabIdsCache];
  }

  private setOpenTabIds(ids: string[]): void {
    this.openTabIdsCache = [...new Set(ids.filter(Boolean))];
    void this.context.workspaceState.update(OPEN_TABS_KEY, this.openTabIdsCache);
  }

  private ensureTabOpen(threadId: string): void {
    const ids = this.getOpenTabIds();
    if (!ids.includes(threadId)) {
      this.setOpenTabIds([...ids, threadId]);
    }
  }

  private closeTab(threadId: string): void {
    this.setOpenTabIds(this.getOpenTabIds().filter((id) => id !== threadId));
    // Drop per-tab composer prefs so History reopen / new draft reseeds from defaults.
    this.openTabPrefs.delete(threadId);
    this.composerDrafts.close(threadId);
    this.sendNowByTab.delete(threadId);
    this.post({ type: 'draft:state', tabId: threadId, text: '', closed: true });
    this.cleanupAttachmentsForTab(threadId);
    const closing = this.tabSessions.getState(threadId);
    if (closing) clearTabSessionScopedAllows(closing);
    this.explicitlyAllowedByTab.delete(threadId);
    this.tabSessions.getTransport(threadId)?.clearSessionAllowlists();
    this.disposeSubagentTails(threadId);
    // Free this tab's auggie --acp unless it is mid-turn (idle hibernation reclaims it later).
    if (!this.isTabBusy(threadId)) {
      this.tabStartPromises.delete(threadId);
      this.tabTurns.delete(threadId);
      void this.tabSessions.disposeTab(threadId);
    }
    this.pushTabAttention();
  }

  /** Fresh defaults from settings/catalog — used only when seeding a new/reopened tab. */
  private computeFreshDefaultComposerPrefs(): OpenTabComposerPrefs {
    this.applyDefaultsFromCatalog();
    return {
      model: this.activeModel || '',
      effort: this.activeEffort,
      permissionMode: this.readGlobalPermissionPreset(),
      permissionModeOverridden: false,
    };
  }

  /** Mirror store → active* fields used by turn routing / postTurnState. */
  private applyComposerPrefs(prefs: OpenTabComposerPrefs): void {
    this.activeModel = prefs.model;
    this.activeEffort = prefs.effort;
    this.permissionPreset = prefs.permissionMode;
  }

  /**
   * Sync model/effort from the active composer into openTabControls.
   * Does NOT change permissionMode / permissionModeOverridden (composer perm
   * dropdown goes through setActiveTabPermissionMode only).
   */
  private syncActiveTabPrefsFromComposer(): void {
    if (this.backgroundSendTabs.size > 0) return;
    const id = this.activeThreadId;
    if (!id) {
      return;
    }
    const existing = this.openTabPrefs.get(id);
    const keepRoute = isVirtualAutoModel(this.activeModel)
      ? {
          lastRoutedModelId: existing?.lastRoutedModelId,
          lastRoutedProfile: existing?.lastRoutedProfile,
          autoTurnIndex: existing?.autoTurnIndex,
        }
      : {
          lastRoutedModelId: undefined,
          lastRoutedProfile: undefined,
          autoTurnIndex: undefined,
        };
    if (!existing) {
      this.openTabPrefs.set(id, {
        model: this.activeModel,
        effort: this.activeEffort,
        permissionMode: this.permissionPreset,
        permissionModeOverridden: false,
        ...keepRoute,
      });
      return;
    }
    this.openTabPrefs.update(id, {
      model: this.activeModel,
      effort: this.activeEffort,
      ...keepRoute,
    });
  }

  /** Composer permission dropdown — active tab only; never writes Global settings. */
  private setActiveTabPermissionMode(preset: PermissionPreset): void {
    const id = this.activeThreadId;
    this.permissionPreset = preset;
    if (!id) {
      return;
    }
    if (!this.openTabPrefs.has(id)) {
      this.openTabPrefs.set(id, {
        model: this.activeModel,
        effort: this.activeEffort,
        permissionMode: preset,
        permissionModeOverridden: true,
      });
    } else {
      this.openTabPrefs.update(id, {
        permissionMode: preset,
        permissionModeOverridden: true,
      });
    }
    this.tabSessions.setPermissionMode(id, preset);
    // Update only this tab's transport — concurrent tabs keep their own presets.
    void this.tabSessions.getTransport(id)?.setPermissionPreset(preset);
  }

  /**
   * Activate composer prefs for a tab: restore existing open-tab map entry, or
   * seed from Settings defaults when the tab was closed / newly created.
   */
  private activateTabComposer(threadId: string, opts?: { forceDefaults?: boolean }): void {
    if (opts?.forceDefaults) {
      this.openTabPrefs.delete(threadId);
    }
    const prefs =
      this.openTabPrefs.get(threadId) ??
      this.openTabPrefs.set(threadId, this.computeFreshDefaultComposerPrefs());
    this.applyComposerPrefs(prefs);
    void this.transport.setPermissionPreset(prefs.permissionMode);
  }

  /**
   * Fallback getter for legacy single-transport policy.
   * Concurrent multi-session uses each AcpTransport's own permissionPreset.
   */
  private permissionModeForPolicy(): PermissionPreset {
    return resolvePermissionModeForThread(
      this.openTabPrefs,
      this.runningThreadId || this.activeThreadId,
      this.readGlobalPermissionPreset(),
    );
  }

  /** Permission mode owned by a specific tab (for policy / indicators). */
  private permissionModeForTab(tabId: string | undefined): PermissionPreset {
    return resolvePermissionModeForThread(
      this.openTabPrefs,
      tabId,
      this.readGlobalPermissionPreset(),
    );
  }

  private catalogExclusionRefs(): Array<{ id: string; label?: string; is500k?: boolean }> {
    return this.catalog.models.map((m) => ({ id: m.id, label: m.label, is500k: m.is500k }));
  }

  private unreviewedCatalogIds(): string[] {
    const { guide } = loadModelsGuide({ workspaceRoot: this.workspaceRoot() });
    const settings = this.readAutoRoutingSettings();
    return this.catalog.models
      .filter((m) => isUnreviewedModel(m.id, guide, settings))
      .map((m) => m.id);
  }

  private computeAutoCandidateStatus(): {
    count: number;
    reason?: string;
  } {
    const excl = this.readRouterRuntimeConfig().exclusions;
    return countAllowedAutoCandidates(this.catalogExclusionRefs(), excl);
  }

  /**
   * Subtle composer banner when Auto is selected but every Auto candidate is excluded.
   * Cleared automatically when exclusions allow at least one model (or selection is manual).
   */
  private pushComposerExclusionHint(): void {
    const selection = (this.activeModel || '').trim();
    if (!normalizeAutoProfile(selection)) {
      // Do not clobber unrelated composer hints (e.g. unsaved editor) on manual tabs.
      return;
    }
    const status = this.computeAutoCandidateStatus();
    if (!this.catalog.models.length) {
      this.post({ type: 'composer:hint', message: undefined });
      return;
    }
    if (status.count === 0) {
      this.post({
        type: 'composer:hint',
        message: status.reason || 'No models available — all vendors/models are excluded in Settings',
      });
    } else {
      this.post({ type: 'composer:hint', message: undefined });
      this.post({ type: 'error:clear' });
    }
  }

  private async persistRouterExclusions(
    excludedVendors: string[],
    excludedModels: string[],
  ): Promise<void> {
    const normalized = normalizeExclusions(
      excludedVendors,
      excludedModels,
      this.catalogExclusionRefs(),
    );
    await updateExtConfigIfChanged('routerExcludedVendors', normalized.excludedVendors);
    await updateExtConfigIfChanged('routerExcludedModels', normalized.excludedModels);
    acpLog.info('settings.router_exclusions_saved', {
      excludedVendors: normalized.excludedVendors,
      excludedModels: normalized.excludedModels,
      ...this.computeAutoCandidateStatus(),
    });
    this.pushComposerExclusionHint();
  }

  private pushComposerPrefsToWebview(): void {
    this.post({
      type: 'models:catalog',
      models: this.catalog.models.map((m) => ({
        id: m.id,
        label: m.label,
        provider: m.provider,
        effortLevels: m.effortLevels,
        is500k: m.is500k,
      })),
      defaultModelId: this.activeModel || this.catalog.defaultModelId,
      thinkingEffort: this.activeEffort,
      permissionPreset: this.permissionPreset,
      applyDefaults: true,
    });
  }

  private get extensionUri(): vscode.Uri {
    return this.context.extensionUri;
  }

  isViewVisible(): boolean {
    return this.viewVisible;
  }

  async hideView(): Promise<void> {
    // Custom webview views have no hide API — toggle the side bar that hosts them.
    await vscode.commands.executeCommand('workbench.action.closeAuxiliaryBar');
    if (this.viewVisible) {
      await vscode.commands.executeCommand('workbench.action.toggleSidebarVisibility');
    }
  }

  /**
   * Cmd/Ctrl+L: focus Auggie chat and attach the editor selection as a compact
   * `filename:start-end` chip + selected line slice (never the whole file).
   */
  async sendSelectionToChat(): Promise<void> {
    const editor = vscode.window.activeTextEditor;
    if (!editor || editor.selection.isEmpty) {
      void vscode.window.showWarningMessage('Auggie: select text in the editor first.');
      return;
    }
    await this.ensureStarted();
    await vscode.commands.executeCommand('auggieChat.sidebarView.focus');
    const doc = editor.document;
    const startLine = editor.selection.start.line + 1;
    const endLine = editor.selection.end.line + 1;
    const selectedText = doc.getText(editor.selection);
    const att = buildSelectionAttachment({
      filePath: doc.uri.fsPath,
      startLine,
      endLine,
      selectedText,
    });
    this.pendingSelectionAttachments = [
      ...this.pendingSelectionAttachments.filter((a) => a.chip !== att.chip),
      att,
    ];
    this.post({
      type: 'composer:attachSelection',
      chip: att.chip,
      selectedText: att.selectedText,
      lineCount: att.lineCount,
      tabId: this.activeThreadId,
    });
  }

  private buildRouterTelemetry(input: {
    attachedFiles: string[];
    previousTier?: ModelTier;
    temporaryExcludedVendors?: string[];
    estimatedAttachmentTokens?: number;
  }): RouterTelemetrySnapshot {
    const cachedFromTotals = this.sessionTotals
      ? (this.sessionTotals.cacheRead || 0) + (this.sessionTotals.cacheWrite || 0)
      : undefined;
    const selectionTokens = this.pendingSelectionAttachments.reduce(
      (sum, a) => sum + a.estimatedTokens,
      0,
    );
    return {
      totalTokens: this.contextUsed,
      cachedTokens: cachedFromTotals,
      lastAssistantTimestampMs: this.lastAssistantTimestampMs,
      learnedMaxContextByModel: getLearnedMaxContextByModel(),
      estimatedAttachmentTokens:
        (input.estimatedAttachmentTokens ?? 0) + selectionTokens,
      permissionPreset: this.permissionPreset,
      attachmentPaths: [
        ...input.attachedFiles,
        ...this.pendingSelectionAttachments.map((a) => a.chip),
      ],
      previousTier: input.previousTier,
      temporaryExcludedVendors: input.temporaryExcludedVendors,
    };
  }

  resolveWebviewView(
    webviewView: vscode.WebviewView,
    _context: vscode.WebviewViewResolveContext,
    _token: vscode.CancellationToken,
  ): void {
    this.view = webviewView;
    this.viewVisible = webviewView.visible;
    this.viewBridge.attach('sidebar', webviewView.webview);
    webviewView.onDidChangeVisibility(() => {
      this.viewVisible = webviewView.visible;
      if (webviewView.visible) {
        // Sidebar toggle / re-show — restore interactive approval cards immediately.
        this.syncApprovalsForActiveThread();
      }
    });
    webviewView.onDidDispose(() => {
      this.view = undefined;
      this.viewVisible = false;
      this.viewBridge.detach('sidebar');
      // The full-screen panel shares these sessions, so keep them while it is open.
      if (this.agentsPanel) return;
      // Closing the webview must never leave ACP wedged on requestPermission.
      this.approvalsByThread.clearAll();
      this.cancelAllTabPermissions();
      this.stagedAttachments.clear();
      cleanupAllAttachmentTemp();
    });
    webviewView.webview.options = {
      enableScripts: true,
      localResourceRoots: this.webviewResourceRoots(),
    };

    // Register before HTML so early webview posts are never dropped.
    this.context.subscriptions.push(
      webviewView.webview.onDidReceiveMessage((msg: WebviewToHostMessage) => {
        void this.onMessage(msg);
      }),
    );

    webviewView.webview.html = this.getHtml(webviewView.webview, 'sidebar');
    this.pushThreads();
    this.pushReviewForActiveThread();
    this.syncApprovalsForActiveThread();
    // Push Settings (incl. chatFontSize) so the webview can apply CSS vars on load.
    this.post({ type: 'settings:state', settings: this.buildSettingsView() });
    void this.ensureStarted();
  }

  async newTask(opts?: { forceNew?: boolean }): Promise<void> {
    this.persistActiveReview();
    this.saveUsageForTab(this.activeThreadId);
    // Tab-bar + must open another tab even when the current draft is still blank.
    if (opts?.forceNew && this.draftThread && this.activeThreadId === this.draftThread.id) {
      this.threads.persist({
        id: this.draftThread.id,
        title: this.draftThread.title,
        updatedAt: this.draftThread.updatedAt,
        nativeSessionId: this.draftThread.nativeSessionId,
        messages: this.draftThread.messages.slice() as ThreadRecord['messages'],
      });
      this.ensureTabOpen(this.draftThread.id);
      this.draftThread = undefined;
    }
    // Per-tab ACP: switching to a draft is always a view-only change for other tabs.
    const { draft, created } = opts?.forceNew
      ? { draft: createDraftThread(), created: true }
      : focusOrCreateDraft(this.draftThread, () => createDraftThread());
    this.draftThread = draft;
    // Persist outgoing tab composer before switching to the draft.
    this.syncActiveTabPrefsFromComposer();
    this.activeThreadId = draft.id;
    this.ensureTabOpen(draft.id);
    if (created) {
      this.tabSessions.ensureState({
        tabId: draft.id,
        workspaceRoot: this.workspaceRoot() || '',
        title: draft.title,
      });
      this.tabSessions.clearChangedFiles(draft.id);
      // New draft always seeds from current Settings defaults.
      this.activateTabComposer(draft.id, { forceDefaults: true });
    } else {
      this.activateTabComposer(draft.id);
    }
    this.loadTabReview(draft.id);
    this.postReviewFiles(draft.id);
    // Draft tabs do not start ACP yet — first turn:send promotes + opens THIS tab's session.
    this.activeSessionId = undefined;
    this.freshContext = false;
    this.lastRouteReason = undefined;
    this.restoreUsageForTab(draft.id);
    this.pushThreads();
    this.post({
      type: 'thread:show',
      thread: this.toThreadSummary(draft),
      freshContext: false,
    });
    this.syncErrorBannerForActiveTab();
    this.postTurnState('idle');
    this.publishLiveTask(draft.id, { snapshot: true });
    this.syncApprovalsForActiveThread();
    void vscode.window.setStatusBarMessage(
      created ? 'Auggie: New chat' : 'Auggie: Draft tab',
      2500,
    );

    // Push this draft's composer prefs (defaults when newly created).
    try {
      await this.ensureStarted();
      await this.refreshModels({ applyDefaults: false });
      this.pushComposerPrefsToWebview();
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.post({
        type: 'error:banner',
        message: `Chat UI ready. ACP still down: ${message}`,
        recoverable: true,
      });
    }
    this.pushTabAttention(true);
    this.postTurnState('idle');
  }

  /** Cancel every tab's pending ACP permission waiters (webview closed / reload). */
  private cancelAllTabPermissions(): void {
    this.legacyTransport.cancelAllPendingPermissions();
    for (const s of this.tabSessions.listStates()) {
      this.tabSessions.getTransport(s.tabId)?.cancelAllPendingPermissions();
    }
  }

  private async retryStronger(): Promise<void> {
    const threadId = this.activeThreadId;
    if (!threadId || this.isTabTurning(threadId)) return;
    const thread = this.resolveThread(threadId);
    const lastUser = [...(thread?.messages ?? [])].reverse().find((message) => message.role === 'user');
    if (!lastUser?.text) return;
    await this.handleSend({
      type: 'turn:send',
      text: lastUser.text,
      attachedFiles: [],
      manualModel: this.openTabPrefs.get(threadId)?.model || this.activeModel,
      retryStronger: true,
    });
  }

  async reloadSession(): Promise<void> {
    void this.context.workspaceState.update(this.orgDisabledKey, []);
    void vscode.window.setStatusBarMessage('Auggie: Reloading session…', 2500);
    this.ready = false;
    this.startPromise = undefined;
    // Unwedge any hung requestPermission waiters before tearing down ACP.
    this.approvalsByThread.clearAll();
    this.cancelAllTabPermissions();
    this.post({ type: 'approval:clear' });
    this.syncApprovalsForActiveThread();

    try {
      // Tear down EVERY tab's auggie --acp; tabs respawn lazily on next use.
      this.tabStartPromises.clear();
      this.tabTurns.clear();
      await this.tabSessions.disposeAll();
    } catch {
      // ignore
    }
    this.tabSessions.startHibernateWatcher({
      idleHibernateMinutes: () => this.readIdleHibernateMinutes(),
      activeTabId: () => this.activeThreadId,
    });
    this.pushTabAttention(true);

    try {
      await this.ensureStarted();
      if (!this.ready) {
        throw new Error('ACP did not become ready. Check `auggie login` and the model catalog.');
      }
      // Warm only the visible, persisted tab so login/CLI problems surface immediately.
      const activeId = this.activeThreadId;
      if (activeId && this.draftThread?.id !== activeId) {
        await this.ensureTabTransport(activeId);
      }
      await this.refreshMcp();
      await this.refreshModels();
      this.pushThreads();
      this.postTurnState('idle');
      void vscode.window.setStatusBarMessage('Auggie: Session reloaded', 2500);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.post({ type: 'error:banner', message: `Reload failed: ${message}`, recoverable: true });
      void vscode.window.showErrorMessage(`Auggie reload failed: ${message}`);
    }
  }

  dispose(): void {
    this.agentsPanel?.dispose();
    setActivePermissionModeGetter(undefined);
    setElicitationHandler(undefined);
    for (const waiter of this.elicitationWaiters.values()) waiter.resolve({ action: 'cancel' });
    this.elicitationWaiters.clear();
    setBaselineAuthority(undefined);
    bindReviewDiagLogger(undefined);
    this.openTabPrefs.clear();
    this.approvalsByThread.clearAll();
    this.cancelAllTabPermissions();
    for (const timer of this.reviewLiveSyncTimers.values()) {
      clearTimeout(timer);
    }
    this.reviewLiveSyncTimers.clear();
    this._onReviewFilesChanged.dispose();
    void this.tabSessions.disposeAll();
    void this.legacyTransport.dispose();
    this.terminals.dispose();
    this.review?.dispose();
    this.terminalCloseSub?.dispose();
    this.handoffTerminals.clear();
    this.stagedAttachments.clear();
    cleanupAllAttachmentTemp();
    acpLog.dispose();
  }

  /**
   * Single baseline authority for `auggie-before://`.
   * Prefers the live WorkspaceReview tracker when it owns the thread so Keep
   * advances are visible before the tab monitor export completes.
   */
  private resolveBaselineAuthority(
    relPath: string,
    threadId?: string,
  ): string | undefined {
    const key = normalizeRel(relPath);
    const liveOwner = this.reviewOwnerTabId || this.activeThreadId;
    if (this.review && (!threadId || threadId === liveOwner)) {
      const live = this.review.getBaselineText(key);
      if (live != null) {
        return live;
      }
    }
    const fromRecord = (before: string | null, created: boolean): string | undefined => {
      if (before != null) return before;
      if (created) return '';
      return undefined;
    };
    if (threadId) {
      const snap = this.tabSessions.getState(threadId)?.changedFiles.get(key);
      if (snap) {
        const text = fromRecord(snap.before, snap.createdThisTurn);
        if (text != null) return text;
      }
    }
    for (const state of this.tabSessions.listStates()) {
      const snap = state.changedFiles.get(key);
      if (!snap) continue;
      const text = fromRecord(snap.before, snap.createdThisTurn);
      if (text != null) return text;
    }
    return this.review?.getBaselineText(key);
  }

  /** Emit `approvals:sync` for the active UI thread (or [] when none). */
  private syncApprovalsForActiveThread(): void {
    const threadId = this.activeThreadId ?? '';
    const approvals = threadId ? this.approvalsByThread.listForThread(threadId) : [];
    this.post({
      type: 'approvals:sync',
      threadId,
      approvals,
      pendingApprovalThreadIds: this.approvalsByThread.threadIdsWithPending(),
    });
  }

  private rememberApproval(approval: PendingApproval, ownerThreadId?: string): PendingApproval {
    // Approvals belong to the tab whose transport raised them, not the visible tab.
    const threadId =
      ownerThreadId || approval.threadId || this.runningThreadId || this.activeThreadId || 'unknown';
    // Prefer host-built MCP/file headlines; only reformat when missing.
    const display =
      approval.headline && approval.body
        ? { headline: approval.headline, body: approval.body }
        : formatApprovalDisplay({
            ...approval,
            workspaceRoot: this.workspaceRoot(),
          });
    const stamped: PendingApproval = {
      ...approval,
      threadId,
      headline: display.headline,
      body: display.body,
    };
    this.approvalsByThread.upsert(threadId, stamped);
    this.tabSessions.setPendingApproval(threadId, true);
    this.pushTabAttention();
    const approvalKey = `${threadId}:${stamped.requestId || stamped.callId || ''}`;
    if (!this.notifiedApprovals.has(approvalKey)) {
      this.notifiedApprovals.add(approvalKey);
      this.notifyBackgroundAgent('approval', threadId);
    }
    return stamped;
  }

  // ─── Multi-session: per-tab ACP transports ───────────────────────────────

  private turnCtx(threadId: string): TabTurnCtx {
    let ctx = this.tabTurns.get(threadId);
    if (!ctx) {
      ctx = newTabTurnCtx();
      this.tabTurns.set(threadId, ctx);
    }
    return ctx;
  }

  /** True when THIS tab is mid-turn or waiting on an approval (other tabs unaffected). */
  private isTabBusy(threadId: string | undefined): boolean {
    if (!threadId) return false;
    const s = this.tabSessions.getState(threadId);
    return Boolean(
      s?.isTurning ||
        s?.hasPendingApproval ||
        this.approvalsByThread.listForThread(threadId).length > 0,
    );
  }

  private isTabTurning(threadId: string | undefined): boolean {
    if (!threadId) return false;
    return Boolean(this.tabSessions.getState(threadId)?.isTurning);
  }

  private readIdleHibernateMinutes(): number {
    const v = vscode.workspace.getConfiguration('auggieChat').get<number>('idleHibernateMinutes');
    return typeof v === 'number' && Number.isFinite(v) ? v : 15;
  }

  private isTabReadOnly(threadId: string | undefined): boolean {
    return Boolean(threadId && this.readOnlyTabIds.has(threadId));
  }

  private markTabReadOnly(threadId: string, readOnly: boolean): void {
    if (readOnly) this.readOnlyTabIds.add(threadId);
    else this.readOnlyTabIds.delete(threadId);
    void this.context.workspaceState.update(READ_ONLY_TABS_KEY, [...this.readOnlyTabIds]);
    this.tabSessions.setReadOnly(threadId, readOnly);
  }

  /** Spawn config shared by every tab's `auggie --acp` (settings + workspace folders). */
  private buildTabTransportOptions(threadId: string): Parameters<TabSessionManager['startTab']>[1] {
    const root = this.workspaceRoot() || '';
    const cfg = vscode.workspace.getConfiguration('auggieChat');
    const strList = (key: string): string[] =>
      (cfg.get<string[]>(key) ?? []).map((s) => String(s).trim()).filter(Boolean);
    const state = this.tabSessions.getState(threadId);
    const thread = this.resolveThread(threadId);
    const prefs = this.openTabPrefs.get(threadId);
    const bot = state?.botId ? this.botRegistry?.get(state.botId) : undefined;
    const model = (prefs?.model ?? (threadId === this.activeThreadId ? this.activeModel : '')) || '';
    const effort = prefs?.effort ?? (threadId === this.activeThreadId ? this.activeEffort : undefined);
    const baseRules = strList('extraRules');
    const rulePaths = [...baseRules];
    const botRulePath = bot ? this.botRegistry?.rulesPathFor(bot) : undefined;
    if (botRulePath && !rulePaths.includes(botRulePath)) rulePaths.push(botRulePath);
    const delegationRulePath = this.botDelegationRulePath(threadId, bot);
    if (delegationRulePath && !rulePaths.includes(delegationRulePath)) {
      rulePaths.push(delegationRulePath);
    }
    const extraRules = rulePaths;
    return {
      workspaceRoot: state?.worktreeSlug !== undefined && state.workspaceRoot ? state.workspaceRoot : root,
      worktree:
        state?.worktreeSlug !== undefined &&
        path.resolve(state.workspaceRoot || root).toLowerCase() === path.resolve(root).toLowerCase()
          ? state.worktreeSlug
          : undefined,
      planMode: () => Boolean(this.tabSessions.getState(threadId)?.planMode),
      auggiePath: cfg.get<string>('auggiePath') || 'auggie',
      enableToolSearch: cfg.get<boolean>('enableToolSearch') ?? false,
      discoverWorkspaces: cfg.get<string>('discoverWorkspaces') === 'auto' ? 'auto' : 'off',
      extraRules,
      planRulePath: this.context.asAbsolutePath('resources/rules/plan-mode.md'),
      extraSkills: [...strList('extraSkills'), ...(bot?.skills ?? [])],
      pluginDirs: strList('pluginDirs'),
      additionalWorkspaces: (vscode.workspace.workspaceFolders ?? [])
        .slice(1)
        .map((f) => f.uri.fsPath),
      tools:
        this.isTabReadOnly(threadId) || state?.planMode || bot?.access === 'read_only'
          ? readOnlyToolsArg().split(',')
          : undefined,
      botAccess: bot
        ? { access: bot.access, allowedPaths: bot.allowedPaths }
        : undefined,
      model: model && !isVirtualAutoModel(model) ? model : undefined,
      thinking: effort || undefined,
      permissionPreset: state?.worktreeUnresolved ? 'assisted' : prefs?.permissionMode ?? this.permissionPreset,
      allowIndexing:
        vscode.workspace.getConfiguration('auggie').get<boolean>('allowIndexing') ?? true,
      enforceCliAskPermissions:
        vscode.workspace.getConfiguration('auggie').get<boolean>('enforceCliAskPermissions') ?? true,
      // Thread binding is authoritative; manager state is the fallback (e.g. hibernated tab).
      sessionId: resumeTargetForThread(thread?.nativeSessionId) ?? resumeTargetForThread(state?.sessionId),
      tabTitle: (thread?.title || state?.title || 'Chat').trim() || 'Chat',
      tabId: threadId,
    };
  }

  /** Wire terminal/review bridges + stamped handlers on a freshly created transport shell. */
  private configureTabTransport(threadId: string, transport: AcpTransport): void {
    this.terminals.setDefaultTabId(threadId);
    transport.setTerminalService(this.terminals);
    transport.setReviewFsBridge({
      readTextFile: (params) =>
        this.review?.handleFsReadTextFile(params) ?? Promise.resolve({ content: '' }),
      writeTextFile: async (params) => {
        if (this.tabSessions.getState(threadId)?.planMode) {
          throw new Error('Plan mode is read-only. Approve the plan before writing files.');
        }
        await this.attributeReview(threadId, async () => {
          await this.review?.handleFsWriteTextFile(params.path, params.content);
        });
        return {};
      },
    });
    const generation = this.tabSessions.generationOf(threadId);
    transport.setHandlers(
      guardTransportHandlers({
        ...this.buildTabHandlers(threadId),
        transportGeneration: generation,
        isGenerationCurrent: (gen) => gen === this.tabSessions.generationOf(threadId),
      }),
    );
    const state = this.tabSessions.ensureState({
      tabId: threadId,
      workspaceRoot: this.workspaceRoot() || '',
    });
    const extraPaths = this.explicitlyAllowedByTab.get(threadId);
    if (extraPaths) {
      for (const p of extraPaths) state.explicitlyAllowedPaths.add(p);
    }
    transport.bindSessionAllowlists(state);
  }

  /** Handlers stamped with the owning threadId — chunks/steps/permissions never cross tabs. */
  private buildTabHandlers(threadId: string): AcpTransportHandlers {
    const handlers: AcpTransportHandlers = {
      onDisconnect: (info) => {
        const message = formatDisconnectError(info);
        acpLog.error('ACP disconnected', { threadId, ...info });
        if (this.isTabTurning(threadId) || this.tabSessions.getState(threadId)?.isTurning) {
          this.disconnectErrors.set(threadId, message);
        }
        this.resetTabAfterDisconnect(threadId);
        if (threadId === this.activeThreadId) {
          this.post({ type: 'error:banner', tabId: threadId, message, recoverable: true });
        } else {
          this.tabErrorBanners.set(threadId, { type: 'error:banner', tabId: threadId, message, recoverable: true });
        }
      },
      onChunk: (turnId, delta) => {
        const ctx = this.turnCtx(threadId);
        if (turnId !== ctx.turnId) {
          ctx.turnId = turnId;
          ctx.assistant = '';
        }
        ctx.assistant += delta;
        ctx.narration += delta;
        if (delta.trim()) {
          ctx.hasAssistantText = true;
        }
        this.tabSessions.touch(threadId);
        // Live DOM stream only for the visible tab; background tabs persist on finalize/focus.
        if (threadId === this.activeThreadId) {
          this.post({ type: 'stream:chunk', turnId, delta, threadId });
        }
      },
      onStep: (event) => this.handleStepEvent(event, threadId),
      onPlan: (entries) => {
        this.planEntries.set(threadId, entries);
        this.post({ type: 'plan:entries', tabId: threadId, entries: this.planEntries.get(threadId) });
      },
      onSubagent: (run) => {
        this.noteBackgroundFromRun(threadId, run);
        if (threadId !== this.activeThreadId) return;
        this.post({
          type: 'subagent:update',
          turnId: this.turnCtx(threadId).turnId || undefined,
          run,
          threadId,
        });
      },
      onToolActivity: (event) => {
        this.ingestTaskActivity(threadId, event);
      },
      // Dedicated approval dock — never depend on step-card classification for Allow/Deny.
      onPermission: (approval) => {
        const stamped = this.rememberApproval(approval, threadId);
        if (threadId === this.activeThreadId) {
          this.post({ type: 'approval:request', approval: stamped });
        }
        this.syncApprovalsForActiveThread();
      },
      onPermissionResolved: (requestId) => {
        this.approvalsByThread.resolve(requestId);
        this.tabSessions.setPendingApproval(
          threadId,
          this.approvalsByThread.listForThread(threadId).length > 0,
        );
        this.pushTabAttention();
        if (threadId === this.activeThreadId) {
          this.post({ type: 'approval:resolved', requestId });
        }
        this.syncApprovalsForActiveThread();
      },
      onPermissionsCleared: () => {
        this.approvalsByThread.clearThread(threadId);
        this.tabSessions.setPendingApproval(threadId, false);
        this.pushTabAttention();
        if (threadId === this.activeThreadId) {
          this.post({ type: 'approval:clear' });
        }
        this.syncApprovalsForActiveThread();
      },
      onUsage: (info) => {
        // Context/cost badges describe the visible tab only.
        if (threadId !== this.activeThreadId) {
          const saved = this.usageByTab.get(threadId) || {};
          const contextUsed = info.contextUsed ?? saved.contextUsed;
          const contextSize = info.contextSize ?? saved.contextSize;
          const contextPct = info.contextPct ?? saved.contextPct;
          this.usageByTab.set(threadId, {
            ...saved,
            contextPct,
            contextUsed,
            contextSize,
            cost: info.cost || saved.cost,
            contextLabel: formatContextLabel(contextUsed, contextSize, contextPct),
          });
          return;
        }
        if (info.contextPct != null) {
          this.contextPct = info.contextPct;
        }
        if (info.contextUsed != null) {
          this.contextUsed = info.contextUsed;
        }
        if (info.contextSize != null) {
          this.contextSize = info.contextSize;
        }
        if (info.cost) {
          this.cost = info.cost;
        }
        this.contextLabel = formatContextLabel(this.contextUsed, this.contextSize, this.contextPct);
        this.saveUsageForTab(threadId);
        this.postTurnState(this.isTabTurning(threadId) ? 'running' : 'idle');
      },
      onFileMutationHint: (hint) => {
        void this.handleFileMutationHint(hint, threadId);
      },
      onAvailableCommands: (commands) => {
        if (threadId !== this.activeThreadId) return;
        setAcpAvailableCommands(commands);
        void this.pushSlashCommands();
      },
      onError: (message, recoverable) => {
        if (/native session resume failed|ui history is unchanged|started a fresh acp session/i.test(message)) {
          this.markFreshContext(message, threadId);
          return;
        }
        if (isClosedConnectionError(message)) this.disconnectErrors.set(threadId, message);
        if (threadId !== this.activeThreadId) {
          acpLog.warn('background tab error', { threadId, message });
          return;
        }
        this.post({ type: 'error:banner', message, recoverable });
      },
      onSoftResume: () => {
        this.markFreshContext('Native session resume failed; started a fresh ACP session', threadId);
      },
      onContextBreak: (reason) => {
        this.markFreshContext(reason, threadId);
      },
      onReady: (sessionId) => {
        if (sessionId) {
          this.tabSessions.setSessionId(threadId, sessionId);
          this.threads.bindNativeSession(threadId, sessionId);
          this.hydrateSpendCostForTab(threadId);
        }
        if (threadId === this.activeThreadId) {
          this.activeSessionId = sessionId ?? this.activeSessionId;
          this.postTurnState(this.isTabTurning(threadId) ? 'running' : 'idle');
        }
        this.pushThreads();
        void this.refreshSessions();
        void this.refreshMcp();
      },
    };
    return handlers;
  }

  private queueOwners(): Map<string, import('./tabSession').TabSessionState> {
    return new Map(this.tabSessions.listStates().map((state) => [state.tabId, state]));
  }

  private pushQueueState(tabId: string): void {
    const state = this.tabSessions.getState(tabId);
    if (!state) {
      this.post({ type: 'queueUpdated', tabId, items: [], paused: false });
      return;
    }
    const snapshot = queueSnapshotFor(state);
    this.post({ type: 'queueUpdated', tabId, items: snapshot.items, paused: snapshot.paused });
  }

  private async handleQueueAction(
    tabId: string,
    action: TabQueueAction | { op: 'sendNow'; id: string },
  ): Promise<void> {
    if (!tabId) return;
    const state = this.tabSessions.ensureState({
      tabId,
      workspaceRoot: this.workspaceRoot() || '',
    });
    if (action.op === 'sendNow') {
      const item = state.pendingQueue.find((entry) => entry.id === action.id);
      applyTabQueueAction(this.queueOwners(), tabId, { op: 'removeQueued', id: action.id });
      state.queuePaused = true;
      if (item) this.sendNowByTab.set(tabId, item);
      this.pushQueueState(tabId);
      if (this.isTabTurning(tabId)) {
        const transport = this.tabSessions.getTransport(tabId);
        this.resetTurnState(tabId);
        if (transport?.isAlive()) {
          void Promise.race([
            transport.stop(),
            new Promise<void>((resolve) => setTimeout(resolve, 2500)),
          ]).catch(() => undefined);
        }
      }
      // Wait briefly for the interrupted turn to finish before sending the chosen item.
      for (let i = 0; i < 30 && this.tabSessions.getTransport(tabId)?.isTurning; i++) {
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      state.queuePaused = false;
      await this.drainQueueForTab(tabId, true);
      return;
    }
    applyTabQueueAction(this.queueOwners(), tabId, action);
    this.pushQueueState(tabId);
    if (action.op === 'resume') await this.drainQueueForTab(tabId);
  }

  /** Drain only the queue owned by `tabId`. */
  private async drainQueueForTab(tabId: string, sendNow = false): Promise<void> {
    if (!tabId || this.queueDraining.has(tabId)) return;
    if (this.isTabTurning(tabId) || this.tabSessions.getTransport(tabId)?.isTurning) return;
    const state = this.tabSessions.getState(tabId);
    if (!state) return;
    if (this.isTabBusy(tabId)) return;
    let item: TabQueueEntry | undefined;
    if (sendNow || this.sendNowByTab.has(tabId)) {
      item = this.sendNowByTab.get(tabId);
      this.sendNowByTab.delete(tabId);
    } else {
      item = drainTabQueue(state);
    }
    this.pushQueueState(tabId);
    if (!item) return;
    const drainToken = Symbol(tabId);
    this.queueDraining.set(tabId, drainToken);
    if (tabId !== this.activeThreadId) {
      this.backgroundSendTabs.set(tabId, { model: this.activeModel, effort: this.activeEffort });
    }
    try {
      this.post({ type: 'queue:dispatched', tabId, item });
      const attachedFiles = [
        ...new Set([
          ...[...item.text.matchAll(/@([^\s]+)/g)].map((match) => match[1]!),
          ...(item.attachments || []).map((attachment) => attachment.filePath),
        ]),
      ];
      const prefs = this.openTabPrefs.get(tabId);
      await this.handleSend({
        type: 'turn:send',
        tabId,
        text: item.text,
        attachedFiles,
        manualModel: item.manualModel || prefs?.model || undefined,
        thinkingEffort: (item.thinkingEffort || prefs?.effort) as ThinkingEffort | undefined,
        submitId: `queued-${tabId}-${item.id}`,
      });
    } finally {
      // Still set only when the send returned before its turn started.
      if (this.backgroundSendTabs.has(tabId)) this.restoreActiveComposerPrefs(tabId);
      if (this.queueDraining.get(tabId) === drainToken) this.queueDraining.delete(tabId);
    }
  }

  /** Put the visible tab's model/effort back after a background queued send. */
  private restoreActiveComposerPrefs(backgroundTabId: string): void {
    const saved = this.backgroundSendTabs.get(backgroundTabId);
    this.backgroundSendTabs.delete(backgroundTabId);
    const prefs = this.activeThreadId ? this.openTabPrefs.get(this.activeThreadId) : undefined;
    const model = prefs?.model || saved?.model;
    if (model !== undefined) this.activeModel = model;
    const effort = prefs?.effort || saved?.effort;
    if (effort !== undefined) this.activeEffort = effort;
  }

  /**
   * Single turn-lock reset for a tab. `state.isTurning` is the one source of
   * truth for the send-lock and the UI streaming state — always cleared here,
   * from try/finally, transport close/exit, and Stop, so the host lock can
   * never be stranded while the UI shows idle.
   */
  private resetTurnState(tabId: string): void {
    const state = this.tabSessions.getState(tabId);
    if (state) state.isTurning = false;
    this.tabSessions.setTurning(tabId, false);
  }

  /** Reset a tab whose ACP process disconnected or whose turn failed. */
  private resetTabAfterDisconnect(tabId: string, opts?: { killChildren?: boolean }): void {
    this.resetTurnState(tabId);
    const state = this.tabSessions.getState(tabId);
    if (!state) return;
    this.refreshTaskProcs(tabId);
    if (opts?.killChildren) {
      for (const task of state.liveTaskLedger.activeTasks.values()) {
        const rec = this.terminals.getRecord(task.terminalId || task.id);
        const pid = rec?.child && 'pid' in rec.child ? (rec.child as { pid?: number }).pid : undefined;
        if (pid && isChildProcessLive(rec?.child ?? null)) killProcessTree(pid);
      }
    }
    sweepDeadTasks(state.liveTaskLedger, (task) => !opts?.killChildren && isChildProcessLive(task.proc ?? null));
    if (opts?.killChildren) state.liveTaskLedger.activeTasks.clear();
    for (const [id, task] of [...state.activeTasks]) {
      if (!task) state.activeTasks.delete(id);
    }
    state.activeTasks.clear();
    const ctx = this.tabTurns.get(tabId);
    if (ctx) {
      for (const step of ctx.steps.values()) {
        if (step.status === 'running' || step.status === 'pending_approval') {
          step.status = 'error';
          if (!/interrupted/i.test(step.label)) step.label = `${step.label} · interrupted`;
        }
      }
    }
    this.approvalsByThread.clearThread(tabId);
    state.hasPendingApproval = false;
    this.tabSessions.getTransport(tabId)?.cancelAllPendingPermissions();
    for (const [requestId, waiter] of [...this.elicitationWaiters]) {
      if (waiter.tabId && waiter.tabId !== tabId) continue;
      if (!waiter.tabId && tabId !== this.activeThreadId) continue;
      waiter.resolve({ action: 'cancel' });
      this.elicitationWaiters.delete(requestId);
      this.post({ type: 'elicitation:clear', requestId });
    }
    const transportAlive = Boolean(this.tabSessions.getTransport(tabId)?.isAlive());
    for (const agent of state.backgroundAgents.values()) {
      if (agent.status !== 'running') continue;
      const outputMissing = Boolean(agent.outputFile) && !fs.existsSync(agent.outputFile!);
      if (!transportAlive || outputMissing || opts?.killChildren) {
        agent.status = 'failed';
        agent.finishedAt = Date.now();
      }
    }
    this.post({ type: 'streamEnded', tabId });
    this.post({ type: 'liveTask:state', ...snapshotLiveTasks(state.liveTaskLedger, tabId) });
    if (tabId === this.activeThreadId) {
      this.post({ type: 'approval:clear' });
      this.postTurnState('idle');
    }
    this.pushTabAttention(true);
    this.pushAgentsState();
  }

  /**
   * Start (or reuse) THIS tab's `auggie --acp`. Hibernated tabs respawn transparently with
   * the retained sessionId. Never starts other tabs.
   */
  async ensureTabTransport(threadId: string): Promise<AcpTransport> {
    await this.ensureStarted();
    if (!this.ready) {
      throw new Error('Auggie ACP is not ready. Click Reload after fixing login/CLI.');
    }
    const state = this.tabSessions.getState(threadId);
    const existing = this.tabSessions.getTransport(threadId);
    if (existing && state?.everSpawned && !state.hibernated) {
      if (existing.isTurning && state && !state.isTurning) {
        // Host already cleared the turn (Stop/disconnect) but the CLI never
        // settled session/prompt — recycle the wedged process so the next send
        // cannot hit a ghost 'Turn already in progress.'.
        acpLog.warn('stranded ACP turn lock; recycling transport', { threadId });
        await existing.stopDead();
      }
      if (!existing.isAlive() && !existing.isTurning) {
        const sessionId =
          state.sessionId ||
          this.resolveThread(threadId)?.nativeSessionId ||
          existing.nativeSessionId;
        acpLog.warn('acp transport dead before send; respawning', { threadId, sessionId });
        await existing.reconnect(sessionId);
      }
      return existing;
    }
    const inflight = this.tabStartPromises.get(threadId);
    if (inflight) return inflight;

    const run = (async () => {
      const options = this.buildTabTransportOptions(threadId);
      this.tabSessions.ensureState({
        tabId: threadId,
        workspaceRoot: options.workspaceRoot,
        title: options.tabTitle,
        sessionId: options.sessionId,
        isReadOnly: this.isTabReadOnly(threadId),
      });
      const transport = await this.tabSessions.startTab(threadId, options);
      this.syncExplicitPathsToTransport(threadId);
      const native = transport.nativeSessionId;
      if (native) {
        this.threads.bindNativeSession(threadId, native);
        this.tabSessions.setSessionId(threadId, native);
        if (threadId === this.activeThreadId) this.activeSessionId = native;
      }
      this.pushTabAttention();
      return transport;
    })();
    this.tabStartPromises.set(threadId, run);
    try {
      return await run;
    } finally {
      this.tabStartPromises.delete(threadId);
    }
  }

  /** Attention flags for tab pills (streaming / approval / read-only). */
  private pushTabAttention(force = false): void {
    for (const id of this.getOpenTabIds()) {
      this.tabSessions.ensureState({
        tabId: id,
        workspaceRoot: this.workspaceRoot() || '',
        title: this.resolveThread(id)?.title,
        isReadOnly: this.isTabReadOnly(id),
      });
    }
    const attention = this.tabSessions.attentionByTab(this.activeThreadId);
    const sig = JSON.stringify(attention);
    if (!force && sig === this.attentionSig) return;
    this.attentionSig = sig;
    this.post({ type: 'tabs:attention', attention });
    this.pushAgentsState();
  }

  /** Restart the active tab's auggie process (+ its MCP servers); session id is retained. */
  async restartActiveAgentAndMcps(): Promise<void> {
    const threadId = this.activeThreadId;
    if (!threadId || (this.draftThread?.id === threadId && !this.tabSessions.getTransport(threadId))) {
      void vscode.window.showInformationMessage('Auggie: no running agent in this tab yet.');
      return;
    }
    if (this.isTabTurning(threadId)) {
      this.post({
        type: 'error:banner',
        message: 'Stop the current turn before restarting the agent.',
        recoverable: true,
      });
      return;
    }
    void vscode.window.setStatusBarMessage('Auggie: Restarting agent…', 2500);
    try {
      await this.ensureStarted();
      this.approvalsByThread.clearThread(threadId);
      this.tabSessions.setPendingApproval(threadId, false);
      // Pick up the latest native session before respawn so softRestart resumes it.
      const nativeId = this.resolveThread(threadId)?.nativeSessionId;
      if (nativeId) this.tabSessions.setSessionId(threadId, resumeTargetForThread(nativeId));
      const options = this.buildTabTransportOptions(threadId);
      this.tabStartPromises.delete(threadId);
      const transport = await this.tabSessions.softRestart(threadId, options);
      this.syncExplicitPathsToTransport(threadId);
      this.tabSessions.setReadOnly(threadId, this.isTabReadOnly(threadId));
      const native = transport.nativeSessionId;
      if (native) {
        this.threads.bindNativeSession(threadId, native);
        this.activeSessionId = native;
      }
      this.post({ type: 'approval:clear' });
      this.syncApprovalsForActiveThread();
      await this.refreshMcp();
      await this.refreshSessions();
      this.pushTabAttention(true);
      this.sweepAndPushLiveTasks(threadId);
      this.postTurnState('idle');
      void vscode.window.setStatusBarMessage('Auggie: Agent restarted', 2500);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.post({ type: 'error:banner', message: `Restart failed: ${message}`, recoverable: true });
      void vscode.window.showErrorMessage(`Auggie restart failed: ${message}`);
    }
  }

  /**
   * Terminate every tab's auggie --acp child (SIGTERM, SIGKILL after 2s),
   * respawn the active tab on its sessionId, and hibernate the rest so the
   * next focus or prompt loads MCP config fresh.
   */
  async restartAllAuggieProcesses(opts?: { announce?: boolean }): Promise<void> {
    await this.ensureStarted();
    const activeId = this.activeThreadId;
    for (const id of this.getOpenTabIds()) {
      this.tabSessions.ensureState({
        tabId: id,
        workspaceRoot: this.workspaceRoot() || '',
        title: this.resolveThread(id)?.title,
        sessionId: resumeTargetForThread(this.resolveThread(id)?.nativeSessionId),
        isReadOnly: this.isTabReadOnly(id),
        permissionMode: this.permissionModeForTab(id),
      });
    }
    const tabs: CliRestartTab[] = this.tabSessions.listStates().map((s) => ({
      tabId: s.tabId,
      active: s.tabId === activeId,
      hasTransport: Boolean(this.tabSessions.getTransport(s.tabId)),
      everSpawned: s.everSpawned,
      sessionId: s.sessionId,
      permissionMode: s.permissionMode,
      pendingQueue: s.pendingQueue,
      changedFilePaths: [...s.changedFiles.keys()],
      explicitlyAllowedPaths: [...s.explicitlyAllowedPaths],
      filesChangedExpanded: s.filesChangedExpanded,
      hibernated: s.hibernated,
    }));
    const plan = planRestartAllAuggie(tabs);
    void vscode.window.setStatusBarMessage('Auggie: Restarting CLI…', 2500);
    try {
      for (const tabId of plan.terminateTabIds) {
        this.tabStartPromises.delete(tabId);
        this.approvalsByThread.clearThread(tabId);
        this.tabSessions.setPendingApproval(tabId, false);
        await this.tabSessions.shutdownTransport(tabId, {
          hibernate: plan.hibernateTabIds.includes(tabId),
        });
      }
      for (const tabId of plan.hibernateTabIds) {
        if (!plan.terminateTabIds.includes(tabId)) {
          await this.tabSessions.shutdownTransport(tabId, { hibernate: true });
        }
      }
      if (plan.respawnTabId) {
        const native = resumeTargetForThread(
          this.resolveThread(plan.respawnTabId)?.nativeSessionId,
        );
        if (native) this.tabSessions.setSessionId(plan.respawnTabId, native);
        this.tabStartPromises.delete(plan.respawnTabId);
        await this.ensureTabTransport(plan.respawnTabId);
        const spawned = this.tabSessions.getTransport(plan.respawnTabId);
        const sid = spawned?.nativeSessionId;
        if (sid) {
          this.threads.bindNativeSession(plan.respawnTabId, sid);
          this.tabSessions.setSessionId(plan.respawnTabId, sid);
          if (plan.respawnTabId === this.activeThreadId) this.activeSessionId = sid;
        }
      }
      const cards = await this.discoverMcpCards(5_000);
      await this.publishMcpStatus(cards);
      this.pushTabAttention(true);
      this.postTurnState('idle');
      if (opts?.announce && activeId) {
        this.post({
          type: 'feed:system',
          tabId: activeId,
          kind: 'notice',
          text: formatMcpRestartNotice(cards),
        });
      }
      this.baselineMcpHash = this.currentMcpHash();
      this.clearExternalMcpBannerState();
      void vscode.window.setStatusBarMessage('Auggie: CLI restarted', 2500);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.post({ type: 'error:banner', message: `Restart failed: ${message}`, recoverable: true });
      void vscode.window.showErrorMessage(`Auggie restart failed: ${message}`);
    }
  }

  private async showMcpStatusCard(): Promise<void> {
    const tabId = this.activeThreadId;
    if (!tabId) return;
    await this.ensureStarted();
    let cards: McpServerCard[] = [];
    try {
      cards = await this.discoverMcpCards(5_000);
      await this.publishMcpStatus(cards);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      cards = [];
      this.post({
        type: 'feed:system',
        tabId,
        kind: 'notice',
        text: `MCP status failed: ${message}`,
      });
      return;
    }
    const lines = cards.length
      ? cards.map((s) => formatMcpServerLine(s)).join('\n')
      : 'No MCP servers configured.';
    this.post({
      type: 'feed:system',
      tabId,
      kind: 'mcp',
      text: lines,
      servers: cards,
    });
  }

  private readMcpSettingsDocs(): { docs: unknown[]; tomlByPath: Record<string, string> } {
    const paths = augmentSettingsPaths(this.workspaceRoot());
    const docs: unknown[] = [];
    const refs = new Set<string>();
    for (const file of [paths.homePath, paths.workspacePath, paths.localPath]) {
      if (!file) continue;
      const doc = readJsoncFile(file);
      if (!doc) continue;
      docs.push(doc);
      for (const ref of collectConfigTomlRefs(doc)) refs.add(ref);
    }
    const tomlByPath: Record<string, string> = {};
    for (const ref of refs) {
      try {
        tomlByPath[ref] = fs.readFileSync(ref, 'utf8');
      } catch {
        // missing config file — skip
      }
    }
    return { docs, tomlByPath };
  }

  private async discoverMcpCards(timeoutMs: number): Promise<McpServerCard[]> {
    const { docs, tomlByPath } = this.readMcpSettingsDocs();
    let cliNames: string[] = [];
    if (this.sessions) {
      try {
        const listed = await this.sessions.listMcpServers(timeoutMs);
        cliNames = listed.map((s) => s.name);
      } catch {
        cliNames = [];
      }
    }
    // Touch source ids so a comment-only toml cannot leak into the card via a raw read.
    for (const toml of Object.values(tomlByPath)) extractActiveTomlSourceIds(toml);
    return buildMcpInventory({ settingsDocs: docs, tomlByPath, cliNames });
  }

  private async publishMcpStatus(cards: McpServerCard[]): Promise<void> {
    const origins = resolveMcpServerOrigins(this.workspaceRoot());
    const sourceIds = cards.flatMap((c) => c.sources);
    this.post({
      type: 'mcp:status',
      label: formatMcpStatusLabel({
        serverNames: cards.map((c) => c.name),
        sourceIds,
      }),
      servers: cards.map((c) => ({
        name: c.name,
        status: 'configured',
        origin: origins.get(c.name),
        transport: c.transport,
        sources: c.sources,
      })),
    });
  }

  /** New draft tab restricted to read-only built-in tools (read, grep, find, ls). */
  async newReadOnlyTask(): Promise<void> {
    // At most one blank draft: refocus an existing read-only draft, otherwise replace a
    // blank writable draft with a read-only one.
    let draft: DraftThreadRecord;
    if (this.draftThread && this.isTabReadOnly(this.draftThread.id)) {
      draft = this.draftThread;
    } else {
      if (this.draftThread) {
        const prev = this.draftThread;
        this.discardDraft(prev.id);
        this.closeTab(prev.id);
      }
      draft = createDraftThread();
      this.draftThread = draft;
      this.markTabReadOnly(draft.id, true);
      draft.title = 'Read-only chat';
    }
    this.persistActiveReview();
    this.syncActiveTabPrefsFromComposer();
    this.activeThreadId = draft.id;
    this.ensureTabOpen(draft.id);
    this.tabSessions.ensureState({
      tabId: draft.id,
      workspaceRoot: this.workspaceRoot() || '',
      title: draft.title,
      isReadOnly: true,
    });
    this.tabSessions.clearChangedFiles(draft.id);
    this.activateTabComposer(draft.id, { forceDefaults: true });
    this.loadTabReview(draft.id);
    this.activeSessionId = undefined;
    this.freshContext = false;
    this.lastRouteReason = undefined;
    this.postReviewFiles(draft.id);
    this.pushThreads();
    this.post({ type: 'thread:show', thread: this.toThreadSummary(draft), freshContext: false });
    this.syncApprovalsForActiveThread();
    this.pushTabAttention(true);
    void vscode.window.setStatusBarMessage('Auggie: New read-only chat', 2500);
    try {
      await this.ensureStarted();
      await this.refreshModels({ applyDefaults: false });
      this.pushComposerPrefsToWebview();
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.post({
        type: 'error:banner',
        message: `Chat UI ready. ACP still down: ${message}`,
        recoverable: true,
      });
    }
    this.postTurnState('idle');
  }

  /** Persist the in-flight (partial) assistant text so a tab switch can repaint it from the store. */
  private flushLiveTurnToStore(threadId: string): void {
    if (!this.isTabTurning(threadId)) return;
    const ctx = this.tabTurns.get(threadId);
    if (!ctx?.turnId) return;
    const steps = [...ctx.steps.values()];
    if (!ctx.assistant.trim() && steps.length === 0) return;
    if (this.draftThread?.id === threadId) return;
    this.threads.upsertAssistant(
      threadId,
      ctx.turnId,
      ctx.narration.trim() || (ctx.activityNotes.length ? '' : ctx.assistant),
      {
        model: ctx.model,
        effort: ctx.effort,
        routeReason: ctx.routeReason,
        routeProfile: ctx.routeProfile,
        steps: steps.length ? steps : undefined,
        activityNotes: ctx.activityNotes.length ? ctx.activityNotes : undefined,
        costLabel: ctx.costLabel,
      },
    );
  }

  workspaceRoot(): string | undefined {
    return vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
  }

  private async ensureStarted(): Promise<void> {
    if (this.ready) {
      return;
    }
    if (this.startPromise) {
      await this.startPromise;
      return;
    }
    if (!vscode.workspace.isTrusted) {
      this.post({
        type: 'error:banner',
        message:
          'This workspace is untrusted. Trust the folder in VS Code before starting Auggie ACP.',
        recoverable: true,
      });
      return;
    }
    const root = this.workspaceRoot();
    if (!root) {
      this.post({
        type: 'error:banner',
        message: 'Open a folder or workspace so Auggie can bind to your code.',
        recoverable: true,
      });
      return;
    }
    this.startPromise = this.startClient(root);
    try {
      await this.startPromise;
    } finally {
      this.startPromise = undefined;
    }
  }

  private async startClient(root: string): Promise<void> {
    try {
      this.readSettingsIntoState();
      const cfg = vscode.workspace.getConfiguration('auggieChat');
      const auggiePath = cfg.get<string>('auggiePath') || 'auggie';

      this.sessions = new SessionService(root, auggiePath);
      this.review?.dispose();
      this.review = new WorkspaceReview(root);
      this.review.setOnChange((files) => {
        this.persistReviewOwner();
        const owner = this.reviewOwnerTabId || this.activeThreadId;
        this.postReviewFiles(owner, files);
      });
      this.review.setOnForeignDiskChange((key, after) => {
        this.refreshForeignTrackedPath(key, after);
      });
      this.review.setOnDirtyConflict(({ path: rel, absPath }) => {
        void this.notifyDirtyEditorConflict(rel, absPath);
      });
      // Named Specialist Bots: merged ~/.augment/bots + .augment/bots, hot-reloaded.
      this.botRegistry = new BotRegistry({ workspaceRoot: root });
      this.watchBotDirs();
      this.pushAgentsState();
      // Reload only restores this VS Code session's in-memory map — never disk.
      if (this.activeThreadId) {
        this.loadTabReview(this.activeThreadId);
      }

      await this.refreshModels({ applyDefaults: true });

      this.threads.pruneEmpty();
      if (!this.activeThreadId) {
        const existing = this.threads.listHistory()[0];
        if (existing) {
          this.activeThreadId = existing.id;
        } else {
          const draft = createDraftThread();
          this.draftThread = draft;
          this.activeThreadId = draft.id;
          this.ensureTabOpen(draft.id);
        }
      }
      const activeThread = this.resolveThread(this.activeThreadId);
      // Only resume a real native target (UUID or non-empty session file).
      // Empty pin files caused Auggie to continue the workspace's last session.
      const resumeTarget = resumeTargetForThread(activeThread?.nativeSessionId);
      this.activeSessionId = resumeTarget;

      // Lazy ACP: per-tab transports start on first use (ensureTabTransport) — never a
      // single global start for every tab.
      if (this.activeThreadId && this.activeSessionId) {
        this.threads.bindNativeSession(this.activeThreadId, this.activeSessionId);
      }
      this.ready = true;
      this.pushThreads();
      const active = this.resolveThread(this.activeThreadId);
      if (active) {
        this.post({
          type: 'thread:show',
          thread: this.toThreadSummary(active),
          freshContext: this.freshContext,
        });
      }
      await this.refreshSessions();
      await this.refreshMcp();
      this.postTurnState('idle');
      // Non-blocking npm registry check — never delays or fails startup.
      void this.refreshCliVersionStatus({ force: false });
    } catch (err) {
      this.ready = false;
      const message = err instanceof Error ? err.message : String(err);
      this.post({ type: 'error:banner', message, recoverable: true });
      void this.refreshCliVersionStatus({ force: false });
    }
  }

  private async onMessage(msg: WebviewToHostMessage): Promise<void> {
    try {
      switch (msg.type) {
        case 'turn:send':
          await this.handleSend(msg);
          break;
        case 'turn:retryStronger':
          await this.retryStronger();
          break;
        case 'session:stats':
          await this.showSessionStats();
          break;
        case 'clipboard:write':
          await vscode.env.clipboard.writeText(String(msg.text || ''));
          break;
        case 'mcp:restartDismiss':
          this.acknowledgeMcpConfig();
          break;
        case 'mcp:restartContinue':
          if (msg.external) {
            await this.restartAllAuggieProcesses({ announce: true });
            this.acknowledgeMcpConfig();
            break;
          }
          await this.restartActiveAgentAndMcps();
          if (this.activeThreadId) {
            const st = this.tabSessions.getState(this.activeThreadId);
            if (st) st.mcpConfigDirty = false;
            if (st && st.pendingQueue.length > 0) {
              this.post({ type: 'queue:drain', tabId: this.activeThreadId });
            } else {
              await this.tabSessions.getTransport(this.activeThreadId)?.sendTurn(
                `mcp-continue-${Date.now()}`,
                'Continue',
              );
            }
          }
          break;
        case 'queue:action':
          await this.handleQueueAction(msg.tabId, msg.action);
          break;
        case 'draft:update':
          if (msg.text) {
            this.composerDrafts.save(msg.tabId, {
              text: msg.text,
              selectionStart: msg.selectionStart,
              selectionEnd: msg.selectionEnd,
            });
          } else {
            this.composerDrafts.clear(msg.tabId);
          }
          this.post({
            type: 'draft:state',
            tabId: msg.tabId,
            text: msg.text,
            selectionStart: msg.selectionStart,
            selectionEnd: msg.selectionEnd,
            source: msg.source,
          });
          break;
        case 'draft:request':
          for (const [tabId, draft] of this.composerDrafts.draftsByTabId) {
            this.post({ type: 'draft:state', tabId, ...draft });
          }
          for (const tab of this.tabSessions.listStates()) this.pushQueueState(tab.tabId);
          break;
        case 'turn:stop': {
          // Stop only the visible tab's turn — other tabs keep running.
          const stopId = msg.tabId || this.activeThreadId;
          for (const [requestId, waiter] of [...this.elicitationWaiters]) {
            if (waiter.tabId && stopId && waiter.tabId !== stopId) continue;
            waiter.resolve({ action: 'cancel' });
            this.elicitationWaiters.delete(requestId);
            this.post({ type: 'elicitation:clear', requestId });
          }
          const tabTransport = stopId ? this.tabSessions.getTransport(stopId) : undefined;
          if (stopId) {
            this.approvalsByThread.clearThread(stopId);
            this.tabSessions.setPendingApproval(stopId, false);
          }
          tabTransport?.cancelAllPendingPermissions();
          if (stopId) {
            const queueState = this.tabSessions.getState(stopId);
            if (queueState && queueState.pendingQueue.length) {
              queueState.queuePaused = true;
              this.pushQueueState(stopId);
            }
            this.resetTurnState(stopId);
            this.resetTabAfterDisconnect(stopId, { killChildren: true });
          }
          this.postTurnState('idle');
          if (tabTransport && stopId) {
            // Graceful session/cancel first; a CLI that ignores it inside 1500ms
            // is SIGTERM→SIGKILLed and the tab hibernated so the next send
            // respawns a clean auggie --acp on the same sessionId.
            const stopping = (async () => {
              try {
                if (tabTransport.isAlive()) await tabTransport.stopAndRecycle();
                else await tabTransport.stopDead();
                if (!tabTransport.isAlive()) {
                  const st = this.tabSessions.getState(stopId);
                  if (st && !st.hibernated) await this.tabSessions.hibernate(stopId);
                }
              } catch {
                // Stop is best-effort; the turn lock is already cleared.
              }
            })();
            this.pendingStops.set(stopId, stopping);
            void stopping.finally(() => {
              if (this.pendingStops.get(stopId) === stopping) this.pendingStops.delete(stopId);
            });
          }
          if (stopId) {
            const stopped = this.tabSessions.getState(stopId);
            if (stopped) stopped.wasInterrupted = true;
            const ctx = this.turnCtx(stopId);
            await this.attributeReview(stopId, async () => {
              await this.review?.endTurn([...ctx.editPaths]);
            });
            ctx.editPaths.clear();
            this.finalizeAssistantTurn(stopId);
            this.resetTurnState(stopId);
            this.sweepAndPushLiveTasks(stopId);
            await this.runPendingPlanRestart(stopId);
          }
          this.post({ type: 'approval:clear' });
          this.syncApprovalsForActiveThread();
          this.post({ type: 'composer:hint' });
          this.pushTabAttention();
          this.postTurnState('idle');
          break;
        }
        case 'agent:restart':
          await this.restartActiveAgentAndMcps();
          break;
        case 'agent:restartAll':
          await this.restartAllAuggieProcesses({ announce: true });
          break;
        case 'review:expanded': {
          const tabId = this.activeThreadId;
          if (tabId) this.tabSessions.setFilesChangedExpanded(tabId, Boolean(msg.expanded));
          break;
        }
        case 'thread:newReadOnly':
          await this.newReadOnlyTask();
          break;
        case 'worktree:new':
          await this.newWorktreeTab();
          break;
        case 'view:ready':
          this.hydrateView(this.agentsPanel && !this.view ? 'panel' : 'sidebar');
          if (this.agentsPanel) this.hydrateView('panel');
          break;
        case 'agentsPanel:open':
          this.openAgentsPanel();
          break;
        case 'agents:quickSwitch':
          await this.quickSwitchAgent();
          break;
        case 'agents:new':
          if (msg.kind === 'worktree') await this.newWorktreeTab();
          else if (msg.kind === 'readonly') await this.newReadOnlyTask();
          else await this.newTask();
          break;
        case 'agents:openSubagent':
          await this.openSubagentFromRail(msg.tabId, msg.agentId);
          break;
        case 'agents:action':
          await this.handleAgentRailAction(msg.tabId, msg.action);
          break;
        case 'agents:recent':
          await this.pushRecentSessions();
          break;
        case 'agents:resume':
          await this.resumeCliSessionInNewTab(msg.sessionId, msg.title);
          this.pushAgentsState();
          break;
        case 'bot:open':
          await this.openBotChat(msg.botId);
          break;
        case 'bot:new':
          await this.createBotFromTemplatePicker();
          break;
        case 'bot:action':
          await this.handleBotAction(msg.botId, msg.action);
          break;
        case 'bot:handoff':
          await this.startBotHandoff(msg.threadId);
          break;
        case 'bot:handoffSend':
          await this.dispatchBotHandoff({
            botId: msg.botId,
            text: msg.text,
            sourceThreadId: msg.sourceThreadId,
          });
          break;
        case 'worktree:action':
          await this.handleWorktreeAction(msg.tabId, msg.action);
          break;
        case 'preview:openDiff':
          await this.handleReviewOpenDiff(msg.path, Boolean(msg.beside));
          break;
        case 'review:openDiffBeside':
          await this.handleReviewOpenDiff(msg.path, true);
          break;
        case 'preview:openImage': {
          const filePath = String(msg.filePath || '');
          if (filePath && fs.existsSync(filePath)) {
            await vscode.commands.executeCommand('vscode.open', vscode.Uri.file(filePath), {
              preview: true,
              viewColumn: vscode.ViewColumn.Beside,
            });
          }
          break;
        }
        case 'history:browse':
          await this.browseCliSessions();
          break;
        case 'bubble:editFork':
          await this.editAndFork(msg.text, msg.threadId, msg.userIndex);
          break;
        case 'rewind:request':
          await this.handleRewindRequest(msg);
          break;
        case 'rewind:confirm':
          await this.handleRewindConfirm(msg);
          break;
        case 'rewind:cancel':
          this.pendingRewinds.delete(msg.threadId || this.activeThreadId || '');
          this.post({ type: 'rewind:clear', threadId: msg.threadId || this.activeThreadId });
          break;
        case 'plan:toggle':
          await this.setPlanMode(msg.tabId || this.activeThreadId, msg.enabled);
          break;
        case 'plan:approve':
          await this.approvePlanForTab(msg.tabId || this.activeThreadId);
          break;
        case 'context:insert':
          await this.insertContextProvider(msg.provider);
          break;
        case 'elicitation:respond':
          this.respondElicitation(msg.requestId, msg.action, msg.content);
          break;
        case 'tool:approve':
          await this.handleToolApprove(msg.callId, msg.decision, msg.toolName, {
            mcpSessionKey: msg.mcpSessionKey,
            mcpRuleName: msg.mcpRuleName,
          });
          break;
        case 'liveTask:expanded': {
          const tabId = msg.tabId || this.activeThreadId;
          if (!tabId) break;
          const tab = this.tabSessions.getState(tabId);
          if (tab) tab.liveTaskExpanded = Boolean(msg.expanded);
          this.publishLiveTask(tabId, { snapshot: true });
          break;
        }
        case 'subscribeSubagentOutput':
          this.subscribeSubagentOutput(msg.tabId, msg.agentId);
          break;
        case 'unsubscribeSubagentOutput':
          this.disposeSubagentTails(msg.tabId, msg.agentId);
          break;
        case 'subagent:openFile':
          await this.openSubagentOutputFile(msg.filePath);
          break;
        case 'session:action':
          await this.handleSession(msg.op, msg.sessionId);
          break;
        case 'thread:action':
          await this.handleThreadAction(msg.op, msg.threadId, msg.title);
          if (msg.op === 'open') this.replayElicitations(msg.threadId);
          break;
        case 'settings:action':
          await this.handleSettingsAction(msg);
          break;
        case 'review:action':
          await this.handleReview(msg.op, msg.paths);
          break;
        case 'mcp:action':
          await this.handleMcp(msg.op);
          break;
        case 'files:search':
          await this.ensureStarted();
          this.post({
            type: 'files:results',
            files: await this.searchMentionFiles(msg.query),
            requestId: msg.requestId,
          });
          break;
        case 'files:pick':
          await this.handleFilesPick();
          break;
        case 'terminal:focus':
          // Never auto-spawn per-command tabs. With a callId, open that replay
          // only for an explicit focus request; otherwise focus the shared Log.
          if (msg.callId?.trim()) {
            this.terminals.openCommandTerminal(msg.callId.trim());
          } else {
            this.terminals.showLogTerminal(false);
          }
          break;
        case 'openCommandTerminal':
          if (msg.terminalId?.trim()) {
            this.terminals.openCommandTerminal(msg.terminalId.trim());
          }
          break;
        case 'openStallTerminal':
          if (msg.terminalId?.trim()) {
            this.terminals.openInteractiveForStall(msg.terminalId.trim());
          }
          break;
        case 'openMcpLog':
          if (msg.toolCallId?.trim()) {
            this.terminals.openMcpLog(msg.toolCallId.trim());
          }
          break;
        case 'terminal:showLog':
          this.terminals.showLogTerminal(false);
          break;
        case 'openAttachment':
          await this.handleOpenAttachment(msg.filePath);
          break;
        case 'attach:quick':
          await this.handleAttachQuick(msg);
          break;
        case 'review:openDiff':
          await this.handleReviewOpenDiff(msg.path);
          break;
        case 'stagePastedImage':
          this.handleStagePastedImage(msg);
          break;
        case 'stageDroppedFiles':
          this.handleStageDroppedFiles(msg);
          break;
        case 'attachment:remove':
          this.handleAttachmentRemove(msg);
          break;
        case 'terminal:handoff':
          await this.handleTerminalHandoff(msg.activeTabId);
          break;
        case 'terminal:refresh':
          await this.refreshAfterTerminalHandoff(this.activeThreadId);
          break;
        case 'tab:focus':
          this.syncActiveTabId(msg.threadId);
          this.tabSessions.touch(msg.threadId);
          this.pushQueueState(msg.threadId);
          const focusedDraft = this.composerDrafts.get(msg.threadId);
          this.post({ type: 'draft:state', tabId: msg.threadId, ...focusedDraft });
          void this.drainQueueForTab(msg.threadId);
          this.pushTabAttention();
          this.pushLiveTaskState(msg.threadId);
          this.syncErrorBannerForActiveTab();
          this.replayElicitations(msg.threadId);
          void this.refreshStats().then(() =>
            this.postTurnState(this.isTabTurning(this.activeThreadId) ? 'running' : 'idle'),
          );
          break;
        case 'slash:list':
          await this.pushSlashCommands();
          break;
        case 'slash:action':
          await this.handleSlashAction(msg.action, msg.action === 'terminal' ? this.activeThreadId : undefined);
          break;
        case 'config:set':
          await this.handleConfigSet(msg);
          break;
        default:
          break;
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.post({ type: 'error:banner', message, recoverable: true });
      this.sweepAndPushLiveTasks(this.activeThreadId);
      this.postTurnState('idle');
    }
  }

  private async handleSend(
    msg: Extract<WebviewToHostMessage, { type: 'turn:send' }>,
    opts?: { delegationInternal?: boolean },
  ): Promise<void> {
    const requestedTab = msg.tabId && (this.tabSessions.getState(msg.tabId) || this.resolveThread(msg.tabId) || this.draftThread?.id === msg.tabId)
      ? msg.tabId
      : undefined;
    if (requestedTab) {
      this.clearComposerDraftAndBroadcast(requestedTab);
    } else if (this.activeThreadId) {
      this.clearComposerDraftAndBroadcast(this.activeThreadId);
    }
    const sendTab = requestedTab || this.activeThreadId;
    // A human (non-delegation) send resets the auto-return loop streak.
    if (sendTab && !opts?.delegationInternal) {
      const st = this.tabSessions.getState(sendTab);
      if (st?.delegationReturnStreak) st.delegationReturnStreak = 0;
    }
    // Credit safety: local GUI slash actions never reach ACP session/prompt.
    const leading = parseLeadingSlashCommand(msg.text || '');
    if (
      leading &&
      (leading.name.toLowerCase() === 'refresh-models' || leading.name.toLowerCase() === 'update-models')
    ) {
      await this.refreshModelsGuide(leading.rest);
      return;
    }
    if (leading && leading.name.toLowerCase() === 'worktree') {
      await this.newWorktreeTab(leading.rest);
      return;
    }
    if (leading && leading.name.toLowerCase() === 'bot') {
      await this.openBotPicker(leading.rest);
      return;
    }
    // `@bot:<name> <task>` delegates to another bot (1-hop cap enforced inside).
    const botMention = parseBotMention(msg.text);
    if (botMention) {
      await this.handleBotMention(botMention, sendTab);
      return;
    }
    if (leading && isLocalSlashAction(leading.name)) {
      const action = routeLocalSlash(leading.name);
      if (action === 'restart-mcp') {
        await this.restartAllAuggieProcesses({ announce: true });
        return;
      }
      if (action === 'mcp') {
        await this.showMcpStatusCard();
        return;
      }
      if (action) {
        await this.handleSlashAction(action, this.activeThreadId);
      }
      return;
    }

    const submitId = String(msg.submitId || '').trim();
    if (submitId) {
      if (this.recentSubmitIds.has(submitId)) {
        return;
      }
      this.recentSubmitIds.add(submitId);
      if (this.recentSubmitIds.size > 64) {
        const first = this.recentSubmitIds.values().next().value;
        if (first) this.recentSubmitIds.delete(first);
      }
    }

    const discovered = expandDiscoveredInvocation(
      msg.text || '',
      discoverCommandsFromDisk(this.workspaceRoot()),
    );
    this.oneTurnModel = discovered.matched
      ? oneTurnModelOverride(discovered.model, this.catalog.models.map((model) => model.id))
      : undefined;
    if (discovered.matched) {
      msg = { ...msg, text: discovered.text };
    }
    msg = { ...msg, text: await this.expandContextProviders(msg.text || '') };

    // Sending in a tab clears that tab's Terminal handoff banner.
    this.clearTerminalHandoffForTab(sendTab);

    await this.ensureStarted();
    // Only THIS tab may block its own send — other tabs run concurrently.
    if (!this.ready || this.isTabBusy(sendTab)) {
      this.post({
        type: 'error:banner',
        message: this.ready
          ? this.approvalsByThread.listForThread(sendTab ?? '').length > 0
            ? 'This tab is awaiting approval — respond or stop it first.'
            : 'Turn already in progress in this tab.'
          : 'Auggie is not ready yet.',
        recoverable: true,
      });
      return;
    }

    if (!sendTab) {
      await this.newTask();
    }
    const threadId = sendTab || this.activeThreadId;
    if (!threadId) {
      this.post({
        type: 'error:banner',
        message: 'No active chat tab.',
        recoverable: true,
      });
      return;
    }
    // Claim the tab immediately so a racing second send in the SAME tab is rejected.
    this.tabSessions.ensureState({
      tabId: threadId,
      workspaceRoot: this.workspaceRoot() || '',
      title: this.resolveThread(threadId)?.title,
      sessionId: resumeTargetForThread(this.resolveThread(threadId)?.nativeSessionId),
      isReadOnly: this.isTabReadOnly(threadId),
      permissionMode: this.permissionModeForTab(threadId),
    });
    this.tabSessions.setTurning(threadId, true);
    this.pushTabAttention();
    let tabTransport: AcpTransport;
    try {
      if (threadId === this.activeThreadId) await this.promoteDraftIfNeeded();
      this.recordOutgoingUserMessage(threadId, msg);
      this.pendingUserRecord.add(threadId);
      this.clearTabErrorBanner(threadId);
      // A Stop recycle may still be killing the wedged CLI — wait for it so the
      // next prompt never collides with a zombie `session/prompt`.
      const pendingStop = this.pendingStops.get(threadId);
      if (pendingStop) await pendingStop.catch(() => undefined);
      tabTransport = await this.ensureTabTransport(threadId);
      if (!tabTransport.isAlive()) {
        const sessionId = this.resolveThread(threadId)?.nativeSessionId || this.tabSessions.getState(threadId)?.sessionId;
        await tabTransport.reconnect(sessionId);
      }
    } catch (err) {
      this.resetTurnState(threadId);
      this.resetTabAfterDisconnect(threadId);
      this.pushTabAttention();
      this.sweepAndPushLiveTasks(threadId);
      throw err;
    }
    try {
      await this.runSendTurn(msg, threadId, tabTransport);
    } finally {
      // Safety net for early returns / throws (the happy path already cleared it).
      this.resetTurnState(threadId);
      this.pushTabAttention();
      this.sweepAndPushLiveTasks(threadId);
      await this.runPendingPlanRestart(threadId);
      const disconnect = this.disconnectErrors.get(threadId);
      if (disconnect) {
        this.disconnectErrors.delete(threadId);
        this.resetTabAfterDisconnect(threadId);
      }
      void this.drainQueueForTab(threadId);
    }
  }

  private async runSendTurn(
    msg: Extract<WebviewToHostMessage, { type: 'turn:send' }>,
    threadId: string,
    tabTransport: AcpTransport,
  ): Promise<void> {

    // Pre-send drift guard: if CLI/TUI appended to `.jsonl` since last sync, rehydrate
    // + recycle ACP BEFORE session/prompt so we chain onto the newest parentId.
    try {
      if (await this.tabJsonlDrifted(threadId)) {
        await this.syncTabFromDisk(threadId, {
          recycleAcp: true,
          reason: 'pre_send_drift',
          clearHandoffBanner: true,
        });
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      acpLog.warn('pre_send_drift sync failed', { threadId, message });
      this.post({
        type: 'error:banner',
        message: `Session sync before send failed: ${message}`,
        recoverable: true,
        restoreComposerText: msg.text,
      });
      return;
    }

    // Refresh catalog occasionally so router validation stays current.
    if (this.catalog.models.length === 0) {
      await this.refreshModels();
    }

    // Prefer the active tab's stored prefs; webview payload can refine for this send.
    // Auto profiles stay as the tab selection — never overwrite with a concrete id here.
    if (msg.manualModel?.trim()) {
      this.activeModel = msg.manualModel.trim();
    }
    const selection = (msg.manualModel || this.activeModel || '').trim();
    const autoProfile = normalizeAutoProfile(selection);
    // Manual effort stays stored on the tab; Auto never overwrites it with router advice.
    const effort = normalizeStoredEffort(
      autoProfile
        ? this.openTabPrefs.get(threadId)?.effort ?? this.activeEffort
        : msg.thinkingEffort ?? this.activeEffort ?? this.readConfiguredEffort(),
    );
    this.activeEffort = effort;
    this.syncActiveTabPrefsFromComposer();

    const tabPrefs = this.openTabPrefs.get(threadId);
    const runtimeCfg = this.readRouterRuntimeConfig();
    // Pending selections belong to the visible composer, never a background queued send.
    const selectionAtts =
      threadId === this.activeThreadId ? this.pendingSelectionAttachments.slice() : [];
    const selectionTokens = selectionAtts.reduce((sum, a) => sum + a.estimatedTokens, 0);
    const routerTelemetry = this.buildRouterTelemetry({
      attachedFiles: msg.attachedFiles,
      previousTier: autoProfile ? tabPrefs?.lastRoutedTier : undefined,
      estimatedAttachmentTokens: selectionTokens,
    });
    // Include selection slice text in the routed prompt (chip paths stay UI-only).
    const selectionBlocks = selectionAtts.map(formatSelectionPromptBlock);
    const routePrompt = [msg.text, ...selectionBlocks].filter(Boolean).join('\n\n');

    const commandModel = this.oneTurnModel;
    this.oneTurnModel = undefined;
    const overrideModel = commandModel
      ? this.catalog.models.find(
          (model) =>
            model.id.replace(/^augment\//i, '').toLowerCase() ===
            commandModel.replace(/^augment\//i, '').toLowerCase(),
        )?.id
      : undefined;
    let decision = this.router.resolveBeforeTurn({
      prompt: routePrompt,
      attachedFiles: msg.attachedFiles,
      currentModel: overrideModel || this.activeModel,
      manualModel: overrideModel || selection,
      // Router may advise effort; composer stored effort stays untouched on Auto tabs.
      thinkingEffort: autoProfile ? undefined : effort,
      contextPercent: this.contextPct ?? 0,
      turnIndex: autoProfile ? tabPrefs?.autoTurnIndex ?? 0 : 0,
      previousRoutedModelId: autoProfile ? tabPrefs?.lastRoutedModelId : undefined,
      previousRoutedProfile: autoProfile ? tabPrefs?.lastRoutedProfile : undefined,
      hasImages: detectHasImages(msg.attachedFiles, msg.text),
      stickinessEnabled: runtimeCfg.stickinessEnabled,
      exclusions: runtimeCfg.exclusions,
      fallbackModelId: this.catalog.defaultModelId,
      telemetry: routerTelemetry,
    });

    const tabStateForPrompt = this.tabSessions.getState(threadId);
    if (tabStateForPrompt && !msg.continuation) {
      const reset = noteManualUserPrompt(tabStateForPrompt);
      tabStateForPrompt.consecutiveAutoRestarts = reset.consecutiveAutoRestarts;
      tabStateForPrompt.wasInterrupted = false;
    }
    const adaptive = this.applyAdaptiveAutoRoute(
      threadId,
      msg.text,
      decision,
      autoProfile,
      detectHasImages(msg.attachedFiles, msg.text),
      Boolean(msg.retryStronger),
      msg.attachedFiles?.length ?? 0,
    );
    decision = adaptive.decision;
    msg = { ...msg, text: adaptive.promptText };

    if (overrideModel && decision.model !== overrideModel) {
      decision = {
        ...decision,
        model: overrideModel,
        reason: `${decision.reason || ''} · command model override`.trim(),
      };
    }

    const gate = evaluateSendRouteDecision(decision);
    if (gate.abort) {
      if (gate.allExcluded) {
        acpLog.warn('router.blocked', {
          excludedVendors: runtimeCfg.exclusions?.excludedVendors ?? [],
          excludedModels: runtimeCfg.exclusions?.excludedModels ?? [],
          catalogCount: this.catalog.models.length,
          profile: autoProfile || selection,
        });
      }
      this.post({
        type: 'error:banner',
        message: gate.error || 'Unable to route this turn.',
        recoverable: true,
        restoreComposerText: msg.text,
        openSettings: Boolean(gate.openSettings),
        resetExclusions: Boolean(gate.allExcluded),
      });
      this.pushComposerExclusionHint();
      return;
    }

    // Before session/prompt: apply resolved concrete model via set_config_option.
    // Auto: live model only; thought_level applied only when ACP advertises it (no respawn).
    const thinkingForAcp = autoProfile
      ? decision.thinking || undefined
      : decision.thinking || effort || undefined;
    let switchResult = await tabTransport.setModelBeforeTurn(
      decision.model,
      thinkingForAcp,
      {
        allowRespawn: autoProfile ? false : !decision.liveSwitchOnly,
        persistThinkingHint: !autoProfile,
      },
    );
    if (
      autoProfile &&
      !switchResult.switched &&
      decision.model &&
      isModelUnauthorizedError(`${switchResult.error || ''} ${switchResult.reason || ''}`)
    ) {
      this.markOrgDisabled(decision.model);
      const { models } = this.currentRegistry();
      const fallback = nextFallbackAfterDisabled(
        models,
        decision.model,
        this.readAutoRoutingSettings().preferredFamily,
      );
      if (fallback) {
        const retrySwitch = await tabTransport.setModelBeforeTurn(
          fallback.acpValue,
          thinkingForAcp,
          { allowRespawn: false, persistThinkingHint: false },
        );
        if (retrySwitch.switched) {
          decision = {
            ...decision,
            model: fallback.acpValue,
            reason: `${decision.reason || ''} · org-disabled fallback`.trim(),
          };
          switchResult = retrySwitch;
        }
      }
    }
    // Keep the tab on Auto when routing; only pin concrete picks into activeModel.
    if (!autoProfile) {
      this.activeModel = decision.model;
      if (decision.thinking != null) {
        this.activeEffort = normalizeStoredEffort(decision.thinking);
      }
    } else {
      this.activeModel = autoProfile;
      // Preserve stored manual effort — never replace with router advisory / "auto".
      this.activeEffort = effort;
      const routedTier =
        decision.tier === 1 || decision.tier === 2 || decision.tier === 3 || decision.tier === 4
          ? decision.tier
          : classifyOneModel(decision.model).tier;
      this.openTabPrefs.update(threadId, {
        lastRoutedModelId: decision.model,
        lastRoutedProfile: autoProfile,
        lastRoutedTier: routedTier,
        autoTurnIndex: (tabPrefs?.autoTurnIndex ?? 0) + 1,
        effort,
      });
      {
        const excl = this.readRouterRuntimeConfig().exclusions;
        const classified = classifyModelCatalog(
          this.catalog.models.map((m) => m.id),
          Object.fromEntries(this.catalog.models.map((m) => [m.id, m.label])),
        );
        const candidates = filterCatalogForAuto(classified, excl);
        acpLog.info('router.decision', {
          profile: autoProfile,
          resolvedModel: decision.model,
          tier: decision.tier,
          complexity: decision.complexity,
          stickyReused: Boolean(decision.stickyReused),
          escalated: Boolean(decision.escalated),
          failover: Boolean(decision.failover),
          thoughtApplied: Boolean(switchResult.thoughtApplied),
          reason: decision.reason,
          excludedVendors: excl?.excludedVendors ?? [],
          excludedModels: excl?.excludedModels ?? [],
          candidateCount: candidates.length,
        });
      }
    }
    if (switchResult.respawned) {
      acpLog.warn('model switch used ACP respawn', switchResult);
    }
    this.syncActiveTabPrefsFromComposer();
    // Always bind THIS tab's permission mode — never the active composer's global mirror.
    const sendPerm = this.tabSessions.getState(threadId)?.worktreeUnresolved
      ? 'assisted'
      : this.openTabPrefs.get(threadId)?.permissionMode ??
        this.tabSessions.getState(threadId)?.permissionMode ??
        this.permissionPreset;
    await tabTransport.setPermissionPreset(sendPerm);
    this.tabSessions.setPermissionMode(threadId, sendPerm);

    this.lastRouteReason = decision.reason;
    this.lastResolvedModelId = decision.model;
    this.lastRouteProfile = decision.profileLabel;
    this.lastThoughtApplied = Boolean(switchResult.thoughtApplied);
    // Badge effort: only the level that ACP actually applied (never over-promise).
    this.lastBadgeEffort = switchResult.thoughtApplied
      ? normalizeStoredEffort(thinkingForAcp || effort)
      : undefined;
    const turnId = `turn-${Date.now()}`;
    const turn = newTabTurnCtx(turnId);
    turn.model =
      this.lastResolvedModelId ||
      (isVirtualAutoModel(this.activeModel) ? undefined : this.activeModel);
    turn.effort = this.lastThoughtApplied
      ? this.lastBadgeEffort
      : isVirtualAutoModel(this.activeModel)
        ? undefined
        : this.activeEffort || undefined;
    turn.routeReason = this.lastRouteReason;
    turn.routeProfile = this.lastRouteProfile;
    // A background queued send borrowed the composer fields; hand them back before the turn runs.
    if (this.backgroundSendTabs.has(threadId)) this.restoreActiveComposerPrefs(threadId);
    this.tabTurns.set(threadId, turn);
    this.tabSessions.setTurning(threadId, true);
    this.queueDraining.delete(threadId);
    this.pushTabAttention();

    // Snapshot on-disk baselines before Auggie runs (never dirty TextDocument buffers).
    const root = this.workspaceRoot();
    const selectionChips = new Set(selectionAtts.map((a) => a.chip));
    const attachedAbs = msg.attachedFiles
      .map((f) => f.trim().replace(/^@/, ''))
      .filter(Boolean)
      .filter((f) => !selectionChips.has(f))
      .map((f) => resolveAttachmentPath(f, root));
    const messageAttachments = attachedAbs.map((filePath, i) => {
      const name = path.basename(filePath);
      const kind: 'image' | 'file' = /\.(png|jpe?g|gif|webp|bmp|svg)$/i.test(name)
        ? 'image'
        : 'file';
      return {
        id: `att-${turnId}-${i}`,
        path: filePath,
        name,
        kind,
      };
    });
    this.recordOutgoingUserMessage(threadId, msg, { turnId, attachments: messageAttachments });
    this.pushThreads();
    await this.attributeReview(threadId, async () => {
      await this.review?.startTurn({ attachedPaths: attachedAbs });
    });
    this.maybeHintUnsavedActiveEditor();
    this.postTurnState('running', decision.reason, threadId);

    // User text + @-file references only — never assemble system prompts.
    tabTransport.setAttachedReadAllowlist(attachedAbs);
    for (const p of attachedAbs) this.rememberExplicitPath(threadId, p);
    this.syncExplicitPathsToTransport(threadId);

    const attachments = msg.attachedFiles
      .map((f) => f.trim())
      .filter(Boolean)
      .filter((f) => !selectionChips.has(f.replace(/^@/, '')))
      .map((f) => (f.startsWith('@') ? f : `@${f}`));
    const prompt = [msg.text.trim(), ...selectionBlocks, ...attachments]
      .filter(Boolean)
      .join('\n');
    this.pendingSelectionAttachments = this.pendingSelectionAttachments.filter(
      (att) => !selectionAtts.includes(att),
    );

    const expectedSessionId = this.resolveThread(threadId)?.nativeSessionId;
    try {
      await tabTransport.sendTurn(turnId, prompt, { expectedSessionId });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      let orgFallbackRetried = false;
      if (autoProfile && isModelUnauthorizedError(message) && decision.model) {
        this.markOrgDisabled(decision.model);
        const fallback = nextFallbackAfterDisabled(
          this.currentRegistry().models,
          decision.model,
          this.readAutoRoutingSettings().preferredFamily,
        );
        if (fallback && !this.turnCtx(threadId).hasAssistantText) {
          const fallbackSwitch = await tabTransport.setModelBeforeTurn(fallback.acpValue, thinkingForAcp, {
            allowRespawn: false,
            persistThinkingHint: false,
          });
          if (fallbackSwitch.switched) {
            try {
              await tabTransport.sendTurn(turnId, prompt, { expectedSessionId });
              decision = { ...decision, model: fallback.acpValue };
              orgFallbackRetried = true;
            } catch {
              orgFallbackRetried = false;
            }
          } else if (isModelUnauthorizedError(`${fallbackSwitch.error || ''} ${fallbackSwitch.reason || ''}`)) {
            this.markOrgDisabled(fallback.acpValue);
          }
        }
      }
      const failoverDecision = orgFallbackRetried ? undefined : await this.maybeFailoverAndRetry({
        autoProfile,
        threadId,
        turnId,
        prompt,
        routePrompt,
        msgText: msg.text,
        attachedFiles: msg.attachedFiles,
        effort,
        expectedSessionId,
        failedModelId: decision.model,
        errorMessage: message,
        baseTelemetry: routerTelemetry,
        runtimeCfg,
      });
      if (failoverDecision) {
        decision = failoverDecision;
        this.lastRouteReason = decision.reason;
        this.lastResolvedModelId = decision.model;
        turn.model = decision.model;
        turn.routeReason = decision.reason;
      } else if (!orgFallbackRetried) {
        acpLog.warn('sendTurn blocked / failed', { threadId, expectedSessionId, message });
        this.post({ type: 'error:banner', message, recoverable: true });
        const failedState = this.tabSessions.getState(threadId);
        if (failedState) failedState.recentFailures += 1;
        if (decision.model) {
          recordModelLatency(decision.model, {
            latencyMs: Math.max(0, Date.now() - turn.startedAtMs),
            error: true,
          });
        }
      }
    } finally {
      if (turn.assistant.trim() && decision.model) {
        recordModelLatency(decision.model, {
          latencyMs: Math.max(0, Date.now() - turn.startedAtMs),
          error: false,
        });
      }
      if (turn.assistant.trim()) {
        this.lastAssistantTimestampMs = Date.now();
      }
      this.finalizeAssistantTurn(threadId);
      if (!this.tabSessions.getState(threadId)?.wasInterrupted) {
        this.notifyBackgroundAgent('finished', threadId, Date.now() - turn.startedAtMs);
      }
      for (const edited of turn.editPaths) {
        if (this.isTrackedMcpConfig(edited)) {
          const editedState = this.tabSessions.getState(threadId);
          if (editedState) {
            editedState.mcpConfigDirty = true;
            editedState.mcpChangeFromTab = true;
            editedState.mcpExternalChange = false;
          }
          const absolute = path.isAbsolute(edited) ? edited : path.resolve(this.workspaceRoot() || '', edited);
          this.tabMcpEdits.set(path.resolve(absolute).toLowerCase(), { tabId: threadId, at: Date.now() });
        }
      }
      const finishedEditKeys = [...turn.editPaths];
      await this.attributeReview(threadId, async () => {
        await this.review?.endTurn(finishedEditKeys);
        // Per-turn pre-edit snapshots for Edit & Rewind (turnKey → path → before).
        if (finishedEditKeys.length && turn.turnId) {
          const baselines = await this.review?.exportTurnBaselines(finishedEditKeys);
          if (baselines?.size) {
            const entries = [...baselines.entries()]
              .map(([p, b]) => ({
                path: p,
                before:
                  b === 'skip' ? undefined : b.existed ? (b.content ?? '') : null,
              }))
              .filter(
                (e): e is { path: string; before: string | null } =>
                  e.before !== undefined,
              );
            this.tabSessions.recordTurnCheckpoints(threadId, turn.turnId, entries);
          }
        }
      });
      turn.editPaths.clear();
      const nativeId = tabTransport.nativeSessionId;
      this.threads.bindNativeSession(threadId, nativeId);
      if (nativeId) this.tabSessions.setSessionId(threadId, nativeId);
      if (this.activeThreadId === threadId) {
        this.activeSessionId = nativeId ?? this.activeSessionId;
      }
      this.rememberJsonlStatForTab(
        threadId,
        nativeId ?? this.resolveThread(threadId)?.nativeSessionId,
      );
      const turnWasInterrupted = Boolean(this.tabSessions.getState(threadId)?.wasInterrupted);
      this.resetTurnState(threadId);
      this.sweepAndPushLiveTasks(threadId);
      const memory = this.tabSessions.getState(threadId);
      if (memory) {
        memory.lastModelId = decision.model;
        memory.lastTurnAt = Date.now();
        memory.lastEffort = decision.thinking;
        memory.lastComplexity =
          decision.complexity === 'heavy'
            ? 3
            : decision.complexity === 'complex'
              ? 2
              : decision.complexity === 'standard'
                ? 1
                : 0;
        if (turn.assistant.trim()) memory.recentFailures = 0;
      }
      let usageTotals = this.sessionTotals;
      if (this.activeThreadId === threadId) {
        await this.refreshStats({ preferAcpUsage: tabTransport.didReportUsageThisTurn });
        usageTotals = this.sessionTotals;
      } else {
        try {
          const sessionId = this.resolveThread(threadId)?.nativeSessionId;
          const telem = await resolveSessionTelemetry({
            sessionId: resumeTargetForThread(sessionId),
            modelId: decision.model,
            auggiePath: vscode.workspace.getConfiguration('auggieChat').get<string>('auggiePath') || 'auggie',
            cwd: this.workspaceRoot(),
          });
          usageTotals = telem.sessionTotals;
        } catch {
          usageTotals = undefined;
        }
      }
      const registryModel = this.currentRegistry().models.find(
        (model) =>
          model.acpValue === decision.model ||
          model.id === decision.model ||
          model.normalizedId === decision.model.replace(/^augment\//i, '').toLowerCase(),
      );
      const sessionCostUsd = registryModel && usageTotals
        ? estimateCostUsd({
            model: registryModel,
            inputTokens: usageTotals.input,
            cachedInputTokens: usageTotals.cacheRead,
            outputTokens: usageTotals.output,
          })
        : undefined;
      const previousUsage = memory?.previousUsage;
      const turnInput = usageTotals
        ? Math.max(0, usageTotals.input - (previousUsage?.input ?? 0))
        : undefined;
      const turnOutput = usageTotals
        ? Math.max(0, usageTotals.output - (previousUsage?.output ?? 0))
        : undefined;
      const turnCached = usageTotals
        ? Math.max(0, usageTotals.cacheRead - (previousUsage?.cacheRead ?? 0))
        : undefined;
      const estimatedCostUsd = registryModel && usageTotals
        ? estimateCostUsd({
            model: registryModel,
            inputTokens: turnInput,
            cachedInputTokens: turnCached,
            outputTokens: turnOutput,
          })
        : undefined;
      // Persistent spend ledger — verified pricing only (undefined cost skips).
      if (nativeId && estimatedCostUsd != null) {
        this.spendLedger.recordTurn({
          sessionId: nativeId,
          workspaceKey: workspaceKeyFor(
            this.tabSessions.getState(threadId)?.workspaceRoot || this.workspaceRoot(),
          ),
          estimatedUsd: estimatedCostUsd,
          inputTokens: turnInput,
          cachedInputTokens: turnCached,
          outputTokens: turnOutput,
        });
        this.postSpendState();
      }
      // Named bot: persist the native session for DM-like resume + notify.
      const turnBot = memory?.botId ? this.botRegistry?.get(memory.botId) : undefined;
      if (turnBot && nativeId) {
        this.botRegistry?.setLastSessionId(turnBot.id, nativeId);
      }
      if (!turnWasInterrupted) {
        this.maybeNotifyBotFinished(threadId);
        this.maybeOfferBotDelegation(threadId);
        void this.maybeReturnDelegationResult(threadId);
      }
      if (memory && usageTotals) {
        memory.previousUsage = {
          input: usageTotals.input,
          output: usageTotals.output,
          cacheRead: usageTotals.cacheRead,
        };
      }
      const turnCostLabel =
        usageTotals && (usageTotals.input > 0 || usageTotals.output > 0)
          ? formatEstimatedCost(sessionCostUsd)
          : undefined;
      // Per-turn cost lands after the first finalize (usage refresh is later in
      // finally) — stamp it on the ctx and re-finalize once so the footer shows
      // the turn's own ~$cost, not the session-cumulative label below.
      const perTurnCostLabel =
        usageTotals && (usageTotals.input > 0 || usageTotals.output > 0)
          ? formatEstimatedCost(estimatedCostUsd)
          : undefined;
      if (perTurnCostLabel && turn.turnId && turn.costLabel !== perTurnCostLabel) {
        turn.costLabel = perTurnCostLabel;
        this.finalizeAssistantTurn(threadId);
      }
      if (this.activeThreadId === threadId) {
        this.estimatedCostLabel = turnCostLabel;
        this.saveUsageForTab(threadId);
      } else {
        const saved = this.usageByTab.get(threadId) || {};
        this.usageByTab.set(threadId, { ...saved, estimatedCostLabel: turnCostLabel });
      }
      this.appendTurnEvent(
        threadId,
        decision.model,
        registryModel?.tier || String(decision.tier ?? ''),
        decision.thinking || '',
        estimatedCostUsd,
      );
      await this.maybeHandleMcpChange(threadId);
      await this.runPendingPlanRestart(threadId);
      this.pushTabAttention();
      this.pushThreads();
      if (this.activeThreadId === threadId) {
        this.post({ type: 'composer:hint' });
        this.postTurnState('idle', decision.reason);
      }
    }
  }

  /**
   * Safe Auto failover: only when zero assistant text and zero mutating tools,
   * then set_config_option(fallback) before retrying session/prompt.
   */
  private async maybeFailoverAndRetry(input: {
    autoProfile: ReturnType<typeof normalizeAutoProfile>;
    threadId: string;
    turnId: string;
    prompt: string;
    routePrompt: string;
    msgText: string;
    attachedFiles: string[];
    effort: ThinkingEffort;
    expectedSessionId?: string;
    failedModelId: string;
    errorMessage: string;
    baseTelemetry: RouterTelemetrySnapshot;
    runtimeCfg: RouterRuntimeConfig;
  }): Promise<TurnRouteDecision | undefined> {
    if (
      !shouldAttemptAutoFailover({
        isAuto: Boolean(input.autoProfile),
        hasEmittedAssistantText: this.turnCtx(input.threadId).hasAssistantText,
        hasExecutedMutatingTool: this.turnCtx(input.threadId).hasMutatingTool,
        errorMessage: input.errorMessage,
      })
    ) {
      return undefined;
    }
    const failedVendor = failedVendorForModel(input.failedModelId);
    if (!failedVendor) {
      return undefined;
    }
    const failoverTelem = mergeFailoverTelemetry(input.baseTelemetry, failedVendor);
    const retry = this.router.resolveBeforeTurn({
      prompt: input.routePrompt,
      attachedFiles: input.attachedFiles,
      currentModel: this.activeModel,
      manualModel: input.autoProfile || this.activeModel,
      thinkingEffort: input.autoProfile ? undefined : input.effort,
      contextPercent: this.contextPct ?? 0,
      turnIndex: this.openTabPrefs.get(input.threadId)?.autoTurnIndex ?? 0,
      previousRoutedModelId: undefined,
      previousRoutedProfile: input.autoProfile || undefined,
      hasImages: detectHasImages(input.attachedFiles, input.msgText),
      stickinessEnabled: false,
      exclusions: input.runtimeCfg.exclusions,
      fallbackModelId: this.catalog.defaultModelId,
      telemetry: failoverTelem,
    });
    if (evaluateSendRouteDecision(retry).abort || !retry.model.trim()) {
      return undefined;
    }
    if (normalizeModelId(retry.model) === normalizeModelId(input.failedModelId)) {
      return undefined;
    }
    acpLog.warn('auto.failover.retry', {
      failedModel: input.failedModelId,
      failedVendor,
      fallbackModel: retry.model,
      reason: retry.reason,
    });
    // Explicit session/set_config_option BEFORE session/prompt retry.
    const retryTransport = await this.ensureTabTransport(input.threadId);
    await retryTransport.setModelBeforeTurn(
      retry.model,
      input.autoProfile ? retry.thinking || undefined : retry.thinking || input.effort || undefined,
      {
        allowRespawn: false,
        persistThinkingHint: !input.autoProfile,
      },
    );
    if (input.autoProfile) {
      const routedTier =
        retry.tier === 1 || retry.tier === 2 || retry.tier === 3 || retry.tier === 4
          ? retry.tier
          : classifyOneModel(retry.model).tier;
      this.openTabPrefs.update(input.threadId, {
        lastRoutedModelId: retry.model,
        lastRoutedProfile: input.autoProfile,
        lastRoutedTier: routedTier,
      });
    }
    this.lastRouteReason = retry.reason;
    this.lastResolvedModelId = retry.model;
    this.postTurnState('running', retry.reason, input.threadId);
    try {
      await retryTransport.sendTurn(input.turnId, input.prompt, {
        expectedSessionId: input.expectedSessionId,
      });
      return { ...retry, failover: true };
    } catch (retryErr) {
      const retryMessage = retryErr instanceof Error ? retryErr.message : String(retryErr);
      acpLog.warn('auto.failover.retry_failed', { message: retryMessage });
      this.post({ type: 'error:banner', message: retryMessage, recoverable: true });
      recordModelLatency(retry.model, {
        latencyMs: Math.max(0, Date.now() - this.turnCtx(input.threadId).startedAtMs),
        error: true,
      });
      return { ...retry, failover: true };
    }
  }

  /** `@` mention picker: open tabs (incl. external) first, then workspace findFiles. */
  private async searchMentionFiles(query: string) {
    const root = this.workspaceRoot();
    const openTabs = collectOpenTextTabFiles(vscode.window.tabGroups.all, (input): input is {
      uri: { scheme: string; fsPath: string };
    } => input instanceof vscode.TabInputText);
    const workspaceRels = (await this.review?.searchFiles(query)) ?? [];
    return buildFileMentionHits({
      query,
      workspaceRoot: root,
      openTabs,
      workspaceRels,
      limit: 40,
    });
  }

  private maybeHintUnsavedActiveEditor(): void {
    const doc = vscode.window.activeTextEditor?.document;
    if (!doc || doc.uri.scheme !== 'file' || !doc.isDirty) {
      this.post({ type: 'composer:hint' });
      return;
    }
    const root = this.workspaceRoot();
    const rel = root
      ? path.relative(root, doc.uri.fsPath).replace(/\\/g, '/')
      : path.basename(doc.uri.fsPath);
    if (!rel || rel.startsWith('..')) {
      this.post({ type: 'composer:hint' });
      return;
    }
    this.post({
      type: 'composer:hint',
      message: `${path.basename(rel)} has unsaved edits — Auggie reads the saved file on disk.`,
    });
  }

  private async notifyDirtyEditorConflict(rel: string, absPath: string): Promise<void> {
    const name = path.basename(rel);
    const choice = await vscode.window.showInformationMessage(
      `${name} was updated on disk by Auggie, but you have unsaved edits in the editor`,
      'Reload from disk',
      'Compare',
    );
    if (choice === 'Reload from disk') {
      const doc = vscode.workspace.textDocuments.find(
        (d) => d.uri.scheme === 'file' && path.resolve(d.uri.fsPath) === path.resolve(absPath),
      );
      if (doc) {
        await vscode.window.showTextDocument(doc, { preview: false, preserveFocus: false });
        await vscode.commands.executeCommand('workbench.action.files.revert');
      }
      return;
    }
    if (choice === 'Compare') {
      this.review?.setActiveThreadId(this.activeThreadId);
      await this.review?.openDiff(rel, this.activeThreadId);
    }
  }

  private async handleConfigSet(
    msg: Extract<WebviewToHostMessage, { type: 'config:set' }>,
  ): Promise<void> {
    // Per-open-tab composer updates — never write Global Settings or respawn ACP.
    const previousModel = this.activeModel;
    const nextModel =
      msg.manualModel != null && String(msg.manualModel).trim()
        ? String(msg.manualModel).trim()
        : previousModel;
    const transition = applyComposerModelEffortTransition({
      previousModel,
      nextModel,
      storedManualEffort: this.activeEffort,
      incomingEffort: msg.thinkingEffort,
    });
    this.activeModel = transition.model;
    this.activeEffort = transition.effort;

    // Ignore accidental effort-change messages while the tab is in Auto mode.
    if (
      !transition.ignoreEffortUpdate &&
      msg.thinkingEffort != null &&
      shouldAcceptComposerEffortUpdate(this.activeModel, String(msg.thinkingEffort))
    ) {
      this.activeEffort = normalizeStoredEffort(String(msg.thinkingEffort));
    }

    this.syncActiveTabPrefsFromComposer();
    if (msg.permissionPreset) {
      const activeState = this.activeThreadId ? this.tabSessions.getState(this.activeThreadId) : undefined;
      if (activeState?.worktreeUnresolved) {
        this.setActiveTabPermissionMode('assisted');
        this.post({
          type: 'error:banner',
          message: 'Worktree isolation could not be verified. This tab stays in Assisted mode.',
          recoverable: true,
        });
        return;
      }
      const next = normalizePermissionPreset(msg.permissionPreset);
      // Active tab only — marks permissionModeOverridden; never touches Global.
      this.setActiveTabPermissionMode(next);
    }
    this.postTurnState(this.isTabTurning(this.activeThreadId) ? 'running' : 'idle');
  }

  private async handleToolApprove(
    callId: string,
    decision: ToolDecision,
    toolName?: string,
    extras?: { mcpSessionKey?: string; mcpRuleName?: string },
  ): Promise<void> {
    const pending = this.approvalsByThread.findByCallId(callId);
    // Route through the tab that raised the prompt (may not be the visible tab).
    const approvalTransport =
      (pending?.threadId ? this.tabSessions.getTransport(pending.threadId) : undefined) ??
      this.transport;
    const name = (
      extras?.mcpRuleName ||
      pending?.mcpRuleName ||
      toolName ||
      pending?.toolName ||
      ''
    ).trim();
    const sessionKey = (
      extras?.mcpSessionKey ||
      pending?.mcpSessionKey ||
      ''
    ).trim();

    // Generic execute-tool meta alone must never be the allowlist key — use MCP identity.
    if (
      (decision === 'allow_session' ||
        decision === 'allow_workspace' ||
        decision === 'allow_always') &&
      isExecuteToolMeta(name) &&
      !sessionKey
    ) {
      approvalTransport.resolvePermission(callId, 'allow');
      return;
    }

    if (
      decision === 'allow_for_session' ||
      decision === 'allow_interactive_plus' ||
      decision === 'allow_autopilot'
    ) {
      const threadId = pending?.threadId || this.activeThreadId;
      if (decision === 'allow_for_session' && pending && threadId) {
        this.recordNarrowSessionAllow(threadId, pending);
      }
      if (decision === 'allow_interactive_plus' && threadId) {
        this.setTabPermissionMode(threadId, 'interactive_plus');
      }
      if (decision === 'allow_autopilot' && threadId) {
        this.setTabPermissionMode(threadId, 'autopilot');
      }
      approvalTransport.resolvePermission(callId, decision);
      if (decision === 'allow_autopilot' && threadId) {
        this.approveQueuedPrompts(threadId, callId);
      }
      return;
    }

    if (decision === 'allow_always') {
      const rule = name;
      if (rule && !isExecuteToolMeta(rule)) {
        try {
          allowToolInHomeSettings(rule);
          approvalTransport.allowToolForSession(rule);
          if (sessionKey) approvalTransport.allowToolForSession(sessionKey);
          this.post({ type: 'settings:state', settings: this.buildSettingsView() });
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          this.post({
            type: 'error:banner',
            message: `Failed to write Always allow rule: ${message}`,
            recoverable: true,
          });
        }
      }
      approvalTransport.resolvePermission(callId, 'allow_always');
      return;
    }

    if (decision === 'allow_workspace') {
      const root = this.workspaceRoot();
      if (root && name && !isExecuteToolMeta(name)) {
        try {
          allowToolInWorkspaceLocal(root, name);
          await this.warnIfLocalSettingsNotGitignored(root);
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          this.post({
            type: 'error:banner',
            message: `Failed to write workspace allow rule: ${message}`,
            recoverable: true,
          });
        }
      }
    }

    // Session similar: store pattern (`playwright:*`) + concrete rule name.
    if (decision === 'allow_session') {
      if (sessionKey) approvalTransport.allowToolForSession(sessionKey);
      if (name && !isExecuteToolMeta(name)) approvalTransport.allowToolForSession(name);
    } else if (decision === 'allow_workspace' && name && !isExecuteToolMeta(name)) {
      approvalTransport.allowToolForSession(name);
    }
    approvalTransport.resolvePermission(callId, decision);
  }

  private async warnIfLocalSettingsNotGitignored(workspaceRoot: string): Promise<void> {
    const already = this.context.workspaceState.get<boolean>(LOCAL_GITIGNORE_WARN_KEY, false);
    if (already) {
      return;
    }
    // Non-git folders never warn; git repos warn only when the file is not ignored.
    if (!(await shouldWarnLocalSettingsNotGitignored(workspaceRoot))) {
      return;
    }
    const rel = localSettingsRelPath();
    await this.context.workspaceState.update(LOCAL_GITIGNORE_WARN_KEY, true);
    this.post({
      type: 'error:banner',
      message: `${rel} is not gitignored. Add it to .gitignore so workspace Allow rules (and any local MCP overrides) are not committed.`,
      recoverable: true,
    });
  }

  private ensureTabLedger(tabId: string) {
    return this.tabSessions.ensureState({
      tabId,
      workspaceRoot: this.workspaceRoot() || '',
    });
  }

  private refreshTaskProcs(tabId: string): void {
    const state = this.tabSessions.getState(tabId);
    if (!state) return;
    for (const task of state.liveTaskLedger.activeTasks.values()) {
      const recId = task.terminalId || task.id;
      const rec = this.terminals.getRecord(recId) || this.terminals.getRecord(task.toolCallId || '');
      if (rec) {
        task.proc = rec.child
          ? {
              exitCode: rec.child.exitCode,
              signalCode: rec.child.signalCode,
              killed: rec.child.killed,
            }
          : null;
      }
      if (rec?.needsInteractiveTerminal) task.needsInteractiveTerminal = true;
      if (rec?.command && !task.command) task.command = rec.command;
      if (rec?.chunks?.length) {
        const joined = rec.chunks.join('');
        if (joined.length >= task.output.length) {
          task.output = joined.slice(-16_384);
        }
      }
    }
  }

  private pushLiveTaskState(tabId: string | undefined): void {
    const id = String(tabId || '').trim();
    if (!id) return;
    const state = this.tabSessions.getState(id);
    if (!state) {
      if (id === this.activeThreadId) {
        this.post({
          type: 'liveTask:state',
          tabId: id,
          tasks: [],
          backgroundAgents: [],
          visible: false,
          keepExpanded: false,
        });
      }
      return;
    }
    this.refreshTaskProcs(id);
    const snap = snapshotLiveTasks(state.liveTaskLedger, id);
    if (id === this.activeThreadId) {
      this.post({ type: 'liveTask:state', ...snap });
    }
  }

  private sweepAndPushLiveTasks(tabId: string | undefined): void {
    const id = String(tabId || '').trim();
    if (!id) return;
    const state = this.tabSessions.getState(id);
    if (!state) {
      this.pushLiveTaskState(id);
      return;
    }
    this.refreshTaskProcs(id);
    sweepDeadTasks(state.liveTaskLedger, (task) => isChildProcessLive(task.proc ?? null));
    this.pushLiveTaskState(id);
  }

  private handleTerminalLifecycle(event: {
    type: 'created' | 'output' | 'exited' | 'released' | 'announced' | 'status';
    terminalId: string;
    callId?: string;
    command?: string;
    chunk?: string;
    tabId?: string;
    tabLabel?: string;
    code?: number | null;
    signal?: NodeJS.Signals | null;
    status?: string;
    needsInteractiveTerminal?: boolean;
    child?: { exitCode: number | null; signalCode: NodeJS.Signals | null; killed: boolean };
  }): void {
    const tabId = (event.tabId || '').trim();
    if (!tabId) return;
    const state = this.ensureTabLedger(tabId);
    if (event.type === 'announced' && event.command) {
      noteShellToolCall(state.liveTaskLedger, {
        tabId,
        toolCallId: event.callId || event.terminalId,
        command: event.command,
      });
    } else if (event.type === 'created') {
      noteTerminalCreate(state.liveTaskLedger, {
        tabId,
        terminalId: event.terminalId,
        command: event.command || '',
        proc: event.child ?? null,
      });
    } else if (event.type === 'output' && event.chunk) {
      appendTaskOutput(state.liveTaskLedger, event.terminalId, event.chunk);
      if (event.callId) appendTaskOutput(state.liveTaskLedger, event.callId, event.chunk);
    } else if (event.type === 'exited' || event.type === 'released') {
      if (event.needsInteractiveTerminal) {
        markTaskInteractive(state.liveTaskLedger, event.terminalId, true);
      }
      completeActiveTask(state.liveTaskLedger, event.terminalId, {
        needsInteractiveTerminal: event.needsInteractiveTerminal,
      });
      if (state.mcpRestartWaitingForShells && !state.isTurning) {
        void this.maybeHandleMcpChange(tabId);
      }
      if (event.callId && event.callId !== event.terminalId) {
        completeActiveTask(state.liveTaskLedger, event.callId, {
          needsInteractiveTerminal: event.needsInteractiveTerminal,
        });
      }
    }
    this.pushLiveTaskState(tabId);
  }

  private handleStepEvent(event: {
    diffPreview?: import('./inlinePreview').InlineDiffPreview;
    images?: import('./inlinePreview').ToolImageSource[];
    callId: string;
    status: import('./types').StepStatus;
    label: string;
    command?: string;
    path?: string;
    kind?: import('./stepSummary').StepKind;
    toolName?: string;
    argsPreview?: string;
    terminalId?: string;
    output?: string;
    subagent?: import('./stepSummary').StepSubagentMeta;
  }, ownerThreadId: string): void {
    const ctx = this.turnCtx(ownerThreadId);
    // Persist only the lightweight StepSummary — never args payloads / stdout.
    const imagePaths = this.storeToolImages(ownerThreadId, event.images);
    const step = sanitizeStepSummary({
      ...event,
      ...(imagePaths.length ? { imagePaths } : {}),
    });
    // A brand-new tool invocation seals whatever narration streamed before it
    // into the turn's activity block; the bubble keeps only the final segment.
    if (!ctx.steps.has(step.callId) && ctx.narration.trim()) {
      ctx.activityNotes.push({ text: ctx.narration.trim(), beforeCallId: step.callId });
      ctx.narration = '';
    }
    upsertStep(ctx.steps, step);
    if (step.kind === 'edit' && step.path) {
      this.trackEditedPath(step.path, ownerThreadId);
      ctx.hasMutatingTool = true;
    } else if (/write|edit|apply_patch|str_replace/i.test(event.toolName || '')) {
      ctx.hasMutatingTool = true;
    }
    this.tabSessions.touch(ownerThreadId);
    if (ctx.turnId) {
      this.threads.setTurnSteps(ownerThreadId, ctx.turnId, [...ctx.steps.values()]);
    }
    this.noteLiveTaskFromStep(event, ownerThreadId);
    const shellWritesMcpConfig = Boolean(
      event.command &&
        /\.augment[\\/]+settings(?:\.local)?\.json/i.test(event.command) &&
        /(>>?|\bset-content\b|\bout-file\b|\btee\b|\bsed\s+-i\b|\bcopy\b|\bmove\b|\bmv\b|\bcp\b)/i.test(event.command),
    );
    if (event.command && (isMcpCliMutation(event.command) || shellWritesMcpConfig)) {
      const mcpState = this.tabSessions.getState(ownerThreadId);
      if (mcpState) {
        mcpState.mcpConfigDirty = true;
        mcpState.mcpChangeFromTab = true;
        mcpState.mcpExternalChange = false;
      }
      for (const file of [
        path.join(os.homedir(), '.augment', 'settings.json'),
        path.join(this.workspaceRoot() || '', '.augment', 'settings.json'),
        path.join(this.workspaceRoot() || '', '.augment', 'settings.local.json'),
      ]) {
        this.tabMcpEdits.set(path.resolve(file).toLowerCase(), { tabId: ownerThreadId, at: Date.now() });
      }
    }
    if (ownerThreadId !== this.activeThreadId) {
      // Background tab: steps persist to the store; no live DOM updates.
      this.pushLiveTaskState(ownerThreadId);
      return;
    }
    this.post({
      type: 'step:update',
      turnId: ctx.turnId || undefined,
      threadId: ownerThreadId,
      ...step,
      toolName: event.toolName,
      // Live UI only — intentionally omitted from threadStore sanitizer.
      argsPreview: event.argsPreview,
      terminalId: event.terminalId || step.terminalId,
      subagent: step.subagent,
    });
    if (step.imagePaths?.length) {
      const images = step.imagePaths
        .map((filePath) => ({ filePath, uri: this.imageUri(filePath) || '' }))
        .filter((image) => image.uri);
      if (images.length) {
        this.post({ type: 'preview:image', tabId: ownerThreadId, callId: step.callId, images });
      }
    }
    this.pushLiveTaskState(ownerThreadId);
  }

  private noteLiveTaskFromStep(
    event: {
      callId: string;
      status: import('./types').StepStatus;
      label: string;
      command?: string;
      kind?: import('./stepSummary').StepKind;
      toolName?: string;
      terminalId?: string;
      output?: string;
      subagent?: import('./stepSummary').StepSubagentMeta;
    },
    tabId: string,
  ): void {
    const state = this.ensureTabLedger(tabId);
    if (
      event.subagent ||
      event.kind === 'agent' ||
      isBackgroundAgentLaunch({
        kind: event.kind,
        label: event.label,
        output: event.output,
        toolName: event.toolName,
      })
    ) {
      noteBackgroundAgent(state.liveTaskLedger, {
        id: event.callId,
        tabId,
        label: event.label,
      });
      return;
    }
    if (event.command && event.status === 'running') {
      noteShellToolCall(state.liveTaskLedger, {
        tabId,
        toolCallId: event.callId,
        command: event.command,
        output: event.output,
        kind: event.kind,
        label: event.label,
        toolName: event.toolName,
      });
    }
    if (event.terminalId && event.terminalId.startsWith('acp-term-')) {
      linkTerminalId(state.liveTaskLedger, event.callId, event.terminalId);
    }
    if (event.status === 'done' || event.status === 'error') {
      completeActiveTask(state.liveTaskLedger, event.callId);
      if (event.terminalId) completeActiveTask(state.liveTaskLedger, event.terminalId);
    }
  }

  private finalizeAssistantTurn(threadId: string | undefined = this.activeThreadId): void {
    // Always attribute the reply to the thread that owned the turn —
    // the visible tab may have changed mid-stream.
    const ctx = threadId ? this.tabTurns.get(threadId) : undefined;
    if (!threadId || !ctx?.turnId) {
      return;
    }
    const steps = [...ctx.steps.values()];
    if (!ctx.assistant.trim() && steps.length === 0) {
      return;
    }
    this.threads.upsertAssistant(
      threadId,
      ctx.turnId,
      ctx.narration.trim() || (ctx.activityNotes.length ? '' : ctx.assistant),
      {
        model: ctx.model,
        // Auto badges omit · effort unless thought_level was actually applied.
        effort: ctx.effort,
        routeReason: ctx.routeReason,
        routeProfile: ctx.routeProfile,
        steps: steps.length ? steps : undefined,
        activityNotes: ctx.activityNotes.length ? ctx.activityNotes : undefined,
        costLabel: ctx.costLabel,
      },
    );
    this.pushThreads();
    if (threadId === this.activeThreadId) {
      const thread = this.resolveThread(threadId);
      if (thread) {
        this.post({
          type: 'thread:show',
          thread: this.toThreadSummary(thread),
          freshContext: this.freshContext,
        });
      }
    }
    if (this.tabSessions.getState(threadId)?.planMode && ctx.assistant.trim()) {
      this.post({ type: 'plan:state', tabId: threadId, enabled: true, showApprove: true });
    }
  }

  private async handleSession(
    op: 'list' | 'new' | 'resume' | 'fork' | 'compact' | 'clear' | 'export',
    sessionId?: string,
  ): Promise<void> {
    // Draft tabs must appear immediately — never block + on ACP startup.
    if (op === 'new') {
      await this.newTask({ forceNew: true });
      return;
    }
    if (op === 'clear') {
      await this.handleSlashAction('clear');
      return;
    }
    if (op === 'export') {
      await this.handleSlashAction('export');
      return;
    }
    await this.ensureStarted();
    switch (op) {
      case 'list':
        this.pushThreads();
        // Re-push catalog — startup models:catalog can race the webview listener.
        await this.refreshModels();
        await this.refreshSessions();
        void this.pushSlashCommands();
        break;
      case 'resume':
        await this.resumeThreadOrSession(sessionId);
        break;
      case 'fork':
        await this.forkActiveSession(sessionId);
        break;
      case 'compact': {
        const turnId = `compact-${Date.now()}`;
        const compactThreadId = this.activeThreadId;
        if (!compactThreadId || this.isTabBusy(compactThreadId)) {
          this.post({
            type: 'error:banner',
            message: 'Wait for the current turn to finish before compacting.',
            recoverable: true,
          });
          break;
        }
        this.postTurnState('running', 'Compact');
        try {
          const compactTransport = await this.ensureTabTransport(compactThreadId);
          await compactTransport.sendTurn(turnId, '/compact');
        } finally {
          await this.refreshStats();
          if (compactThreadId) this.sweepAndPushLiveTasks(compactThreadId);
          this.postTurnState('idle');
        }
        break;
      }
      default:
        break;
    }
  }

  private oneTurnModel: string | undefined;
  private readonly tabMcpEdits = new Map<string, { tabId: string; at: number }>();
  private discoveredCommands: DiscoveredCommand[] = [];
  private readonly elicitationWaiters = new Map<
    string,
    {
      request: ElicitationRequest;
      resolve: (value: unknown) => void;
      tabId?: string;
      message: Extract<import('./types').HostToWebviewMessage, { type: 'elicitation:request' }>;
    }
  >();

  private replayElicitations(tabId: string | undefined): void {
    if (!tabId) return;
    for (const waiter of this.elicitationWaiters.values()) {
      if (waiter.tabId === tabId) this.post(waiter.message);
    }
  }

  private watchCommandDirectories(): void {
    for (const dir of commandWatchDirectories(this.workspaceRoot())) {
      const watcher = vscode.workspace.createFileSystemWatcher(
        new vscode.RelativePattern(dir, '**/*.md'),
      );
      const refresh = () => {
        this.discoveredCommands = discoverCommandsFromDisk(this.workspaceRoot());
        void this.pushSlashCommands();
      };
      watcher.onDidCreate(refresh);
      watcher.onDidChange(refresh);
      watcher.onDidDelete(refresh);
      this.context.subscriptions.push(watcher);
    }
  }

  private async listWorktrees(root: string): Promise<Array<{ path: string; branch: string }>> {
    const { execFile } = await import('child_process');
    const stdout = await new Promise<string>((resolve) => {
      execFile('git', ['worktree', 'list', '--porcelain'], { cwd: root, windowsHide: true }, (err, out) => {
        resolve(err ? '' : String(out));
      });
    });
    return parseWorktreeList(stdout).map((entry) => ({
      ...entry,
      path: realPathOrResolved(entry.path),
    }));
  }

  async newWorktreeTab(slugInput?: string): Promise<void> {
    let slug = slugInput?.trim();
    if (slug === undefined) {
      const entered = await vscode.window.showInputBox({
        title: 'New Worktree Tab',
        prompt: 'Optional branch or worktree slug. Leave blank to auto-generate.',
        placeHolder: 'feature-name',
      });
      if (entered === undefined) return;
      slug = entered.trim();
    }
    if (slug && !/^[A-Za-z0-9._/-]+$/.test(slug)) {
      void vscode.window.showWarningMessage('Worktree slug can contain letters, numbers, dots, slashes, underscores, and hyphens.');
      return;
    }
    const root = this.workspaceRoot() || '';
    const before = root ? await this.listWorktrees(root) : [];
    this.persistActiveReview();
    const thread = this.threads.create(slug ? `Worktree ${slug}` : 'Worktree');
    this.activeThreadId = thread.id;
    this.ensureTabOpen(thread.id);
    const state = this.tabSessions.ensureState({
      tabId: thread.id,
      workspaceRoot: root,
      title: thread.title,
      permissionMode: this.permissionPreset,
    });
    state.worktreeSlug = slug;
    this.tabSessions.clearChangedFiles(thread.id);
    await this.ensureStarted();
    const options = this.buildTabTransportOptions(thread.id);
    try {
      await this.tabSessions.startTab(thread.id, { ...options, sessionId: undefined, worktree: slug });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.post({ type: 'error:banner', message: `Could not start worktree tab: ${message}`, recoverable: true });
    }
    const after = root ? await this.listWorktrees(root) : [];
    const match = matchWorktree({ before, after, slug, primaryRoot: root });
    if (match) {
      state.worktreeUnresolved = false;
      state.workspaceRoot = path.resolve(match.path);
      if (!slug) state.worktreeSlug = match.branch || path.basename(match.path);
      this.tabSessions.getTransport(thread.id)?.setWorkspaceRoot(state.workspaceRoot);
      const saved = this.context.workspaceState.get<Record<string, { slug: string; root: string }>>('auggieChat.worktreeTabs.v1', {});
      saved[thread.id] = { slug: state.worktreeSlug || 'worktree', root: state.workspaceRoot };
      void this.context.workspaceState.update('auggieChat.worktreeTabs.v1', saved);
    } else {
      state.worktreeUnresolved = true;
      state.permissionMode = 'assisted';
      const prefs = this.openTabPrefs.get(thread.id);
      this.openTabPrefs.set(thread.id, {
        model: prefs?.model || this.activeModel,
        effort: prefs?.effort || this.activeEffort || '',
        ...prefs,
        permissionMode: 'assisted',
      });
      this.permissionPreset = 'assisted';
      await this.tabSessions.getTransport(thread.id)?.setPermissionPreset('assisted');
      this.tabSessions.clearChangedFiles(thread.id);
      this.post({
        type: 'error:banner',
        message: 'Worktree isolation could not be verified. This tab is locked to Assisted mode, and changes in the primary checkout are not attributed to it.',
        recoverable: true,
      });
    }
    this.pushThreads();
    this.post({ type: 'thread:show', thread: this.toThreadSummary(thread), freshContext: true });
    this.post({ type: 'composer:prefill', text: '' });
  }

  private async listCliSessions(all: boolean): Promise<Array<{ id: string; title: string; updatedAt: string }>> {
    const cfg = vscode.workspace.getConfiguration('auggieChat');
    const args = ['session', 'list', '--json', '-n', '50'];
    if (all) args.push('--all');
    const result = await runAuggie(args, {
      cwd: this.workspaceRoot(),
      auggiePath: cfg.get<string>('auggiePath') || 'auggie',
      timeoutMs: 20_000,
    });
    if (result.code !== 0) throw new Error(result.stderr.trim() || 'auggie session list failed');
    const parsedResult = parseCliJson(result.stdout || '[]');
    if (!parsedResult.ok) throw new Error(parsedResult.error);
    const parsed = parsedResult.value;
    const rows = Array.isArray(parsed)
      ? parsed
      : Array.isArray((parsed as { sessions?: unknown }).sessions)
        ? (parsed as { sessions: unknown[] }).sessions
        : [];
    return rows.map((entry) => {
      const row = entry as Record<string, unknown>;
      const id = String(row.sessionId ?? row.id ?? '');
      return {
        id,
        title: String(row.title ?? row.name ?? row.firstMessage ?? '').trim() || `Session ${id.slice(0, 8)}`,
        updatedAt: String(row.modified ?? row.updatedAt ?? row.created ?? ''),
      };
    }).filter((row) => row.id);
  }

  async browseCliSessions(): Promise<void> {
    let all = false;
    for (;;) {
      let sessions: Array<{ id: string; title: string; updatedAt: string }>;
      try {
        sessions = await this.listCliSessions(all);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        void vscode.window.showErrorMessage(`Could not open Session History: ${message}`);
        return;
      }
      type Item = vscode.QuickPickItem & { sessionId?: string; toggle?: boolean };
      const items: Item[] = [
        {
          label: all ? '$(folder) Show current workspace sessions' : '$(globe) Show all sessions',
          toggle: true,
        },
        ...sessions.map((session) => ({
          label: session.title,
          description: session.id.slice(0, 8),
          detail: session.updatedAt,
          sessionId: session.id,
          buttons: [
            { iconPath: new vscode.ThemeIcon('play'), tooltip: 'Resume' },
            { iconPath: new vscode.ThemeIcon('git-branch'), tooltip: 'Fork' },
            { iconPath: new vscode.ThemeIcon('export'), tooltip: 'Export' },
          ],
        })),
      ];
      const picker = vscode.window.createQuickPick<Item>();
      picker.title = all ? 'Auggie CLI Sessions · All' : 'Auggie CLI Sessions · Current workspace';
      picker.placeholder = 'Select a session to resume, or use Resume, Fork, and Export';
      picker.items = items;
      const choice = await new Promise<{ item: Item; action: 'resume' | 'fork' | 'export' } | undefined>((resolve) => {
        let done = false;
        const finish = (value: { item: Item; action: 'resume' | 'fork' | 'export' } | undefined) => {
          if (done) return;
          done = true;
          picker.hide();
          resolve(value);
        };
        picker.onDidAccept(() => {
          const item = picker.selectedItems[0];
          if (item) finish({ item, action: 'resume' });
        });
        picker.onDidTriggerItemButton((event) => {
          const tip = event.button.tooltip || 'Resume';
          finish({
            item: event.item,
            action: tip === 'Fork' ? 'fork' : tip === 'Export' ? 'export' : 'resume',
          });
        });
        picker.onDidHide(() => finish(undefined));
        picker.show();
      });
      picker.dispose();
      if (!choice) return;
      if (choice.item.toggle) {
        all = !all;
        continue;
      }
      const id = choice.item.sessionId;
      if (!id) return;
      if (choice.action === 'resume') await this.resumeCliSessionInNewTab(id, choice.item.label);
      else if (choice.action === 'fork') await this.forkCliSessionInNewTab(id, choice.item.label);
      else await this.exportSessionById(id, choice.item.label);
      return;
    }
  }

  private async resumeCliSessionInNewTab(sessionId: string, title: string): Promise<void> {
    const existing = this.threads.listHistory().find((thread) => thread.nativeSessionId === sessionId);
    if (existing) {
      await this.resumeThreadOrSession(existing.id);
      return;
    }
    this.persistActiveReview();
    const thread = this.threads.create(title || 'Session');
    this.threads.bindNativeSession(thread.id, sessionId);
    this.activeThreadId = thread.id;
    this.ensureTabOpen(thread.id);
    this.tabSessions.ensureState({
      tabId: thread.id,
      workspaceRoot: this.workspaceRoot() || '',
      title: thread.title,
      sessionId,
    });
    await this.ensureStarted();
    await this.tabSessions.startTab(thread.id, {
      ...this.buildTabTransportOptions(thread.id),
      sessionId,
      forkFrom: undefined,
    });
    await this.syncTabFromDisk(thread.id, { recycleAcp: false, reason: 'cli_session_resume', clearHandoffBanner: true }).catch(() => undefined);
    this.pushThreads();
    const shown = this.resolveThread(thread.id);
    if (shown) this.post({ type: 'thread:show', thread: this.toThreadSummary(shown), freshContext: false });
  }

  private async forkCliSessionInNewTab(sessionId: string, title: string, prefill?: string): Promise<void> {
    this.persistActiveReview();
    const thread = this.threads.create(`${title || 'Session'} (fork)`);
    this.activeThreadId = thread.id;
    this.ensureTabOpen(thread.id);
    this.tabSessions.ensureState({
      tabId: thread.id,
      workspaceRoot: this.workspaceRoot() || '',
      title: thread.title,
    });
    await this.ensureStarted();
    const transport = await this.tabSessions.startTab(thread.id, {
      ...this.buildTabTransportOptions(thread.id),
      sessionId: undefined,
      forkFrom: sessionId,
    });
    this.threads.bindNativeSession(thread.id, transport.nativeSessionId);
    this.pushThreads();
    this.post({ type: 'thread:show', thread: this.toThreadSummary(thread), freshContext: false });
    if (prefill !== undefined) this.post({ type: 'composer:prefill', text: prefill });
  }

  private async exportSessionById(sessionId: string, title: string): Promise<void> {
    const target = await vscode.window.showSaveDialog({
      saveLabel: 'Export',
      filters: { HTML: ['html'], JSONL: ['jsonl'] },
      defaultUri: vscode.Uri.file(path.join(
        this.workspaceRoot() || os.homedir(),
        `${(title || 'auggie-session').replace(/[<>:"/\\|?*]/g, '_').slice(0, 48)}.html`,
      )),
    });
    if (!target) return;
    const cfg = vscode.workspace.getConfiguration('auggieChat');
    const result = await runAuggie(['--export', target.fsPath, '--session', sessionId], {
      auggiePath: cfg.get<string>('auggiePath') || 'auggie',
      cwd: this.workspaceRoot(),
      timeoutMs: 60_000,
    });
    if (result.code !== 0) throw new Error(result.stderr.trim() || result.stdout.trim() || 'auggie --export failed');
    const doc = await vscode.workspace.openTextDocument(target);
    await vscode.window.showTextDocument(doc, { preview: false });
  }

  private async editAndFork(text: string, threadId?: string, userIndex?: number): Promise<void> {
    const sourceId = threadId || this.activeThreadId;
    const source = sourceId ? this.resolveThread(sourceId) : undefined;
    const sessionId = resumeTargetForThread(source?.nativeSessionId);
    if (!sessionId) {
      this.post({ type: 'error:banner', message: 'This message has no session to fork yet.', recoverable: true });
      return;
    }
    let forkSource = sessionId;
    const jsonlPath = findSessionJsonlPath(sessionId);
    if (jsonlPath && fs.existsSync(jsonlPath)) {
      const truncated = truncateSessionBeforeUserMessage(
        fs.readFileSync(jsonlPath, 'utf8'),
        text,
        userIndex,
      );
      if (truncated) {
        const dir = path.join(this.context.globalStorageUri.fsPath, 'fork-points');
        fs.mkdirSync(dir, { recursive: true });
        const file = path.join(dir, `fork-${Date.now()}.jsonl`);
        fs.writeFileSync(file, truncated, 'utf8');
        forkSource = file;
      } else if (userIndex === 0) {
        await this.newTask();
        this.post({ type: 'composer:prefill', text });
        return;
      }
    }
    await this.forkCliSessionInNewTab(forkSource, source?.title || 'Chat', text);
    const forked = this.activeThreadId ? this.resolveThread(this.activeThreadId) : undefined;
    if (forked && source) {
      const usersBefore = source.messages.filter((message) => message.role === 'user');
      const index = userIndex ?? usersBefore.findIndex((message) => message.text.trim() === text.trim());
      if (index >= 0) {
        let seen = 0;
        const cut = source.messages.findIndex((message) => {
          if (message.role !== 'user') return false;
          const match = seen === index;
          seen += 1;
          return match;
        });
        if (cut >= 0) {
          forked.messages = source.messages.slice(0, cut).map((message) => ({ ...message }));
          this.post({ type: 'thread:show', thread: this.toThreadSummary(forked), freshContext: false });
        }
      }
    }
  }

  // ─── Edit & Rewind ────────────────────────────────────────────────────────
  // auggie --acp has no mid-thread rewind: we truncate the UI timeline, roll
  // files back to per-turn snapshots, then either fork the session jsonl at the
  // target user message (turn N>1, context preserved) or start fresh (turn 1 /
  // no jsonl). See handleRewindConfirm.

  private readonly pendingRewinds = new Map<
    string,
    { turnId: string; userIndex: number; originalText: string }
  >();

  private rewindTargetInfo(
    thread: ThreadRecord | DraftThreadRecord,
    turnId: string,
    userIndex: number | undefined,
  ): { ordinal: number; turnKey: string; orderedKeys: string[]; targetIndex: number } | undefined {
    const messages = thread.messages;
    const orderedKeys = turnKeysFromMessages(messages);
    let ordinal = -1;
    let turnKey = '';
    // Prefer the explicit turnId; fall back to the user-message ordinal.
    if (turnId) {
      let seen = 0;
      for (const m of messages) {
        if (m.role !== 'user') continue;
        if (m.turnId === turnId) {
          ordinal = seen;
          turnKey = turnId;
          break;
        }
        seen += 1;
      }
    }
    if (ordinal < 0 && userIndex !== undefined) {
      let seen = 0;
      for (const m of messages) {
        if (m.role !== 'user') continue;
        if (seen === userIndex) {
          ordinal = seen;
          turnKey = String(m.turnId || '');
          break;
        }
        seen += 1;
      }
    }
    if (ordinal < 0) return undefined;
    return { ordinal, turnKey, orderedKeys, targetIndex: orderedKeys.indexOf(turnKey) };
  }

  private async handleRewindRequest(
    msg: Extract<WebviewToHostMessage, { type: 'rewind:request' }>,
  ): Promise<void> {
    const threadId = msg.threadId || this.activeThreadId;
    const thread = threadId ? this.resolveThread(threadId) : undefined;
    if (!thread || !threadId) {
      this.post({ type: 'rewind:clear', threadId });
      return;
    }
    const info = this.rewindTargetInfo(thread, String(msg.turnId || ''), msg.userIndex);
    if (!info) {
      this.post({ type: 'rewind:clear', threadId });
      return;
    }
    const { ordinal, turnKey, orderedKeys, targetIndex } = info;
    this.pendingRewinds.set(threadId, {
      turnId: turnKey,
      userIndex: ordinal,
      originalText: msg.text,
    });

    // Files touched in turns >= target → restore candidates.
    const root =
      this.tabSessions.getState(threadId)?.workspaceRoot || this.workspaceRoot() || '';
    const plan = rewindRestorePlan(
      this.tabSessions.getState(threadId)?.turnCheckpoints ?? new Map(),
      orderedKeys,
      turnKey,
    );
    const files: ReviewFile[] = [];
    for (const [key, before] of plan) {
      const abs = absFromReviewKey(root, key);
      const external = path.isAbsolute(key) || /^[A-Za-z]:[\\/]/.test(key) || key.startsWith('/');
      let after: string | null = null;
      try {
        const st = fs.statSync(abs);
        if (st.isFile() && st.size <= 2 * 1024 * 1024) {
          after = fs.readFileSync(abs, 'utf8');
        }
      } catch {
        after = null;
      }
      const stats = lineDiffStats(before, after);
      files.push({
        path: key,
        status: before == null ? 'added' : after == null ? 'deleted' : 'modified',
        additions: stats.additions,
        deletions: stats.deletions,
        ...(external ? { external: true, absPath: abs } : {}),
      });
    }

    // Cross-tab warning: other open tabs that also modified these paths.
    const planPaths = new Set(plan.keys());
    const overlappingTabs: Array<{ tabId: string; title: string; paths: string[] }> = [];
    for (const s of this.tabSessions.listStates()) {
      if (s.tabId === threadId) continue;
      const paths = [...(s.changedFiles?.keys() ?? [])].filter((k) => planPaths.has(k));
      if (paths.length) {
        overlappingTabs.push({
          tabId: s.tabId,
          title: s.title || this.resolveThread(s.tabId)?.title || 'Another tab',
          paths,
        });
      }
    }

    // Fork-at-turn is possible when a native jsonl exists and truncates cleanly.
    const sessionId = resumeTargetForThread(thread.nativeSessionId);
    const jsonlPath = sessionId ? findSessionJsonlPath(sessionId) : undefined;
    let canForkSession = false;
    if (targetIndex > 0 && jsonlPath && fs.existsSync(jsonlPath)) {
      try {
        canForkSession = Boolean(
          truncateSessionBeforeUserMessage(
            fs.readFileSync(jsonlPath, 'utf8'),
            msg.text,
            ordinal,
          ),
        );
      } catch {
        canForkSession = false;
      }
    }

    this.post({
      type: 'rewind:state',
      threadId,
      turnId: turnKey,
      userIndex: ordinal,
      files,
      overlappingTabs,
      isFirstTurn: targetIndex <= 0,
      canForkSession,
    });
  }

  private async handleRewindConfirm(
    msg: Extract<WebviewToHostMessage, { type: 'rewind:confirm' }>,
  ): Promise<void> {
    const threadId = msg.threadId || this.activeThreadId;
    const thread = threadId ? this.resolveThread(threadId) : undefined;
    const pending = threadId ? this.pendingRewinds.get(threadId) : undefined;
    this.pendingRewinds.delete(threadId || '');
    if (!thread || !threadId) {
      this.post({ type: 'rewind:clear', threadId });
      return;
    }
    if (this.isTabBusy(threadId)) {
      this.post({
        type: 'error:banner',
        message: 'Wait for the current response to finish before rewinding.',
        recoverable: true,
      });
      this.post({ type: 'rewind:clear', threadId });
      return;
    }
    const info = this.rewindTargetInfo(
      thread,
      pending?.turnId || String(msg.turnId || ''),
      pending?.userIndex ?? msg.userIndex,
    );
    if (!info) {
      this.post({ type: 'rewind:clear', threadId });
      return;
    }
    const { ordinal, turnKey, orderedKeys, targetIndex } = info;
    const originalText = pending?.originalText ?? msg.text;

    // 1) Roll files touched in turns >= target back to their pre-target state.
    const plan = rewindRestorePlan(
      this.tabSessions.getState(threadId)?.turnCheckpoints ?? new Map(),
      orderedKeys,
      turnKey,
    );
    if (msg.restoreFiles && plan.size) {
      const root =
        this.tabSessions.getState(threadId)?.workspaceRoot || this.workspaceRoot() || '';
      const rewindFs: RewindFs = {
        exists: (abs) => fs.existsSync(abs),
        write: (abs, content) => {
          fs.mkdirSync(path.dirname(abs), { recursive: true });
          fs.writeFileSync(abs, content, 'utf8');
        },
        unlink: (abs) => fs.unlinkSync(abs),
        mkdirp: (dir) => fs.mkdirSync(dir, { recursive: true }),
      };
      const result = restoreCheckpointedFiles(
        plan,
        (key) => absFromReviewKey(root, key),
        rewindFs,
      );
      if (result.failed.length) {
        acpLog.warn('rewind file restore failures', { threadId, failed: result.failed });
      }
      // Recompute review entries against restored disk content (net-zero clears).
      await this.attributeReview(threadId, async () => {
        for (const key of plan.keys()) {
          await this.review?.recomputeFile(absFromReviewKey(root, key));
        }
      });
      this.persistReviewOwner();
    }
    this.tabSessions.pruneTurnCheckpoints(threadId, orderedKeys, turnKey);

    // 2) Truncate the visible timeline to just before the target user message.
    const isDraft = this.draftThread?.id === threadId;
    if (isDraft && this.draftThread) {
      let seen = -1;
      const cut = this.draftThread.messages.findIndex((m) => {
        if (m.role !== 'user') return false;
        seen += 1;
        return seen === ordinal;
      });
      if (cut >= 0) this.draftThread.messages = this.draftThread.messages.slice(0, cut);
      this.draftThread.nativeSessionId = undefined;
    } else {
      this.threads.truncateFromUserMessage(threadId, ordinal);
      this.threads.clearNativeSession(threadId);
    }
    this.tabSessions.setSessionId(threadId, undefined);
    if (threadId === this.activeThreadId) {
      this.activeSessionId = undefined;
      this.estimatedCostLabel = undefined;
      this.sessionTotals = undefined;
      this.sessionTotalsLabel = undefined;
    }
    this.usageByTab.delete(threadId);
    const shown = this.resolveThread(threadId);
    if (shown) {
      this.post({ type: 'thread:show', thread: this.toThreadSummary(shown), freshContext: false });
    }
    this.pushThreads();
    this.post({ type: 'rewind:clear', threadId });

    // 3) Respawn the tab transport: fork the truncated jsonl (turn N>1) or fresh.
    let forkFrom: string | undefined;
    if (targetIndex > 0) {
      const sessionId = resumeTargetForThread(thread.nativeSessionId);
      const jsonlPath = sessionId ? findSessionJsonlPath(sessionId) : undefined;
      if (jsonlPath && fs.existsSync(jsonlPath)) {
        const truncated = truncateSessionBeforeUserMessage(
          fs.readFileSync(jsonlPath, 'utf8'),
          originalText,
          ordinal,
        );
        if (truncated) {
          const dir = path.join(this.context.globalStorageUri.fsPath, 'fork-points');
          fs.mkdirSync(dir, { recursive: true });
          forkFrom = path.join(dir, `rewind-${Date.now()}.jsonl`);
          fs.writeFileSync(forkFrom, truncated, 'utf8');
        }
      }
    }
    try {
      const options = this.buildTabTransportOptions(threadId);
      options.forkFrom = forkFrom;
      await this.tabSessions.softRestart(threadId, options);
    } catch (err) {
      acpLog.warn('rewind transport restart failed', {
        threadId,
        error: err instanceof Error ? err.message : String(err),
      });
    }

    // 4) Dispatch the edited prompt as a normal turn (never mutate user text).
    await this.handleSend({
      type: 'turn:send',
      text: msg.text,
      attachedFiles: msg.attachedFiles ?? [],
      tabId: threadId,
      submitId: `rewind-${Date.now()}`,
    });
  }

  private async runGit(args: string[], cwd: string): Promise<string> {
    const { execFile } = await import('child_process');
    return new Promise((resolve) => {
      execFile('git', args, { cwd, windowsHide: true, maxBuffer: 4 * 1024 * 1024 }, (err, stdout) => {
        resolve(err && !stdout ? '' : String(stdout));
      });
    });
  }

  private async contextProviderText(provider: 'problems' | 'git' | 'git:log' | 'terminal' | 'url', url?: string): Promise<string> {
    if (provider === 'problems') {
      const root = this.tabSessions.getState(this.activeThreadId || '')?.workspaceRoot || this.workspaceRoot() || '';
      const items: DiagnosticInput[] = [];
      const severity = ['error', 'warning', 'info', 'hint'] as const;
      for (const [uri, diagnostics] of vscode.languages.getDiagnostics()) {
        for (const diagnostic of diagnostics) {
          items.push({
            file: root ? path.relative(root, uri.fsPath) || uri.fsPath : uri.fsPath,
            line: diagnostic.range.start.line + 1,
            severity: severity[diagnostic.severity] || 'info',
            message: diagnostic.message,
          });
        }
      }
      return formatProblemsContext(items);
    }
    if (provider === 'git' || provider === 'git:log') {
      const cwd = this.tabSessions.getState(this.activeThreadId || '')?.workspaceRoot || this.workspaceRoot() || process.cwd();
      if (provider === 'git:log') {
        return formatGitContext({ status: '', diffStat: '', log: await this.runGit(['log', '--oneline', '-15'], cwd), logOnly: true });
      }
      const status = await this.runGit(['status', '--short'], cwd);
      const unstaged = await this.runGit(['diff', '--stat'], cwd);
      const staged = await this.runGit(['diff', '--cached', '--stat'], cwd);
      return formatGitContext({
        status,
        diffStat: [staged.trim() && `Staged:\n${staged.trim()}`, unstaged.trim() && `Unstaged:\n${unstaged.trim()}`].filter(Boolean).join('\n'),
      });
    }
    if (provider === 'terminal') return formatTerminalContext(this.terminals.recentOutput());
    if (url) return formatUrlContext(url) || '';
    const entered = await vscode.window.showInputBox({ title: 'URL context', prompt: 'Paste an http or https URL', placeHolder: 'https://' });
    return entered ? formatUrlContext(entered) || '' : '';
  }

  private async insertContextProvider(provider: 'problems' | 'git' | 'git:log' | 'terminal' | 'url'): Promise<void> {
    const text = await this.contextProviderText(provider);
    if (!text) return;
    this.post({ type: 'composer:prefill', text, append: true });
  }

  private async expandContextProviders(text: string): Promise<string> {
    const tokens = extractContextTokens(text);
    if (!tokens.length && !/(^|\s)@url\s+https?:\/\//i.test(text)) return text;
    let next = text;
    for (const token of tokens) {
      if (token === 'url') {
        const match = next.match(/@url\s+(https?:\/\/\S+)/i);
        const formatted = match ? formatUrlContext(match[1]!) : undefined;
        if (formatted && match) next = next.replace(match[0], formatted);
        continue;
      }
      const block = await this.contextProviderText(token as 'problems' | 'git' | 'git:log' | 'terminal');
      const pattern = new RegExp(`(^|\\s)@${token.replace(':', '\\:')}(?=\\s|$)`, 'i');
      next = next.replace(pattern, (whole, prefix: string) => `${prefix}${block}`);
    }
    return next;
  }

  private async setPlanMode(threadId: string | undefined, enabled: boolean): Promise<void> {
    if (!threadId) return;
    const state = this.tabSessions.ensureState({
      tabId: threadId,
      workspaceRoot: this.workspaceRoot() || '',
      permissionMode: this.permissionModeForTab(threadId),
    });
    if (enabled) {
      const next = enterPlanMode(
        { planMode: Boolean(state.planMode), priorPermissionMode: state.priorPermissionMode },
        state.permissionMode,
      );
      state.planMode = next.planMode;
      state.priorPermissionMode = next.priorPermissionMode as typeof state.permissionMode;
    } else {
      state.planMode = false;
    }
    const deferred = requestPlanRestart(state, this.isTabBusy(threadId));
    if (!deferred) await this.restartTabForToolMode(threadId);
    this.post({ type: 'plan:state', tabId: threadId, enabled: Boolean(state.planMode), showApprove: false });
    this.pushThreads();
  }

  private async runPendingPlanRestart(threadId: string): Promise<void> {
    const state = this.tabSessions.getState(threadId);
    if (!state) return;
    const childProcessesRunning = [...state.liveTaskLedger.activeTasks.values()].some(
      (task) => task.status === 'running' && task.proc != null,
    ) || [...state.activeTasks.values()].some((task) => task.kind === 'shell');
    if (!shouldRunPendingPlanRestart({
      pendingPlanRestart: state.pendingPlanRestart,
      turnActive: this.isTabTurning(threadId),
      childProcessesRunning,
    })) {
      if (state.pendingPlanRestart && childProcessesRunning) {
        setTimeout(() => void this.runPendingPlanRestart(threadId), 1000);
      }
      return;
    }
    state.pendingPlanRestart = false;
    if (!state.everSpawned || state.hibernated) return;
    const options = this.buildTabTransportOptions(threadId);
    await this.tabSessions.softRestart(threadId, {
      ...options,
      sessionId: planRestartSessionId(state.sessionId, options.sessionId),
    });
  }

  /** Restart an idle tab so its process starts with the tool set for Plan mode or normal mode. */
  private async restartTabForToolMode(threadId: string): Promise<void> {
    const state = this.tabSessions.getState(threadId);
    if (!state?.everSpawned || state.hibernated || this.isTabBusy(threadId)) return;
    const options = this.buildTabTransportOptions(threadId);
    await this.tabSessions.softRestart(threadId, {
      ...options,
      sessionId: planRestartSessionId(state.sessionId, options.sessionId),
    });
  }

  private async approvePlanForTab(threadId: string | undefined): Promise<void> {
    if (!threadId) return;
    const state = this.tabSessions.getState(threadId);
    if (!state?.planMode) return;
    const approved = approvePlan({
      planMode: true,
      priorPermissionMode: state.priorPermissionMode,
    });
    state.planMode = false;
    const mode = approved.permissionMode as typeof state.permissionMode;
    state.permissionMode = mode;
    const prefs = this.openTabPrefs.get(threadId);
    if (prefs) this.openTabPrefs.set(threadId, { ...prefs, permissionMode: mode });
    if (threadId === this.activeThreadId) this.permissionPreset = mode;
    await this.restartTabForToolMode(threadId);
    this.post({ type: 'plan:state', tabId: threadId, enabled: false, showApprove: false });
    this.pushThreads();
    if (threadId !== this.activeThreadId) this.syncActiveTabId(threadId);
    await this.handleSend({
      type: 'turn:send',
      text: approved.prompt,
      attachedFiles: [],
      continuation: true,
    });
  }

  private handleElicitationRequest(params: unknown, tabId: string | undefined): Promise<unknown> {
    const request = (params && typeof params === 'object' ? params : {}) as ElicitationRequest & { mode?: string };
    if (request.mode && request.mode !== 'form') return Promise.resolve({ action: 'cancel' });
    const requestId = `elicit-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    return new Promise((resolve) => {
      const owner = tabId || this.activeThreadId;
      const message: Extract<import('./types').HostToWebviewMessage, { type: 'elicitation:request' }> = {
        type: 'elicitation:request',
        requestId,
        tabId: owner,
        message: request.message || 'Auggie needs more information',
        fields: elicitationFields(request),
      };
      this.elicitationWaiters.set(requestId, { request, resolve, tabId: owner, message });
      if (!owner || owner === this.activeThreadId) this.post(message);
    });
  }

  private respondElicitation(
    requestId: string,
    action: 'accept' | 'decline' | 'cancel',
    content: Record<string, unknown> = {},
  ): void {
    const waiter = this.elicitationWaiters.get(requestId);
    if (!waiter) return;
    if (action === 'accept') {
      const checked = validateElicitationContent(waiter.request, content);
      if (!checked.ok) {
        this.post({ type: 'error:banner', message: checked.errors.join('; '), recoverable: true });
        return;
      }
    }
    this.elicitationWaiters.delete(requestId);
    waiter.resolve(serializeElicitationResponse(action, waiter.request, content));
    this.post({ type: 'elicitation:clear', requestId });
  }

  async prefillDiagnosticFix(uri?: vscode.Uri, diagnostics?: vscode.Diagnostic[]): Promise<void> {
    await vscode.commands.executeCommand('auggieChat.sidebarView.focus');
    const target = uri || vscode.window.activeTextEditor?.document.uri;
    const list = diagnostics?.length
      ? diagnostics
      : target
        ? vscode.languages.getDiagnostics(target)
        : [];
    const diagnostic = list[0];
    const file = target ? vscode.workspace.asRelativePath(target) : '';
    const line = diagnostic ? diagnostic.range.start.line + 1 : 1;
    const message = diagnostic?.message || 'Fix the diagnostic in this file.';
    this.post({
      type: 'composer:prefill',
      text: `Fix this diagnostic in @${file}:${line}\n${message}`,
    });
  }

  async prefillLastTerminalError(): Promise<void> {
    await vscode.commands.executeCommand('auggieChat.sidebarView.focus');
    const failed = this.terminals.lastFailedOutput();
    this.post({
      type: 'composer:prefill',
      text: failed
        ? `Explain and fix the last terminal error.\n\n${failed}`
        : 'Explain and fix the last terminal error.',
    });
  }

  private readonly orgDisabledKey = 'auggieChat.orgDisabledModels';
  /** Persistent per-session + monthly spend ledger (globalStorage, atomic writes). */
  private readonly spendLedger: SpendLedgerStore;
  /** Named Specialist Bots — merged ~/.augment/bots + .augment/bots registry. */
  private botRegistry?: BotRegistry;
  private readonly botTemplatesPath: string;
  private botDirWatchers: vscode.FileSystemWatcher[] = [];
  /** Bot tabs with an unseen completion — cleared when the tab is viewed. */
  private readonly botUnreadTabs = new Set<string>();
  private botReloadTimer: ReturnType<typeof setTimeout> | undefined;
  private estimatedCostLabel: string | undefined;
  /** Context and cost shown for each tab, so switching tabs never shows another tab's usage. */
  private readonly usageByTab = new Map<
    string,
    {
      contextPct?: number;
      contextUsed?: number;
      contextSize?: number;
      cost?: string;
      contextLabel?: string;
      estimatedCostLabel?: string;
      contextBreakdown?: ChatViewProvider['contextBreakdown'];
      sessionTotals?: ChatViewProvider['sessionTotals'];
      sessionTotalsLabel?: string;
    }
  >();

  private saveUsageForTab(tabId: string | undefined): void {
    if (!tabId) return;
    this.usageByTab.set(tabId, {
      contextPct: this.contextPct,
      contextUsed: this.contextUsed,
      contextSize: this.contextSize,
      cost: this.cost,
      contextLabel: this.contextLabel,
      estimatedCostLabel: this.estimatedCostLabel,
      contextBreakdown: this.contextBreakdown,
      sessionTotals: this.sessionTotals,
      sessionTotalsLabel: this.sessionTotalsLabel,
    });
  }

  /** Replace the visible context and cost with the values recorded for this tab. */
  private restoreUsageForTab(tabId: string | undefined): void {
    const saved = tabId ? this.usageByTab.get(tabId) : undefined;
    this.contextPct = saved?.contextPct;
    this.contextUsed = saved?.contextUsed;
    this.contextSize = saved?.contextSize;
    this.cost = saved?.cost;
    this.contextLabel = saved?.contextLabel;
    this.estimatedCostLabel = saved?.estimatedCostLabel;
    this.contextBreakdown = saved?.contextBreakdown;
    this.sessionTotals = saved?.sessionTotals;
    this.sessionTotalsLabel = saved?.sessionTotalsLabel;
    this.hydrateSpendCostForTab(tabId);
  }

  /**
   * Fill the session-cumulative cost label from the spend ledger when the tab has
   * no fresher in-memory value (session resume / tab restore / window reload).
   * Forked sessions have no ledger row → stay blank until their first turn records.
   */
  private hydrateSpendCostForTab(tabId: string | undefined): void {
    if (!tabId || this.estimatedCostLabel) return;
    const thread = this.resolveThread(tabId);
    const sessionId =
      resumeTargetForThread(thread?.nativeSessionId) ??
      resumeTargetForThread(this.tabSessions.getState(tabId)?.sessionId);
    const usd = sessionSpendUsd(this.spendLedger.load(), sessionId);
    if (usd == null) return;
    this.estimatedCostLabel = formatEstimatedCost(usd);
  }

  private readOrgDisabled(): OrgDisabledRecord[] {
    return pruneOrgDisabled(
      this.context.workspaceState.get<OrgDisabledRecord[]>(this.orgDisabledKey, []),
    );
  }

  private markOrgDisabled(modelId: string): void {
    const next = this.readOrgDisabled().filter(
      (record) => record.modelId.toLowerCase() !== modelId.toLowerCase(),
    );
    next.push({ modelId, disabledAt: Date.now() });
    void this.context.workspaceState.update(this.orgDisabledKey, next);
  }

  private readAutoRoutingSettings(): AutoRoutingSettings {
    const cfg = vscode.workspace.getConfiguration('auggie.autoRouting');
    const family = cfg.get<string>('preferredFamily') || 'auto';
    return {
      tierOverrides: cfg.get<Record<string, RegistryTier>>('tierOverrides') ?? {},
      excludeModels: cfg.get<string[]>('excludeModels') ?? [],
      preferredFamily: (['auto', 'claude', 'gpt', 'gemini'].includes(family)
        ? family
        : 'auto') as PreferredFamily,
      newModelsMode: cfg.get<string>('newModelsMode') === 'heuristic' ? 'heuristic' : 'off',
      include500k: this.readRouterInclude500k(),
    };
  }

  private currentRegistry() {
    const loaded = loadModelsGuide({ workspaceRoot: this.workspaceRoot() });
    const targets = resolveConfigTargets(getLastSessionConfigOptions());
    const acpValues = flattenSelectValues(targets.modelOption).map((entry) => entry.value);
    const models = buildModelRegistry({
      liveModels: this.catalog.models.map((model) => ({
        id: model.id,
        provider: model.provider,
        selectableEffortLevels: model.effortLevels,
        label: model.label,
        is500k: model.is500k,
      })),
      acpValues: acpValues.length ? acpValues : undefined,
      guide: loaded.guide,
      settings: this.readAutoRoutingSettings(),
      orgDisabled: this.readOrgDisabled(),
      contextTokens: this.contextUsed,
    });
    return { models, loaded };
  }

  async inspectAutoTiers(): Promise<void> {
    const { models, loaded } = this.currentRegistry();
    const stale = guideStaleness({
      guide: loaded.guide,
      liveIds: this.catalog.models.map((model) => model.id),
    });
    const globalGuide = path.join(os.homedir(), '.augment', 'models-guide.md');
    const guideFile = loaded.source || globalGuide;
    const home = os.homedir();
    const displayGuidePath = guideFile.toLowerCase().startsWith(home.toLowerCase())
      ? `~${guideFile.slice(home.length).replace(/\\/g, '/')}`
      : guideFile;
    let markdown = renderRegistryMarkdown({
      models,
      preferredFamily: this.readAutoRoutingSettings().preferredFamily,
      staleReasons: [...stale.reasons, ...(loaded.warning ? [loaded.warning] : [])],
      guideLoaded: Boolean(loaded.guide),
      guidePath: displayGuidePath,
      guideMatches: guideMatchStats(loaded.guide, models),
      guideFileUri: fs.existsSync(guideFile) ? vscode.Uri.file(guideFile).toString() : undefined,
    });
    const guideMissing = !fs.existsSync(globalGuide);
    if (guideMissing) {
      markdown += '\n## Generate the models guide\n\n`~/.augment/models-guide.md` is not on this device. Built-in heuristics are in use.\n\n[Run /refresh-models](command:auggieChat.refreshModelsGuide)\n';
    }
    await this.openAuggieView(AUTO_TIERS_VIEW_PATH, markdown, 'markdown');
    if (guideMissing) {
      void vscode.window.showInformationMessage(
        'Auggie: ~/.augment/models-guide.md is missing. Built-in heuristics are in use.',
        'Run /refresh-models',
      ).then((choice) => {
        if (choice === 'Run /refresh-models') void this.refreshModelsGuide();
      });
    }
  }

  async refreshModelsGuide(args = ''): Promise<void> {
    const templatePath = this.context.asAbsolutePath('resources/prompts/update-models-guide.md');
    let template = MODELS_GUIDE_UPDATE_PROMPT + '\n\nAdditional notes or preferred family:\n$ARGUMENTS';
    try {
      if (fs.existsSync(templatePath)) template = fs.readFileSync(templatePath, 'utf8');
    } catch {
      // Fall back to the built-in template text if the bundled file cannot be read.
    }
    const prompt = expandModelsGuidePrompt(template, args);
    if (this.activeThreadId && this.isTabBusy(this.activeThreadId)) {
      await this.newTask();
    } else if (!this.activeThreadId) {
      await this.newTask();
    }
    await this.handleSend({
      type: 'turn:send',
      text: prompt,
      attachedFiles: [],
      manualModel: this.openTabPrefs.get(this.activeThreadId || '')?.model || this.activeModel,
    });
  }

  async showSessionStats(): Promise<void> {
    const tabId = this.activeThreadId || '';
    const thread = this.resolveThread(tabId);
    const sessionId =
      resumeTargetForThread(thread?.nativeSessionId) ||
      resumeTargetForThread(this.tabSessions.getState(tabId)?.sessionId);
    const messages = thread?.messages || [];
    if (!sessionId || messages.length === 0) {
      this.post({
        type: 'session:statsCard',
        tabId,
        text: EMPTY_SESSION_STATS_MESSAGE,
      });
      return;
    }
    const args = ['session', 'stats', sessionId, '--json'];
    try {
      const result = await runAuggie(args, {
        cwd: this.workspaceRoot(),
        auggiePath: vscode.workspace.getConfiguration('auggieChat').get<string>('auggiePath') || 'auggie',
        timeoutMs: 20_000,
      });
      if (result.code !== 0) {
        throw new Error(result.stderr.trim() || 'auggie session stats failed');
      }
      const parsed = parseCliJson(result.stdout);
      if (!parsed.ok) throw new Error(parsed.error);
      const rows = formatSessionStatsRows(sessionId, parsed.value);
      this.post({
        type: 'session:statsCard',
        tabId,
        text: rows.map((row) => `${row.label}: ${row.value}`).join('\n'),
        rows,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.post({ type: 'session:statsCard', tabId, text: `Session stats failed: ${message}` });
    }
  }

  async runStartupDiagnostics(): Promise<void> {
    const result = await runAuggie(['--check-startup'], {
      cwd: this.workspaceRoot(),
      auggiePath: vscode.workspace.getConfiguration('auggieChat').get<string>('auggiePath') || 'auggie',
      timeoutMs: 60_000,
    });
    const body = result.stdout.trim() || result.stderr.trim() || '{}';
    let pretty = body;
    const parsedDiagnostics = parseCliJson(body);
    if (parsedDiagnostics.ok) {
      pretty = JSON.stringify(parsedDiagnostics.value, null, 2);
    }
    await this.openAuggieView(STARTUP_DIAGNOSTICS_VIEW_PATH, pretty, 'json');
  }

  /** Open generated content as a read-only virtual document that refreshes in place. */
  private async openAuggieView(viewPath: string, content: string, language: string): Promise<void> {
    const documents = getAuggieViewDocumentProvider();
    if (!documents) {
      const doc = await vscode.workspace.openTextDocument({ content: content, language });
      await vscode.window.showTextDocument(doc, { preview: true });
      return;
    }
    const uri = documents.setContent(viewPath, content) as vscode.Uri;
    const doc = await vscode.workspace.openTextDocument(uri);
    if (doc.languageId !== language) {
      await vscode.languages.setTextDocumentLanguage(doc, language);
    }
    await vscode.window.showTextDocument(doc, { preview: true });
  }

  async openConfigQuickPick(): Promise<void> {
    const root = this.workspaceRoot();
    const home = os.homedir();
    const threadId = this.activeThreadId;
    const sessionId = threadId ? this.resolveThread(threadId)?.nativeSessionId : undefined;
    const events = threadId
      ? tabScopedLogPaths(this.context.globalStorageUri.fsPath, threadId, sessionId).eventsCsv
      : undefined;
    const choices = [
      { label: '~/.augment/settings.json', file: path.join(home, '.augment', 'settings.json') },
      ...(root
        ? [{ label: '.augment/settings.json', file: path.join(root, '.augment', 'settings.json') }]
        : []),
      { label: '~/.augment/models-guide.md', file: path.join(home, '.augment', 'models-guide.md') },
      ...(events ? [{ label: "Current tab's events.csv", file: events }] : []),
    ];
    const pick = await vscode.window.showQuickPick(choices, { title: 'Open config' });
    if (!pick) return;
    if (!fs.existsSync(pick.file)) {
      fs.mkdirSync(path.dirname(pick.file), { recursive: true });
      fs.writeFileSync(pick.file, pick.file.endsWith('.json') ? '{\n}\n' : '', 'utf8');
    }
    const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(pick.file));
    await vscode.window.showTextDocument(doc);
  }

  private watchModelGuidesAndMcpConfig(): void {
    const homeGuide = vscode.Uri.file(path.join(os.homedir(), '.augment', 'models-guide.md'));
    const watchers = [
      vscode.workspace.createFileSystemWatcher(
        new vscode.RelativePattern(path.dirname(homeGuide.fsPath), 'models-guide.md'),
      ),
      vscode.workspace.createFileSystemWatcher('**/.augment/models-guide.md'),
      vscode.workspace.createFileSystemWatcher(
        new vscode.RelativePattern(path.join(os.homedir(), '.augment'), 'settings.json'),
      ),
      vscode.workspace.createFileSystemWatcher('**/.augment/settings.json'),
      vscode.workspace.createFileSystemWatcher('**/.augment/settings.local.json'),
      vscode.workspace.createFileSystemWatcher('**/*.toml'),
      vscode.workspace.createFileSystemWatcher(
        new vscode.RelativePattern(path.join(os.homedir(), '.augment'), '**/*.toml'),
      ),
    ];
    const reloadGuide = () => {
      const loaded = loadModelsGuide({ workspaceRoot: this.workspaceRoot() });
      if (loaded.warning && loaded.warning.includes('malformed')) {
        void vscode.window.showWarningMessage(`Auggie: ${loaded.warning}`);
      }
      this.currentRegistry();
    };
    for (const watcher of watchers.slice(0, 2)) {
      watcher.onDidChange(reloadGuide);
      watcher.onDidCreate(reloadGuide);
      watcher.onDidDelete(reloadGuide);
      this.context.subscriptions.push(watcher);
    }
    const markDirty = (uri: vscode.Uri) => {
      if (!this.isTrackedMcpConfig(uri.fsPath)) return;
      const normalized = path.resolve(uri.fsPath).toLowerCase();
      const currentHash = this.currentMcpHash();
      if (this.baselineMcpHash === undefined) {
        this.baselineMcpHash = currentHash;
        return;
      }
      if (!mcpHashChanged(this.baselineMcpHash, currentHash)) {
        this.clearExternalMcpBannerState();
        return;
      }
      const recentTabEdit = this.tabMcpEdits.get(normalized);
      if (recentTabEdit && Date.now() - recentTabEdit.at < 15_000) {
        const owner = this.tabSessions.getState(recentTabEdit.tabId);
        if (owner) {
          owner.mcpConfigDirty = true;
          owner.mcpChangeFromTab = true;
        }
        return;
      }
      for (const state of this.tabSessions.listStates()) {
        if (state.mcpChangeFromTab && state.mcpConfigDirty) continue;
        state.mcpExternalChange = true;
      }
      this.post({
        type: 'mcp:restartBanner',
        tabId: this.activeThreadId || '',
        message: 'MCP config changed · Restart Auggie CLI',
        canRestart: true,
        external: true,
      });
    };
    this.baselineMcpHash = this.currentMcpHash();
    for (const watcher of watchers.slice(2)) {
      watcher.onDidChange(markDirty);
      watcher.onDidCreate(markDirty);
      watcher.onDidDelete(markDirty);
      this.context.subscriptions.push(watcher);
    }
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration('auggie.autoRouting')) reloadGuide();
    }, null, this.context.subscriptions);
  }

  private applyAdaptiveAutoRoute(
    threadId: string,
    promptText: string,
    decision: import('./modelRouter').TurnRouteDecision,
    autoProfile: string | undefined,
    hasImages: boolean,
    stronger: boolean,
    attachedFileCount = 0,
  ): { decision: import('./modelRouter').TurnRouteDecision; promptText: string } {
    const nudgeResult = stripRoutingNudge(promptText);
    if (!autoProfile) return { decision, promptText: nudgeResult.text };
    const { models } = this.currentRegistry();
    const state = this.tabSessions.ensureState({
      tabId: threadId,
      workspaceRoot: this.workspaceRoot() || '',
    });
    const settings = this.readAutoRoutingSettings();
    const promptComplexity = classifyPromptComplexity({
      promptText: nudgeResult.text,
      attachedFileCount,
      hasImages,
    });
    const complexity =
      promptComplexity === 'heavy'
        ? 3
        : promptComplexity === 'complex'
          ? 2
          : promptComplexity === 'standard'
            ? 1
            : 0;
    let tier = tierForProfile(autoProfile, promptComplexity, nudgeResult.nudge);
    if (stronger) tier = oneTierHigher(tier);

    const sticky = !stronger && promptComplexity !== 'simple' && shouldHoldWarmModel({
      memory: {
        lastModelId: state.lastModelId,
        lastTurnAt: state.lastTurnAt,
        lastEffort: state.lastEffort,
        recentFailures: state.recentFailures,
        wasInterrupted: state.wasInterrupted,
        lastComplexity: state.lastComplexity,
      },
      promptText: nudgeResult.text,
      complexity,
      nudge: nudgeResult.nudge,
    });

    let picked = sticky
      ? models.find(
          (model) =>
            model.normalizedId === state.lastModelId?.replace(/^augment\//i, '').toLowerCase() ||
            model.acpValue === state.lastModelId,
        )
      : undefined;
    if (picked && !isRegistryAutoEligible(picked)) picked = undefined;
    if (picked && hasImages && picked.multimodal === false) picked = undefined;
    const tierRank: Record<string, number> = { T0: 0, T1: 1, T2: 2, T3: 3 };
    if (picked && (tierRank[picked.tier] ?? -1) < (tierRank[tier] ?? 0)) {
      // A jump in prompt complexity always escalates past the warm model.
      picked = undefined;
    }

    const current = models.find(
      (model) =>
        model.id === decision.model ||
        model.acpValue === decision.model ||
        model.normalizedId === decision.model.replace(/^augment\//i, '').toLowerCase(),
    );
    const stickyKept = Boolean(picked);
    if (!picked) {
      picked =
        pickRegistryModel({
          models,
          tier,
          preferredFamily: settings.preferredFamily,
          hasImages,
          contextTokens: this.contextUsed,
        }) ||
        (current && isRegistryAutoEligible(current) ? current : undefined);
    }
    if (!picked) return { decision, promptText: nudgeResult.text };

    const intent: EffortIntent = promptComplexity === 'simple'
      ? 'low'
      : sticky
      ? 'low'
      : nudgeResult.nudge === 'fast'
        ? 'low'
        : nudgeResult.nudge === 'max'
          ? 'max'
          : nudgeResult.nudge === 'deep'
            ? 'high'
            : ((decision.thinking || 'medium') as EffortIntent);
    const effort = sticky
      ? clampEffortToSelectable('low', picked.selectableEffortLevels) ||
        clampEffortToSelectable(intent, picked.selectableEffortLevels)
      : clampEffortToSelectable(intent, picked.selectableEffortLevels);
    const reason = explainRoute({
      tier: picked.tier === 'excluded' ? tier : picked.tier,
      sticky: sticky && stickyKept,
      effort,
      source: picked.source,
      nudge: nudgeResult.nudge,
    });
    return {
      promptText: nudgeResult.text,
      decision: {
        ...decision,
        model: picked.acpValue,
        thinking: (effort || decision.thinking) as import('./defaults').ThinkingEffort,
        reason,
        stickyReused: sticky,
      },
    };
  }

  private appendTurnEvent(
    threadId: string,
    model: string,
    tier: string,
    effort: string,
    estimatedCostUsd?: number,
  ): void {
    try {
      const sessionId = this.resolveThread(threadId)?.nativeSessionId;
      const dir = ensureTabLogDir(this.context.globalStorageUri.fsPath, threadId, sessionId);
      const file = path.join(dir, 'events.csv');
      if (!fs.existsSync(file)) {
        fs.writeFileSync(file, 'timestamp,model,tier,effort,estimatedCostUsd\n', 'utf8');
      }
      const cost = estimatedCostUsd == null ? '' : estimatedCostUsd.toFixed(6);
      fs.appendFileSync(
        file,
        `${new Date().toISOString()},${csvCell(model)},${csvCell(tier)},${csvCell(effort)},${cost}\n`,
        'utf8',
      );
    } catch {
      // logging must not fail a turn
    }
  }

  private async maybeHandleMcpChange(threadId: string): Promise<void> {
    const state = this.tabSessions.getState(threadId);
    if (!state?.mcpConfigDirty) return;
    // Require a real mcpServers content-hash change — a tool/shell command that
    // merely mentions settings.json (or edits non-MCP keys) must never raise
    // the restart banner or trigger an auto-restart.
    const currentHash = this.currentMcpHash();
    if (this.baselineMcpHash === undefined) {
      this.baselineMcpHash = currentHash;
    }
    if (!mcpHashChanged(this.baselineMcpHash, currentHash)) {
      state.mcpConfigDirty = false;
      state.mcpChangeFromTab = false;
      state.mcpExternalChange = false;
      state.mcpRestartWaitingForShells = false;
      return;
    }
    // A user-interrupted turn never earns "Restart & Continue" — the user
    // explicitly stopped the agent. Surface only the passive notice; the dirty
    // flag clears now and the baseline is acknowledged on dismiss/restart, so
    // it cannot reappear on later interrupts or tab switches.
    const turnTransport = this.tabSessions.getTransport(threadId);
    if (state.wasInterrupted || turnTransport?.lastStopReason === 'cancelled') {
      state.mcpConfigDirty = false;
      state.mcpChangeFromTab = false;
      state.mcpExternalChange = true;
      state.mcpRestartWaitingForShells = false;
      this.post({
        type: 'mcp:restartBanner',
        tabId: threadId,
        message: 'MCP config changed · Restart Auggie CLI',
        canRestart: true,
        external: true,
      });
      return;
    }
    const shellRunning = [...state.liveTaskLedger.activeTasks.values()].some(
      (task) => task.status === 'running' && task.proc != null,
    ) || [...state.activeTasks.values()].some((task) => task.kind === 'shell');
    const files = [
      path.join(os.homedir(), '.augment', 'settings.json'),
      path.join(this.workspaceRoot() || '', '.augment', 'settings.json'),
      path.join(this.workspaceRoot() || '', '.augment', 'settings.local.json'),
    ];
    let jsonValid = true;
    let jsonError: string | undefined;
    for (const file of files) {
      if (!fs.existsSync(file)) continue;
      const checked = validateJsonConfig(fs.readFileSync(file, 'utf8'));
      if (!checked.ok) {
        jsonValid = false;
        jsonError = `${file}: ${checked.error}`;
      }
    }
    const mode = state.permissionMode;
    const decision = decideMcpRestart({
      state,
      turnEnded: true,
      shellChildrenRunning: shellRunning,
      permissionMode: mode,
      autoRestartEnabled:
        vscode.workspace.getConfiguration('auggie').get<boolean>('autoRestartOnMcpChange') ?? false,
      jsonValid,
      jsonError,
    });
    if (decision.action === 'wait') {
      state.mcpRestartWaitingForShells = true;
      return;
    }
    state.mcpRestartWaitingForShells = false;
    if (decision.action === 'invalid') {
      this.post({ type: 'error:banner', message: `MCP config is invalid: ${decision.error}`, recoverable: true });
      return;
    }
    if (decision.action === 'auto-restart') {
      const next = noteAutoRestart(state);
      state.mcpConfigDirty = next.mcpConfigDirty;
      state.consecutiveAutoRestarts = next.consecutiveAutoRestarts;
      const sessionId = state.sessionId;
      const options = this.buildTabTransportOptions(threadId);
      await this.tabSessions.softRestart(threadId, { ...options, sessionId: sessionId || options.sessionId });
      if (state.pendingQueue.length > 0) {
        this.post({ type: 'queue:drain', tabId: threadId });
      } else {
        const transport = this.tabSessions.getTransport(threadId);
        await transport?.sendTurn(`mcp-continue-${Date.now()}`, 'Continue');
      }
      return;
    }
    if (decision.action === 'banner' || decision.action === 'circuit-open') {
      this.post({
        type: 'mcp:restartBanner',
        tabId: threadId,
        message:
          decision.action === 'circuit-open'
            ? 'MCP config updated · automatic restart already used'
            : 'MCP config updated · Restart & Continue',
        canRestart: decision.action === 'banner',
      });
    }
  }

  private async handleSlashAction(
    action: import('./types').LocalSlashAction,
    activeTabId?: string,
  ): Promise<void> {
    switch (action) {
      case 'refresh-models':
        await this.refreshModelsGuide();
        break;
      case 'worktree':
        await this.newWorktreeTab();
        break;
      case 'ro':
        await this.newReadOnlyTask();
        break;
      case 'models':
        await this.inspectAutoTiers();
        break;
      case 'stats':
        await this.showSessionStats();
        break;
      case 'diagnostics':
        await this.runStartupDiagnostics();
        break;
      case 'open-config':
        await this.openConfigQuickPick();
        break;
      case 'new':
        await this.newTask();
        break;
      case 'clear':
        await this.clearActiveTabSession();
        break;
      case 'compact':
        await this.handleSession('compact');
        break;
      case 'fork':
        await this.forkActiveSession(undefined, activeTabId);
        break;
      case 'terminal':
        await this.handleTerminalHandoff(activeTabId);
        break;
      case 'export':
        await this.exportActiveSession(activeTabId);
        break;
      case 'restart-mcp':
        await this.restartAllAuggieProcesses({ announce: true });
        break;
      case 'mcp':
        await this.showMcpStatusCard();
        break;
      default:
        break;
    }
  }

  /** Keep host activeThreadId aligned with the tab currently visible in the webview. */
  private syncActiveTabId(threadId: string | undefined): void {
    const id = threadId?.trim();
    if (!id) return;
    const switching = this.activeThreadId !== id;
    if (this.botUnreadTabs.delete(id)) this.pushAgentsState();
    if (switching) {
      this.persistActiveReview();
      this.saveUsageForTab(this.activeThreadId);
      this.activeThreadId = id;
      this.restoreUsageForTab(id);
      this.ensureTabOpen(id);
      const thread = this.resolveThread(id);
      // Bind host activeSessionId to THIS tab only — never keep a stale global UUID.
      this.activeSessionId = resumeTargetForThread(thread?.nativeSessionId);
      const prefs = this.openTabPrefs.get(id);
      if (prefs) {
        this.activeModel = prefs.model || this.activeModel;
        this.activeEffort = prefs.effort || this.activeEffort;
        this.permissionPreset = prefs.permissionMode || this.permissionPreset;
      }
      this.loadTabReview(id);
      this.pushReviewForActiveThread();
      const focused = this.tabSessions.getState(id);
      if (focused?.hibernated && (focused.everSpawned || focused.sessionId)) {
        void this.ensureTabTransport(id).catch((err) => {
          const message = err instanceof Error ? err.message : String(err);
          this.post({
            type: 'error:banner',
            message: `Could not resume Auggie in this tab: ${message}`,
            recoverable: true,
          });
        });
      }
    }
    // Always re-push the per-tab Terminal banner for the visible tab.
    this.pushTerminalHandoffBanner(id);
    this.pushLiveTaskState(id);
    if (switching) this.postTurnState(this.isTabTurning(id) ? 'running' : 'idle');
  }

  private async pushSlashCommands(): Promise<void> {
    const root = this.workspaceRoot();
    const cfg = vscode.workspace.getConfiguration('auggieChat');
    const auggiePath = cfg.get<string>('auggiePath') || 'auggie';
    const commands = await discoverSlashCommands({
      workspaceRoot: root,
      auggiePath,
      force: true,
    });
    this.discoveredCommands = discoverCommandsFromDisk(root);
    this.post({
      type: 'slash:commands',
      commands: commands.map(toSlashCommandView),
    });
  }

  private async forkActiveSession(
    explicitSessionId?: string,
    activeTabId?: string,
  ): Promise<void> {
    if (activeTabId) this.syncActiveTabId(activeTabId);
    if (this.isTabBusy(this.activeThreadId)) {
      this.post({ type: 'error:banner', message: FORK_BUSY_MESSAGE, recoverable: true });
      return;
    }
    await this.ensureStarted();
    const sourceThreadId = this.activeThreadId;
    const sourceThread = sourceThreadId ? this.resolveThread(sourceThreadId) : undefined;
    // Fork source is ONLY the active tab's session — never transport's live UUID from another tab.
    const forkFrom =
      explicitSessionId?.trim() || resumeTargetForThread(sourceThread?.nativeSessionId);
    if (!forkFrom) {
      throw new Error('Nothing to fork yet — send a message first.');
    }

    const sourceTitle = (sourceThread?.title || 'Chat').trim() || 'Chat';
    const sourcePrefs = sourceThreadId ? this.openTabPrefs.get(sourceThreadId) : undefined;

    // Keep the source tab's review map intact; fork starts with a clean review slate.
    this.persistActiveReview();
    const forked = this.threads.create(`${sourceTitle} (fork)`);
    // The fork lives in its OWN auggie --acp; the source tab's process is untouched.
    if (sourceThreadId && this.isTabReadOnly(sourceThreadId)) {
      this.markTabReadOnly(forked.id, true);
    }
    this.syncActiveTabPrefsFromComposer();
    this.activeThreadId = forked.id;
    this.tabSessions.ensureState({
      tabId: forked.id,
      workspaceRoot: this.workspaceRoot() || '',
      title: forked.title,
      isReadOnly: this.isTabReadOnly(forked.id),
    });
    const forkOptions = this.buildTabTransportOptions(forked.id);
    const forkTransport = await this.tabSessions.startTab(forked.id, {
      ...forkOptions,
      sessionId: undefined,
      forkFrom,
    });
    this.syncExplicitPathsToTransport(forked.id);
    this.activeSessionId = forkTransport.nativeSessionId;
    this.ensureTabOpen(forked.id);
    this.tabSessions.clearChangedFiles(forked.id);
    this.loadTabReview(forked.id);
    this.threads.bindNativeSession(forked.id, this.activeSessionId);

    // Preserve model / Auto profile + permission preset on the fork tab.
    if (sourcePrefs) {
      this.openTabPrefs.set(forked.id, { ...sourcePrefs });
      this.activeModel = sourcePrefs.model || this.activeModel;
      this.activeEffort = sourcePrefs.effort || this.activeEffort;
      this.permissionPreset = sourcePrefs.permissionMode || this.permissionPreset;
    } else if (this.activeModel) {
      this.openTabPrefs.set(forked.id, {
        model: this.activeModel,
        effort: this.activeEffort,
        permissionMode: this.permissionPreset,
      });
    }

    // Copy UI transcript so the fork tab isn't blank while ACP loads history.
    if (sourceThread?.messages?.length) {
      for (const msg of sourceThread.messages) {
        const extra = msg as {
          model?: string;
          effort?: string;
          routeReason?: string;
          routeProfile?: string;
          steps?: StepSummary[];
          activityNotes?: import('./turnActivity').ActivityNoteEntry[];
          costLabel?: string;
        };
        this.threads.appendMessage(forked.id, {
          role: msg.role,
          text: msg.text,
          turnId: msg.turnId,
          at: msg.at,
          model: extra.model,
          effort: extra.effort,
          routeReason: extra.routeReason,
          routeProfile: extra.routeProfile,
          steps: extra.steps,
          activityNotes: extra.activityNotes,
          costLabel: extra.costLabel,
        });
      }
    }

    this.pushThreads();
    this.pushReviewForActiveThread();
    await this.refreshSessions();
    this.postTurnState('idle');
    const shown = this.resolveThread(forked.id);
    if (shown) {
      this.post({
        type: 'thread:show',
        thread: this.toThreadSummary(shown),
        freshContext: false,
      });
    }
  }

  private async clearActiveTabSession(): Promise<void> {
    if (this.isTabBusy(this.activeThreadId)) {
      this.post({
        type: 'error:banner',
        message: 'Wait for the current turn to finish before clearing.',
        recoverable: true,
      });
      return;
    }
    await this.ensureStarted();
    const threadId = this.activeThreadId;
    if (!threadId) {
      await this.newTask();
      return;
    }
    this.persistActiveReview();
    this.tabSessions.clearChangedFiles(threadId);
    this.loadTabReview(threadId);
    this.approvalsByThread.clearThread(threadId);
    const clearTransport = this.tabSessions.getTransport(threadId);
    const clearState = this.tabSessions.getState(threadId);
    if (clearTransport && clearState?.everSpawned && !clearState.hibernated) {
      clearTransport.clearSessionAllowances();
      await clearTransport.newSession();
      this.activeSessionId = clearTransport.nativeSessionId;
    } else {
      // No live process for this tab (draft / hibernated): next send starts a fresh session.
      this.activeSessionId = undefined;
    }
    this.tabSessions.setSessionId(threadId, this.activeSessionId);
    if (this.activeSessionId) {
      this.threads.bindNativeSession(threadId, this.activeSessionId);
    }
    // Wipe UI transcript for this tab.
    const thread = this.resolveThread(threadId);
    if (thread) {
      if ('isDraft' in thread && thread.isDraft) {
        thread.messages = [];
        thread.title = 'New Chat';
        thread.updatedAt = new Date().toISOString();
        thread.nativeSessionId = this.activeSessionId;
      } else {
        this.threads.persist({
          id: thread.id,
          title: 'New Chat',
          updatedAt: new Date().toISOString(),
          nativeSessionId: this.activeSessionId,
          messages: [],
        });
      }
    }
    this.pushThreads();
    this.pushReviewForActiveThread();
    this.postTurnState('idle');
    const shown = this.resolveThread(threadId);
    if (shown) {
      this.post({
        type: 'thread:show',
        thread: this.toThreadSummary(shown),
        freshContext: true,
      });
    }
  }

  private async exportActiveSession(activeTabId?: string): Promise<void> {
    if (activeTabId) this.syncActiveTabId(activeTabId);
    await this.ensureStarted();
    const thread = this.activeThreadId ? this.resolveThread(this.activeThreadId) : undefined;
    const target = await vscode.window.showSaveDialog({
      saveLabel: 'Export',
      filters: { HTML: ['html'], All: ['*'] },
      defaultUri: vscode.Uri.file(
        path.join(
          this.workspaceRoot() || os.homedir(),
          `${(thread?.title || 'auggie-session').replace(/[<>:"/\\|?*]/g, '_').slice(0, 48)}.html`,
        ),
      ),
    });
    if (!target) return;
    const outPath = target.fsPath;
    const cfg = vscode.workspace.getConfiguration('auggieChat');
    const auggiePath = cfg.get<string>('auggiePath') || 'auggie';
    const sessionRef = resumeTargetForThread(thread?.nativeSessionId);
    const args = sessionRef
      ? ['--export', outPath, '--session', sessionRef]
      : ['--export', outPath];
    const result = await runAuggie(args, {
      auggiePath,
      cwd: this.workspaceRoot(),
      timeoutMs: 60_000,
    });
    if (result.code !== 0) {
      throw new Error(result.stderr.trim() || result.stdout.trim() || 'auggie --export failed');
    }
    const doc = await vscode.workspace.openTextDocument(target);
    await vscode.window.showTextDocument(doc, { preview: false });
  }

  private async handleTerminalHandoff(activeTabId?: string): Promise<void> {
    if (activeTabId) this.syncActiveTabId(activeTabId);
    if (this.isTabBusy(activeTabId?.trim() || this.activeThreadId)) {
      this.post({ type: 'error:banner', message: TERMINAL_BUSY_MESSAGE, recoverable: true });
      return;
    }
    const root = this.workspaceRoot();
    if (!root) {
      throw new Error('Open a workspace folder before handing off to Terminal.');
    }
    const threadId = activeTabId?.trim() || this.activeThreadId;
    if (!threadId) {
      throw new Error('No active chat tab.');
    }
    this.syncActiveTabId(threadId);
    const thread = this.resolveThread(threadId);
    // Strictly this tab's session — never transport.nativeSessionId / stale activeSessionId.
    const resumeTarget = resumeTargetForThread(thread?.nativeSessionId);
    const sessionPath = resolveTabSessionForHandoff({
      tabId: threadId,
      title: thread?.title,
      sessionId: resumeTarget,
      sessionFilePath: undefined,
    });
    // Release warm ACP's in-memory copy before TUI takes the same session.
    if (resumeTarget) {
      void this.tabSessions.getTransport(threadId)?.tryCloseSession(resumeTarget);
    }
    const preStat = sessionPath ? readJsonlStat(sessionPath) : undefined;
    const cfg = vscode.workspace.getConfiguration('auggieChat');
    const auggiePath = cfg.get<string>('auggiePath') || 'auggie';
    const prefs = this.openTabPrefs.get(threadId);
    const plan = buildTerminalHandoffCommand({
      auggiePath,
      sessionPath,
      tabTitle: thread?.title || 'Chat',
      cwd: this.tabSessions.getState(threadId)?.workspaceRoot || root,
      permissionPreset: prefs?.permissionMode || this.permissionPreset,
    });
    acpLog.info('terminal.handoff', {
      activeTabId: threadId,
      sessionId: thread?.nativeSessionId,
      sessionPath: sessionPath || null,
      fresh: !sessionPath,
      jsonlStat: preStat || null,
    });
    const terminal = vscode.window.createTerminal({
      name: plan.name,
      cwd: plan.cwd,
    });
    this.handoffTerminals.set(terminal, { threadId, sessionPath });
    this.handedOffTabs = setHandedOffTab(this.handedOffTabs, threadId, {
      terminalName: plan.name,
      openedAt: Date.now(),
      jsonlStat: preStat,
    });
    if (preStat) {
      this.threads.setLastSyncedJsonlStat(threadId, {
        path: preStat.path,
        mtimeMs: preStat.mtimeMs,
        size: preStat.size,
      });
    }
    terminal.show(true);
    terminal.sendText(plan.commandLine, true);
    this.pushTerminalHandoffBanner(threadId);
  }

  private async refreshAfterTerminalHandoff(threadId: string | undefined): Promise<void> {
    if (!threadId) return;
    await this.syncTabFromDisk(threadId, {
      recycleAcp: true,
      reason: 'terminal_refresh',
      clearHandoffBanner: true,
    });
  }

  /**
   * Rehydrate tab transcript from sessions-v2 `.jsonl` (active leaf branch),
   * push webview + telemetry, and optionally recycle idle ACP so the next
   * prompt chains onto the CLI's latest parentId.
   */
  private async syncTabFromDisk(
    threadId: string,
    opts?: {
      recycleAcp?: boolean;
      reason?: string;
      clearHandoffBanner?: boolean;
    },
  ): Promise<{
    synced: boolean;
    messageCount: number;
    leafId?: string;
    acpRecycled: boolean;
  }> {
    const thread = this.resolveThread(threadId);
    const sessionId = resumeTargetForThread(thread?.nativeSessionId);
    if (!sessionId) {
      if (opts?.clearHandoffBanner) this.clearTerminalHandoffForTab(threadId);
      return { synced: false, messageCount: 0, acpRecycled: false };
    }

    const transcript = loadSessionTranscript(sessionId);
    if (!transcript) {
      if (opts?.clearHandoffBanner) this.clearTerminalHandoffForTab(threadId);
      acpLog.warn('session.refresh_sync missing jsonl', {
        tabId: threadId,
        sessionId,
        reason: opts?.reason,
      });
      return { synced: false, messageCount: 0, acpRecycled: false };
    }

    // Completely replace UI messages with the active disk branch.
    if (this.draftThread?.id === threadId) {
      this.draftThread.messages = transcript.messages.slice() as DraftThreadRecord['messages'];
      this.draftThread.updatedAt = new Date().toISOString();
    } else {
      this.threads.replaceMessages(threadId, transcript.messages);
    }
    this.threads.setLastSyncedJsonlStat(threadId, {
      path: transcript.stat.path,
      mtimeMs: transcript.stat.mtimeMs,
      size: transcript.stat.size,
    });

    // Reconstruct historical subagent runs for the inspect drawer.
    try {
      const jsonlText = fs.readFileSync(transcript.jsonlPath, 'utf8');
      const runs = reconstructSubagentRunsFromJsonl(jsonlText);
      if (this.activeThreadId === threadId) {
        this.post({ type: 'subagent:sync', runs });
      }
    } catch {
      // fail-silent
    }

    this.pushThreads();
    if (this.activeThreadId === threadId) {
      const shown = this.resolveThread(threadId);
      if (shown) {
        this.post({
          type: 'thread:show',
          thread: this.toThreadSummary(shown),
          freshContext: false,
        });
      }
    }

    await this.refreshStats();
    if (this.activeThreadId === threadId) {
      this.postTurnState(this.isTabTurning(threadId) ? 'running' : 'idle');
    }

    let acpRecycled = false;
    // Per-tab: only recycle THIS tab's process, and only when its transport is idle.
    const recycleTransport = this.tabSessions.getTransport(threadId);
    const shouldRecycle =
      Boolean(opts?.recycleAcp) && Boolean(recycleTransport) && !recycleTransport?.isTurning;
    if (shouldRecycle && recycleTransport) {
      try {
        await this.ensureStarted();
        const result = await recycleTransport.recycleAndResumeSession(sessionId);
        acpRecycled = result.recycled;
        const recycledId = recycleTransport.nativeSessionId ?? sessionId;
        if (this.activeThreadId === threadId) this.activeSessionId = recycledId;
        this.threads.bindNativeSession(threadId, recycledId);
        this.tabSessions.setSessionId(threadId, recycledId);
        this.freshContext = false;
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        this.post({
          type: 'error:banner',
          message: `Could not re-bind session after sync: ${message}`,
          recoverable: true,
        });
      }
    }

    if (opts?.clearHandoffBanner) {
      this.clearTerminalHandoffForTab(threadId);
    }

    acpLog.info('session.refresh_sync', {
      tabId: threadId,
      sessionId,
      messageCount: transcript.messages.length,
      leafId: transcript.leafId,
      acpRecycled,
      reason: opts?.reason || 'sync',
      jsonlPath: transcript.jsonlPath,
    });

    return {
      synced: true,
      messageCount: transcript.messages.length,
      leafId: transcript.leafId,
      acpRecycled,
    };
  }

  /** Compare on-disk `.jsonl` mtime/size to the tab's lastSyncedJsonlStat. */
  private async tabJsonlDrifted(threadId: string): Promise<boolean> {
    const thread = this.resolveThread(threadId);
    const sessionId = resumeTargetForThread(thread?.nativeSessionId);
    if (!sessionId) return false;
    const jsonlPath =
      thread && 'lastSyncedJsonlStat' in thread && thread.lastSyncedJsonlStat?.path
        ? thread.lastSyncedJsonlStat.path
        : findSessionJsonlPath(sessionId);
    if (!jsonlPath) return false;
    const current = await readJsonlStatAsync(jsonlPath);
    const previous: SyncedJsonlStat | undefined =
      thread && 'lastSyncedJsonlStat' in thread ? thread.lastSyncedJsonlStat : undefined;
    return jsonlStatDrifted(previous, current);
  }

  private rememberJsonlStatForTab(threadId: string, sessionId?: string): void {
    const id = resumeTargetForThread(sessionId);
    if (!id) return;
    const jsonlPath = findSessionJsonlPath(id);
    if (!jsonlPath) return;
    const stat = readJsonlStat(jsonlPath);
    if (!stat) return;
    this.threads.setLastSyncedJsonlStat(threadId, {
      path: stat.path,
      mtimeMs: stat.mtimeMs,
      size: stat.size,
    });
  }

  /**
   * `sessionId` may be a UI thread id or a native Auggie session id.
   * UI messages always restore from ThreadStore; native ACP resume is best-effort.
   * While another tab owns an in-flight turn/approval, switching is view-only —
   * never disrupt that ACP stream or rebind the live session.
   */
  private async resumeThreadOrSession(sessionId?: string): Promise<void> {
    if (!sessionId) {
      throw new Error('resume requires sessionId');
    }

    // Snapshot current thread's review before switching away.
    this.persistActiveReview();

    const thread =
      (this.draftThread?.id === sessionId ? this.draftThread : undefined) ??
      this.threads.get(sessionId) ??
      this.threads.listHistory().find((t) => t.nativeSessionId === sessionId);

    // Per-tab ACP: switching tabs is always view-only for OTHER tabs' processes.
    const targetId = thread?.id ?? this.activeThreadId;
    const viewOnly = Boolean(targetId && this.isTabBusy(targetId));

    this.freshContext = false;
    if (thread) {
      // Save outgoing tab prefs, then restore or re-seed the incoming tab.
      this.syncActiveTabPrefsFromComposer();
      if (this.activeThreadId !== thread.id) this.saveUsageForTab(this.activeThreadId);
      this.activeThreadId = thread.id;
      this.restoreUsageForTab(thread.id);
      this.ensureTabOpen(thread.id);
      this.tabSessions.touch(thread.id);
      // Closed → History reopen: no map entry → seed defaults. Still-open: restore.
      this.activateTabComposer(thread.id);
      // Swap in this thread's in-memory review (or empty) so Session A never leaks into B.
      this.loadTabReview(thread.id);
      const incoming = this.tabSessions.getState(thread.id);
      if (incoming?.hibernated && this.ready && (incoming.everSpawned || incoming.sessionId)) {
        void this.ensureTabTransport(thread.id).catch((err) => {
          const message = err instanceof Error ? err.message : String(err);
          acpLog.warn('hibernated tab respawn failed', { threadId: thread.id, message });
        });
      }
      // A background tab may have streamed while hidden — repaint from the store.
      this.flushLiveTurnToStore(thread.id);
      // Always paint UI history first — native ACP resume is best-effort on 1.x.
      this.post({
        type: 'thread:show',
        thread: this.toThreadSummary(this.resolveThread(thread.id) ?? thread),
        freshContext: false,
      });
      this.pushComposerPrefsToWebview();
      this.pushThreads();
      this.pushReviewForActiveThread();
      this.syncApprovalsForActiveThread();
      this.pushTabAttention();
      this.postTurnState(this.isTabTurning(thread.id) ? 'running' : 'idle');
      this.publishLiveTask(thread.id, { snapshot: true });
      this.pushLiveTaskState(thread.id);
    }

    if (viewOnly) {
      // Visible thread only — that tab's own process keeps running untouched.
      this.activeSessionId = resumeTargetForThread(thread?.nativeSessionId) ?? this.activeSessionId;
      this.postTurnState(this.isTabTurning(this.activeThreadId) ? 'running' : 'idle');
      return;
    }

    // Unused draft tabs have no ACP session yet — skip resume/new until first send.
    if (thread && 'isDraft' in thread && thread.isDraft) {
      this.activeSessionId = undefined;
      this.postTurnState('idle');
      return;
    }

    // Never fire session/resume (or context-break WARN) before ACP finished starting.
    if (!this.ready) {
      await this.ensureStarted();
    }
    if (!this.ready) {
      this.postTurnState('idle');
      return;
    }

    const priorNative = thread?.nativeSessionId;
    const nativeId =
      resumeTargetForThread(priorNative) ??
      (thread
        ? undefined
        : resumeTargetForThread(sessionId) ??
          (isLikelyNativeSession(sessionId) ? sessionId : undefined));
    if (thread) {
      // Lazy: this tab's own auggie --acp starts on first use with the retained session id
      // (or is already live). No shared transport is rebound on tab switch.
      this.activeSessionId = nativeId;
      this.tabSessions.ensureState({
        tabId: thread.id,
        workspaceRoot: this.workspaceRoot() || '',
        title: thread.title,
        sessionId: nativeId,
        isReadOnly: this.isTabReadOnly(thread.id),
      });
      if (nativeId) {
        this.threads.bindNativeSession(thread.id, nativeId);
      }
    } else if (nativeId && this.activeThreadId) {
      // Raw native session id with no UI thread: rebind the VISIBLE tab's own agent only.
      const targetTab = this.activeThreadId;
      try {
        this.tabSessions.setSessionId(targetTab, nativeId);
        const live = this.tabSessions.getTransport(targetTab);
        const st = this.tabSessions.getState(targetTab);
        if (live && st?.everSpawned && !st.hibernated) {
          // setSessionBinding no-ops when already bound to nativeId (avoids resume spam).
          await live.setSessionBinding({ sessionId: nativeId });
        }
        this.activeSessionId = nativeId;
        this.threads.bindNativeSession(targetTab, nativeId);
        this.freshContext = false;
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        acpLog.warn('thread switch session/resume failed', { nativeId, message });
        this.post({
          type: 'error:banner',
          message: `Failed to resume ACP session: ${message}`,
          recoverable: true,
        });
        this.markFreshContext('Native session resume failed; agent context may be empty until retry');
      }
    }

    if (thread) {
      this.post({
        type: 'thread:show',
        thread: this.toThreadSummary(this.resolveThread(thread.id) ?? thread),
        freshContext: this.freshContext,
      });
    }
    this.pushThreads();
    this.syncApprovalsForActiveThread();
    await this.refreshSessions();
    this.postTurnState(this.isTabTurning(this.activeThreadId) ? 'running' : 'idle');
  }

  private async handleThreadAction(
    op: 'rename' | 'delete' | 'open' | 'closeTab',
    threadId: string,
    title?: string,
  ): Promise<void> {
    if (op === 'closeTab') {
      const wasDraft = this.draftThread?.id === threadId;
      if (wasDraft) {
        this.discardDraft(threadId);
      }
      this.closeTab(threadId);
      if (this.activeThreadId === threadId) {
        const open = this.getOpenTabIds().filter((id) => id !== threadId);
        const nextId = open[open.length - 1];
        if (nextId) {
          await this.resumeThreadOrSession(nextId);
        } else {
          await this.newTask();
        }
      } else {
        this.pushThreads();
      }
      return;
    }

    if (op === 'open') {
      this.disposeSubagentTails();
      await this.resumeThreadOrSession(threadId);
      this.publishLiveTask(threadId, { snapshot: true });
      void this.refreshStats().then(() => this.postTurnState('idle'));
      return;
    }

    if (this.draftThread?.id === threadId) {
      if (op === 'rename') {
        const next =
          title?.trim() ||
          (
            await vscode.window.showInputBox({
              title: 'Rename chat',
              value: this.draftThread.title || 'New chat',
              prompt: 'Chat title',
              ignoreFocusOut: true,
            })
          )?.trim();
        if (!next) {
          return;
        }
        this.draftThread.title = next.slice(0, 120);
        this.draftThread.updatedAt = new Date().toISOString();
        this.pushThreads();
        if (threadId === this.activeThreadId) {
          this.post({
            type: 'thread:show',
            thread: this.toThreadSummary(this.draftThread),
            freshContext: this.freshContext,
          });
        }
        return;
      }
      if (op === 'delete') {
        this.discardDraft(threadId);
        this.closeTab(threadId);
        if (this.activeThreadId === threadId) {
          const open = this.getOpenTabIds();
          const nextId = open[open.length - 1];
          if (nextId) {
            await this.resumeThreadOrSession(nextId);
          } else {
            await this.newTask();
          }
        } else {
          this.pushThreads();
        }
      }
      return;
    }

    const existing = this.threads.get(threadId);
    if (!existing) {
      return;
    }

    if (op === 'rename') {
      // Webviews cannot use window.prompt — host InputBox is required.
      const next =
        title?.trim() ||
        (
          await vscode.window.showInputBox({
            title: 'Rename chat',
            value: existing.title || 'New chat',
            prompt: 'Chat title',
            ignoreFocusOut: true,
          })
        )?.trim();
      if (!next) {
        return;
      }
      this.threads.rename(threadId, next);
      this.pushThreads();
      if (threadId === this.activeThreadId) {
        const thread = this.threads.get(threadId);
        if (thread) {
          this.post({
            type: 'thread:show',
            thread,
            freshContext: this.freshContext,
          });
        }
      }
      return;
    }

    const confirm = await vscode.window.showWarningMessage(
      `Delete “${existing.title || 'New chat'}”?`,
      { modal: true },
      'Delete',
    );
    if (confirm !== 'Delete') {
      return;
    }

    this.threads.remove(threadId);
    this.tabSessions.clearChangedFiles(threadId);
    this.approvalsByThread.clearThread(threadId);
    this.closeTab(threadId);
    if (this.activeThreadId === threadId) {
      const open = this.getOpenTabIds();
      const nextStored =
        (open[0] ? this.threads.get(open[0]) : undefined) ?? this.threads.listHistory()[0];
      if (nextStored) {
        this.activeThreadId = nextStored.id;
        this.ensureTabOpen(nextStored.id);
        this.activeSessionId = nextStored.nativeSessionId;
        this.freshContext = false;
        this.loadTabReview(nextStored.id);
        this.post({
          type: 'thread:show',
          thread: this.toThreadSummary(nextStored),
          freshContext: false,
        });
        this.pushReviewForActiveThread();
        this.pushThreads();
      } else {
        await this.newTask();
      }
      return;
    }
    this.pushThreads();
  }

  private async handleReview(op: 'keep' | 'undo' | 'diff', paths?: string[]): Promise<void> {
    await this.ensureStarted();
    if (!this.review) {
      return;
    }
    if (op === 'diff' && paths?.[0]) {
      this.review.setActiveThreadId(this.activeThreadId);
      await this.review.openDiff(paths[0], this.activeThreadId);
      await this.refreshPendingReviewContext();
      return;
    }
    if ((op === 'keep' || op === 'undo') && paths?.[0]) {
      await this.applyReviewFileAction(op, paths[0], this.activeThreadId);
      return;
    }
    if (op === 'keep' || op === 'undo') {
      const tabId = this.activeThreadId;
      if (!tabId) return;
      const owned = [...(this.tabSessions.getState(tabId)?.changedFiles.keys() ?? [])];
      const targets = paths?.length
        ? paths.filter((p) => owned.includes(normalizeRel(p)))
        : owned;
      if (!targets.length) {
        this.pushReviewForActiveThread();
        return;
      }
      const overlaps = this.overlapWarningTargets(tabId, targets);
      if (!(await this.confirmRevertOverlaps(overlaps, op))) return;
      await this.attributeReview(tabId, async () => {
        if (op === 'keep') await this.review?.keep(targets);
        else await this.review?.undo(targets);
      });
      await this.refreshPendingReviewContext();
    }
  }

  /**
   * Keep/Undo File from the Diff Editor title menu — resolve (threadId, filePath)
   * from the active diff tab, update that thread's pending map, close the diff,
   * and emit review:files immediately.
   */
  async resolveActiveReviewDiff(op: 'keep' | 'undo'): Promise<void> {
    const target = this.resolveReviewDiffTarget();
    if (!target) {
      void vscode.window.showWarningMessage(
        'Auggie: could not resolve the active review diff file.',
      );
      return;
    }
    await this.applyReviewFileAction(op, target.relPath, target.threadId);
  }

  /** Resolve (threadId, filePath) from the active/visible auggie-before diff tab. */
  resolveReviewDiffTarget(): { relPath: string; threadId?: string } | undefined {
    const activeTab = vscode.window.tabGroups.activeTabGroup.activeTab;
    const fromTab = this.parseDiffTabInput(activeTab?.input);
    if (fromTab) {
      return fromTab;
    }
    for (const group of vscode.window.tabGroups.all) {
      for (const tab of group.tabs) {
        const parsed = this.parseDiffTabInput(tab.input);
        if (parsed) {
          return parsed;
        }
      }
    }
    const beforeEditor = vscode.window.visibleTextEditors.find(
      (e) => e.document.uri.scheme === 'auggie-before',
    );
    if (beforeEditor) {
      return this.parseBeforeUri(beforeEditor.document.uri);
    }
    const fileEditor = vscode.window.activeTextEditor;
    if (fileEditor?.document.uri.scheme === 'file') {
      const root = this.workspaceRoot();
      const rel = root
        ? toWorkspaceRel(root, fileEditor.document.uri.fsPath)
        : undefined;
      if (rel) {
        const owner = this.findPendingOwner(rel);
        if (owner) {
          return { relPath: rel, threadId: owner.threadId };
        }
      }
    }
    return undefined;
  }

  private parseDiffTabInput(
    input: unknown,
  ): { relPath: string; threadId?: string } | undefined {
    if (!input || typeof input !== 'object') {
      return undefined;
    }
    const diff = input as { original?: vscode.Uri; modified?: vscode.Uri };
    if (diff.original?.scheme === 'auggie-before') {
      return this.parseBeforeUri(diff.original);
    }
    if (diff.modified?.scheme === 'file') {
      const root = this.workspaceRoot();
      const rel = root ? toWorkspaceRel(root, diff.modified.fsPath) : undefined;
      if (!rel) {
        return undefined;
      }
      const owner = this.findPendingOwner(rel);
      return { relPath: rel, threadId: owner?.threadId };
    }
    return undefined;
  }

  private parseBeforeUri(uri: vscode.Uri): { relPath: string; threadId?: string } {
    const relPath = normalizeReviewRel(uri.path);
    let threadId: string | undefined;
    try {
      threadId = new URLSearchParams(uri.query).get('thread') || undefined;
    } catch {
      threadId = undefined;
    }
    return { relPath, threadId };
  }

  private trackedFromTab(tabId: string, key: string): TrackedChange | undefined {
    const rec = this.tabSessions.getState(tabId)?.changedFiles.get(key);
    if (!rec) return undefined;
    return {
      path: rec.path,
      status: rec.status,
      before: rec.before,
      after: rec.after,
      createdThisTurn: rec.createdThisTurn,
      deletedThisTurn: rec.deletedThisTurn,
    };
  }

  private findPendingOwner(
    relPath: string,
  ): { threadId: string; change: TrackedChange } | undefined {
    const key = normalizeRel(relPath);
    if (this.activeThreadId) {
      const live =
        this.reviewOwnerTabId === this.activeThreadId
          ? this.review?.getChange(key)
          : undefined;
      const activeChange = live ?? this.trackedFromTab(this.activeThreadId, key);
      if (activeChange) {
        return { threadId: this.activeThreadId, change: activeChange };
      }
    }
    for (const state of this.tabSessions.listStates()) {
      const change = this.trackedFromTab(state.tabId, key);
      if (change) return { threadId: state.tabId, change };
    }
    return undefined;
  }

  private overlapWarningTargets(
    tabId: string,
    paths: readonly string[],
  ): Array<{ tabId: string; title: string; paths: string[] }> {
    return overlappingChangedPaths(
      this.tabSessions.listStates().map((s) => ({
        tabId: s.tabId,
        title: s.title,
        paths: [...s.changedFiles.keys()],
      })),
      tabId,
      paths,
    );
  }

  private async confirmRevertOverlaps(
    overlaps: Array<{ tabId: string; title: string; paths: string[] }>,
    op: 'keep' | 'undo' = 'undo',
  ): Promise<boolean> {
    if (!overlaps.length) return true;
    const detail = overlaps
      .map((o) => `${o.title} (${o.paths.join(', ')})`)
      .join('; ');
    const action = op === 'keep' ? 'Keep' : 'Revert';
    const choice = await vscode.window.showWarningMessage(
      op === 'keep'
        ? `Another tab also edited ${detail}. Keeping accepts the shared file as it is now.`
        : `Another tab also edited ${detail}. Reverting will overwrite those edits.`,
      { modal: true },
      action,
    );
    return choice === action;
  }

  private async applyReviewFileAction(
    op: 'keep' | 'undo',
    relPath: string,
    threadId?: string,
  ): Promise<void> {
    await this.ensureStarted();
    if (!this.review) {
      return;
    }
    const thread = (threadId || this.activeThreadId || '').trim();
    if (!thread) {
      return;
    }
    const overlaps = this.overlapWarningTargets(thread, [relPath]);
    if (!(await this.confirmRevertOverlaps(overlaps, op))) return;
    await this.attributeReview(thread, async () => {
      if (op === 'keep') await this.review?.keep([relPath]);
      else await this.review?.undo([relPath]);
    });
    await this.closeReviewDiffIfActive(relPath);
    await this.refreshPendingReviewContext();
  }

  private async closeReviewDiffIfActive(relPath: string): Promise<void> {
    const key = normalizeReviewRel(relPath);
    for (const group of vscode.window.tabGroups.all) {
      for (const tab of group.tabs) {
        const input = tab.input as
          | { original?: vscode.Uri; modified?: vscode.Uri }
          | undefined;
        const original = input?.original;
        const modified = input?.modified;
        const matchOriginal =
          original?.scheme === 'auggie-before' &&
          normalizeReviewRel(original.path) === key;
        const root = this.workspaceRoot();
        const matchModified =
          modified?.scheme === 'file' &&
          root &&
          toWorkspaceRel(root, modified.fsPath) === key;
        if (matchOriginal || matchModified) {
          await vscode.window.tabGroups.close(tab);
        }
      }
    }
    await vscode.commands.executeCommand('setContext', 'auggieChat.isReviewDiff', false);
    await vscode.commands.executeCommand('setContext', 'auggieChat.reviewDiffPath', undefined);
  }

  // ─── Live sync + granular hunk/line review ─────────────────────────────────

  private reviewLiveSyncTimers = new Map<string, NodeJS.Timeout>();

  /** Call once after activate — debounced live sync for pending review files. */
  startReviewLiveSync(disposables: { push: (...d: vscode.Disposable[]) => void }): void {
    disposables.push(
      vscode.workspace.onDidChangeTextDocument((e) => {
        if (e.document.uri.scheme !== 'file') {
          return;
        }
        this.scheduleReviewLiveSync(e.document.uri.fsPath);
      }),
      vscode.workspace.onDidSaveTextDocument((doc) => {
        if (doc.uri.scheme !== 'file') {
          return;
        }
        void this.syncPendingReviewFromLivePath(doc.uri.fsPath);
      }),
      vscode.window.onDidChangeActiveTextEditor(() => {
        void this.refreshPendingReviewContext();
      }),
    );
  }

  private scheduleReviewLiveSync(absPath: string): void {
    const root = this.workspaceRoot();
    const rel = root ? toWorkspaceRel(root, absPath) : undefined;
    if (rel && this.review?.isSelfEditGuarded(rel)) {
      return;
    }
    const prev = this.reviewLiveSyncTimers.get(absPath);
    if (prev) {
      clearTimeout(prev);
    }
    const timer = setTimeout(() => {
      this.reviewLiveSyncTimers.delete(absPath);
      void this.syncPendingReviewFromLivePath(absPath);
    }, 250);
    this.reviewLiveSyncTimers.set(absPath, timer);
  }

  private async syncPendingReviewFromLivePath(absPath: string): Promise<void> {
    const root = this.workspaceRoot();
    if (!root || !this.review) {
      return;
    }
    const rel = toWorkspaceRel(root, absPath);
    if (!rel) {
      return;
    }
    if (this.review.isSelfEditGuarded(rel)) {
      return;
    }
    // Live-sync never creates new pending entries — only recomputes already-tracked files.
    const key = normalizeRel(rel);
    const owners: string[] = [];
    for (const state of this.tabSessions.listStates()) {
      if (state.changedFiles.has(key)) owners.push(state.tabId);
    }
    if (this.activeThreadId && this.review.getChange(rel) && !owners.includes(this.activeThreadId)) {
      owners.push(this.activeThreadId);
    }
    if (!owners.length) {
      await this.refreshPendingReviewContext();
      return;
    }

    const live =
      vscode.workspace.textDocuments.find(
        (d) => d.uri.scheme === 'file' && path.resolve(d.uri.fsPath) === path.resolve(absPath),
      )?.getText() ??
      (() => {
        try {
          return fs.readFileSync(absPath, 'utf8');
        } catch {
          return null;
        }
      })();

    const prevActive = this.activeThreadId;
    this.persistReviewOwner();
    for (const threadId of owners) {
      this.loadTabReview(threadId);
      this.review.refreshAfterFromLive(rel, live);
      this.persistReviewOwner();
    }
    if (prevActive) this.loadTabReview(prevActive);
    this.pushReviewForActiveThread();
    await this.refreshPendingReviewContext();
  }

  async refreshPendingReviewContext(): Promise<void> {
    const editor = vscode.window.activeTextEditor;
    let pending = false;
    if (editor?.document.uri.scheme === 'file') {
      const root = this.workspaceRoot();
      const rel = root ? toWorkspaceRel(root, editor.document.uri.fsPath) : undefined;
      pending = Boolean(rel && this.findPendingOwner(rel));
    } else if (editor?.document.uri.scheme === 'auggie-before') {
      pending = true;
    }
    await vscode.commands.executeCommand('setContext', 'auggie.hasPendingReview', pending);
  }

  /** Files currently pending review (any open thread) — for CodeLens. */
  listAllPendingReviewPaths(): string[] {
    const out = new Set<string>();
    for (const state of this.tabSessions.listStates()) {
      for (const key of state.changedFiles.keys()) out.add(key);
    }
    if (this.review) {
      for (const f of this.review.listPending()) {
        out.add(f.path);
      }
    }
    return [...out];
  }

  getPendingChangeForPath(relPath: string): TrackedChange | undefined {
    return this.findPendingOwner(relPath)?.change;
  }

  /**
   * Keep Change at `anchorLine` — recomputes a fresh DiffOp stream from the current
   * baselineText + live text (never trusts stale CodeLens ranges).
   */
  async keepHunkAtLine(relPath: string, line: number, threadId?: string): Promise<void> {
    try {
      await this.withReviewThread(threadId, relPath, async () => {
        if (!this.review) {
          return;
        }
        const baseline = this.review.getBaselineText(relPath);
        if (baseline == null) {
          return;
        }
        const live = this.readLiveReviewText(relPath) ?? this.review.getChange(relPath)?.after ?? '';
        const result = applyKeepChangeAtLine(baseline, live, line);
        if (!result.touched) {
          void vscode.window.showInformationMessage(
            'Auggie: no pending change at this line.',
          );
          return;
        }
        this.review.updateBeforeBaseline(relPath, result.baseline);
      });
    } catch (err) {
      this.reportHunkError(err);
    }
  }

  /**
   * Undo Change at `anchorLine` — rebuilds live from DiffOp[] so already-kept
   * (equal) lines stay untouched.
   */
  async undoHunkAtLine(relPath: string, line: number, threadId?: string): Promise<void> {
    try {
      await this.withReviewThread(threadId, relPath, async () => {
        if (!this.review) {
          return;
        }
        // Always re-read the live tracker baseline — never a stale closure snapshot.
        const baseline = this.review.getBaselineText(relPath);
        if (baseline == null) {
          return;
        }
        const baselineHashBefore = baseline;
        const live = this.readLiveReviewText(relPath) ?? this.review.getChange(relPath)?.after ?? '';
        const result = applyUndoChangeAtLine(baseline, live, line);
        if (!result.touched) {
          void vscode.window.showInformationMessage(
            'Auggie: no pending change at this line.',
          );
          return;
        }
        this.review.beginSelfEdit(relPath);
        try {
          await this.applyLiveReviewText(relPath, result.live);
        } finally {
          this.review.endSelfEdit(relPath);
        }
        // Single clean post-undo recompute (watcher/live-sync suppressed during save).
        this.review.refreshAfterFromLive(relPath, result.live);
        const baselineAfter = this.review.getBaselineText(relPath);
        logReviewBaselineEvent({
          event: 'undo',
          file: relPath,
          baselineText: baselineAfter,
          liveText: result.live,
        });
        if (baselineAfter != null && baselineAfter !== baselineHashBefore) {
          // Restore if anything rewound the Keep-advanced baseline.
          this.review.updateBeforeBaseline(relPath, baselineHashBefore);
          this.review.refreshAfterFromLive(relPath, result.live);
        }
      });
    } catch (err) {
      this.reportHunkError(err);
    }
  }

  async keepSelectedLines(): Promise<void> {
    const ctx = this.activeSelectionReviewContext();
    if (!ctx) {
      return;
    }
    try {
      await this.withReviewThread(ctx.threadId, ctx.relPath, async () => {
        if (!this.review) {
          return;
        }
        const baseline = this.review.getBaselineText(ctx.relPath);
        if (baseline == null) {
          return;
        }
        const live =
          this.readLiveReviewText(ctx.relPath) ?? this.review.getChange(ctx.relPath)?.after ?? '';
        const result = applyKeepSelectedLinesToBefore(
          baseline,
          live,
          ctx.startLine,
          ctx.endLine,
        );
        if (!result.touched) {
          void vscode.window.showInformationMessage(
            'Auggie: selection does not intersect a pending change.',
          );
          return;
        }
        this.review.updateBeforeBaseline(ctx.relPath, result.baseline);
      });
    } catch (err) {
      this.reportHunkError(err);
    }
  }

  async undoSelectedLines(): Promise<void> {
    const ctx = this.activeSelectionReviewContext();
    if (!ctx) {
      return;
    }
    try {
      await this.withReviewThread(ctx.threadId, ctx.relPath, async () => {
        if (!this.review) {
          return;
        }
        const baseline = this.review.getBaselineText(ctx.relPath);
        if (baseline == null) {
          return;
        }
        const baselineBeforeUndo = baseline;
        const live =
          this.readLiveReviewText(ctx.relPath) ?? this.review.getChange(ctx.relPath)?.after ?? '';
        const result = applyUndoSelectedLinesToAfter(
          baseline,
          live,
          ctx.startLine,
          ctx.endLine,
        );
        if (!result.touched) {
          void vscode.window.showInformationMessage(
            'Auggie: selection does not intersect a pending change.',
          );
          return;
        }
        this.review.beginSelfEdit(ctx.relPath);
        try {
          await this.applyLiveReviewText(ctx.relPath, result.live);
        } finally {
          this.review.endSelfEdit(ctx.relPath);
        }
        this.review.refreshAfterFromLive(ctx.relPath, result.live);
        logReviewBaselineEvent({
          event: 'undo',
          file: ctx.relPath,
          baselineText: this.review.getBaselineText(ctx.relPath),
          liveText: result.live,
        });
        const afterBaseline = this.review.getBaselineText(ctx.relPath);
        if (afterBaseline != null && afterBaseline !== baselineBeforeUndo) {
          this.review.updateBeforeBaseline(ctx.relPath, baselineBeforeUndo);
          this.review.refreshAfterFromLive(ctx.relPath, result.live);
        }
      });
    } catch (err) {
      this.reportHunkError(err);
    }
  }

  /** Current editor buffer or on-disk text for a tracked review path. */
  private readLiveReviewText(relPath: string): string | null {
    const root = this.workspaceRoot();
    if (!root) {
      return null;
    }
    const abs = path.join(root, normalizeRel(relPath));
    const open = vscode.workspace.textDocuments.find(
      (d) => d.uri.scheme === 'file' && path.resolve(d.uri.fsPath) === path.resolve(abs),
    );
    if (open) {
      return open.getText();
    }
    try {
      return fs.readFileSync(abs, 'utf8');
    } catch {
      return null;
    }
  }

  /**
   * Apply Undo live text with a minimal span replace so unaffected kept lines
   * are not rewritten (avoids diff-editor / watcher churn on already-kept lines).
   */
  private async applyLiveReviewText(relPath: string, nextLive: string): Promise<void> {
    const root = this.workspaceRoot();
    if (!root) {
      return;
    }
    const abs = path.join(root, normalizeRel(relPath));
    const uri = vscode.Uri.file(abs);
    const doc = await vscode.workspace.openTextDocument(uri);
    const prev = doc.getText();
    if (prev === nextLive) {
      return;
    }
    let start = 0;
    const prevLen = prev.length;
    const nextLen = nextLive.length;
    while (start < prevLen && start < nextLen && prev.charCodeAt(start) === nextLive.charCodeAt(start)) {
      start++;
    }
    let endPrev = prevLen;
    let endNext = nextLen;
    while (
      endPrev > start &&
      endNext > start &&
      prev.charCodeAt(endPrev - 1) === nextLive.charCodeAt(endNext - 1)
    ) {
      endPrev--;
      endNext--;
    }
    const edit = new vscode.WorkspaceEdit();
    edit.replace(
      uri,
      new vscode.Range(doc.positionAt(start), doc.positionAt(endPrev)),
      nextLive.slice(start, endNext),
    );
    await vscode.workspace.applyEdit(edit);
    await doc.save();
  }

  private activeSelectionReviewContext():
    | { relPath: string; threadId: string; startLine: number; endLine: number }
    | undefined {
    const editor = vscode.window.activeTextEditor;
    if (!editor || editor.document.uri.scheme !== 'file') {
      void vscode.window.showWarningMessage('Auggie: open a tracked file to keep/undo lines.');
      return undefined;
    }
    const root = this.workspaceRoot();
    const rel = root ? toWorkspaceRel(root, editor.document.uri.fsPath) : undefined;
    if (!rel) {
      return undefined;
    }
    const owner = this.findPendingOwner(rel);
    if (!owner) {
      void vscode.window.showWarningMessage('Auggie: this file is not in the Change Tracker.');
      return undefined;
    }
    const startLine = editor.selection.start.line + 1;
    const endLine = editor.selection.end.line + 1;
    return { relPath: rel, threadId: owner.threadId, startLine, endLine };
  }

  private async withReviewThread(
    threadId: string | undefined,
    relPath: string,
    fn: (change: TrackedChange) => Promise<void>,
  ): Promise<void> {
    await this.ensureStarted();
    if (!this.review) {
      return;
    }
    const owner = threadId
      ? {
          threadId,
          change:
            this.trackedFromTab(threadId, normalizeRel(relPath)) ??
            (this.reviewOwnerTabId === threadId ? this.review.getChange(relPath) : undefined),
        }
      : this.findPendingOwner(relPath);
    if (!owner?.change) {
      return;
    }
    await this.attributeReview(owner.threadId, async () => {
      const liveChange = this.review?.getChange(relPath) ?? owner.change;
      if (this.review && liveChange) await fn(liveChange);
    });
    await this.refreshPendingReviewContext();
  }

  private reportHunkError(err: unknown): void {
    if (err instanceof StaleHunkError) {
      void vscode.window.showWarningMessage(
        'Auggie: that change is stale — the file changed. Try again.',
      );
      return;
    }
    const message = err instanceof Error ? err.message : String(err);
    void vscode.window.showErrorMessage(`Auggie review action failed: ${message}`);
  }

  private async handleMcp(op: 'refresh' | 'openConfig' | 'reloadSession'): Promise<void> {
    await this.ensureStarted();
    if (op === 'refresh') {
      await this.refreshMcp();
      return;
    }
    if (op === 'openConfig') {
      const configPath =
        this.sessions?.mcpConfigPath() ?? path.join(os.homedir(), '.augment', 'settings.json');
      const uri = vscode.Uri.file(configPath);
      await vscode.commands.executeCommand('vscode.open', uri);
      return;
    }
    if (op === 'reloadSession') {
      await this.reloadSession();
    }
  }

  private async refreshModels(opts?: { applyDefaults?: boolean }): Promise<void> {
    const cfg = vscode.workspace.getConfiguration('auggieChat');
    const auggiePath = cfg.get<string>('auggiePath') || 'auggie';
    const root = this.workspaceRoot();
    try {
      await this.catalog.refresh(auggiePath, root);
      if (opts?.applyDefaults) {
        this.applyDefaultsFromCatalog();
      } else if (isVirtualAutoModel(this.activeModel)) {
        // Auto selection is not a catalog id — keep it; effort uses catalog default model levels.
        const modelInfo = this.catalog.models.find((m) => m.id === this.catalog.defaultModelId);
        this.activeEffort = resolveDefaultEffort(modelInfo, this.activeEffort);
      } else if (!this.catalog.validate(this.activeModel)) {
        // Mid-session: only fall back if the current selection vanished from the catalog.
        this.activeModel =
          resolveDefaultModel(this.catalog.models, undefined, this.catalog.defaultModelId) ?? '';
        const modelInfo = this.catalog.models.find((m) => m.id === this.activeModel);
        this.activeEffort = resolveDefaultEffort(modelInfo, this.activeEffort);
      } else {
        const modelInfo = this.catalog.models.find((m) => m.id === this.activeModel);
        this.activeEffort = resolveDefaultEffort(modelInfo, this.activeEffort);
      }
      this.post({
        type: 'models:catalog',
        models: this.catalog.models.map((m) => ({
          id: m.id,
          label: m.label,
          provider: m.provider,
          effortLevels: m.effortLevels,
          is500k: m.is500k,
        })),
        defaultModelId: this.activeModel || this.catalog.defaultModelId,
        thinkingEffort: this.activeEffort,
        permissionPreset: this.permissionPreset,
        applyDefaults: Boolean(opts?.applyDefaults),
      });
      this.pushComposerExclusionHint();
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.post({
        type: 'error:banner',
        message: `Could not load model catalog: ${message}`,
        recoverable: true,
      });
      this.post({
        type: 'models:catalog',
        models: [],
        defaultModelId: undefined,
        permissionPreset: this.permissionPreset,
        applyDefaults: Boolean(opts?.applyDefaults),
      });
    }
  }

  private pushThreads(): void {
    if (this.activeThreadId) {
      this.ensureTabOpen(this.activeThreadId);
    }
    const openThreadIds = this.getOpenTabIds().filter(
      (id) => Boolean(this.threads.get(id)) || this.draftThread?.id === id,
    );
    if (openThreadIds.length !== this.getOpenTabIds().length) {
      this.setOpenTabIds(openThreadIds);
    }
    const history = this.threads.listHistory().map((t) => this.toThreadSummary(t));
    const threads: ThreadSummary[] = this.draftThread
      ? [this.toThreadSummary(this.draftThread), ...history.filter((t) => t.id !== this.draftThread!.id)]
      : history;
    this.post({
      type: 'threads:list',
      activeThreadId: this.activeThreadId,
      openThreadIds,
      threads,
    });
    this.pushTabAttention();
    this.pushAgentsState();
  }

  private toThreadSummary(
    thread: ThreadRecord | DraftThreadRecord | ThreadSummary,
  ): ThreadSummary {
    return {
      id: thread.id,
      title: thread.title,
      updatedAt: thread.updatedAt,
      nativeSessionId: thread.nativeSessionId,
      messages: thread.messages as ThreadSummary['messages'],
      ...('isDraft' in thread && thread.isDraft ? { isDraft: true } : {}),
      ...(this.isTabReadOnly(thread.id) ? { isReadOnly: true } : {}),
      ...(this.tabSessions.getState(thread.id)?.worktreeSlug !== undefined
        ? { worktreeSlug: this.tabSessions.getState(thread.id)?.worktreeSlug || 'worktree' }
        : {}),
      ...(this.tabSessions.getState(thread.id)?.planMode ? { planMode: true } : {}),
      ...(this.tabSessions.getState(thread.id)?.botId
        ? {
            botId: this.tabSessions.getState(thread.id)!.botId,
            botName: this.botRegistry?.get(this.tabSessions.getState(thread.id)!.botId!)?.name,
          }
        : {}),
    };
  }

  private resolveThread(threadId: string | undefined): ThreadRecord | DraftThreadRecord | undefined {
    if (!threadId) return undefined;
    if (this.draftThread?.id === threadId) return this.draftThread;
    return this.threads.get(threadId);
  }

  private discardDraft(threadId: string): void {
    if (this.draftThread?.id !== threadId) {
      return;
    }
    this.tabSessions.clearChangedFiles(threadId);
    this.approvalsByThread.clearThread(threadId);
    this.draftThread = undefined;
  }

  /**
   * On first prompt: write the draft into threadStore and start a fresh ACP session.
   * No-op for already-persisted threads.
   */
  private async promoteDraftIfNeeded(): Promise<void> {
    const id = this.activeThreadId;
    if (!id || !this.draftThread || this.draftThread.id !== id) {
      return;
    }
    const draft = this.draftThread;
    this.draftThread = undefined;
    this.threads.persist({
      id: draft.id,
      title: draft.title,
      updatedAt: draft.updatedAt,
      nativeSessionId: draft.nativeSessionId,
      messages: draft.messages.slice() as ThreadRecord['messages'],
    });
    await this.ensureStarted();
    if (!this.ready) {
      throw new Error('Auggie ACP is not ready. Click Reload after fixing login/CLI.');
    }
    // This tab gets its OWN fresh auggie --acp session via ensureTabTransport (model is
    // applied per turn by setModelBeforeTurn); no shared transport is reset here.
    this.activeSessionId = undefined;
    this.tabSessions.setSessionId(draft.id, undefined);
    this.pushThreads();
  }

  private buildSettingsView(): SettingsView {
    const root = this.workspaceRoot();
    const snap = loadAugmentSettings(root);
    const localRules = root ? listLocalToolPermissions(root) : [];
    const localNames = new Set(localRules.map((r) => r.toolName));
    const homeRules = normalizeToolPermissions(
      readJsoncFile(snap.sources.homePath)?.toolPermissions,
    );
    const workspaceRules = snap.sources.workspacePath
      ? normalizeToolPermissions(readJsoncFile(snap.sources.workspacePath)?.toolPermissions)
      : [];

    const views: ToolPermissionView[] = [];
    const seen = new Set<string>();
    for (const rule of localRules) {
      seen.add(rule.toolName);
      views.push({
        toolName: rule.toolName,
        permissionType: String(rule.permission?.type ?? 'allow'),
        source: 'local',
        removable: true,
      });
    }
    for (const rule of workspaceRules) {
      if (seen.has(rule.toolName)) continue;
      seen.add(rule.toolName);
      views.push({
        toolName: rule.toolName,
        permissionType: String(rule.permission?.type ?? 'allow'),
        source: 'workspace',
        removable: false,
      });
    }
    for (const rule of homeRules) {
      if (seen.has(rule.toolName)) continue;
      seen.add(rule.toolName);
      views.push({
        toolName: rule.toolName,
        permissionType: String(rule.permission?.type ?? 'allow'),
        source: 'home',
        removable: false,
      });
    }
    // Prefer merged snap list for anything missed.
    for (const rule of snap.toolPermissions) {
      if (seen.has(rule.toolName)) continue;
      views.push({
        toolName: rule.toolName,
        permissionType: String(rule.permission?.type ?? 'allow'),
        source: localNames.has(rule.toolName) ? 'local' : 'home',
        removable: localNames.has(rule.toolName),
      });
    }

    const cfg = vscode.workspace.getConfiguration('auggieChat');
    const autoRouterDefault =
      normalizeAutoProfile(cfg.get<string>('autoRouterDefault')) ||
      normalizeAutoProfile(cfg.get<string>('defaultModel')) ||
      undefined;
    const extensionDefault = this.readExtensionDefaultModelSelection();
    const risk = projectAugmentConfigRisk(root);
    return {
      // Prefer extension Auto default for Settings UI; never surface invalid auto:* from native file.
      defaultModel:
        autoRouterDefault ||
        extensionDefault ||
        snap.defaultModel ||
        (isVirtualAutoModel(this.activeModel) ? undefined : this.activeModel) ||
        undefined,
      defaultEffort: snap.defaultThinkingLevel || this.activeEffort || undefined,
      // Settings Default Permission Mode = Global config only (not active tab).
      permissionPreset: this.readGlobalPermissionPreset(),
      compactionEnabled: snap.compactionEnabled ?? false,
      toolPermissions: views,
      indexingAllowDirs: snap.indexingAllowDirs,
      homeSettingsPath: snap.sources.homePath,
      localSettingsPath: snap.sources.localPath,
      projectConfigWarning: risk.warning,
      autoRouterDefault,
      ...(() => {
        const normalized = normalizeExclusions(
          cfg.get<string[]>('routerExcludedVendors'),
          cfg.get<string[]>('routerExcludedModels'),
          this.catalogExclusionRefs(),
        );
        const status = this.computeAutoCandidateStatus();
        return {
          routerExcludedModels: normalized.excludedModels,
          routerExcludedVendors: normalized.excludedVendors,
          allowedAutoCandidateCount: status.count,
          unreviewedModels: this.unreviewedCatalogIds(),
          routerBlockedReason: status.reason,
        };
      })(),
      routerInclude500k: Boolean(
        cfg.get<boolean>('routerInclude500k') ?? cfg.get<boolean>('routerIncludeLongContext'),
      ),
      routerStickyFollowUps:
        (cfg.get<boolean>('routerStickyFollowUps') ??
          cfg.get<boolean>('routerStickiness')) !== false,
      routerIncludeLongContext: Boolean(
        cfg.get<boolean>('routerInclude500k') ?? cfg.get<boolean>('routerIncludeLongContext'),
      ),
      routerStickiness:
        (cfg.get<boolean>('routerStickyFollowUps') ??
          cfg.get<boolean>('routerStickiness')) !== false,
      chatFontSize: clampChatFontSize(
        cfg.get<number>('chatFontSize') ?? CHAT_FONT_SIZE_DEFAULT,
      ),
      spend: this.spendLedger.view({ workspaceKey: workspaceKeyFor(root) }),
      ...this.cliStatusFields(),
    };
  }

  /** Push the spend card payload whenever the Settings view (or panel) may be open. */
  private postSpendState(): void {
    this.post({
      type: 'spend:state',
      spend: this.spendLedger.view({ workspaceKey: workspaceKeyFor(this.workspaceRoot()) }),
    });
  }

  private cliStatusFields(): Pick<
    SettingsView,
    | 'cliInstalledVersion'
    | 'cliLatestVersion'
    | 'cliUpdateAvailable'
    | 'cliCheckFailed'
    | 'cliLatestLabel'
    | 'cliChecking'
    | 'cliShowUpdateBadge'
  > {
    const status = this.cliStatus || statusFromCache();
    const latest = status?.latest;
    const updateAvailable = Boolean(status?.updateAvailable);
    return {
      cliInstalledVersion: status?.installed,
      cliLatestVersion: latest,
      cliUpdateAvailable: updateAvailable,
      cliCheckFailed: Boolean(status?.checkFailed),
      cliLatestLabel: this.cliChecking
        ? 'Checking…'
        : status?.latestLabel || (status?.installed ? '—' : 'Unknown'),
      cliChecking: this.cliChecking || this.cliUpdating,
      cliShowUpdateBadge:
        updateAvailable && Boolean(latest) && this.dismissedCliUpdateVersion !== latest,
    };
  }

  /** Background / manual Auggie CLI version check (fail-silent when offline). */
  private async refreshCliVersionStatus(opts?: { force?: boolean }): Promise<void> {
    if (this.cliChecking) {
      return;
    }
    this.cliChecking = true;
    this.postCliSettings();
    try {
      const cfg = vscode.workspace.getConfiguration('auggieChat');
      const auggiePath = cfg.get<string>('auggiePath') || 'auggie';
      this.cliStatus = await checkAuggieCliUpdate({
        force: opts?.force,
        auggiePath,
        agentVersion: getLastAgentVersion(),
      });
    } catch {
      this.cliStatus = {
        updateAvailable: false,
        checkFailed: true,
        latestLabel: 'Offline — check failed',
        installed: this.cliStatus?.installed,
      };
    } finally {
      this.cliChecking = false;
      this.postCliSettings();
    }
  }

  private postCliSettings(): void {
    this.post({ type: 'settings:state', settings: this.buildSettingsView() });
  }

  private async handleUpdateCli(): Promise<void> {
    if (this.cliUpdating) {
      return;
    }
    if (this.transport.isTurning || this.runningThreadId) {
      void vscode.window.showWarningMessage(
        'Wait for the current response to finish before updating Auggie CLI',
      );
      return;
    }

    const target = this.cliStatus?.latest;
    const cfg = vscode.workspace.getConfiguration('auggieChat');
    const auggiePath = cfg.get<string>('auggiePath') || 'auggie';
    this.cliUpdating = true;
    this.postCliSettings();

    const progressTitle = target
      ? `Updating Auggie CLI to v${target}…`
      : 'Updating Auggie CLI…';

    try {
      const result = await vscode.window.withProgress(
        {
          location: vscode.ProgressLocation.Notification,
          title: progressTitle,
          cancellable: false,
        },
        async () =>
          upgradeAuggieCli({
            isTurning: () => this.transport.isTurning || Boolean(this.runningThreadId),
            auggiePath,
            cwd: this.workspaceRoot(),
            targetVersion: target,
            log: (line) => acpLog.append(line),
          }),
      );

      if (!result.ok) {
        if (result.blocked) {
          void vscode.window.showWarningMessage(result.message);
          return;
        }
        const pick = await vscode.window.showErrorMessage(result.message, 'Open Output');
        if (pick === 'Open Output') {
          acpLog.show(false);
        }
        return;
      }

      clearLastAgentVersion();
      this.cliStatus = {
        installed: result.version,
        latest: result.version,
        updateAvailable: false,
        checkFailed: false,
        latestLabel: 'Up to date',
        checkedAt: Date.now(),
      };
      this.dismissedCliUpdateVersion = undefined;
      this.postCliSettings();

      // Recycle warm ACP so the new binary is picked up; tabs stay open.
      await this.reloadSession();
      void this.refreshCliVersionStatus({ force: true });
      void vscode.window.showInformationMessage(`Auggie CLI updated to v${result.version}`);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const pick = await vscode.window.showErrorMessage(
        `Auggie CLI update failed: ${message}`,
        'Open Output',
      );
      if (pick === 'Open Output') {
        acpLog.show(false);
      }
    } finally {
      this.cliUpdating = false;
      this.postCliSettings();
    }
  }

  private async handleSettingsAction(
    msg: Extract<WebviewToHostMessage, { type: 'settings:action' }>,
  ): Promise<void> {
    const root = this.workspaceRoot();
    switch (msg.op) {
      case 'get':
        this.post({ type: 'settings:state', settings: this.buildSettingsView() });
        return;
      case 'setDefaultModel': {
        const model = String(msg.value ?? '').trim();
        if (!model) {
          break;
        }
        const auto = normalizeAutoProfile(model);
        if (auto) {
          // Extension-only Auto default — never write virtual ids into ~/.augment/settings.json.
          // Isolate writes: one key failure must not block the other.
          await updateExtConfigIfChanged('autoRouterDefault', auto);
          await updateExtConfigIfChanged('defaultModel', auto);
          break;
        }
        // Concrete model: native Auggie settings + clear Auto preference.
        updateHomeAugmentSettings({ defaultModel: model });
        await updateExtConfigIfChanged('autoRouterDefault', '');
        // One source of truth for concrete defaults: clear stale VS Code override.
        await updateExtConfigIfChanged('defaultModel', '');
        break;
      }
      case 'setRouterExcludedModels': {
        const cfg = vscode.workspace.getConfiguration('auggieChat');
        await this.persistRouterExclusions(
          normalizeExcludedVendors(cfg.get<string[]>('routerExcludedVendors')),
          normalizeExcludedModels(msg.value),
        );
        break;
      }
      case 'setRouterExcludedVendors': {
        const cfg = vscode.workspace.getConfiguration('auggieChat');
        await this.persistRouterExclusions(
          normalizeExcludedVendors(msg.value),
          normalizeExcludedModels(cfg.get<string[]>('routerExcludedModels')),
        );
        break;
      }
      case 'toggleRouterExcludedVendor': {
        const vendorId = String(msg.vendorId || msg.value || '').trim();
        const excluding = Boolean(msg.excluded);
        const cfg = vscode.workspace.getConfiguration('auggieChat');
        const catalog = this.catalogExclusionRefs();
        const next = toggleVendorExclusion(
          vendorId,
          excluding,
          cfg.get<string[]>('routerExcludedVendors'),
          cfg.get<string[]>('routerExcludedModels'),
          catalog,
        );
        await this.persistRouterExclusions(next.excludedVendors, next.excludedModels);
        break;
      }
      case 'toggleRouterExcludedModel': {
        const modelId = String(msg.modelId || msg.value || '').trim();
        const excluding = Boolean(msg.excluded);
        const cfg = vscode.workspace.getConfiguration('auggieChat');
        const catalog = this.catalogExclusionRefs();
        const next = toggleModelExclusion(
          modelId,
          excluding,
          cfg.get<string[]>('routerExcludedVendors'),
          cfg.get<string[]>('routerExcludedModels'),
          catalog,
        );
        await this.persistRouterExclusions(next.excludedVendors, next.excludedModels);
        break;
      }
      case 'resetRouterExclusions': {
        await this.persistRouterExclusions([], []);
        break;
      }
      case 'setRouterInclude500k':
      case 'setRouterIncludeLongContext': {
        await updateExtConfigIfChanged('routerInclude500k', Boolean(msg.value));
        this.pushComposerExclusionHint();
        break;
      }
      case 'setRouterStickyFollowUps':
      case 'setRouterStickiness': {
        await updateExtConfigIfChanged('routerStickyFollowUps', Boolean(msg.value));
        break;
      }
      case 'setChatFontSize': {
        const next = clampChatFontSize(msg.value);
        await updateExtConfigIfChanged('chatFontSize', next);
        break;
      }
      case 'resetSpend': {
        this.spendLedger.resetMonths();
        this.postSpendState();
        break;
      }
      case 'setDefaultEffort': {
        const effort = String(msg.value ?? '').trim() || 'medium';
        const snap = loadAugmentSettings(root);
        // Write defaultThinkingLevel AND sync matching reasoningEffortPreferences
        // so a stale per-model entry cannot shadow the new default on next + tab.
        setHomeDefaultThinkingLevel(effort, snap.defaultModel);
        // Clear VS Code effort override only when it actually differs.
        await updateExtConfigIfChanged('defaultEffort', '');
        break;
      }
      case 'setPermissionPreset': {
        // Settings Default Permission Mode → Global only; never mutate open chats.
        const next = normalizePermissionPreset(String(msg.value ?? 'assisted'));
        await this.persistGlobalPermissionPreset(next);
        // Optionally seed untouched empty drafts only (never overridden / message tabs).
        for (const tabId of this.getOpenTabIds()) {
          const prefs = this.openTabPrefs.get(tabId);
          const isDraft = this.draftThread?.id === tabId;
          const messageCount = isDraft
            ? this.draftThread?.messages.length ?? 0
            : this.threads.get(tabId)?.messages.length ?? 0;
          if (
            this.tabSessions.getState(tabId)?.worktreeUnresolved ||
            !shouldApplyDefaultPermissionToTab(prefs, {
              isDraft,
              messageCount,
            })
          ) {
            continue;
          }
          if (prefs) {
            this.openTabPrefs.update(tabId, {
              permissionMode: next,
              permissionModeOverridden: false,
            });
          } else if (isDraft) {
            this.openTabPrefs.set(tabId, {
              model: this.activeModel,
              effort: this.activeEffort,
              permissionMode: next,
              permissionModeOverridden: false,
            });
          }
          if (tabId === this.activeThreadId) {
            this.permissionPreset = next;
            void this.transport.setPermissionPreset(next);
            this.pushComposerPrefsToWebview();
          }
        }
        break;
      }
      case 'setCompaction':
        setHomeCompactionEnabled(Boolean(msg.value));
        break;
      case 'deleteLocalPermission':
        if (root && msg.toolName) {
          removeLocalToolPermission(root, msg.toolName);
        }
        break;
      case 'openHomeSettings': {
        const uri = vscode.Uri.file(this.buildSettingsView().homeSettingsPath);
        await vscode.commands.executeCommand('vscode.open', uri);
        break;
      }
      case 'openLocalSettings': {
        const local =
          this.buildSettingsView().localSettingsPath ||
          (root ? path.join(root, '.augment', 'settings.local.json') : undefined);
        if (local && root) {
          if (!fs.existsSync(local)) {
            allowToolInWorkspaceLocal(root, '__placeholder__');
            removeLocalToolPermission(root, '__placeholder__');
          }
          await vscode.commands.executeCommand('vscode.open', vscode.Uri.file(local));
        }
        break;
      }
      case 'checkCliUpdate':
        await this.refreshCliVersionStatus({ force: true });
        return;
      case 'updateCli':
        await this.handleUpdateCli();
        return;
      case 'dismissCliUpdate': {
        const latest = this.cliStatus?.latest || String(msg.value || '').trim();
        if (latest) {
          this.dismissedCliUpdateVersion = latest;
        }
        this.postCliSettings();
        return;
      }
      default:
        break;
    }
    this.post({ type: 'settings:state', settings: this.buildSettingsView() });
    // Seed only untouched empty drafts. Never mutate open non-draft sessions or
    // call session/set_config_option when saving Settings defaults.
    // Future `+` drafts always reseed via newTask → refreshModels({ applyDefaults: true }).
    const seed = shouldSeedComposerFromSettingsDefaults({
      messageCount: this.activeTabMessageCount(),
      isDraft: this.isActiveTabDraft(),
    });
    await this.refreshModels({ applyDefaults: seed });
    this.postTurnState(this.isTabTurning(this.activeThreadId) ? 'running' : 'idle');
  }

  /** Message count for the focused tab (draft or persisted). */
  private activeTabMessageCount(): number {
    const id = this.activeThreadId;
    if (!id) {
      return 0;
    }
    if (this.draftThread?.id === id) {
      return this.draftThread.messages.length;
    }
    return this.threads.get(id)?.messages.length ?? 0;
  }

  private isActiveTabDraft(): boolean {
    return Boolean(this.activeThreadId && this.draftThread?.id === this.activeThreadId);
  }

  private async refreshSessions(): Promise<void> {
    if (!this.sessions) {
      return;
    }
    try {
      const sessions = await this.sessions.listSessions();
      this.post({
        type: 'sessions:list',
        activeSessionId: this.activeSessionId,
        sessions,
      });
    } catch {
      // Native list is best-effort; UI threads still populate history.
      this.post({
        type: 'sessions:list',
        activeSessionId: this.activeSessionId,
        sessions: [],
      });
    }
  }

  private async refreshMcp(): Promise<void> {
    if (!this.sessions) {
      return;
    }
    try {
      const cards = await this.discoverMcpCards(5_000);
      await this.publishMcpStatus(cards);
      const risk = projectAugmentConfigRisk(this.workspaceRoot());
      if (risk.warning) {
        this.post({ type: 'mcp:warning', message: risk.warning });
      }
    } catch {
      this.post({ type: 'mcp:status', servers: [], label: 'MCP: none' });
    }
  }

  private async refreshStats(opts?: { preferAcpUsage?: boolean }): Promise<void> {
    const cfg = vscode.workspace.getConfiguration('auggieChat');
    const auggiePath = cfg.get<string>('auggiePath') || 'auggie';

    const acp =
      opts?.preferAcpUsage && (this.contextPct != null || this.cost)
        ? {
            contextPct: this.contextPct,
            cost: this.cost,
            used: this.contextUsed,
            size: this.contextSize,
          }
        : undefined;

    const activeTabId = this.activeThreadId;
    const activeThread = activeTabId ? this.resolveThread(activeTabId) : undefined;
    // Telemetry always targets the visible tab's session — never a stale transport UUID.
    const tabSessionId =
      resumeTargetForThread(activeThread?.nativeSessionId) ||
      resumeTargetForThread(activeTabId ? this.tabSessions.getState(activeTabId)?.sessionId : undefined);
    if (!tabSessionId && !(activeThread?.messages?.length)) {
      // A blank tab has no usage. Never fall back to another session's stats.
      this.restoreUsageForTab(undefined);
      this.saveUsageForTab(activeTabId);
      return;
    }
    const telem = await resolveSessionTelemetry({
      acp,
      sessionId: tabSessionId,
      modelId: this.lastResolvedModelId || this.activeModel,
      auggiePath,
      cwd: this.workspaceRoot(),
    });
    if (this.activeThreadId !== activeTabId) {
      // The user switched tabs while telemetry loaded. Keep the result for its own tab only.
      return;
    }

    if (telem.contextPct != null) this.contextPct = telem.contextPct;
    else if (telem.source !== 'acp') this.contextPct = undefined;
    if (telem.contextUsed != null) this.contextUsed = telem.contextUsed;
    else if (telem.source !== 'acp') this.contextUsed = undefined;
    if (telem.contextSize != null) this.contextSize = telem.contextSize;
    else if (telem.source !== 'acp') this.contextSize = undefined;
    if (telem.lastAssistantTimestampMs != null) {
      this.lastAssistantTimestampMs = telem.lastAssistantTimestampMs;
    }
    if (telem.modelId && telem.contextSize != null) {
      rememberLearnedMaxContext(telem.modelId, telem.contextSize);
    } else if (this.lastResolvedModelId && this.contextSize != null) {
      rememberLearnedMaxContext(this.lastResolvedModelId, this.contextSize);
    }
    // Cost is only set when Auggie reports a real value — never invent `cr` from tokens.
    if (telem.source === 'acp') {
      if (telem.cost) this.cost = telem.cost;
    } else {
      this.cost = telem.cost;
      this.contextBreakdown = telem.breakdown;
      this.sessionTotals = telem.sessionTotals;
      this.sessionTotalsLabel = formatSessionTotalsLabel(telem.sessionTotals);
    }
    this.contextLabel = formatContextLabel(
      this.contextUsed,
      this.contextSize,
      this.contextPct,
    );
    this.saveUsageForTab(activeTabId);

    acpLog.info('telemetry.session_usage', {
      activeTabId,
      sessionId: tabSessionId,
      jsonlPath: telem.jsonlPathFound,
      used: this.contextUsed,
      contextWindow: this.contextSize,
      pct: this.contextPct,
      cost: this.cost ?? null,
      breakdown: this.contextBreakdown,
      sessionTotals: this.sessionTotals,
      modelFromJsonl: telem.modelId,
      failureReason: telem.failureReason,
      source: telem.source,
      cliVersion: getLastAgentVersion(),
    });
  }

  private async handleFileMutationHint(hint: {
    path: string;
    phase: 'start' | 'diff' | 'done';
    kind?: string;
    oldText?: string | null;
    newText?: string | null;
  }, ownerThreadId?: string): Promise<void> {
    const owner = ownerThreadId || this.activeThreadId;
    if (!this.review || !owner) return;
    await this.attributeReview(owner, async () => {
      if (hint.phase === 'start') {
        await this.review?.snapshotPath(hint.path, `acp-tool:${hint.kind || 'edit'}`);
        this.trackEditedPath(hint.path, owner);
        this.turnCtx(owner).hasMutatingTool = true;
        return;
      }
      if (hint.phase === 'diff') {
        await this.review?.seedFromDiff({
          rawPath: hint.path,
          oldText: hint.oldText,
          newText: hint.newText,
          source: 'acp-diff',
        });
        this.trackEditedPath(hint.path, owner);
        return;
      }
      await this.review?.recomputeFile(hint.path);
      this.trackEditedPath(hint.path, owner);
    });
  }

  /** Same canonicalize key as Change Review pending map / step rail. */
  private trackEditedPath(rawPath: string, ownerThreadId?: string): void {
    const root = this.workspaceRoot() || '';
    const ref = root ? toReviewKey(root, rawPath, root) : undefined;
    this.turnCtx(ownerThreadId || this.activeThreadId || 'tab').editPaths.add(ref?.key || rawPath);
    const owner = ownerThreadId || this.activeThreadId;
    if (owner && this.isTrackedMcpConfig(rawPath)) {
      const state = this.tabSessions.getState(owner);
      if (state) {
        state.mcpConfigDirty = true;
        state.mcpChangeFromTab = true;
        state.mcpExternalChange = false;
      }
      const absolute = path.isAbsolute(rawPath) ? rawPath : path.resolve(this.workspaceRoot() || '', rawPath);
      this.tabMcpEdits.set(path.resolve(absolute).toLowerCase(), { tabId: owner, at: Date.now() });
    }
  }

  private baselineMcpHash: string | undefined;

  private currentMcpHash(): string {
    const sources: McpHashSource[] = [];
    const jsonFiles = [
      path.join(os.homedir(), '.augment', 'settings.json'),
      path.join(this.workspaceRoot() || '', '.augment', 'settings.json'),
      path.join(this.workspaceRoot() || '', '.augment', 'settings.local.json'),
    ];
    for (const file of jsonFiles) {
      let content = '';
      try {
        content = fs.readFileSync(file, 'utf8');
      } catch {
        content = '';
      }
      sources.push({ path: file, content, kind: 'json' });
    }
    for (const file of this.referencedTomlConfigs()) {
      let content = '';
      try {
        content = fs.readFileSync(file, 'utf8');
      } catch {
        content = '';
      }
      sources.push({ path: file, content, kind: 'toml' });
    }
    return computeMcpConfigHash(sources, parseJsonc);
  }

  private clearExternalMcpBannerState(): void {
    for (const state of this.tabSessions.listStates()) {
      if (!state.mcpExternalChange) continue;
      state.mcpExternalChange = false;
      if (!state.mcpChangeFromTab) state.mcpConfigDirty = false;
    }
  }

  /** Accept the current MCP configuration so dismissed changes stay dismissed on every tab. */
  private acknowledgeMcpConfig(): void {
    this.baselineMcpHash = this.currentMcpHash();
    this.clearExternalMcpBannerState();
    this.post({
      type: 'mcp:restartBanner',
      tabId: this.activeThreadId || '',
      message: '',
      canRestart: false,
      external: true,
    });
  }

  private referencedTomlConfigs(): string[] {
    const files = [
      path.join(os.homedir(), '.augment', 'settings.json'),
      path.join(this.workspaceRoot() || '', '.augment', 'settings.json'),
      path.join(this.workspaceRoot() || '', '.augment', 'settings.local.json'),
    ];
    const found = new Set<string>();
    const visit = (value: unknown) => {
      if (typeof value === 'string' && /\.toml$/i.test(value.trim())) {
        let candidate = value.trim();
        if (candidate.startsWith('~/') || candidate.startsWith('~\\')) {
          candidate = path.join(os.homedir(), candidate.slice(2));
        } else if (!path.isAbsolute(candidate)) {
          candidate = path.resolve(this.workspaceRoot() || os.homedir(), candidate);
        }
        found.add(path.normalize(candidate).toLowerCase());
      } else if (Array.isArray(value)) {
        value.forEach(visit);
      } else if (value && typeof value === 'object') {
        Object.values(value as Record<string, unknown>).forEach(visit);
      }
    };
    for (const file of files) {
      try {
        if (!fs.existsSync(file)) continue;
        visit(parseJsonc(fs.readFileSync(file, 'utf8')));
      } catch {
        // Invalid JSON is reported when the MCP restart is evaluated.
      }
    }
    return [...found];
  }

  private isTrackedMcpConfig(filePath: string): boolean {
    const normalized = filePath.replace(/\\/g, '/').toLowerCase();
    if (
      /(^|\/)\.augment\/settings\.json$/.test(normalized) ||
      /(^|\/)\.augment\/settings\.local\.json$/.test(normalized)
    ) {
      return true;
    }
    if (!normalized.endsWith('.toml')) return false;
    const absolute = path.isAbsolute(filePath)
      ? filePath
      : path.resolve(this.workspaceRoot() || '', filePath);
    return this.referencedTomlConfigs().includes(path.normalize(absolute).toLowerCase());
  }

  private markFreshContext(reason: string, ownerThreadId?: string): void {
    if (ownerThreadId && ownerThreadId !== this.activeThreadId) {
      // Background tab context break: log only; its transcript repaints on focus.
      acpLog.warn('context break (background tab)', { reason, threadId: ownerThreadId });
      return;
    }
    const isForkSwitch = /session fork|switched model via/i.test(reason);
    // Fork is expected to keep agent memory — soft divider, don't brand as "fresh".
    this.freshContext = !isForkSwitch;
    acpLog.warn('context break', { reason, freshContext: this.freshContext });
    this.post({
      type: 'feed:divider',
      tabId: ownerThreadId || this.activeThreadId,
      text: isForkSwitch ? 'Model switched' : 'Fresh agent session',
      reason,
    });
    this.postTurnState(this.isTabTurning(this.activeThreadId) ? 'running' : 'idle');
  }

  private clearComposerDraftAndBroadcast(tabId: string | undefined): void {
    if (!tabId) return;
    this.composerDrafts.clear(tabId);
    this.post({ type: 'draft:state', tabId, text: '' });
  }

  private postTurnState(status: 'idle' | 'running', routeReason?: string, sourceTabId?: string): void {
    // Concurrent tabs: "running" reflects the VISIBLE tab only, so other busy tabs
    // never lock this tab's composer. Do not consult transport.isTurning — Stop
    // clears the tab flag before the ACP cancel handshake finishes.
    const visibleTabTurning = this.isTabTurning(this.activeThreadId);
    const effective = resolvePostedTurnStatus({
      requested: status,
      visibleTabTurning,
      sourceTabId,
      activeTabId: this.activeThreadId,
    });
    const activeBusy = effective === 'running';
    this.post({
      type: 'turn:state',
      status: effective,
      activeModel: this.activeModel || '—',
      activeEffort: this.activeEffort || undefined,
      routeReason,
      resolvedModel: this.lastResolvedModelId,
      routeProfile: this.lastRouteProfile,
      badgeEffort: this.lastThoughtApplied ? this.lastBadgeEffort : undefined,
      contextPct: this.contextPct,
      contextUsed: this.contextUsed,
      contextSize: this.contextSize,
      contextLabel: this.contextLabel,
      cost: [this.cost, this.estimatedCostLabel].filter(Boolean).join('  |  ') || this.cost,
      contextBreakdown: this.contextBreakdown,
      sessionTotals: this.sessionTotals,
      sessionTotalsLabel: this.sessionTotalsLabel,
      cliVersion: getLastAgentVersion(),
      freshContext: this.freshContext,
      activeThreadId: this.activeThreadId,
      runningThreadId: activeBusy ? this.activeThreadId : undefined,
    });
    this.pushTabAttention();
    if (effective === 'idle') {
      this.sweepAndPushLiveTasks(this.activeThreadId);
    } else {
      this.pushLiveTaskState(this.activeThreadId);
    }
  }

  private persistActiveReview(): void {
    const owner = this.reviewOwnerTabId || this.activeThreadId;
    if (!owner || !this.review) return;
    const previous = this.reviewOwnerTabId;
    this.reviewOwnerTabId = owner;
    this.persistReviewOwner();
    this.reviewOwnerTabId = previous ?? owner;
  }

  /** Copy the live tracker into the tab that currently owns it. */
  private persistReviewOwner(): void {
    const owner = this.reviewOwnerTabId || this.activeThreadId;
    if (!owner || !this.review) return;
    if (!this.tabSessions.getState(owner)) {
      this.tabSessions.ensureState({
        tabId: owner,
        workspaceRoot: this.workspaceRoot() || '',
      });
    }
    const prev = this.tabSessions.getState(owner);
    this.tabSessions.setChangeMonitor(owner, {
      changedFiles: snapshotsToChangedFiles(this.review.exportSnapshots()),
      filesChangedExpanded: prev?.filesChangedExpanded ?? false,
    });
  }

  /** Load one tab's change monitor into the shared Keep/Undo engine. */
  private loadTabReview(tabId: string): void {
    if (!tabId) return;
    this.tabSessions.ensureState({
      tabId,
      workspaceRoot: this.workspaceRoot() || '',
    });
    this.reviewOwnerTabId = tabId;
    const tabRoot = this.tabSessions.getState(tabId)?.workspaceRoot;
    if (tabRoot && this.tabSessions.getState(tabId)?.worktreeSlug !== undefined) {
      this.review?.setWorkspaceRoot(tabRoot);
    } else if (this.workspaceRoot()) {
      this.review?.setWorkspaceRoot(this.workspaceRoot()!);
    }
    this.review?.setActiveThreadId(tabId);
    this.review?.importSnapshots(
      changedFilesToSnapshots(this.tabSessions.getState(tabId)?.changedFiles),
    );
  }

  /**
   * Run a review mutation against `ownerTabId` even when another tab is visible,
   * then restore the visible tab's tracker so its dock cannot absorb the edit.
   */
  private async attributeReview<T>(ownerTabId: string, fn: () => Promise<T>): Promise<T> {
    if (this.tabSessions.getState(ownerTabId)?.worktreeUnresolved) {
      return undefined as T;
    }
    const visible = this.activeThreadId;
    this.persistReviewOwner();
    const loaded = this.reviewOwnerTabId;
    if (loaded !== ownerTabId) {
      this.loadTabReview(ownerTabId);
    } else {
      this.reviewOwnerTabId = ownerTabId;
    }
    try {
      return await fn();
    } finally {
      this.persistReviewOwner();
      if (visible && visible !== ownerTabId) {
        this.loadTabReview(visible);
        this.postReviewFiles(ownerTabId);
        this.postReviewFiles(visible);
      } else {
        this.postReviewFiles(ownerTabId);
      }
    }
  }

  /** Watcher refresh for paths already registered on a non-loaded tab. */
  private refreshForeignTrackedPath(key: string, after: string | null): void {
    const loaded = this.reviewOwnerTabId || this.activeThreadId;
    for (const state of this.tabSessions.listStates()) {
      if (state.tabId === loaded) continue;
      const refreshed = refreshTrackedLineStats(state.changedFiles, key, after);
      if (!refreshed.updated) continue;
      this.tabSessions.setChangeMonitor(state.tabId, { changedFiles: refreshed.changedFiles });
    }
  }

  private postReviewFiles(tabId: string | undefined, files?: import('./types').ReviewFile[]): void {
    const id = tabId || this.activeThreadId;
    const expanded = id ? Boolean(this.tabSessions.getState(id)?.filesChangedExpanded) : false;
    const payload =
      files ??
      (id && id === (this.reviewOwnerTabId || this.activeThreadId)
        ? (this.review?.listPending() ?? [])
        : []);
    this.post({
      type: 'review:files',
      tabId: id,
      files: payload,
      expanded,
    });
    if (!id || id === this.activeThreadId) {
      this._onReviewFilesChanged.fire();
    }
  }

  private readonly _onReviewFilesChanged = new vscode.EventEmitter<void>();
  /** Fired whenever the Change Tracker dock payload is posted (Keep/Undo/live-sync/hunks). */
  readonly onReviewFilesChanged = this._onReviewFilesChanged.event;

  /** Always emit this thread's dock — including `[]` so Session A never sticks on B. */
  private pushReviewForActiveThread(): void {
    const id = this.activeThreadId;
    if (!id) {
      this.post({ type: 'review:files', files: [], expanded: false });
      this._onReviewFilesChanged.fire();
      return;
    }
    if (this.review && this.reviewOwnerTabId !== id) {
      this.loadTabReview(id);
    }
    this.postReviewFiles(id, this.review?.listPending() ?? []);
  }

  private async handleFilesPick(tabId = this.activeThreadId): Promise<void> {
    const ownerTabId = String(tabId || this.activeThreadId || '').trim();
    const root = this.workspaceRoot();
    const picked = await vscode.window.showOpenDialog({
      canSelectMany: true,
      canSelectFiles: true,
      canSelectFolders: false,
      openLabel: 'Attach',
      defaultUri: root ? vscode.Uri.file(root) : undefined,
    });
    if (!picked?.length) {
      return;
    }
    const rels = picked.map((uri) => {
      if (!root) {
        return uri.fsPath;
      }
      const rel = path.relative(root, uri.fsPath).replace(/\\/g, '/');
      return rel && !rel.startsWith('..') ? rel : uri.fsPath;
    });
    this.post({ type: 'files:picked', files: rels, tabId: ownerTabId });
  }

  private rememberExplicitPath(tabId: string | undefined, filePath: string): void {
    const id = tabId || this.activeThreadId || 'tab';
    const p = String(filePath || '').trim();
    if (!p) return;
    let set = this.explicitlyAllowedByTab.get(id);
    if (!set) {
      set = new Set();
      this.explicitlyAllowedByTab.set(id, set);
    }
    set.add(p);
    // Mirror into the tab manager state and THIS tab's transport (never another tab's).
    this.tabSessions.ensureState({ tabId: id, workspaceRoot: this.workspaceRoot() || '' })
      .explicitlyAllowedPaths.add(p);
    this.tabSessions.getTransport(id)?.addExplicitlyAllowedPath(p);
  }

  private syncExplicitPathsToTransport(tabId: string | undefined): void {
    const id = tabId || this.activeThreadId || 'tab';
    const state = this.tabSessions.ensureState({
      tabId: id,
      workspaceRoot: this.workspaceRoot() || '',
    });
    const extra = this.explicitlyAllowedByTab.get(id);
    if (extra) {
      for (const p of extra) state.explicitlyAllowedPaths.add(p);
    }
    this.tabSessions.getTransport(id)?.bindSessionAllowlists(state);
  }

  private async handleOpenAttachment(filePath: string): Promise<void> {
    const p = String(filePath || '').trim();
    if (!p || !fs.existsSync(p)) {
      void vscode.window.showWarningMessage('Attachment file is no longer available on disk.');
      return;
    }
    await vscode.commands.executeCommand('vscode.open', vscode.Uri.file(p), {
      preview: true,
    });
  }

  private async handleReviewOpenDiff(relOrAbs: string, beside = false): Promise<void> {
    const root = this.workspaceRoot();
    const rel =
      (root ? toWorkspaceRel(root, relOrAbs) : undefined) ||
      relOrAbs.replace(/\\/g, '/');
    const change = this.review?.getChange(rel);
    const before = change?.before;
    const afterUri = root
      ? vscode.Uri.file(path.isAbsolute(relOrAbs) ? relOrAbs : path.join(root, rel))
      : vscode.Uri.file(relOrAbs);
    if (before != null) {
      const beforeUri = vscode.Uri.from({
        scheme: 'auggie-before',
        path: `/${rel.replace(/\\/g, '/')}`,
        query: `t=${encodeURIComponent(this.activeThreadId || '')}`,
      });
      await vscode.commands.executeCommand(
        'vscode.diff',
        beforeUri,
        afterUri,
        `${path.basename(rel)} (Auggie)`,
        ...(beside ? [{ viewColumn: vscode.ViewColumn.Beside, preview: true }] : []),
      );
      return;
    }
    await vscode.commands.executeCommand('vscode.open', afterUri, {
      preview: true,
      ...(beside ? { viewColumn: vscode.ViewColumn.Beside } : {}),
    });
  }

  private async handleAttachQuick(
    msg: Extract<WebviewToHostMessage, { type: 'attach:quick' }>,
  ): Promise<void> {
    const tabId = String(msg.tabId || this.activeThreadId || '').trim();
    // `+` / op:menu only opens a chooser. Never auto-stage the active file or selection.
    if (msg.op === 'menu') {
      if (hostAttachMenuShouldAutoAttach()) {
        return;
      }
      const pick = await vscode.window.showQuickPick(
        [
          {
            label: 'Attach Files / Screenshots…',
            description: 'Choose files from disk',
            id: 'search',
          },
          { label: 'Attach Active File', description: 'Attach the active editor file', id: 'currentFile' },
          {
            label: 'Attach Current Selection',
            description: 'Attach the selected lines',
            id: 'currentSelection',
          },
        ],
        { title: 'Attach' },
      );
      if (!pick) return;
      await this.handleAttachQuick({
        type: 'attach:quick',
        op: pick.id as 'currentFile' | 'currentSelection' | 'search',
        tabId,
      });
      return;
    }
    if (msg.op === 'currentFile') {
      const editor = vscode.window.activeTextEditor;
      if (!editor) {
        void vscode.window.showInformationMessage('No active editor file to attach.');
        return;
      }
      const fsPath = editor.document.uri.fsPath;
      this.rememberExplicitPath(tabId || this.activeThreadId, fsPath);
      this.post({
        type: 'attachments:staged',
        tabId,
        attachments: [
          {
            id: `cur-${Date.now().toString(36)}`,
            name: path.basename(fsPath),
            filePath: fsPath,
            kind: /\.(png|jpe?g|gif|webp|bmp|svg)$/i.test(fsPath) ? 'image' : 'file',
            ephemeral: false,
          },
        ],
      });
      return;
    }
    if (msg.op === 'currentSelection') {
      const editor = vscode.window.activeTextEditor;
      if (editor && !editor.selection.isEmpty) {
        const startLine = editor.selection.start.line + 1;
        const endLine = editor.selection.end.line + 1;
        const att = buildSelectionAttachment({
          filePath: editor.document.uri.fsPath,
          startLine,
          endLine,
          selectedText: editor.document.getText(editor.selection),
        });
        this.pendingSelectionAttachments.push(att);
        this.rememberExplicitPath(tabId || this.activeThreadId, editor.document.uri.fsPath);
        this.post({
          type: 'composer:attachSelection',
          chip: att.chip,
          selectedText: att.selectedText,
          lineCount: att.lineCount,
          tabId,
        });
      }
      return;
    }
    if (msg.op === 'search') {
      await this.handleFilesPick(tabId);
    }
  }

  private maybeNotifyBackground(event: 'permission' | 'queueDrained'): void {
    const enabled = vscode.workspace
      .getConfiguration('auggieChat')
      .get<boolean>('notifyOnBackgroundEvent', true);
    if (!enabled || this.viewVisible) return;
    const msg =
      event === 'permission'
        ? 'Auggie is waiting for a tool approval in an unfocused chat tab.'
        : 'Auggie finished a queued message in a background chat tab.';
    void vscode.window.showInformationMessage(msg);
  }

  private handleStagePastedImage(
    msg: Extract<WebviewToHostMessage, { type: 'stagePastedImage' }>,
  ): void {
    try {
      const tabId = msg.tabId || this.activeThreadId || 'tab';
      const staged = stagePastedImage({
        tabId,
        mimeType: msg.mimeType,
        base64: msg.base64,
        filename: msg.filename,
      });
      this.stagedAttachments.set(staged.id, staged);
      this.rememberExplicitPath(tabId, staged.filePath);
      this.post({ type: 'attachment:staged', tabId, attachment: staged });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.post({
        type: 'error:banner',
        message: `Failed to stage pasted image: ${message}`,
        recoverable: true,
      });
    }
  }

  private handleStageDroppedFiles(
    msg: Extract<WebviewToHostMessage, { type: 'stageDroppedFiles' }>,
  ): void {
    const tabId = msg.tabId || this.activeThreadId || 'tab';
    const stagedList: StagedAttachment[] = [];
    for (const file of msg.files || []) {
      try {
        let filePath = file.filePath?.trim();
        if (filePath?.startsWith('file:')) {
          try {
            filePath = vscode.Uri.parse(filePath).fsPath;
          } catch {
            // keep original
          }
        }
        const staged = stageDroppedPath({
          tabId,
          filePath,
          name: file.name,
          mimeType: file.mimeType,
          base64: file.base64,
        });
        this.stagedAttachments.set(staged.id, staged);
        this.rememberExplicitPath(tabId, staged.filePath);
        stagedList.push(staged);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        this.post({
          type: 'error:banner',
          message: `Failed to attach dropped file: ${message}`,
          recoverable: true,
        });
      }
    }
    if (stagedList.length) {
      this.post({ type: 'attachments:staged', tabId, attachments: stagedList });
    }
  }

  private handleAttachmentRemove(
    msg: Extract<WebviewToHostMessage, { type: 'attachment:remove' }>,
  ): void {
    const known = msg.id ? this.stagedAttachments.get(msg.id) : undefined;
    const target =
      known ||
      (msg.filePath
        ? ({
            id: msg.id || msg.filePath,
            name: path.basename(msg.filePath),
            filePath: msg.filePath,
            kind: 'file' as const,
            ephemeral: Boolean(msg.ephemeral),
          } satisfies StagedAttachment)
        : undefined);
    if (target) {
      unlinkEphemeralAttachment(target);
      this.stagedAttachments.delete(target.id);
    }
  }

  /** Drop a tab's temp attachment directory when the UI tab closes. */
  cleanupAttachmentsForTab(tabId: string): void {
    for (const [id, att] of [...this.stagedAttachments.entries()]) {
      if (att.ephemeral && att.filePath.includes(tabId)) {
        unlinkEphemeralAttachment(att);
        this.stagedAttachments.delete(id);
      }
    }
    cleanupTabAttachments(tabId);
  }

  private setTabPermissionMode(tabId: string, preset: PermissionPreset): void {
    if (tabId === this.activeThreadId) {
      this.setActiveTabPermissionMode(preset);
    } else {
      const existing = this.openTabPrefs.get(tabId);
      if (existing) {
        this.openTabPrefs.update(tabId, {
          permissionMode: preset,
          permissionModeOverridden: true,
        });
      }
      this.tabSessions.setPermissionMode(tabId, preset);
    }
    this.post({ type: 'permission:mode', tabId, permissionPreset: preset });
  }

  private recordNarrowSessionAllow(
    tabId: string,
    pending: import('./types').PendingApproval,
  ): void {
    const tab = this.tabSessions.ensureState({
      tabId,
      workspaceRoot: this.workspaceRoot() || '',
    });
    const kind = pending.kind || '';
    const toolName = pending.mcpTool || pending.toolName || '';
    const title = pending.title || pending.headline || pending.label || '';
    const mcpId = mcpSessionToolId(pending.mcpServer, pending.mcpTool || pending.toolName);
    const mcp = Boolean(pending.mcpAllowActions || pending.mcpServer || pending.mcpTool) ||
      isMcpTool(kind, toolName, title);
    const shell = !mcp && (Boolean(pending.command) || isBashOrShellTool(kind, toolName, title));
    const file =
      !mcp && !shell && (Boolean(pending.path) || isAssistedFileOp(kind, toolName, title));
    recordSessionAllow(tab, {
      isFile: file,
      isShell: shell,
      isMcp: mcp,
      path: pending.path,
      command: pending.command,
      mcpId,
      cwd: tab.workspaceRoot || this.workspaceRoot(),
    });
    if (file && pending.path) {
      let set = this.explicitlyAllowedByTab.get(tabId);
      if (!set) {
        set = new Set();
        this.explicitlyAllowedByTab.set(tabId, set);
      }
      set.add(pending.path);
    }
    this.tabSessions.getTransport(tabId)?.bindSessionAllowlists(tab);
  }

  private approveQueuedPrompts(tabId: string, exceptCallId: string): void {
    const transport = this.tabSessions.getTransport(tabId);
    for (const approval of this.approvalsByThread.listForThread(tabId)) {
      if (approval.callId === exceptCallId || approval.requestId === exceptCallId) continue;
      transport?.resolvePermission(approval.callId, 'allow');
    }
  }

  private ingestTaskActivity(
    tabId: string,
    ev: {
      callId: string;
      kind: 'shell' | 'mcp' | 'tool';
      fullCommand: string;
      cwd?: string;
      output?: string;
      outputMode?: 'append' | 'snapshot';
      ended?: boolean;
      needsInteractiveTerminal?: boolean;
    },
  ): void {
    const tab = this.tabSessions.ensureState({
      tabId,
      workspaceRoot: this.workspaceRoot() || '',
    });
    const workspaceRoot = tab.workspaceRoot || this.workspaceRoot() || '';
    const mode = ev.outputMode === 'snapshot' ? 'snapshot' : 'append';
    if (ev.ended) {
      const existing = tab.activeTasks.get(ev.callId);
      if (existing && ev.output) {
        existing.output = mergeTaskOutput(existing.output, ev.output, mode).output;
      }
      const removed = finishActiveTask(tab.activeTasks, ev.callId);
      if (ev.needsInteractiveTerminal) {
        const full = removed?.fullCommand || ev.fullCommand || ev.callId;
        tab.interactiveHold = {
          id: ev.callId,
          fullCommand: full,
          displayLabel: removed?.displayLabel || collapsedTaskLabel(full, workspaceRoot),
          needsInteractiveTerminal: true,
        };
      } else if (tab.interactiveHold?.id === ev.callId) {
        tab.interactiveHold = undefined;
      }
      if (tab.activeTasks.size === 0) tab.liveTaskExpanded = false;
      this.publishLiveTask(tabId);
      return;
    }

    const before = selectLiveTask(tab.activeTasks)?.task.id;
    const task = noteActiveTask(tab.activeTasks, {
      id: ev.callId,
      kind: ev.kind,
      fullCommand: ev.fullCommand,
      cwd: ev.cwd,
      workspaceRoot,
    });
    const merged = ev.output
      ? mergeTaskOutput(task.output, ev.output, mode)
      : { output: task.output, delta: '' };
    task.output = merged.output;
    const selected = selectLiveTask(tab.activeTasks);
    const selectionChanged = selected?.task.id !== before;
    if (selectionChanged) this.publishLiveTask(tabId, { snapshot: tab.liveTaskExpanded });
    const flush = liveFlushEnabled({
      tabActive: tabId === this.activeThreadId,
      expanded: tab.liveTaskExpanded,
    });
    if (!merged.delta || selected?.task.id !== task.id) return;
    if (!flush) {
      this.liveGate.push(`${tabId}\0${task.id}`, merged.delta, { enabled: false, now: Date.now() });
      return;
    }
    if (mode === 'snapshot') {
      const due = this.liveGate.push(`${tabId}\0${task.id}`, '.', {
        enabled: true,
        now: Date.now(),
      });
      if (due && !selectionChanged) this.publishLiveTask(tabId, { snapshot: true });
      return;
    }
    if (!selectionChanged) {
      const flushed = this.liveGate.push(`${tabId}\0${task.id}`, merged.delta, {
        enabled: true,
        now: Date.now(),
      });
      if (flushed) {
        this.post({ type: 'liveTask:chunk', tabId, taskId: task.id, text: flushed.text });
      }
    }
  }

  private publishLiveTask(tabId: string, opts?: { snapshot?: boolean }): void {
    if (!tabId || tabId !== this.activeThreadId) return;
    const tab = this.tabSessions.getState(tabId);
    if (!tab) return;
    const selected = selectLiveTask(tab.activeTasks);
    if (!selected) {
      if (tab.interactiveHold) {
        this.post({
          type: 'liveTask:state',
          tabId,
          expanded: false,
          output: '',
          task: {
            id: tab.interactiveHold.id,
            kind: 'shell',
            fullCommand: tab.interactiveHold.fullCommand,
            displayLabel: tab.interactiveHold.displayLabel,
            startedAt: 0,
            extraCount: 0,
            needsInteractiveTerminal: true,
            sticky: true,
          },
        });
        return;
      }
      this.post({ type: 'liveTask:state', tabId, expanded: false, task: null });
      return;
    }
    const expanded = tab.liveTaskExpanded;
    this.post({
      type: 'liveTask:state',
      tabId,
      expanded,
      output: opts?.snapshot && expanded ? selected.task.output : undefined,
      task: {
        id: selected.task.id,
        kind: selected.task.kind,
        fullCommand: selected.task.fullCommand,
        displayLabel: selected.task.displayLabel,
        startedAt: selected.task.startedAt,
        extraCount: selected.extra,
        needsInteractiveTerminal: Boolean(selected.task.needsInteractiveTerminal),
        sticky: false,
      },
    });
  }

  private noteBackgroundFromRun(tabId: string, run: SubagentRun): void {
    const bg = run.background;
    if (!bg?.agentId) return;
    const tab = this.tabSessions.ensureState({
      tabId,
      workspaceRoot: this.workspaceRoot() || '',
    });
    const prev = tab.backgroundAgents.get(bg.agentId);
    const status = run.status === 'failed' ? 'failed' : run.status === 'completed' ? 'completed' : 'running';
    if (prev && prev.status !== 'running' && status === 'running') return;
    tab.backgroundAgents.set(bg.agentId, {
      id: bg.agentId,
      description: bg.description || prev?.description || run.delegatedPrompt || 'Agent',
      outputFile: bg.outputFile || prev?.outputFile,
      startedAt: prev?.startedAt ?? run.startedAt,
      finishedAt: status === 'running' ? undefined : run.completedAt ?? prev?.finishedAt ?? Date.now(),
      status: prev && prev.status !== 'running' ? prev.status : status,
    });
    this.pushTabAttention(true);
  }

  private subscribeSubagentOutput(tabId: string, agentId: string): void {
    this.disposeSubagentTails(tabId);
    const tab = this.tabSessions.getState(tabId);
    const outputFile = tab?.backgroundAgents.get(agentId)?.outputFile;
    if (!outputFile) return;
    const roots = [os.tmpdir(), this.workspaceRoot() || ''].filter(Boolean);
    const tail = startSubagentOutputTail({
      filePath: outputFile,
      allowedRoots: roots,
      onText: (text, mode) => {
        if (!text || this.activeThreadId !== tabId) return;
        this.post({ type: 'subagent:tail', tabId, agentId, text, mode });
      },
      onTerminal: (status) => {
        const rec = this.tabSessions.getState(tabId)?.backgroundAgents.get(agentId);
        const finishedAt = Date.now();
        if (rec && rec.status === 'running') {
          rec.status = status;
          rec.finishedAt = finishedAt;
        }
        const run = this.tabSessions.getTransport(tabId)?.sealBackgroundAgent(agentId, status, finishedAt);
        if (run) this.noteBackgroundFromRun(tabId, run);
        else this.pushTabAttention(true);
        if (this.activeThreadId === tabId) {
          this.post({
            type: 'subagent:tail',
            tabId,
            agentId,
            text: '',
            mode: 'append',
            status,
            finishedAt,
          });
        }
      },
    });
    if (!tail.accepted) return;
    this.subagentTails.set(`${tabId}\0${agentId}`, tail);
  }

  private disposeSubagentTails(tabId?: string, agentId?: string): void {
    for (const [key, tail] of [...this.subagentTails]) {
      const splitAt = key.indexOf('\0');
      const tid = splitAt >= 0 ? key.slice(0, splitAt) : key;
      const aid = splitAt >= 0 ? key.slice(splitAt + 1) : '';
      if (tabId && tid !== tabId) continue;
      if (agentId && aid !== agentId) continue;
      tail.dispose();
      this.subagentTails.delete(key);
    }
  }

  private async openSubagentOutputFile(filePath: string): Promise<void> {
    const roots = [os.tmpdir(), this.workspaceRoot() || ''].filter(Boolean);
    if (!isAllowedOutputPath(filePath, roots)) return;
    try {
      const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(filePath));
      await vscode.window.showTextDocument(doc, { preview: true, preserveFocus: false });
    } catch {
      void vscode.window.showWarningMessage('Output file is not available yet.');
    }
  }

  private post(msg: HostToWebviewMessage): void {
    if (msg.type === 'error:banner') {
      const tabId = msg.tabId || this.activeThreadId;
      if (tabId) this.tabErrorBanners.set(tabId, { ...msg, tabId });
      if (tabId && this.activeThreadId && tabId !== this.activeThreadId) return;
      this.viewBridge.post(tabId ? { ...msg, tabId } : msg);
      return;
    }
    if (msg.type === 'error:clear') {
      const tabId = msg.tabId || this.activeThreadId;
      if (tabId) this.tabErrorBanners.delete(tabId);
      if (tabId && this.activeThreadId && tabId !== this.activeThreadId) return;
      this.viewBridge.post(tabId ? { ...msg, tabId } : msg);
      return;
    }
    this.viewBridge.post(msg);
  }

  private clearTabErrorBanner(tabId: string | undefined): void {
    if (!tabId) return;
    this.tabErrorBanners.delete(tabId);
    if (tabId === this.activeThreadId) {
      this.viewBridge.post({ type: 'error:clear', tabId });
    }
  }

  private syncErrorBannerForActiveTab(): void {
    const tabId = this.activeThreadId;
    const banner = tabId ? this.tabErrorBanners.get(tabId) : undefined;
    if (banner) this.viewBridge.post(banner);
    else this.viewBridge.post({ type: 'error:clear', tabId });
  }

  /** Persist the user prompt before ACP start so a failed first send cannot drop the tab. */
  private recordOutgoingUserMessage(
    threadId: string,
    msg: Extract<WebviewToHostMessage, { type: 'turn:send' }>,
    extra?: { turnId?: string; attachments?: ThreadMessageAttachment[] },
  ): void {
    if (extra?.turnId && this.pendingUserRecord.has(threadId)) {
      this.pendingUserRecord.delete(threadId);
      this.threads.setLastUserTurn(threadId, extra.turnId, extra.attachments);
      this.pushThreads();
      return;
    }
    if (!this.threads.get(threadId) && this.draftThread?.id === threadId) {
      this.threads.persist({
        id: this.draftThread.id,
        title: this.draftThread.title,
        updatedAt: this.draftThread.updatedAt,
        nativeSessionId: this.draftThread.nativeSessionId,
        messages: this.draftThread.messages.slice() as ThreadRecord['messages'],
      });
    }
    this.threads.appendMessage(threadId, {
      role: 'user',
      text: msg.text,
      turnId: extra?.turnId,
      ...(extra?.attachments?.length ? { attachments: extra.attachments } : {}),
    });
    this.pushThreads();
  }

  private webviewResourceRoots(): vscode.Uri[] {
    const roots = [
      vscode.Uri.joinPath(this.extensionUri, 'dist'),
      vscode.Uri.joinPath(this.extensionUri, 'media'),
      vscode.Uri.joinPath(this.extensionUri, 'webview'),
      vscode.Uri.file(this.context.globalStorageUri.fsPath),
      vscode.Uri.file(os.tmpdir()),
    ];
    for (const folder of vscode.workspace.workspaceFolders ?? []) roots.push(folder.uri);
    for (const state of this.tabSessions.listStates()) {
      if (state.workspaceRoot) roots.push(vscode.Uri.file(state.workspaceRoot));
    }
    return roots;
  }

  /** Open the full-screen Agents Panel on the same TabSession manager as the sidebar. */
  openAgentsPanel(): void {
    if (this.agentsPanel) {
      this.agentsPanel.reveal(vscode.ViewColumn.Active);
      return;
    }
    const panel = vscode.window.createWebviewPanel(
      'auggieChat.agentsPanel',
      'Auggie Agents',
      vscode.ViewColumn.Active,
      {
        enableScripts: true,
        retainContextWhenHidden: true,
        localResourceRoots: this.webviewResourceRoots(),
      },
    );
    panel.iconPath = vscode.Uri.joinPath(this.extensionUri, 'media', 'icon.svg');
    this.agentsPanel = panel;
    this.agentsPanelVisible = panel.visible;
    this.viewBridge.attach('panel', panel.webview);
    panel.webview.onDidReceiveMessage((msg: WebviewToHostMessage) => {
      void this.onMessage(msg);
    });
    panel.onDidChangeViewState(() => {
      this.agentsPanelVisible = panel.visible;
    });
    panel.onDidDispose(() => {
      this.viewBridge.detach('panel');
      this.agentsPanel = undefined;
      this.agentsPanelVisible = false;
      if (!this.view) {
        this.approvalsByThread.clearAll();
        this.cancelAllTabPermissions();
        this.stagedAttachments.clear();
        cleanupAllAttachmentTemp();
      }
    });
    panel.webview.html = this.getHtml(panel.webview, 'panel');
  }

  /** Send the current shared state to a view that has just loaded. */
  private hydrateView(target: 'sidebar' | 'panel'): void {
    const send = (msg: HostToWebviewMessage) => this.viewBridge.postTo(target, msg);
    send({ type: 'view:layout', mode: target });
    this.pushThreads();
    const active = this.activeThreadId ? this.resolveThread(this.activeThreadId) : undefined;
    if (active) {
      send({ type: 'thread:show', thread: this.toThreadSummary(active), freshContext: this.freshContext });
    }
    this.pushReviewForActiveThread();
    this.syncApprovalsForActiveThread();
    send({ type: 'settings:state', settings: this.buildSettingsView() });
    this.pushComposerPrefsToWebview();
    if (this.activeThreadId) {
      send({ type: 'plan:entries', tabId: this.activeThreadId, entries: this.planEntries.get(this.activeThreadId) });
      this.publishLiveTask(this.activeThreadId, { snapshot: true });
      this.replayElicitations(this.activeThreadId);
    }
    this.postTurnState(this.isTabTurning(this.activeThreadId) ? 'running' : 'idle');
    this.pushAgentsState();
  }

  private pushAgentsState(): void {
    const openIds = this.getOpenTabIds().filter(
      (id) => Boolean(this.threads.get(id)) || this.draftThread?.id === id,
    );
    const attention = this.tabSessions.attentionByTab(this.activeThreadId);
    const agents = openIds.map((id) => {
      const state = this.tabSessions.getState(id);
      const thread = this.resolveThread(id);
      const flags = (attention as Record<string, { streaming?: boolean; approval?: boolean; backgroundAgents?: number }>)[id];
      const subagents = [...(state?.backgroundAgents.values() ?? [])]
        .filter((agent) => agent.status === 'running')
        .map((agent) => ({
          id: agent.id,
          title: agent.description || 'Sub-agent',
          status: 'Sub-Agent Running',
        }));
      return {
        id,
        title: thread?.title || state?.title || 'Chat',
        status: agentStatus({
          streaming: Boolean(flags?.streaming || state?.isTurning),
          approval: Boolean(flags?.approval || state?.hasPendingApproval),
          backgroundAgents: subagents.length || flags?.backgroundAgents || 0,
          hibernated: Boolean(state?.hibernated),
        }),
        badge: modeBadge({
          permissionMode: state?.worktreeUnresolved ? 'assisted' : this.permissionModeForTab(id),
          readOnly: this.isTabReadOnly(id),
          planMode: Boolean(state?.planMode),
        }),
        ...(state?.worktreeSlug !== undefined ? { worktree: state.worktreeSlug || 'worktree' } : {}),
        active: id === this.activeThreadId,
        subagents,
        ...this.agentRailDetails(id),
      };
    });
    this.post({
      type: 'agents:state',
      activeTabId: this.activeThreadId,
      agents,
      bots: this.botRailItems(),
    });
  }

  private static readonly PINNED_AGENTS_KEY = 'auggieChat.pinnedAgents.v1';
  private readonly usageCostCache = new Map<string, { at: number; cost?: string }>();

  private pinnedAgentIds(): Set<string> {
    return new Set(this.context.workspaceState.get<string[]>(ChatViewProvider.PINNED_AGENTS_KEY, []).filter(Boolean));
  }

  private recordedCost(sessionId: string | undefined): string | undefined {
    if (!sessionId) return undefined;
    const cached = this.usageCostCache.get(sessionId);
    if (cached && Date.now() - cached.at < 30_000) return cached.cost;
    const cost = readSessionUsageFromDisk(sessionId)?.cost;
    this.usageCostCache.set(sessionId, { at: Date.now(), cost });
    return cost;
  }

  private agentRailDetails(id: string): Partial<import('./types').AgentRailItem> {
    const state = this.tabSessions.getState(id);
    const thread = this.resolveThread(id);
    const files = [...(state?.changedFiles.values() ?? [])];
    const additions = files.reduce((sum, file) => sum + (file.additions || 0), 0);
    const deletions = files.reduce((sum, file) => sum + (file.deletions || 0), 0);
    const messages = thread?.messages ?? [];
    const lastMessage = [...messages].reverse().find((message) => message.text?.trim());
    const modelFromMessage = [...messages].reverse().map((message) => (message as { model?: string }).model).find(Boolean);
    const model = state?.lastModelId || this.openTabPrefs.get(id)?.model || modelFromMessage;
    const sessionId = thread?.nativeSessionId || state?.sessionId;
    const cost = this.recordedCost(sessionId);
    const updated = thread?.updatedAt ? Date.parse(thread.updatedAt) : NaN;
    const lastActivityAt = Math.max(state?.lastActivityAt ?? 0, Number.isFinite(updated) ? updated : 0);
    const elicitation = [...this.elicitationWaiters.values()].some((waiter) => waiter.tabId === id);
    const runningSub = [...(state?.backgroundAgents.values() ?? [])].find((agent) => agent.status === 'running');
    const startedAt = state?.isTurning ? state.lastTurnAt : runningSub?.startedAt;
    return {
      pinned: this.pinnedAgentIds().has(id),
      elicitation,
      ...(model ? { model } : {}),
      ...(cost ? { cost } : {}),
      changedFiles: files.length,
      additions,
      deletions,
      ...(lastActivityAt ? { lastActivityAt } : {}),
      ...(startedAt ? { startedAt } : {}),
      ...(lastMessage ? { snippet: snippetPreview(lastMessage.text) } : {}),
      ...(sessionId ? { sessionId } : {}),
      worktreeVerified: state?.worktreeSlug !== undefined && !state.worktreeUnresolved && Boolean(state.workspaceRoot),
    };
  }

  private async openSubagentFromRail(tabId: string, agentId: string): Promise<void> {
    if (!tabId || !agentId) return;
    if (this.activeThreadId !== tabId) {
      this.disposeSubagentTails();
      await this.resumeThreadOrSession(tabId);
      this.publishLiveTask(tabId, { snapshot: true });
    }
    const record = this.tabSessions.getState(tabId)?.backgroundAgents.get(agentId);
    this.post({
      type: 'subagent:open',
      tabId,
      agentId,
      title: record?.description || 'Sub-agent',
      ...(record?.outputFile ? { outputFile: record.outputFile } : {}),
      ...(record?.startedAt ? { startedAt: record.startedAt } : {}),
      status: record?.status === 'failed' ? 'failed' : record?.status === 'completed' ? 'completed' : 'running',
    });
  }

  private async setAgentPinned(tabId: string, pinned: boolean): Promise<void> {
    const ids = this.pinnedAgentIds();
    if (pinned) ids.add(tabId);
    else ids.delete(tabId);
    await this.context.workspaceState.update(ChatViewProvider.PINNED_AGENTS_KEY, [...ids]);
    this.pushAgentsState();
  }

  private async handleAgentRailAction(
    tabId: string,
    action: 'pin' | 'unpin' | 'rename' | 'fork' | 'export' | 'close' | 'closeConfirm',
  ): Promise<void> {
    const thread = this.resolveThread(tabId);
    const title = thread?.title || this.tabSessions.getState(tabId)?.title || 'Chat';
    if (action === 'pin' || action === 'unpin') {
      await this.setAgentPinned(tabId, action === 'pin');
      return;
    }
    if (action === 'rename') {
      await this.handleThreadAction('rename', tabId);
      this.pushAgentsState();
      return;
    }
    if (action === 'close') {
      await this.handleThreadAction('closeTab', tabId);
      this.pushAgentsState();
      return;
    }
    if (action === 'closeConfirm') {
      const choice = await vscode.window.showWarningMessage(
        `Close “${title}”? The session stays in History.`,
        { modal: true },
        'Close Tab',
      );
      if (choice === 'Close Tab') {
        await this.handleThreadAction('closeTab', tabId);
        this.pushAgentsState();
      }
      return;
    }
    const sessionId = resumeTargetForThread(thread?.nativeSessionId || this.tabSessions.getState(tabId)?.sessionId);
    if (!sessionId) {
      void vscode.window.showInformationMessage(`“${title}” has no saved session to ${action === 'fork' ? 'fork' : 'export'} yet.`);
      return;
    }
    try {
      if (action === 'fork') await this.forkCliSessionInNewTab(sessionId, title);
      else await this.exportSessionById(sessionId, title);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      void vscode.window.showErrorMessage(`Could not ${action} “${title}”: ${message}`);
    }
    this.pushAgentsState();
  }

  private async pushRecentSessions(): Promise<void> {
    try {
      const sessions = await this.listCliSessions(false);
      const openSessionIds = this.getOpenTabIds()
        .map((id) => this.resolveThread(id)?.nativeSessionId || this.tabSessions.getState(id)?.sessionId || '')
        .filter(Boolean);
      this.post({ type: 'agents:recent', sessions: selectRecentSessions(sessions, openSessionIds, 10) });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.post({ type: 'agents:recent', sessions: [], error: message });
    }
  }

  private async runGitCommand(args: string[], cwd: string): Promise<GitResult> {
    const { execFile } = await import('child_process');
    return new Promise((resolve) => {
      execFile('git', args, { cwd, windowsHide: true, maxBuffer: 8 * 1024 * 1024 }, (err, stdout, stderr) => {
        const code = err ? (typeof (err as { code?: unknown }).code === 'number' ? (err as { code: number }).code : 1) : 0;
        resolve({ code, stdout: String(stdout ?? ''), stderr: String(stderr ?? '') || (err ? err.message : '') });
      });
    });
  }

  private async verifiedWorktree(tabId: string): Promise<{ path: string; branch: string; primary: string } | undefined> {
    const state = this.tabSessions.getState(tabId);
    const primary = this.workspaceRoot() || '';
    if (!state || state.worktreeSlug === undefined || state.worktreeUnresolved || !state.workspaceRoot || !primary) {
      return undefined;
    }
    if (sameFilesystemPath(state.workspaceRoot, primary) || !fs.existsSync(state.workspaceRoot)) return undefined;
    const entries = await this.listWorktrees(primary);
    const entry = entries.find((item) => sameFilesystemPath(item.path, state.workspaceRoot));
    if (!entry) return undefined;
    return { path: entry.path, branch: entry.branch, primary };
  }

  private async handleWorktreeAction(
    tabId: string,
    action: 'copyBranch' | 'openFolder' | 'merge' | 'remove',
  ): Promise<void> {
    const worktree = await this.verifiedWorktree(tabId);
    if (!worktree) {
      void vscode.window.showWarningMessage('This tab is not a verified worktree.');
      return;
    }
    if (action === 'copyBranch') {
      if (!worktree.branch) {
        void vscode.window.showWarningMessage('The worktree has no branch checked out.');
        return;
      }
      await vscode.env.clipboard.writeText(worktree.branch);
      void vscode.window.showInformationMessage(`Copied branch name “${worktree.branch}”.`);
      return;
    }
    if (action === 'openFolder') {
      await vscode.commands.executeCommand('vscode.openFolder', vscode.Uri.file(worktree.path), { forceNewWindow: true });
      return;
    }
    if (action === 'merge') {
      const status = await this.runGitCommand(['status', '--porcelain'], worktree.primary);
      if (status.code !== 0) {
        void vscode.window.showErrorMessage(`Could not read the primary checkout status: ${status.stderr.trim()}`);
        return;
      }
      const guard = mergeWorktreeGuard({
        primaryStatus: status.stdout,
        branch: worktree.branch,
        worktreePath: worktree.path,
        primaryRoot: worktree.primary,
        verified: true,
      });
      if (!guard.ok) {
        void vscode.window.showWarningMessage(guard.reason);
        return;
      }
      const base = await this.runGitCommand(['rev-parse', '--abbrev-ref', 'HEAD'], worktree.primary);
      const baseBranch = base.stdout.trim() || 'the current branch';
      const confirm = await vscode.window.showWarningMessage(
        `Merge “${worktree.branch}” into “${baseBranch}” in the primary checkout?`,
        { modal: true },
        'Merge',
      );
      if (confirm !== 'Merge') return;
      const result = await this.runGitCommand(['merge', '--no-edit', worktree.branch], worktree.primary);
      if (result.code === 0) {
        void vscode.window.showInformationMessage(`Merged “${worktree.branch}” into “${baseBranch}”.`);
        return;
      }
      if (mergeHasConflicts(result)) {
        await vscode.commands.executeCommand('workbench.view.scm');
        void vscode.window.showWarningMessage(
          `Merging “${worktree.branch}” produced conflicts. Resolve them in Source Control.`,
        );
        return;
      }
      void vscode.window.showErrorMessage(`Merge failed: ${(result.stderr || result.stdout).trim()}`);
      return;
    }

    const status = await this.runGitCommand(['status', '--porcelain'], worktree.path);
    if (status.code !== 0) {
      void vscode.window.showErrorMessage(`Could not read the worktree status: ${status.stderr.trim()}`);
      return;
    }
    let guard = removeWorktreeGuard({
      worktreeStatus: status.stdout,
      worktreePath: worktree.path,
      primaryRoot: worktree.primary,
      verified: true,
      confirmedDirty: false,
    });
    const dirty = !guard.ok && guard.needsConfirmation;
    const prompt = dirty
      ? `The worktree “${worktree.branch || path.basename(worktree.path)}” has uncommitted changes. Removing it permanently discards those changes.`
      : `Remove the worktree “${worktree.branch || path.basename(worktree.path)}” and close its tab?`;
    const confirmLabel = dirty ? 'Discard Changes and Remove' : 'Remove Worktree';
    const confirm = await vscode.window.showWarningMessage(prompt, { modal: true }, confirmLabel);
    if (confirm !== confirmLabel) return;
    if (dirty) {
      guard = removeWorktreeGuard({
        worktreeStatus: status.stdout,
        worktreePath: worktree.path,
        primaryRoot: worktree.primary,
        verified: true,
        confirmedDirty: true,
      });
    }
    if (!guard.ok) {
      void vscode.window.showWarningMessage(guard.reason);
      return;
    }
    const label = worktree.branch || path.basename(worktree.path);
    const sessionId = this.tabSessions.getState(tabId)?.sessionId || this.resolveThread(tabId)?.nativeSessionId;
    const outcome = await removeWorktreeAndRecover({
      // Stop the tab's process so it no longer holds files in the worktree, keeping its session state.
      stopProcess: () => this.tabSessions.shutdownTransport(tabId),
      remove: () =>
        this.runGitCommand(['worktree', 'remove', ...(guard.force ? ['--force'] : []), worktree.path], worktree.primary),
      isActive: tabId === this.activeThreadId,
      hibernate: () => this.tabSessions.shutdownTransport(tabId, { hibernate: true }),
      respawn: async () => {
        if (sessionId) this.tabSessions.setSessionId(tabId, sessionId);
        const state = this.tabSessions.getState(tabId);
        if (state) state.hibernated = true;
        this.tabStartPromises.delete(tabId);
        await this.ensureTabTransport(tabId);
      },
    });
    if (!outcome.removed) {
      this.pushTabAttention(true);
      this.pushAgentsState();
      if (tabId === this.activeThreadId) this.postTurnState(this.isTabTurning(tabId) ? 'running' : 'idle');
      const recovery =
        outcome.recovery === 'respawned'
          ? 'The tab’s agent was restarted and you can keep working or try again.'
          : 'The tab is hibernated and will restart its agent, attached to the same session, the next time you use it.';
      const respawnNote = outcome.respawnError ? ` Restarting the agent also failed: ${outcome.respawnError}` : '';
      void vscode.window.showErrorMessage(`Could not remove the worktree “${label}”: ${outcome.error} ${recovery}${respawnNote}`);
      return;
    }
    const saved = this.context.workspaceState.get<Record<string, { slug: string; root: string }>>('auggieChat.worktreeTabs.v1', {});
    delete saved[tabId];
    await this.context.workspaceState.update('auggieChat.worktreeTabs.v1', saved);
    await this.handleThreadAction('closeTab', tabId);
    this.pushAgentsState();
    void vscode.window.showInformationMessage(`Removed worktree “${worktree.branch || path.basename(worktree.path)}”.`);
  }

  // ─── Named Specialist Bots ────────────────────────────────────────────────

  private watchBotDirs(): void {
    for (const w of this.botDirWatchers) {
      try {
        w.dispose();
      } catch {
        // ignore
      }
    }
    this.botDirWatchers = [];
    for (const dir of this.botRegistry?.watchDirs() ?? []) {
      try {
        const watcher = vscode.workspace.createFileSystemWatcher(
          new vscode.RelativePattern(dir, '**'),
        );
        const bump = () => {
          if (this.botReloadTimer) clearTimeout(this.botReloadTimer);
          this.botReloadTimer = setTimeout(() => {
            this.botRegistry?.reload();
            this.pushAgentsState();
          }, 250);
        };
        watcher.onDidChange(bump);
        watcher.onDidCreate(bump);
        watcher.onDidDelete(bump);
        this.botDirWatchers.push(watcher);
        this.context.subscriptions.push(watcher);
      } catch {
        // Directory may not exist yet — bots still load on next start.
      }
    }
  }

  private botForTab(tabId: string | undefined): LoadedBot | undefined {
    if (!tabId) return undefined;
    const botId = this.tabSessions.getState(tabId)?.botId;
    return botId ? this.botRegistry?.get(botId) : undefined;
  }

  private botTabFor(botId: string): string | undefined {
    return this.tabSessions
      .listStates()
      .find((s) => s.botId === botId)?.tabId;
  }

  private botAllowedHere(bot: BotConfig): boolean {
    return this.botRegistry?.isAllowedInWorkspace(bot, this.workspaceRoot()) !== false;
  }

  private botScopeLabel(bot: BotConfig): string {
    if (bot.scope === 'workspaces') return 'Workspace';
    return 'Global';
  }

  private botAccessLabel(bot: BotConfig): string {
    switch (bot.access) {
      case 'read_only':
        return 'RO';
      case 'worktree':
        return 'WT';
      case 'subpaths':
        return bot.allowedPaths?.[0] ?? 'paths';
      default:
        return 'Full';
    }
  }

  private botPermissionMode(mode: BotConfig['defaultMode']): import('./permissions').PermissionPreset {
    switch (mode) {
      case 'assisted':
        return 'assisted';
      case 'autopilot':
        return 'autopilot';
      case 'plan':
      case 'interactive_plus':
      default:
        return 'interactive_plus';
    }
  }

  private botAutoTierModel(tier: string | undefined): string | undefined {
    const t = String(tier || '').trim();
    if (!t) return undefined;
    if (t === 'auto_efficient') return 'auto:efficient';
    if (t === 'auto_regular') return 'auto:regular';
    if (t === 'auto_max') return 'auto:max';
    return t;
  }

  private worktreeSlugForBot(bot: BotConfig): string {
    return `bot-${bot.id}`.replace(/[^A-Za-z0-9._/-]+/g, '-').slice(0, 48) || 'bot';
  }

  /** Open (or create) the bot's DM-like tab, resuming lastSessionId when set. */
  async openBotChat(botId: string): Promise<void> {
    const bot = this.botRegistry?.get(botId);
    if (!bot) {
      void vscode.window.showWarningMessage('Auggie: unknown bot.');
      return;
    }
    if (!this.botAllowedHere(bot)) {
      void vscode.window.showWarningMessage(
        `Bot “${bot.name}” is restricted to other workspaces and cannot run here.`,
      );
      return;
    }
    const existing = this.botTabFor(bot.id);
    if (existing) {
      this.botUnreadTabs.delete(existing);
      this.pushAgentsState();
      await this.handleThreadAction('open', existing);
      return;
    }

    const root = this.workspaceRoot() || '';
    this.persistActiveReview();
    this.syncActiveTabPrefsFromComposer();
    const thread = this.threads.create(bot.name);
    this.activeThreadId = thread.id;
    this.ensureTabOpen(thread.id);
    const state = this.tabSessions.ensureState({
      tabId: thread.id,
      workspaceRoot: root,
      title: bot.name,
      sessionId: bot.lastSessionId,
    });
    state.botId = bot.id;
    state.botHopDepth = 0;
    state.planMode = bot.defaultMode === 'plan';
    if (bot.access === 'worktree') {
      state.worktreeSlug = this.worktreeSlugForBot(bot);
    }
    if (bot.access === 'read_only') {
      this.markTabReadOnly(thread.id, true);
    }
    this.tabSessions.clearChangedFiles(thread.id);
    const mode = this.botPermissionMode(bot.defaultMode);
    this.openTabPrefs.set(thread.id, {
      model: this.botAutoTierModel(bot.defaultAutoTier) || this.activeModel,
      effort: this.activeEffort || '',
      permissionMode: mode,
    });
    state.permissionMode = mode;
    this.activateTabComposer(thread.id, { forceDefaults: true });
    this.loadTabReview(thread.id);
    this.activeSessionId = bot.lastSessionId;
    this.freshContext = false;
    this.lastRouteReason = undefined;
    this.pushThreads();
    this.post({
      type: 'thread:show',
      thread: this.toThreadSummary(thread),
      freshContext: false,
    });
    this.syncApprovalsForActiveThread();
    this.pushTabAttention(true);
    this.postTurnState('idle');
    this.publishLiveTask(thread.id, { snapshot: true });
    this.pushAgentsState();
    void vscode.window.setStatusBarMessage(`Auggie: ${bot.name}`, 2500);

    // Worktree bots verify isolation eagerly (fail-closed Assisted on failure).
    if (bot.access === 'worktree' && root) {
      await this.ensureStarted();
      const before = await this.listWorktrees(root);
      try {
        await this.ensureTabTransport(thread.id);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        this.post({
          type: 'error:banner',
          message: `Could not start ${bot.name}: ${message}`,
          recoverable: true,
        });
      }
      await this.finalizeWorktreeTab(thread.id, state.worktreeSlug || 'worktree', before);
      this.pushAgentsState();
    }
  }

  /** Shared tail of newWorktreeTab + bot worktree launch: resolve + lock down. */
  private async finalizeWorktreeTab(
    threadId: string,
    slug: string,
    before: Awaited<ReturnType<ChatViewProvider['listWorktrees']>>,
  ): Promise<void> {
    const root = this.workspaceRoot() || '';
    const state = this.tabSessions.getState(threadId);
    if (!state) return;
    const after = root ? await this.listWorktrees(root) : [];
    const match = matchWorktree({ before, after, slug, primaryRoot: root });
    if (match) {
      state.worktreeUnresolved = false;
      state.workspaceRoot = path.resolve(match.path);
      if (!state.worktreeSlug) state.worktreeSlug = match.branch || path.basename(match.path);
      this.tabSessions.getTransport(threadId)?.setWorkspaceRoot(state.workspaceRoot);
      const saved = this.context.workspaceState.get<Record<string, { slug: string; root: string }>>('auggieChat.worktreeTabs.v1', {});
      saved[threadId] = { slug: state.worktreeSlug || 'worktree', root: state.workspaceRoot };
      void this.context.workspaceState.update('auggieChat.worktreeTabs.v1', saved);
    } else {
      state.worktreeUnresolved = true;
      state.permissionMode = 'assisted';
      const prefs = this.openTabPrefs.get(threadId);
      this.openTabPrefs.set(threadId, {
        model: prefs?.model || this.activeModel,
        effort: prefs?.effort || this.activeEffort || '',
        ...prefs,
        permissionMode: 'assisted',
      });
      this.tabSessions.clearChangedFiles(threadId);
      this.post({
        type: 'error:banner',
        message: 'Worktree isolation could not be verified. This tab is locked to Assisted mode, and changes in the primary checkout are not attributed to it.',
        recoverable: true,
      });
    }
  }

  /** QuickPick of bots (optionally filtered) → open its chat. */
  async openBotPicker(query = ''): Promise<void> {
    const bots = this.botRegistry?.list() ?? [];
    const q = query.trim().toLowerCase();
    const visible = bots.filter((b) => this.botAllowedHere(b));
    const items = visible.filter(
      (b) =>
        !q ||
        b.name.toLowerCase().includes(q) ||
        b.id.toLowerCase().includes(q) ||
        (b.role || '').toLowerCase().includes(q),
    );
    if (!items.length) {
      void vscode.window.showInformationMessage(
        bots.length ? 'Auggie: no bots match — try /bot to list, or create one with + New Bot.' : 'Auggie: no bots yet — create one with + New Bot in the Agents panel.',
      );
      return;
    }
    const picked = await vscode.window.showQuickPick(
      items.map((bot) => ({
        label: bot.name,
        description: [bot.role, this.botScopeLabel(bot), this.botAccessLabel(bot)]
          .filter(Boolean)
          .join(' · '),
        detail: bot.description,
        botId: bot.id,
      })),
      { title: 'Auggie: Open Bot', placeHolder: 'Choose a bot to chat with' },
    );
    if (picked) await this.openBotChat(picked.botId);
  }

  /** Template picker → create bot → open its chat. */
  async createBotFromTemplatePicker(): Promise<void> {
    const templates = loadBotTemplates(this.botTemplatesPath);
    if (!templates.length) {
      void vscode.window.showWarningMessage('Auggie: bot templates are missing from the extension install.');
      return;
    }
    type Item = vscode.QuickPickItem & { template?: BotTemplate };
    const picked = await vscode.window.showQuickPick<Item>(
      templates.map((t) => ({
        label: t.importExisting ? t.name : `$(hubot) ${t.name}`,
        description: t.role,
        detail: t.description,
        template: t,
      })),
      { title: 'Auggie: New Bot', placeHolder: 'Choose a starter template' },
    );
    const template = picked?.template;
    if (!template) return;

    let rulesMarkdown: string | undefined = template.rulesMarkdown;
    let name = template.name;
    if (template.importExisting) {
      const uris = await vscode.window.showOpenDialog({
        canSelectFiles: true,
        canSelectMany: false,
        filters: { Markdown: ['md', 'markdown'] },
        title: 'Import Existing Rules',
        openLabel: 'Wrap as Bot',
      });
      const file = uris?.[0];
      if (!file) return;
      try {
        rulesMarkdown = fs.readFileSync(file.fsPath, 'utf8');
      } catch (err) {
        void vscode.window.showErrorMessage(`Could not read rules file: ${err instanceof Error ? err.message : err}`);
        return;
      }
      name = path.basename(file.fsPath).replace(/\.(md|markdown)$/i, '');
    }

    const entered = await vscode.window.showInputBox({
      title: 'New Bot',
      prompt: 'Bot name',
      value: name,
      validateInput: (v) => (v.trim() ? undefined : 'Name is required'),
    });
    if (!entered?.trim()) return;
    try {
      const bot = this.botRegistry?.createFromTemplate(template, { name: entered.trim() }, rulesMarkdown);
      if (!bot) return;
      this.pushAgentsState();
      await this.openBotChat(bot.id);
    } catch (err) {
      void vscode.window.showErrorMessage(`Could not create bot: ${err instanceof Error ? err.message : err}`);
    }
  }

  async handleBotAction(botId: string, action: string): Promise<void> {
    const bot = this.botRegistry?.get(botId);
    if (!bot) return;
    switch (action) {
      case 'newThread':
        await this.openBotChat(bot.id);
        break;
      case 'editRules': {
        const rules = this.botRegistry?.rulesPathFor(bot);
        if (rules) {
          const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(rules));
          await vscode.window.showTextDocument(doc);
        } else {
          const dir = this.botRegistry?.dirFor(bot);
          if (dir) {
            fs.mkdirSync(dir, { recursive: true });
            const file = path.join(dir, 'rules.md');
            if (!fs.existsSync(file)) fs.writeFileSync(file, `# ${bot.name}\n`, 'utf8');
            const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(file));
            await vscode.window.showTextDocument(doc);
          }
        }
        break;
      }
      case 'edit': {
        const configPath = path.join(this.botRegistry?.dirFor(bot) ?? '', 'bot.json');
        const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(configPath));
        await vscode.window.showTextDocument(doc);
        break;
      }
      case 'delete': {
        const confirm = await vscode.window.showWarningMessage(
          `Delete bot “${bot.name}”? Its chat thread and rules file are removed.`,
          { modal: true },
          'Delete',
        );
        if (confirm !== 'Delete') return;
        const tabId = this.botTabFor(bot.id);
        if (tabId) await this.handleThreadAction('closeTab', tabId);
        this.botRegistry?.remove(bot.id);
        this.pushAgentsState();
        break;
      }
      default:
        break;
    }
  }

  /** Rail payload: every bot allowed in this workspace + live status/unread. */
  private botRailItems(): import('./types').BotRailItem[] {
    const bots = this.botRegistry?.list() ?? [];
    return bots
      .filter((bot) => this.botAllowedHere(bot))
      .map((bot) => {
        const tabId = this.botTabFor(bot.id);
        const state = tabId ? this.tabSessions.getState(tabId) : undefined;
        const attention = state?.hasPendingApproval;
        const status = attention
          ? 'Needs Approval'
          : state?.isTurning
            ? 'Working'
            : tabId && this.botUnreadTabs.has(tabId)
              ? 'Unread'
              : 'Idle';
        return {
          id: bot.id,
          name: bot.name,
          role: bot.role,
          description: bot.description,
          avatarGlyph: bot.avatarGlyph,
          scopeLabel: this.botScopeLabel(bot),
          accessLabel: this.botAccessLabel(bot),
          status,
          unread: Boolean(tabId && this.botUnreadTabs.has(tabId)),
          tabId,
          allowDelegation: bot.allowDelegation,
        };
      });
  }

  /** Completion notification for bots — fires even for sub-15s turns. */
  private maybeNotifyBotFinished(threadId: string): void {
    const bot = this.botForTab(threadId);
    if (!bot?.notifyOnComplete) return;
    const background = threadId !== this.activeThreadId || !vscode.window.state.focused;
    if (!background) return;
    this.botUnreadTabs.add(threadId);
    this.pushAgentsState();
    const thread = this.resolveThread(threadId);
    const lastAssistant = [...(thread?.messages ?? [])]
      .reverse()
      .find((m) => m.role === 'assistant' && m.text?.trim());
    const summary = clipHandoffSummary(lastAssistant?.text, 140);
    void vscode.window
      .showInformationMessage(
        `Auggie · ${bot.name} finished${summary ? ` — ${summary}` : ''}`,
        'Open Chat',
      )
      .then((choice) => {
        if (choice === 'Open Chat') void this.focusAgentTab(threadId);
      });
  }

  /**
   * Generated `--rule` file telling a delegating bot which teammates exist and
   * the ```bot-delegate fence format. Written per-spawn into globalStorage so
   * bot.json / rules.md stay untouched. Only emitted when the bot may delegate
   * and the 1-hop budget allows it.
   */
  private botDelegationRulePath(
    threadId: string,
    bot: LoadedBot | undefined,
  ): string | undefined {
    if (!bot?.allowDelegation) return undefined;
    const hopDepth = this.tabSessions.getState(threadId)?.botHopDepth ?? 0;
    if (hopDepth >= BOT_DELEGATION_MAX_HOPS) return undefined;
    const delegationEnabled =
      vscode.workspace
        .getConfiguration('auggie')
        .get<boolean>('bots.enableAgentDelegation') ?? true;
    if (!delegationEnabled) return undefined;
    const peers = (this.botRegistry?.list() ?? []).filter(
      (b) => b.id !== bot.id && this.botAllowedHere(b),
    );
    if (!peers.length) return undefined;
    const dir = path.join(this.context.globalStorageUri.fsPath, 'bot-delegation');
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `${bot.id}.md`);
    const lines = [
      '# Bot delegation',
      '',
      `You are ${bot.name}. You may hand a sub-task to another specialist bot by ending your reply with exactly one fenced block:`,
      '',
      '```bot-delegate',
      'bot: <exact bot name>',
      'task: <one-paragraph task including relevant file paths and findings>',
      '```',
      '',
      'Delegate at most once per reply, only when another bot is clearly better suited. Do not delegate to yourself. The delegated bot runs under its own rules and permissions.',
      '',
      'Available bots:',
      ...peers.map(
        (b) =>
          `- ${b.name}${b.role ? ` — ${b.role}` : ''} [${this.botAccessLabel(b)}${b.allowDelegation ? '' : ', no delegation'}]`,
      ),
      '',
    ];
    try {
      fs.writeFileSync(file, lines.join('\n'), 'utf8');
      return file;
    } catch {
      return undefined;
    }
  }

  /**
   * After a bot turn ends, look for a ```bot-delegate fence in its final reply
   * and route it through the standard handoff pipeline (approval card in
   * Assisted/Interactive+, hard maxHops=1, target bot's own permissions).
   */
  private maybeOfferBotDelegation(threadId: string): void {
    const bot = this.botForTab(threadId);
    if (!bot) return;
    const delegationEnabled =
      vscode.workspace
        .getConfiguration('auggie')
        .get<boolean>('bots.enableAgentDelegation') ?? true;
    if (!delegationEnabled) return;
    const thread = this.resolveThread(threadId);
    const lastAssistant = [...(thread?.messages ?? [])]
      .reverse()
      .find((m) => m.role === 'assistant' && m.text?.trim());
    const directive = parseDelegationDirective(lastAssistant?.text);
    if (!directive) return;
    const hopDepth = this.tabSessions.getState(threadId)?.botHopDepth ?? 0;
    if (hopDepth >= BOT_DELEGATION_MAX_HOPS) return;
    const target = findBotByNameOrId(this.botRegistry?.list() ?? [], directive.botName);
    if (!target || target.id === bot.id) return;
    const task = directive.task.trim() || `Continue the work from ${bot.name}.`;
    void this.dispatchBotHandoff({
      botId: target.id,
      text: `Delegated by ${bot.name}:\n\n${task}`,
      sourceThreadId: threadId,
    });
  }

  /**
   * Delegation return path: when a bot that was delegated to finishes its turn,
   * deliver its final reply back into the calling bot's thread so the caller
   * can continue the work. One-shot per delegation; a streak cap stops
   * autopilot A↔B ping-pong when no human ever types in the thread.
   */
  private async maybeReturnDelegationResult(threadId: string): Promise<void> {
    const state = this.tabSessions.getState(threadId);
    const returnTo = state?.delegationReturnTo;
    if (!state || !returnTo) return;
    const fromName = state.delegationReturnFrom || 'delegated bot';
    state.delegationReturnTo = undefined;
    state.delegationReturnFrom = undefined;

    const srcState = this.tabSessions.getState(returnTo);
    if (!srcState) return;
    const streak = (srcState.delegationReturnStreak ?? 0) + 1;
    srcState.delegationReturnStreak = streak;
    if (streak > BOT_DELEGATION_RETURN_MAX) {
      void vscode.window.showWarningMessage(
        `Auggie: delegation loop limit reached — ${fromName} returned a result but the calling bot kept delegating. Send a message in its chat to reset.`,
      );
      return;
    }

    const thread = this.resolveThread(threadId);
    const lastAssistant = [...(thread?.messages ?? [])]
      .reverse()
      .find((m) => m.role === 'assistant' && m.text?.trim());
    const reply = stripDelegationDirectives(lastAssistant?.text).trim();
    if (!reply) return;
    const clipped = reply.length > 4000 ? `${reply.slice(0, 4000)}\n…(truncated)` : reply;
    await this.handleSend(
      {
        type: 'turn:send',
        text: `Result from ${fromName}:\n\n${clipped}`,
        attachedFiles: [],
        tabId: returnTo,
      },
      { delegationInternal: true },
    );
  }

  /** `@bot:<name> <task>` delegation from any composer. */
  private async handleBotMention(
    mention: { botName: string; task: string },
    sourceTabId: string | undefined,
  ): Promise<void> {
    const delegationEnabled =
      vscode.workspace
        .getConfiguration('auggie')
        .get<boolean>('bots.enableAgentDelegation') ?? true;
    if (!delegationEnabled) {
      void vscode.window.showInformationMessage('Auggie: bot delegation is disabled (auggie.bots.enableAgentDelegation).');
      return;
    }
    const bots = this.botRegistry?.list() ?? [];
    const target = findBotByNameOrId(bots, mention.botName);
    const sourceBot = this.botForTab(sourceTabId);
    const check = canDelegate({
      callerIsBot: Boolean(sourceBot),
      callerAllowDelegation: sourceBot?.allowDelegation,
      callerHopDepth: this.tabSessions.getState(sourceTabId || '')?.botHopDepth ?? 0,
      target,
      targetEnabled: delegationEnabled,
    });
    if (!check.ok) {
      void vscode.window.showWarningMessage(`Auggie: cannot delegate — ${check.reason}.`);
      return;
    }
    if (!target) {
      void vscode.window.showWarningMessage(`Auggie: no bot named “${mention.botName}”.`);
      return;
    }
    if (sourceBot && target.id === sourceBot.id) {
      void vscode.window.showWarningMessage(`Auggie: ${target.name} cannot delegate to itself.`);
      return;
    }
    if (!this.botAllowedHere(target)) {
      void vscode.window.showWarningMessage(`Auggie: bot “${target.name}” is restricted to other workspaces.`);
      return;
    }
    await this.dispatchBotHandoff({
      botId: target.id,
      text: mention.task,
      sourceThreadId: sourceTabId,
    });
  }

  /** 1-click handoff: pick a bot, edit the pre-filled message, dispatch. */
  async startBotHandoff(sourceThreadId?: string): Promise<void> {
    const bots = this.botRegistry?.list() ?? [];
    const eligible = eligibleDelegationTargets(bots, this.workspaceRoot(), (b) => this.botAllowedHere(b));
    if (!eligible.length) {
      void vscode.window.showInformationMessage('Auggie: no bots available in this workspace.');
      return;
    }
    const threadId = sourceThreadId || this.activeThreadId;
    const thread = threadId ? this.resolveThread(threadId) : undefined;
    const lastAssistant = [...(thread?.messages ?? [])]
      .reverse()
      .find((m) => m.role === 'assistant' && m.text?.trim());
    const state = threadId ? this.tabSessions.getState(threadId) : undefined;
    const ctx = {
      fromName: this.botForTab(threadId)?.name || thread?.title || 'chat',
      summary: lastAssistant?.text,
      changedFiles: [...(state?.changedFiles.keys() ?? [])].slice(0, 20),
      worktree: state?.worktreeSlug,
    };
    const picked = await vscode.window.showQuickPick(
      eligible.map((bot) => ({
        label: bot.name,
        description: [bot.role, this.botAccessLabel(bot)].filter(Boolean).join(' · '),
        detail: bot.description,
        botId: bot.id,
      })),
      { title: 'Auggie: Hand off to Bot', placeHolder: 'Choose a bot to continue this work' },
    );
    if (!picked) return;
    const target = this.botRegistry?.get(picked.botId);
    if (!target) return;
    const prefill = buildHandoffMessage(target, ctx);
    const edited = await vscode.window.showInputBox({
      title: `Hand off to ${target.name}`,
      prompt: 'Edit the handoff message before sending',
      value: prefill,
      ignoreFocusOut: true,
    });
    if (edited == null) return;
    const text = edited.trim();
    if (!text) return;
    await this.dispatchBotHandoff({ botId: target.id, text, sourceThreadId: threadId });
  }

  /** Shared tail for handoff + mention: open target tab, stamp hop depth, send. */
  private async dispatchBotHandoff(input: {
    botId: string;
    text: string;
    sourceThreadId?: string;
  }): Promise<void> {
    const target = this.botRegistry?.get(input.botId);
    if (!target || !input.text.trim()) return;
    if (!this.botAllowedHere(target)) {
      void vscode.window.showWarningMessage(`Auggie: bot “${target.name}” is restricted to other workspaces.`);
      return;
    }
    const sourceBot = this.botForTab(input.sourceThreadId);
    if (sourceBot && target.id === sourceBot.id) {
      void vscode.window.showWarningMessage(`Auggie: ${target.name} cannot hand off to itself.`);
      return;
    }
    const sourceState = input.sourceThreadId
      ? this.tabSessions.getState(input.sourceThreadId)
      : undefined;
    const check = canDelegate({
      callerIsBot: Boolean(sourceBot),
      callerAllowDelegation: sourceBot?.allowDelegation,
      callerHopDepth: sourceState?.botHopDepth ?? 0,
      target,
      targetEnabled:
        vscode.workspace.getConfiguration('auggie').get<boolean>('bots.enableAgentDelegation') ?? true,
    });
    if (!check.ok) {
      void vscode.window.showWarningMessage(`Auggie: cannot hand off — ${check.reason}.`);
      return;
    }
    // Permission-aware: Assisted / Interactive+ require one clear approval card
    // naming the target bot, its scope, and the task before spawning.
    const callerPreset = this.permissionModeForTab(input.sourceThreadId);
    if (callerPreset === 'assisted' || callerPreset === 'interactive_plus') {
      const scope = [this.botScopeLabel(target), this.botAccessLabel(target)]
        .filter(Boolean)
        .join(' · ');
      const taskPreview = input.text.replace(/\s+/g, ' ').trim().slice(0, 160);
      const approved = await vscode.window.showWarningMessage(
        `Delegate to ${target.name} (${scope})?\n\n${taskPreview}${input.text.length > 160 ? '…' : ''}`,
        { modal: true },
        'Delegate',
      );
      if (approved !== 'Delegate') return;
    }
    await this.openBotChat(target.id);
    const botTabId = this.botTabFor(target.id);
    if (!botTabId) return;
    const nextHop = sourceBot ? (sourceState?.botHopDepth ?? 0) + 1 : 0;
    const st = this.tabSessions.getState(botTabId);
    if (st) {
      st.botHopDepth = nextHop;
      // Bot-initiated delegation: deliver the target's final reply back to the
      // calling bot's thread when its turn completes (one-shot, streak-capped).
      if (sourceBot && input.sourceThreadId) {
        st.delegationReturnTo = input.sourceThreadId;
        st.delegationReturnFrom = sourceBot.name;
      }
    }
    await this.handleSend(
      {
        type: 'turn:send',
        text: input.text,
        attachedFiles: [],
        tabId: botTabId,
      },
      { delegationInternal: true },
    );
  }

  async quickSwitchAgent(): Promise<void> {
    type Item = vscode.QuickPickItem & { threadId: string };
    const items: Item[] = [];
    // Named Specialist Bots first — selecting one opens its DM-like tab.
    for (const bot of this.botRegistry?.list() ?? []) {
      if (!this.botAllowedHere(bot)) continue;
      const tabId = this.botTabFor(bot.id);
      items.push({
        label: `${tabId === this.activeThreadId ? '$(check) ' : ''}$(hubot) ${bot.name}`,
        description: [bot.role, this.botScopeLabel(bot), this.botAccessLabel(bot)]
          .filter(Boolean)
          .join(' · ') || 'Bot',
        detail: bot.description,
        threadId: `bot:${bot.id}`,
      });
    }
    const openIds = this.getOpenTabIds().filter(
      (id) => Boolean(this.threads.get(id)) || this.draftThread?.id === id,
    );
    for (const id of openIds) {
      const state = this.tabSessions.getState(id);
      const title = this.resolveThread(id)?.title || state?.title || 'Chat';
      const subagents = [...(state?.backgroundAgents.values() ?? [])].filter((agent) => agent.status === 'running');
      items.push({
        label: `${id === this.activeThreadId ? '$(check) ' : ''}${title}`,
        description: agentStatus({
          streaming: Boolean(state?.isTurning),
          approval: Boolean(state?.hasPendingApproval),
          backgroundAgents: subagents.length,
          hibernated: Boolean(state?.hibernated),
        }),
        detail: modeBadge({
          permissionMode: this.permissionModeForTab(id),
          readOnly: this.isTabReadOnly(id),
          planMode: Boolean(state?.planMode),
        }) + (state?.worktreeSlug !== undefined ? ` · ${state.worktreeSlug || 'worktree'}` : ''),
        threadId: id,
      });
      for (const agent of subagents) {
        items.push({
          label: `    ↳ ${agent.description || 'Sub-agent'}`,
          description: 'Sub-Agent Running',
          detail: `in ${title}`,
          threadId: id,
        });
      }
    }
    if (!items.length) {
      void vscode.window.showInformationMessage('Auggie: no open agents.');
      return;
    }
    const picked = await vscode.window.showQuickPick(items, {
      title: 'Auggie: Quick Switch Agent',
      placeHolder: 'Choose an agent or background sub-agent',
    });
    if (!picked) return;
    if (picked.threadId.startsWith('bot:')) {
      await this.openBotChat(picked.threadId.slice(4));
      return;
    }
    await this.focusAgentTab(picked.threadId);
  }

  async focusAgentTab(threadId: string): Promise<void> {
    if (this.agentsPanel) this.agentsPanel.reveal(this.agentsPanel.viewColumn ?? vscode.ViewColumn.Active);
    else await vscode.commands.executeCommand('auggieChat.sidebarView.focus');
    await this.handleThreadAction('open', threadId);
    this.replayElicitations(threadId);
  }

  private backgroundNotifyMode() {
    const config = vscode.workspace.getConfiguration('auggie');
    const next = config.inspect<string>('notifyOnBackgroundEvents');
    const legacy = vscode.workspace.getConfiguration('auggieChat').get<boolean>('notifyOnBackgroundEvent', true);
    const configured =
      next?.workspaceFolderValue ?? next?.workspaceValue ?? next?.globalValue ?? next?.defaultValue;
    return normalizeBackgroundNotifyMode(configured, legacy);
  }

  private notifyBackgroundAgent(
    kind: 'approval' | 'finished',
    threadId: string,
    durationMs?: number,
  ): void {
    const visible = this.viewVisible || this.agentsPanelVisible;
    if (
      !shouldNotifyBackgroundEvent({
        mode: this.backgroundNotifyMode(),
        kind,
        backgroundTab: threadId !== this.activeThreadId,
        windowUnfocused: !vscode.window.state.focused,
        viewHidden: !visible,
        durationMs,
      })
    ) {
      return;
    }
    const title = this.resolveThread(threadId)?.title || this.tabSessions.getState(threadId)?.title || 'Chat';
    void vscode.window
      .showInformationMessage(backgroundNotificationText(kind, title), 'Focus Tab')
      .then((choice) => {
        if (choice === 'Focus Tab') void this.focusAgentTab(threadId);
      });
  }

  private storeToolImages(
    threadId: string,
    images: Array<{ data?: string; mimeType?: string; filePath?: string }> | undefined,
  ): string[] {
    if (!images?.length) return [];
    const saved: string[] = [];
    const roots = [
      this.workspaceRoot(),
      os.tmpdir(),
      this.context.globalStorageUri.fsPath,
      ...this.tabSessions.listStates().map((state) => state.workspaceRoot),
    ].filter((root): root is string => Boolean(root));
    const inside = (candidate: string) =>
      roots.some((root) => {
        const rel = path.relative(realPathOrResolved(root), realPathOrResolved(candidate));
        return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
      });
    for (const image of images) {
      try {
        if (image.data) {
          const dir = path.join(this.context.globalStorageUri.fsPath, 'tool-images');
          fs.mkdirSync(dir, { recursive: true });
          this.imagePreviewCounter += 1;
          const file = path.join(dir, `${Date.now()}-${this.imagePreviewCounter}${imageExtension(image.mimeType)}`);
          const data = image.data.replace(/^data:[^;]+;base64,/, '');
          fs.writeFileSync(file, Buffer.from(data, 'base64'));
          saved.push(file);
          continue;
        }
        if (image.filePath) {
          const absolute = path.isAbsolute(image.filePath)
            ? image.filePath
            : path.resolve(this.tabSessions.getState(threadId)?.workspaceRoot || this.workspaceRoot() || '', image.filePath);
          if (inside(absolute) && fs.existsSync(absolute) && /\.(png|jpe?g|gif|webp|bmp)$/i.test(absolute)) {
            saved.push(absolute);
          }
        }
      } catch {
        // A missing preview must not interrupt the turn.
      }
    }
    return saved;
  }

  private imageUri(filePath: string): string | undefined {
    const webview = this.view?.webview ?? this.agentsPanel?.webview;
    if (!webview) return undefined;
    return webview.asWebviewUri(vscode.Uri.file(filePath)).toString();
  }

  private getHtml(webview: vscode.Webview, mode: 'sidebar' | 'panel' = 'sidebar'): string {
    const version = this.context.extension.packageJSON.version ?? 'dev';
    const scriptUri = webview.asWebviewUri(
      vscode.Uri.joinPath(this.extensionUri, 'dist', 'webview.js'),
    );
    const styleUri = webview.asWebviewUri(
      vscode.Uri.joinPath(this.extensionUri, 'webview', 'styles.css'),
    );
    const nonce = getNonce();
    // Cache-bust so VSIX updates don't keep a stale webview after install.
    const vq = `v=${encodeURIComponent(String(version))}`;
    const scriptSrc = scriptUri.with({ query: vq });
    const styleSrc = styleUri.with({ query: vq });
    // Single icon chrome — webview/main.ts owns the toolbar (no duplicate "Auggie" titles).
    return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta http-equiv="Content-Security-Policy"
    content="default-src 'none'; img-src ${webview.cspSource} data:; style-src ${webview.cspSource} 'nonce-${nonce}'; script-src 'nonce-${nonce}';" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <link rel="stylesheet" href="${styleSrc}" nonce="${nonce}" />
  <title>Auggie</title>
</head>
<body class="view-${mode}">
  <div class="chrome" aria-label="Chat toolbar"></div>
  <div id="app"></div>
  <script nonce="${nonce}" src="${scriptSrc}"></script>
</body>
</html>`;
  }
}

/** Cryptographic-quality nonce for each webview HTML render. */
function getNonce(): string {
  return crypto.randomBytes(16).toString('base64url');
}

function isLikelyNativeSession(value: string | undefined): boolean {
  if (!value?.trim()) {
    return false;
  }
  const v = value.trim();
  if (v.startsWith('ui-')) {
    return false;
  }
  return /[\\/]/.test(v) || /\.jsonl?$/i.test(v) || /^[0-9a-f-]{8,}$/i.test(v);
}

function toSlashCommandView(cmd: SlashCommand): SlashCommandView {
  return {
    id: cmd.id,
    name: cmd.name,
    description: cmd.description,
    group: cmd.group,
    action: cmd.action,
    takesArgs: cmd.takesArgs,
    argumentHint: cmd.argumentHint,
    creditTag: cmd.creditTag,
  };
}
