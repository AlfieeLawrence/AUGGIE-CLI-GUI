import { marked } from 'marked';
import type {
  CatalogModelInfo,
  HostToWebviewMessage,
  PendingApproval,
  PermissionPreset,
  ReviewFile,
  SettingsView,
  StepSummary,
  SubagentRunView,
  ThinkingEffort,
  ThreadSummary,
  ToolDecision,
  WebviewToHostMessage,
} from '../src/types';
import { AUTO_EFFORT_TOOLTIP, resolveComposerEffortControl } from '../src/composerEffort';
import {
  canEnqueueWhileStreaming,
  clearQueue,
  enqueueWhileStreaming,
  pauseQueueOnStop,
  removeQueueItem,
  moveQueueItem,
  shouldShowQueueTray,
  type QueueState,
} from '../src/queueState';
import { formatModelEffortBadge } from '../src/defaults';
import { ComposerDraftStore } from '../src/composerDrafts';
import { acceptQueueUpdate, type QueueSnapshot, type TabQueueAction, type TabQueueEntry } from '../src/tabQueue';

const composerDrafts = new ComposerDraftStore();
const queuesByTabId = new Map<string, QueueSnapshot>();
const viewSourceId = `view_${Math.random().toString(36).slice(2, 10)}`;
let draftOwnerTabId: string | undefined;
import { planSummary } from '../src/planEntries';
import {
  filterRailAgents,
  filterRecentSessions,
  formatRelativeTime,
  groupRailAgents,
  moveRailFocus,
  railRowMeta,
  subagentOpenTarget,
  type RailFilter,
} from '../src/agentsRail';
import {
  CHAT_FONT_SIZE_DEFAULT,
  CHAT_FONT_SIZE_STEP,
  clampChatFontSize,
  formatChatFontSizeCss,
  nudgeChatFontSize,
} from '../src/chatFontSize';
import {
  enhanceCodeBlockHtml,
  normalizeFenceMarkdown,
  sanitizeRenderedHtml,
} from '../src/markdownRender';
import { stripDelegationDirectives } from '../src/botDelegationDirective';
import {
  filterHistoryThreads,
  formatHistoryMeta,
} from '../src/historyUi';
import { PendingApprovalsStore, shouldKeepStepsExpanded } from '../src/pendingApprovals';
import {
  aggregateReviewDiffTotals,
  nextReviewDockCollapsed,
} from '../src/reviewDock';
import {
  isLocalSlashAction,
  parseLeadingSlashCommand,
  routeLocalSlash,
} from '../src/slashLocal';
import {
  formatStepRows,
  type StepRowView,
} from '../src/stepRowFormat';
import {
  applySettingsSyncExclusions,
  catalogHasPrism,
  createModelExclusionUiState,
  exclusionVendorForModel,
  filterModelsForComposer,
  is500kVariant,
  isModelAllowed,
  isPrismModel,
  normalizeExcludedModels,
  normalizeExcludedVendors,
  normalizeExclusions,
  normalizeModelId,
  ROUTER_VENDOR_PILLS,
  toggleModelExclusion,
  toggleVendorExclusion,
  vendorExclusionProgress,
  vendorLabel,
} from '../src/routerExclusions';
import {
  cliActionButton,
  formatCliStatusLine,
  formatExcludedModelsSummary,
  nextSettingsScrollAnchors,
  PERMISSION_SEGMENTS,
} from '../src/settingsUi';
import {
  isSyntheticApprovalEcho,
  upsertStep,
} from '../src/stepSummary';
import {
  formatActivityDuration,
  formatActivitySummary,
  formatWorkingStatus,
  turnDiffTotals,
  visibleActivitySteps,
  type ActivityNoteEntry,
} from '../src/turnActivity';
import { formatTurnRunningStatusLine } from '../src/liveStatusFormat';
import { escalationButtons } from '../src/escalationUi';
import {
  reduceLiveTaskChunk,
  reduceLiveTaskState,
  type LiveTaskView as LiveTaskChipView,
} from '../src/liveTaskView';
import {
  ATTACH_MENU_ITEMS,
  plusClickOpensAttachMenu,
  shouldAcceptTabScopedAttachment,
} from '../src/attachMenu';
import { hydrateLiveTasksForTab, type LiveTaskView } from '../src/liveTasks';
import {
  CTX_POPOVER_GRACE_MS,
  onCtxDismiss,
  onCtxGraceElapsed,
  onCtxHoverLeave,
  onCtxPopoverEnter,
  onCtxReadoutClick,
  onCtxReadoutEnter,
  type CtxPopoverUiState,
} from '../src/ctxPopover';
import {
  beginProgrammaticScroll,
  createScrollPinState,
  distanceFromBottom,
  endProgrammaticScroll,
  noteUserScroll,
  pinOnSend,
  shouldAutoScroll,
  type ScrollPinState,
} from '../src/scrollPin';
import {
  clampContextPopupSize,
  positionPopover,
  type PopoverPlacement,
} from '../src/popoverPosition';
import {
  collectDropUris,
  maxDropFileBytes,
  urisToDropItems,
} from '../src/dropTransfer';
import {
  detectComposerTrigger,
  resetTriggerDismissal,
} from '../src/composerTriggers';

declare function acquireVsCodeApi(): {
  postMessage(msg: WebviewToHostMessage): void;
  getState(): unknown;
  setState(state: unknown): void;
};

type VsCodeApi = ReturnType<typeof acquireVsCodeApi>;

/** Private closure only — never attach acquireVsCodeApi() to `window`. */
const vscode: VsCodeApi = acquireVsCodeApi();

try {
  marked.setOptions({ gfm: true, breaks: true });
} catch {
  // ignore
}

interface StepState extends StepSummary {
  open?: boolean;
  toolName?: string;
  /** Live approval UI only — never persisted. */
  argsPreview?: string;
}

const SETTINGS_EFFORT_OPTIONS = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh'] as const;

const AUTO_PROFILE_OPTIONS = [
  { id: 'auto:efficient', label: 'Auto Efficient' },
  { id: 'auto:regular', label: 'Auto Regular' },
  { id: 'auto:max', label: 'Auto Max' },
] as const;

/** Persists across settings:sync re-renders so the exclusion dropdown stays open. */
const modelExclusionUi = createModelExclusionUiState();
/** Last non-empty catalog — Settings model list never goes blank while ACP loads. */
let lastKnownModels: CatalogModelInfo[] = [];
/** Session History filter query — survives panel re-renders. */
let historyFilterQuery = '';

function liveModels(): CatalogModelInfo[] {
  if (state.models.length) {
    lastKnownModels = state.models;
    return state.models;
  }
  return lastKnownModels;
}

function currentExclusions(): {
  excludedVendors: string[];
  excludedModels: string[];
} {
  return {
    excludedVendors: normalizeExcludedVendors(state.settings?.routerExcludedVendors),
    excludedModels: normalizeExcludedModels(state.settings?.routerExcludedModels),
  };
}

function isAutoProfileId(id: string | undefined): boolean {
  return Boolean(id && AUTO_PROFILE_OPTIONS.some((p) => p.id === id));
}

function autoLabel(id: string | undefined): string {
  return AUTO_PROFILE_OPTIONS.find((p) => p.id === id)?.label || 'Auto';
}

interface McpServer {
  name: string;
  status: string;
  origin?: 'User' | 'Local' | 'Project';
}

function isExecuteToolMetaName(toolName: string | undefined): boolean {
  return /^(execute-tool|execute_tool)$/i.test((toolName || '').trim());
}

const ICONS = {
  history:
    '<svg viewBox="0 0 16 16"><path d="M3.5 8a4.5 4.5 0 1 0 1.3-3.2"/><path d="M3.5 3.5v2.8H6.2"/><circle cx="8" cy="8" r="0.01"/></svg>',
  mcp: '<svg viewBox="0 0 16 16"><path d="M3 8h10M8 3v10"/><circle cx="8" cy="8" r="6"/></svg>',
  plus: '<svg viewBox="0 0 16 16"><path d="M8 3v10M3 8h10"/></svg>',
  reload: '<svg viewBox="0 0 16 16"><path d="M3 8a5 5 0 0 1 8.5-3.5M13 8a5 5 0 0 1-8.5 3.5"/><path d="M11.5 2.5V4.5H9.5M4.5 13.5V11.5H6.5"/></svg>',
  terminal:
    '<svg viewBox="0 0 16 16"><path d="M3.5 4.5 7 8l-3.5 3.5"/><path d="M8.5 11.5h4"/></svg>',
  slash: '<svg viewBox="0 0 16 16"><path d="M6.2 12.5 9.8 3.5"/></svg>',
  at: '<svg viewBox="0 0 16 16"><circle cx="8" cy="8" r="2.2"/><path d="M10.2 8v1.1a1.6 1.6 0 0 0 3.1-.6A5.3 5.3 0 1 1 8 2.7"/></svg>',
  paperclip:
    '<svg viewBox="0 0 16 16"><path d="M6.2 9.8 9.5 6.5a1.8 1.8 0 0 1 2.5 2.5l-4.2 4.2a3 3 0 0 1-4.2-4.2l5-5a2.2 2.2 0 0 1 3.1 3.1L7.2 11.6"/></svg>',
  send: '<svg viewBox="0 0 16 16"><path d="M8 12.5V3.5M4.5 7 8 3.5 11.5 7"/></svg>',
  stop: '<svg viewBox="0 0 16 16"><rect x="4.5" y="4.5" width="7" height="7"/></svg>',
  chevron: '<svg viewBox="0 0 16 16"><path d="M4.5 6.5 8 10l3.5-3.5"/></svg>',
  copy: '<svg viewBox="0 0 16 16"><rect x="5.5" y="5.5" width="7" height="7" rx="1"/><path d="M3.5 10.5V3.5h7"/></svg>',
  revert:
    '<svg viewBox="0 0 16 16"><path d="M4 8h7.5A2.5 2.5 0 0 0 14 5.5v0A2.5 2.5 0 0 0 11.5 3H9"/><path d="M4 8 6.5 5.5M4 8l2.5 2.5"/></svg>',
  rename: '<svg viewBox="0 0 16 16"><path d="M3 12.5 12.5 3l1.5 1.5L4.5 14H3z"/></svg>',
  trash: '<svg viewBox="0 0 16 16"><path d="M3.5 5h9M6 5V3.5h4V5M5 5.5l.5 7h5l.5-7"/></svg>',
  gear: '<svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M7.99997 6C6.89497 6 5.99997 6.895 5.99997 8C5.99997 9.105 6.89497 10 7.99997 10C9.10497 10 9.99997 9.105 9.99997 8C9.99997 6.895 9.10497 6 7.99997 6ZM7.99997 9C7.44797 9 6.99997 8.552 6.99997 8C6.99997 7.448 7.44797 7 7.99997 7C8.55197 7 8.99997 7.448 8.99997 8C8.99997 8.552 8.55197 9 7.99997 9ZM14.565 9.715L13.279 8.628C13.245 8.599 13.213 8.567 13.184 8.533C12.888 8.186 12.931 7.667 13.279 7.372L14.565 6.285C14.693 6.177 14.742 6.003 14.691 5.844C14.386 4.903 13.882 4.04 13.219 3.308C13.139 3.22 13.027 3.172 12.912 3.172C12.865 3.172 12.818 3.18 12.773 3.196L11.186 3.761C11.144 3.776 11.1 3.788 11.056 3.796C11.006 3.805 10.956 3.81 10.907 3.81C10.515 3.81 10.167 3.532 10.094 3.134L9.79097 1.482C9.76097 1.318 9.63397 1.188 9.46997 1.153C8.98997 1.051 8.49897 1 8.00097 1C7.50297 1 7.01097 1.052 6.53097 1.153C6.36697 1.188 6.23997 1.318 6.20997 1.482L5.90797 3.134C5.89997 3.178 5.88797 3.221 5.87297 3.263C5.75197 3.6 5.43397 3.81 5.09397 3.81C5.00197 3.81 4.90797 3.794 4.81597 3.762L3.22897 3.197C3.18397 3.181 3.13597 3.173 3.08997 3.173C2.97497 3.173 2.86297 3.221 2.78297 3.309C2.11897 4.041 1.61597 4.904 1.30997 5.845C1.25797 6.004 1.30797 6.178 1.43597 6.286L2.72197 7.373C2.75597 7.402 2.78797 7.434 2.81697 7.468C3.11297 7.815 3.06997 8.334 2.72197 8.629L1.43597 9.716C1.30797 9.824 1.25897 9.998 1.30997 10.157C1.61497 11.098 2.11897 11.961 2.78297 12.693C2.86297 12.781 2.97497 12.829 3.08997 12.829C3.13697 12.829 3.18397 12.821 3.22897 12.805L4.81597 12.24C4.85797 12.225 4.90197 12.213 4.94597 12.205C4.99597 12.196 5.04597 12.192 5.09497 12.192C5.48697 12.192 5.83497 12.47 5.90797 12.868L6.20997 14.52C6.23997 14.684 6.36697 14.814 6.53097 14.849C7.01097 14.951 7.50297 15.002 8.00097 15.002C8.49897 15.002 8.99097 14.95 9.46997 14.849C9.63397 14.814 9.76097 14.684 9.79097 14.52L10.094 12.868C10.102 12.824 10.114 12.781 10.129 12.739C10.25 12.402 10.568 12.192 10.908 12.192C11 12.192 11.094 12.208 11.186 12.24L12.772 12.805C12.818 12.821 12.865 12.829 12.911 12.829C13.026 12.829 13.138 12.781 13.218 12.693C13.882 11.961 14.385 11.098 14.69 10.157C14.742 9.998 14.692 9.824 14.564 9.716L14.565 9.715ZM12.728 11.726L11.521 11.296C11.323 11.226 11.117 11.19 10.908 11.19C10.139 11.19 9.44697 11.676 9.18797 12.399C9.15397 12.492 9.12897 12.588 9.11097 12.686L8.88097 13.937C8.59097 13.979 8.29597 14 8.00097 14C7.70597 14 7.41097 13.979 7.11997 13.936L6.89097 12.685C6.73197 11.818 5.97697 11.189 5.09497 11.189C4.98697 11.189 4.87697 11.199 4.76597 11.219C4.66897 11.237 4.57397 11.262 4.47997 11.295L3.27297 11.725C2.90497 11.264 2.61097 10.759 2.39397 10.214L3.36797 9.391C3.74097 9.076 3.96797 8.634 4.00797 8.148C4.04797 7.662 3.89497 7.19 3.57797 6.818C3.51397 6.743 3.44297 6.672 3.36797 6.608L2.39397 5.785C2.61097 5.24 2.90497 4.734 3.27297 4.274L4.47997 4.704C4.67797 4.774 4.88397 4.81 5.09397 4.81C5.86297 4.81 6.55497 4.324 6.81397 3.601C6.84797 3.507 6.87297 3.411 6.89097 3.314L7.11997 2.063C7.41097 2.021 7.70597 1.999 8.00097 1.999C8.29597 1.999 8.59097 2.02 8.88097 2.062L9.10997 3.313C9.26897 4.18 10.024 4.809 10.906 4.809C11.014 4.809 11.124 4.799 11.234 4.779C11.331 4.761 11.427 4.736 11.521 4.703L12.728 4.273C13.096 4.733 13.39 5.239 13.607 5.784L12.634 6.607C12.261 6.922 12.033 7.364 11.994 7.85C11.954 8.336 12.107 8.809 12.424 9.18C12.489 9.256 12.559 9.326 12.635 9.39L13.609 10.213C13.392 10.758 13.098 11.264 12.73 11.724L12.728 11.726Z"/></svg>',
  fork: '<svg viewBox="0 0 16 16"><path d="M5 3v6.5A2.5 2.5 0 0 0 7.5 12H11"/><circle cx="5" cy="3" r="1.4"/><circle cx="5" cy="12" r="1.4"/><circle cx="12" cy="12" r="1.4"/></svg>',
  thought:
    '<svg viewBox="0 0 16 16"><circle cx="4" cy="8" r="1"/><circle cx="8" cy="8" r="1"/><circle cx="12" cy="8" r="1"/></svg>',
  tools:
    '<svg viewBox="0 0 16 16"><path d="M10.8 3.2a2.4 2.4 0 0 1 2 2L9.5 8.5 7.5 6.5l3.3-3.3zM6.2 7.8 3.5 12.2l1.2.2.2 1.2 4.4-2.7"/><path d="M3.2 12.8l.8-.8"/></svg>',
  book:
    '<svg viewBox="0 0 16 16"><path d="M3.5 3.5h4.2c.9 0 1.8.4 2.3 1.1.5-.7 1.4-1.1 2.3-1.1h.2v9h-.2c-.9 0-1.8.2-2.3.8-.5-.6-1.4-.8-2.3-.8H3.5z"/><path d="M8 4.2v8.3"/></svg>',
  agent:
    '<svg viewBox="0 0 16 16"><rect x="2.5" y="4.5" width="8" height="8" rx="1"/><rect x="5.5" y="3.5" width="8" height="8" rx="1"/></svg>',
  close: '<svg viewBox="0 0 16 16"><path d="M4 4l8 8M12 4l-8 8"/></svg>',
  back: '<svg viewBox="0 0 16 16"><path d="M10 3.5 5.5 8 10 12.5"/></svg>',
  chevronRight: '<svg viewBox="0 0 16 16"><path d="M6.5 4.5 10 8l-3.5 3.5"/></svg>',
  check: '<svg viewBox="0 0 16 16"><path d="M3.5 8.2 6.4 11.2 12.5 4.8"/></svg>',
  file: '<svg viewBox="0 0 16 16"><path d="M4.5 2.5h5l3 3v8h-8z"/><path d="M9.5 2.5v3h3"/></svg>',
  image:
    '<svg viewBox="0 0 16 16"><rect x="2.5" y="3.5" width="11" height="9" rx="1"/><circle cx="6" cy="7" r="1"/><path d="M13.2 11.2 10.4 8.6 8.2 10.4 6 8.2 2.8 11.2"/></svg>',
  play: '<svg viewBox="0 0 16 16"><path d="M5 3.5v9l8-4.5z"/></svg>',
  pencil: '<svg viewBox="0 0 16 16"><path d="M3 12.5 12.5 3l1.5 1.5L4.5 14H3z"/></svg>',
  external: '<svg viewBox="0 0 16 16"><path d="M6 3.5h6.5V10"/><path d="M12.5 3.5 4 12"/></svg>',
  upload: '<svg viewBox="0 0 16 16"><path d="M8 12.5V3.5M4.5 7 8 3.5 11.5 7"/><path d="M3.5 13.5h9"/></svg>',
  // Proper 8-tooth cog: ring body + center hole + stubby teeth (stroke style).
  gearStroke:
    '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><circle cx="8" cy="8" r="4"/><circle cx="8" cy="8" r="1.6"/><path d="M11.5 8h1.5M10.48 10.48l1.06 1.06M8 11.5v1.5M5.52 10.48l-1.06 1.06M4.5 8H3M5.52 5.52l-1.06-1.06M8 4.5V3M10.48 5.52l1.06-1.06" stroke-width="1.9"/></svg>',
  retry:
    '<svg viewBox="0 0 16 16"><path d="M13.6 8a5.6 5.6 0 1 1-1.7-4"/><path d="M13.8 2.4v3h-3"/></svg>',
  handoff:
    '<svg viewBox="0 0 16 16"><path d="M2.5 8h9M8.5 4.5 12 8l-3.5 3.5"/><circle cx="13.2" cy="8" r="1.1"/></svg>',
};

function fileKindIcon(kind: 'image' | 'file'): string {
  return kind === 'image' ? ICONS.image : ICONS.file;
}

function chevronIcon(open: boolean): string {
  return open ? ICONS.chevron : ICONS.chevronRight;
}

const state = {
  running: false,
  activeModel: '',
  activeEffort: '' as ThinkingEffort,
  manualModel: '',
  thinkingEffort: 'medium' as ThinkingEffort,
  permissionPreset: 'assisted' as PermissionPreset,
  contextPct: undefined as number | undefined,
  contextUsed: undefined as number | undefined,
  contextSize: undefined as number | undefined,
  contextLabel: undefined as string | undefined,
  cost: undefined as string | undefined,
  contextBreakdown: undefined as
    | {
        systemPromptTokens?: number;
        toolDefinitionsTokens?: number;
        chatHistoryTokens?: number;
        toolResultTokens?: number;
        assistantResponseTokens?: number;
        currentMessageTokens?: number;
      }
    | undefined,
  sessionTotals: undefined as
    | { input: number; output: number; cacheRead: number; cacheWrite: number }
    | undefined,
  sessionTotalsLabel: undefined as string | undefined,
  cliVersion: undefined as string | undefined,
  freshContext: false,
  /** Live steps for the in-flight turn only (keyed by callId). */
  liveSteps: new Map<string, StepSummary>() as Map<string, StepState>,
  /** Narration sealed at tool-call boundaries — rendered inside the activity block. */
  liveNotes: [] as Array<{ id: string; text: string; beforeCallId?: string }>,
  liveStepsOpen: true,
  /** User manually expanded the live activity block — keep it open at collapse. */
  liveStepsUserToggled: false,
  /** Duration of the most recently finished turn (for the collapsed summary). */
  lastTurnDurationMs: 0,
  liveTurnId: '' as string,
  /** Subagent runs keyed by toolCallId (live + historical). */
  subagentRuns: new Map<string, SubagentRunView>(),
  inspectingSubagentId: undefined as string | undefined,
  transcriptScrollBeforeInspect: 0,
  /** Blocking approvals — independent of step cards / collapse. */
  pendingApprovals: new PendingApprovalsStore(),
  /** Thread ids with unanswered approvals (amber tab dots). */
  pendingApprovalThreadIds: [] as string[],
  /** Inactive-tab attention from host (streaming / approval / RO). */
  tabAttention: {} as Record<
    string,
    { streaming: boolean; approval: boolean; readOnly: boolean; backgroundAgents?: number }
  >,
  /** terminalId → stalled waiting for interactive stdin. */
  stalledTerminalIds: {} as Record<string, boolean>,
  /** terminalId → needs Open in Terminal after TTY/auth failure (persists after exit). */
  needsInteractiveTerminalIds: {} as Record<string, boolean>,
  review: [] as ReviewFile[],
  /** Copilot-style Change Review dock collapse (persists across re-renders). */
  isChangesDockCollapsed: true,
  reviewOpen: false,
  /** Per-tab permission preset (for Autopilot tab marker). */
  tabPermissionModes: {} as Record<string, PermissionPreset>,
  /** Live running task for the visible tab (host ring buffer is the source of truth). */
  liveTask: null as LiveTaskChipView | null,
  liveTaskExpandedByTab: {} as Record<string, boolean>,
  liveTaskStick: true,
  /** Tailed background-agent output keyed by agent id. */
  subagentTail: {} as Record<string, string>,
  subagentTailStick: true,
  subscribedAgent: undefined as { tabId: string; agentId: string } | undefined,
  /** Composer @ / / dismissal caret positions (cleared on tab/submit/clear). */
  slashDismissedAt: undefined as number | undefined,
  mentionDismissedAt: undefined as number | undefined,
  /** Monotonic @ file-search request id — ignore stale files:results. */
  fileSearchRequestId: 0,
  chatFontSize: CHAT_FONT_SIZE_DEFAULT,
  turnStartedAt: 0,
  turnStatusTimer: undefined as number | undefined,
  liveTasks: [] as LiveTaskView[],
  liveTaskTabId: undefined as string | undefined,
  liveTaskExpanded: false,
  liveClock: undefined as number | undefined,
  threads: [] as ThreadSummary[],
  openThreadIds: [] as string[],
  activeThreadId: undefined as string | undefined,
  runningThreadId: undefined as string | undefined,
  models: [] as CatalogModelInfo[],
  defaultModelId: undefined as string | undefined,
  mcp: [] as McpServer[],
  mcpWarning: undefined as string | undefined,
  settings: undefined as SettingsView | undefined,
  /** Latest spend:state payload (mirrors settings.spend; survives settings closes). */
  spendView: undefined as import('../src/spendLedger').SpendView | undefined,
  historyOpen: false,
  mcpOpen: false,
  settingsOpen: false,
  ctxOpen: false,
  ctxPinned: false,
  slashCommands: [] as import('../src/types').SlashCommandView[],
  slashOpen: false,
  slashQuery: '',
  slashIndex: 0,
  attachedPills: [] as string[],
  /** Rich composer attachments (paths only — never base64). */
  attachments: [] as Array<{
    id: string;
    name: string;
    filePath: string;
    kind: 'image' | 'file';
    ephemeral: boolean;
  }>,
  /** Per-tab FIFO follow-ups while a turn is streaming. */
  pendingQueue: [] as Array<{
    id: string;
    text: string;
    attachments: Array<{
      id: string;
      name: string;
      filePath: string;
      kind: 'image' | 'file';
      ephemeral: boolean;
    }>;
    manualModel?: string;
    thinkingEffort?: string;
  }>,
  queuePaused: false,
  isSubmitting: false,
  /** After Send Now + stop, send this item on next idle. */
  sendNowItem: undefined as
    | {
        id: string;
        text: string;
        attachments: Array<{
          id: string;
          name: string;
          filePath: string;
          kind: 'image' | 'file';
          ephemeral: boolean;
        }>;
      }
    | undefined,
  handedOffTabIds: [] as string[],
  streamPlain: '',
  streamTurnId: '',
  streamModel: '' as string | undefined,
  streamEffort: '' as string | undefined,
  streamRouteReason: '' as string | undefined,
  streamRouteProfile: '' as string | undefined,
};

const app = document.getElementById('app')!;
const chromeEl = document.querySelector('.chrome') as HTMLElement;

// Declared before the initial review render, which reads the rail items in the full-screen panel.
let agentsRailItems: import('../src/types').AgentRailItem[] = [];
let botsRailItems: import('../src/types').BotRailItem[] = [];

/** Stable 0–359 hue per bot id for tinted monogram avatars. */
function botHue(id: string): number {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0;
  return h % 360;
}

function botGlyphEl(bot: { id: string; name: string; avatarGlyph?: string }, cls = 'bot-glyph'): HTMLElement {
  const glyph = (bot.avatarGlyph || bot.name.slice(0, 2)).trim();
  const node = el('span', cls, glyph) as HTMLElement;
  node.style.setProperty('--bot-hue', String(botHue(bot.id)));
  return node;
}

/** The bot backing the active tab, when the active thread is a bot DM. */
function activeBotRailItem(): import('../src/types').BotRailItem | undefined {
  const id = state.activeThreadId;
  if (!id) return undefined;
  return botsRailItems.find((b) => b.tabId === id);
}

/** Identity strip above the transcript for bot threads + iMessage styling hook. */
function renderBotProfile(): void {
  const bot = activeBotRailItem();
  transcript.classList.toggle('bot-thread', Boolean(bot));
  if (!bot) {
    botProfile.classList.add('hidden');
    botProfile.innerHTML = '';
    return;
  }
  botProfile.classList.remove('hidden');
  botProfile.innerHTML = '';
  const row = el('div', 'bot-profile-row');
  row.appendChild(botGlyphEl(bot, 'bot-glyph bot-profile-avatar'));
  const text = el('div', 'bot-profile-text');
  const nameLine = el('div', 'bot-profile-name-line');
  nameLine.appendChild(el('span', 'bot-profile-name', bot.name));
  if (bot.role) nameLine.appendChild(el('span', 'bot-profile-role', bot.role));
  text.appendChild(nameLine);
  const metaParts = [bot.scopeLabel, bot.accessLabel, bot.status].filter(Boolean) as string[];
  const meta = el('div', 'bot-profile-meta');
  metaParts.forEach((part, i) => {
    if (i > 0) meta.appendChild(el('span', 'agents-rail-sep', '·'));
    meta.appendChild(el('span', i === metaParts.length - 1 ? 'agents-rail-status' : '', part));
  });
  text.appendChild(meta);
  row.appendChild(text);
  const actions = el('div', 'bot-profile-actions');
  const rulesBtn = el('button', 'act-btn', 'Edit rules') as HTMLButtonElement;
  rulesBtn.type = 'button';
  rulesBtn.title = 'Open this bot’s rules.md';
  rulesBtn.setAttribute('aria-label', `Edit rules for ${bot.name}`);
  rulesBtn.innerHTML = `${ICONS.pencil}<span class="act-label">Edit rules</span>`;
  rulesBtn.addEventListener('click', () =>
    post({ type: 'bot:action', botId: bot.id, action: 'editRules' }),
  );
  const handoffBtn = el('button', 'act-btn handoff-btn', 'Hand off…') as HTMLButtonElement;
  handoffBtn.type = 'button';
  handoffBtn.title = 'Hand this conversation off to another bot';
  handoffBtn.setAttribute('aria-label', 'Hand off to a bot');
  handoffBtn.innerHTML = `${ICONS.handoff}<span class="act-label">Hand off…</span>`;
  handoffBtn.addEventListener('click', () =>
    post({ type: 'bot:handoff', threadId: state.activeThreadId }),
  );
  actions.append(rulesBtn, handoffBtn);
  row.appendChild(actions);
  botProfile.appendChild(row);
}

/** Sticky-bottom transcript scroll pin (global transcript). */
let scrollPin: ScrollPinState = createScrollPinState(true);

type AttachmentChip = {
  id: string;
  name: string;
  filePath: string;
  kind: 'image' | 'file';
  ephemeral: boolean;
};

type OpenPopoverKind = 'ctx' | 'suggest' | 'slash' | 'attach' | null;
let openPopoverKind: OpenPopoverKind = null;

function resetComposerTriggerDismissal(): void {
  state.slashDismissedAt = undefined;
  state.mentionDismissedAt = undefined;
}

function post(msg: WebviewToHostMessage): void {
  vscode.postMessage(msg);
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

function iconBtn(title: string, svg: string, id?: string): HTMLButtonElement {
  const btn = el('button', 'icon-btn') as HTMLButtonElement;
  btn.type = 'button';
  btn.title = title;
  btn.innerHTML = svg;
  if (id) btn.id = id;
  return btn;
}

function relativeTime(iso: string): string {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return '';
  const mins = Math.round((Date.now() - t) / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.round(hours / 24);
  if (days < 14) return `${days}d ago`;
  return new Date(t).toLocaleDateString();
}

function basename(p: string): string {
  const parts = p.replace(/\\/g, '/').split('/');
  return parts[parts.length - 1] || p;
}

function totalDiff(files: ReviewFile[]): { add: number; del: number } {
  return files.reduce(
    (acc, f) => ({
      add: acc.add + (f.additions ?? 0),
      del: acc.del + (f.deletions ?? 0),
    }),
    { add: 0, del: 0 },
  );
}

// ── Chrome ───────────────────────────────────────────────────────────────────

chromeEl.innerHTML = '';
const freshPill = el('span', 'fresh-pill', 'Fresh context');
freshPill.id = 'fresh-pill';
freshPill.title = 'UI history is shown; the agent session started fresh';
const actions = el('div', 'chrome-actions');
const btnTerminal = iconBtn('Open in Terminal', ICONS.terminal, 'chrome-terminal');
const btnRestart = iconBtn('Restart Agent & MCPs', ICONS.reload, 'chrome-restart');
btnRestart.classList.add('flat-icon');
btnRestart.addEventListener('click', () => post({ type: 'agent:restart' }));
const btnHistory = iconBtn('Session History', ICONS.history, 'chrome-history');
const btnSettings = iconBtn('Settings', ICONS.gearStroke, 'chrome-settings');
const btnExpand = iconBtn(
  'Open Full-Screen Agents Panel',
  '<svg viewBox="0 0 16 16"><path d="M9.5 2.5h4v4"/><path d="M13.5 2.5 9 7"/><path d="M6.5 13.5h-4v-4"/><path d="M2.5 13.5 7 9"/></svg>',
  'chrome-expand',
);
btnExpand.addEventListener('click', () => post({ type: 'agentsPanel:open' }));
const settingsUpdateDot = el('span', 'update-dot');
settingsUpdateDot.hidden = true;
settingsUpdateDot.setAttribute('aria-hidden', 'true');
btnSettings.appendChild(settingsUpdateDot);
actions.append(btnTerminal, btnRestart, btnHistory, btnSettings, btnExpand);
chromeEl.append(freshPill, actions);

btnTerminal.title = 'Focus Auggie: Log';
btnTerminal.addEventListener('click', () => {
  post({ type: 'terminal:showLog' });
});
btnHistory.title = 'Auggie: Browse CLI Sessions';
btnHistory.addEventListener('click', () => {
  post({ type: 'history:browse' });
});
btnSettings.addEventListener('click', () => {
  state.settingsOpen = !state.settingsOpen;
  state.historyOpen = false;
  state.mcpOpen = false;
  state.ctxOpen = false;
  state.ctxPinned = false;
  state.slashOpen = false;
  renderPanels();
  renderCtxPopover();
  renderSlashMenu();
  if (state.settingsOpen) {
    post({ type: 'settings:action', op: 'get' });
    post({ type: 'mcp:action', op: 'refresh' });
  }
});
// Keep a hidden MCP toggle for Settings panel section refresh compatibility.
const btnMcp = iconBtn('MCP servers', ICONS.mcp, 'chrome-mcp');
btnMcp.hidden = true;

function updateCliBadge(): void {
  const show = Boolean(state.settings?.cliShowUpdateBadge);
  const latest = state.settings?.cliLatestVersion;
  settingsUpdateDot.hidden = !show;
  btnSettings.classList.toggle('has-update', show);
  btnSettings.title = show && latest ? `Auggie CLI v${latest} available` : 'Settings';
}

function paintCliActionButton(
  button: HTMLButtonElement,
  settings: NonNullable<typeof state.settings>,
): void {
  const action = cliActionButton({
    updateAvailable: settings.cliUpdateAvailable,
    latestVersion: settings.cliLatestVersion,
    checkFailed: settings.cliCheckFailed,
    checking: settings.cliChecking,
  });
  button.textContent = action.label;
  button.disabled = action.disabled;
  button.dataset.op = action.op;
}

function patchCliSettingsDom(settings: NonNullable<typeof state.settings>): void {
  const row = settingsPanel.querySelector('#cli-version-row');
  if (row) {
    const statusText = row.querySelector('.cli-status-text');
    if (statusText) {
      statusText.textContent = formatCliStatusLine({
        installedVersion: settings.cliInstalledVersion,
        updateAvailable: settings.cliUpdateAvailable,
        latestVersion: settings.cliLatestVersion,
        checkFailed: settings.cliCheckFailed,
      });
    }
    const dot = row.querySelector('.cli-status-dot');
    if (dot) {
      dot.classList.toggle('update', Boolean(settings.cliUpdateAvailable));
      dot.classList.toggle('warn', Boolean(settings.cliCheckFailed));
      dot.classList.toggle('ok', !settings.cliUpdateAvailable && !settings.cliCheckFailed);
    }
  }
  const actions = settingsPanel.querySelector('#cli-version-actions');
  if (!actions) return;
  const actionBtn = actions.querySelector('#cli-update-btn') as HTMLButtonElement | null;
  if (actionBtn) paintCliActionButton(actionBtn, settings);
}
// ── App body ─────────────────────────────────────────────────────────────────

const tabBar = el('div', 'tab-bar');
tabBar.id = 'tab-bar';
const historyPanel = el('div', 'panel');
historyPanel.id = 'history-panel';
const mcpPanel = el('div', 'panel');
mcpPanel.id = 'mcp-panel';
const settingsPanel = el('div', 'panel');
settingsPanel.id = 'settings-panel';
const bannerHost = el('div');
const busyBanner = el('div', 'banner soft hidden');
busyBanner.id = 'busy-elsewhere-banner';
busyBanner.appendChild(
  el(
    'span',
    '',
    'Another tab is running or awaiting approval — click the active tab to respond or stop',
  ),
);
/** Compact identity strip shown above the transcript when a bot tab is active. */
const botProfile = el('div', 'bot-profile hidden');
botProfile.id = 'bot-profile';
const composerHint = el('div', 'banner soft hidden');
composerHint.id = 'composer-hint';
composerHint.appendChild(el('span', '', ''));
const transcript = el('div', 'transcript');
const liveTaskHost = el('div', 'live-task-host');
const turnStatus = el('div', 'turn-status hidden');
turnStatus.id = 'turn-status';
const liveTaskBar = el('div', 'live-task-bar hidden') as HTMLDivElement;
liveTaskBar.id = 'live-task-bar';
const liveTaskDrawer = el('div', 'live-task-drawer hidden');
liveTaskDrawer.id = 'live-task-drawer';
liveTaskHost.append(turnStatus, liveTaskDrawer);
const reviewDock = el('div', 'review-dock hidden');
const approvalDock = el('div', 'approval-dock hidden');
approvalDock.id = 'approval-dock';
const emptyState = el('div', 'empty-state');
emptyState.innerHTML = `
  <div class="empty-emblem" aria-hidden="true">
    <svg viewBox="0 0 64 64" width="56" height="56">
      <polygon points="32,6 54,18 54,46 32,58 10,46 10,18" fill="none" stroke="currentColor" stroke-width="1.25"/>
      <polygon points="32,14 46,22 46,42 32,50 18,42 18,22" fill="none" stroke="currentColor" stroke-width="1"/>
      <line x1="32" y1="6" x2="32" y2="58" stroke="currentColor" stroke-width="0.75" opacity="0.55"/>
      <line x1="10" y1="18" x2="54" y2="46" stroke="currentColor" stroke-width="0.75" opacity="0.4"/>
      <line x1="54" y1="18" x2="10" y2="46" stroke="currentColor" stroke-width="0.75" opacity="0.4"/>
    </svg>
  </div>
  <div class="empty-heading">Start a chat about this workspace</div>
  <div class="empty-actions"></div>
`;
const emptyActions = emptyState.querySelector('.empty-actions') as HTMLElement;
for (const chip of [
  { label: 'Review git diff', text: 'Review the current git diff and suggest focused fixes.' },
  { label: 'Explain current file', text: 'Explain the currently open file and highlight the important parts.' },
  { label: 'Write unit tests', text: 'Write unit tests for the current change or focused file.' },
]) {
  const btn = el('button', 'empty-chip', chip.label) as HTMLButtonElement;
  btn.type = 'button';
  btn.addEventListener('click', () => {
    textarea.value = chip.text;
    autosize();
    onSendOrStop();
  });
  emptyActions.appendChild(btn);
}

const composerWrap = el('div', 'composer-wrap');
const terminalBanner = el('div', 'banner soft hidden');
terminalBanner.id = 'terminal-handoff-banner';
const terminalBannerText = el('span', '', '');
const terminalRefreshBtn = el('button', 'text-btn', 'Refresh session') as HTMLButtonElement;
terminalRefreshBtn.type = 'button';
terminalRefreshBtn.addEventListener('click', () => post({ type: 'terminal:refresh' }));
terminalBanner.append(terminalBannerText, terminalRefreshBtn);

const dropOverlay = el('div', 'drop-overlay') as HTMLDivElement;
dropOverlay.id = 'dropOverlay';
dropOverlay.hidden = true;
dropOverlay.innerHTML =
  `<div class="drop-overlay-box">${ICONS.upload}<span>Drop files or images to attach</span></div>`;

const queueTray = el('div', 'queue-tray') as HTMLDivElement;
queueTray.id = 'queueTray';
queueTray.hidden = true;
const queueTrayHeader = el('div', 'queue-tray-header');
const queueTrayTitle = el('span', 'queue-tray-title', 'Queued (0)');
const queueHeaderActions = el('div', 'queue-header-actions');
const clearQueueBtn = el('button', 'pill-btn-subtle', 'Clear') as HTMLButtonElement;
clearQueueBtn.type = 'button';
clearQueueBtn.id = 'clearQueueBtn';
clearQueueBtn.addEventListener('click', () => {
  for (const item of state.pendingQueue) {
    for (const att of item.attachments) {
      if (att.ephemeral) {
        post({
          type: 'attachment:remove',
          id: att.id,
          filePath: att.filePath,
          ephemeral: true,
        });
      }
    }
  }
  const cleared = clearQueue<(typeof state.pendingQueue)[number]>();
  state.pendingQueue = cleared.items;
  state.queuePaused = cleared.paused;
  sendQueueAction({ op: 'clear' });
  renderQueueTray();
});
const resumeQueueBtn = el('button', 'pill-btn-subtle', 'Resume') as HTMLButtonElement;
resumeQueueBtn.type = 'button';
resumeQueueBtn.id = 'resumeQueueBtn';
resumeQueueBtn.hidden = true;
resumeQueueBtn.addEventListener('click', () => {
  state.queuePaused = false;
  sendQueueAction({ op: 'resume' });
  renderQueueTray();
});
queueHeaderActions.append(clearQueueBtn, resumeQueueBtn);
queueTrayHeader.append(queueTrayTitle, queueHeaderActions);
const queueList = el('div', 'queue-list') as HTMLDivElement;
queueList.id = 'queueList';
queueTray.append(queueTrayHeader, queueList);

const composerCard = el('div', 'composer-card');
const attachStrip = el('div', 'attach-strip hidden');
const attachChips = el('div', 'attach-chips');
attachStrip.appendChild(attachChips);
const textarea = el('textarea') as HTMLTextAreaElement;
textarea.placeholder = 'Ask Auggie';
textarea.rows = 2;
function syncComposerTriggers(): void {
  autosize();
  const value = textarea.value;
  const caret = textarea.selectionStart ?? value.length;
  state.slashDismissedAt = resetTriggerDismissal(state.slashDismissedAt, caret, value);
  state.mentionDismissedAt = resetTriggerDismissal(state.mentionDismissedAt, caret, value);
  const trigger = detectComposerTrigger(value, caret);

  if (trigger?.kind === 'slash') {
    if (state.slashDismissedAt != null && state.slashDismissedAt === trigger.start) {
      if (state.slashOpen) {
        state.slashOpen = false;
        renderSlashMenu();
      }
      closeSuggest();
      return;
    }
    state.slashQuery = trigger.query;
    state.slashOpen = true;
    state.slashIndex = 0;
    if (!state.slashCommands.length) post({ type: 'slash:list' });
    renderSlashMenu();
    closeSuggest();
    return;
  }

  if (state.slashOpen) {
    state.slashOpen = false;
    renderSlashMenu();
  }

  if (trigger?.kind === 'mention') {
    if (state.mentionDismissedAt != null && state.mentionDismissedAt === trigger.start) {
      closeSuggest();
      return;
    }
    const requestId = ++state.fileSearchRequestId;
    // Always show local Current File / Selection while results stream.
    renderSuggest([], { keepOpen: true });
    post({
      type: 'files:search',
      query: trigger.query,
      requestId,
    } as WebviewToHostMessage);
    return;
  }

  closeSuggest();
}

textarea.addEventListener('input', () => {
  syncComposerTriggers();
  saveComposerDraft();
});
textarea.addEventListener('select', () => saveComposerDraft());
textarea.addEventListener('keyup', () => {
  syncComposerTriggers();
  saveComposerDraft();
});
textarea.addEventListener('click', () => {
  syncComposerTriggers();
  saveComposerDraft();
});
textarea.addEventListener('mouseup', () => saveComposerDraft());
textarea.addEventListener('keydown', (event) => {
  if (state.slashOpen) {
    const filtered = filteredSlashCommands();
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      state.slashIndex = Math.min(filtered.length - 1, state.slashIndex + 1);
      renderSlashMenu();
      return;
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      state.slashIndex = Math.max(0, state.slashIndex - 1);
      renderSlashMenu();
      return;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      state.slashOpen = false;
      state.slashDismissedAt = textarea.selectionStart ?? 0;
      renderSlashMenu();
      return;
    }
    if ((event.key === 'Enter' || event.key === 'Tab') && filtered.length) {
      event.preventDefault();
      selectSlashCommand(filtered[Math.max(0, Math.min(state.slashIndex, filtered.length - 1))]!);
      return;
    }
  }
  if (suggest.classList.contains('open') && event.key === 'Escape') {
    event.preventDefault();
    const trigger = detectComposerTrigger(textarea.value, textarea.selectionStart ?? 0);
    if (trigger?.kind === 'mention') state.mentionDismissedAt = trigger.start;
    closeSuggest();
    return;
  }
  if (event.key === 'Enter' && !event.shiftKey) {
    event.preventDefault();
    if (isBusyElsewhere()) return;
    onSubmitPrompt();
  }
});

textarea.addEventListener('paste', (event) => {
  const items = event.clipboardData?.items;
  if (!items?.length) return;
  const imageItems = [...items].filter((item) => item.type.startsWith('image/'));
  if (!imageItems.length) return;
  event.preventDefault();
  // APPEND every pasted image — never replace existing attachments.
  for (const item of imageItems) {
    const file = item.getAsFile();
    if (!file) continue;
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result || '');
      const base64 = result.includes(',') ? result.slice(result.indexOf(',') + 1) : result;
      if (!base64) return;
      post({
        type: 'stagePastedImage',
        mimeType: item.type || file.type || 'image/png',
        base64,
        filename: file.name || `paste-${Date.now()}-${Math.random().toString(36).slice(2, 6)}.png`,
        tabId: state.activeThreadId,
      });
    };
    reader.readAsDataURL(file);
  }
});

const footer = el('div', 'composer-footer');

const modelEffort = el('div', 'model-effort');
modelEffort.title = 'Model · effort';
const modelSelect = el('select', 'flat-select model-select') as HTMLSelectElement;
modelSelect.setAttribute('aria-label', 'Model');
modelSelect.addEventListener('change', () => {
  state.manualModel = modelSelect.value;
  renderEffortOptions();
  post({
    type: 'config:set',
    manualModel: state.manualModel,
    // While Auto, do not send effort patches — host preserves stored manual effort.
    ...(isAutoProfileId(state.manualModel)
      ? {}
      : { thinkingEffort: state.thinkingEffort }),
  });
});
const effortSelect = el('select', 'flat-select effort-select') as HTMLSelectElement;
effortSelect.setAttribute('aria-label', 'Thinking effort');
effortSelect.title = 'Thinking effort';
effortSelect.addEventListener('change', () => {
  if (effortSelect.disabled || isAutoProfileId(modelSelect.value)) {
    return;
  }
  state.thinkingEffort = effortSelect.value as ThinkingEffort;
  post({
    type: 'config:set',
    manualModel: state.manualModel || modelSelect.value,
    thinkingEffort: state.thinkingEffort,
  });
});
const attachBtn = iconBtn('Attach files', ICONS.plus, 'attach-btn');
attachBtn.classList.add('flat-icon');
attachBtn.title = 'Attach current file, selection, or browse';
const attachMenu = el('div', 'attach-menu slash-menu');
attachMenu.id = 'attach-menu';
function stopAttachPointer(e: Event): void {
  e.preventDefault();
  e.stopPropagation();
}
function closeAttachMenu(): void {
  attachMenu.classList.remove('open');
  attachMenu.innerHTML = '';
  if (openPopoverKind === 'attach') openPopoverKind = null;
}
function toggleAttachMenu(): void {
  const next = plusClickOpensAttachMenu(state.attachments);
  state.attachments = next.pendingAttachments;
  if (attachMenu.classList.contains('open')) {
    closeAttachMenu();
    return;
  }
  attachMenu.innerHTML = '';
  for (const item of ATTACH_MENU_ITEMS) {
    const row = el('button', 'slash-item') as HTMLButtonElement;
    row.type = 'button';
    row.title = item.detail;
    row.appendChild(el('span', '', item.label));
    row.addEventListener('mousedown', stopAttachPointer);
    row.addEventListener('click', (e) => {
      stopAttachPointer(e);
      closeAttachMenu();
      post({ type: 'attach:quick', op: item.id, tabId: state.activeThreadId });
    });
    attachMenu.appendChild(row);
  }
  attachMenu.classList.add('open');
  openPopoverKind = 'attach';
  requestAnimationFrame(() => repositionOpenPopover());
}
attachBtn.addEventListener('mousedown', stopAttachPointer);
attachBtn.addEventListener('click', (e) => {
  stopAttachPointer(e);
  toggleAttachMenu();
});
const toolbarDivider = el('span', 'toolbar-divider', '|');
modelEffort.append(attachBtn, modelSelect, toolbarDivider, effortSelect);

const slashBtn = iconBtn('Commands (/)', ICONS.slash, 'slash-btn');
slashBtn.classList.add('flat-icon');
slashBtn.addEventListener('click', () => {
  textarea.focus();
  const value = textarea.value;
  const caret = textarea.selectionStart ?? value.length;
  const trigger = detectComposerTrigger(value, caret);
  // Toggle off when `/` trigger is already active at start of input/line.
  if (trigger?.kind === 'slash' && (value === '/' || /^\/[^\s]*$/.test(value))) {
    textarea.value = '';
    state.slashOpen = false;
    resetComposerTriggerDismissal();
    autosize();
    renderSlashMenu();
    return;
  }
  if (trigger?.kind !== 'slash') {
    textarea.value = `${value.slice(0, caret)}/${value.slice(caret)}`;
    const next = caret + 1;
    textarea.setSelectionRange(next, next);
  }
  resetComposerTriggerDismissal();
  const after = detectComposerTrigger(
    textarea.value,
    textarea.selectionStart ?? textarea.value.length,
  );
  state.slashQuery = after?.kind === 'slash' ? after.query : '';
  state.slashOpen = true;
  state.slashIndex = 0;
  autosize();
  post({ type: 'slash:list' });
  renderSlashMenu();
});

const spacer = el('span', 'spacer');
const stopBtn = iconBtn('Stop current run (Esc)', ICONS.stop, 'stopTurnBtn');
stopBtn.classList.add('flat-icon', 'stop-btn');
stopBtn.classList.add('hidden');
stopBtn.addEventListener('click', () => {
  if (!isViewingRunningTab()) return;
  const paused = pauseQueueOnStop({
    items: state.pendingQueue,
    paused: state.queuePaused,
  });
  state.queuePaused = paused.paused;
  state.sendNowItem = undefined;
  sendQueueAction({ op: 'pause' });
  renderQueueTray();
  post({ type: 'turn:stop', tabId: state.activeThreadId });
});
const sendBtn = iconBtn('Send (Enter)', ICONS.send, 'submitPromptBtn');
sendBtn.classList.add('flat-icon', 'send-btn');
sendBtn.addEventListener('click', onSubmitPrompt);

const leftTools = el('div', 'composer-left');
leftTools.append(modelEffort);
const actionCluster = el('div', 'composer-actions');
actionCluster.append(slashBtn, stopBtn, sendBtn);
footer.append(leftTools, spacer, actionCluster);

const statusStrip = el('div', 'status-strip');
const mcpStatusLabel = el('span', 'status-mcp', 'MCP: …');
mcpStatusLabel.title = 'Configured MCP servers';
const permSelect = el('select', 'flat-select status-perm') as HTMLSelectElement;
permSelect.setAttribute('aria-label', 'Permission preset');
permSelect.title =
  'Per-tab mode (instant). Assisted: workspace file ops. Interactive+: workspace files + safe shell; asks on MCP/git/external. Strict asks on edit/write. Autopilot auto-answers ACP asks.';
permSelect.innerHTML = `<option value="assisted">Assisted</option><option value="interactive_plus">Interactive+</option><option value="strict">Strict</option><option value="autopilot">Autopilot</option>`;
permSelect.value = state.permissionPreset;
permSelect.addEventListener('change', () => {
  state.permissionPreset = permSelect.value as PermissionPreset;
  if (state.activeThreadId) {
    state.tabPermissionModes[state.activeThreadId] = state.permissionPreset;
  }
  post({ type: 'config:set', permissionPreset: state.permissionPreset });
  renderTabs();
});
const statusDivider1 = el('span', 'status-div', '|');
const costReadout = el('button', 'status-telemetry') as HTMLButtonElement;
costReadout.type = 'button';
costReadout.title = 'Context & cost';
const ctxPopover = el('div', 'ctx-popover');
ctxPopover.id = 'ctx-popover';
let ctxCloseTimer: number | undefined;
function ctxUiState(): CtxPopoverUiState {
  return { open: state.ctxOpen, pinned: state.ctxPinned };
}
function applyCtxUiState(next: CtxPopoverUiState): void {
  state.ctxOpen = next.open;
  state.ctxPinned = next.pinned;
  renderCtxPopover();
}
function cancelCtxCloseTimer(): void {
  if (ctxCloseTimer != null) {
    window.clearTimeout(ctxCloseTimer);
    ctxCloseTimer = undefined;
  }
}
function pointerInsideCtxUi(): boolean {
  return costReadout.matches(':hover') || ctxPopover.matches(':hover');
}
function scheduleCtxClose(): void {
  cancelCtxCloseTimer();
  ctxCloseTimer = window.setTimeout(() => {
    ctxCloseTimer = undefined;
    applyCtxUiState(onCtxGraceElapsed(ctxUiState(), pointerInsideCtxUi()));
  }, CTX_POPOVER_GRACE_MS);
}
costReadout.addEventListener('click', (e) => {
  e.stopPropagation();
  cancelCtxCloseTimer();
  applyCtxUiState(onCtxReadoutClick(ctxUiState()));
});
costReadout.addEventListener('mouseenter', () => {
  cancelCtxCloseTimer();
  applyCtxUiState(onCtxReadoutEnter(ctxUiState()));
});
costReadout.addEventListener('mouseleave', (e) => {
  const next = e.relatedTarget as Node | null;
  const relatedInside = Boolean(next && (ctxPopover.contains(next) || costReadout.contains(next)));
  const decision = onCtxHoverLeave(ctxUiState(), relatedInside);
  applyCtxUiState(decision.next);
  if (decision.scheduleClose) scheduleCtxClose();
});
ctxPopover.addEventListener('mouseenter', () => {
  cancelCtxCloseTimer();
  applyCtxUiState(onCtxPopoverEnter(ctxUiState()));
});
ctxPopover.addEventListener('mouseleave', (e) => {
  const next = e.relatedTarget as Node | null;
  const relatedInside = Boolean(next && (costReadout.contains(next) || ctxPopover.contains(next)));
  const decision = onCtxHoverLeave(ctxUiState(), relatedInside);
  applyCtxUiState(decision.next);
  if (decision.scheduleClose) scheduleCtxClose();
});
const ctxBtn = costReadout; // reuse ctx popover trigger
const statusDividerMcp = el('span', 'status-div', '|');
const planToggle = el('button', 'flat-select plan-toggle', 'Plan') as HTMLButtonElement;
planToggle.type = 'button';
planToggle.title = 'Plan mode: read-only until you approve the plan';
planToggle.setAttribute('aria-pressed', 'false');
let planModeEnabled = false;
planToggle.addEventListener('click', () => {
  planModeEnabled = !planModeEnabled;
  planToggle.classList.toggle('active', planModeEnabled);
  planToggle.setAttribute('aria-pressed', planModeEnabled ? 'true' : 'false');
  post({ type: 'plan:toggle', enabled: planModeEnabled, tabId: state.activeThreadId });
});
const approvePlanBtn = el('button', 'plan-approve', 'Approve & Build') as HTMLButtonElement;
approvePlanBtn.type = 'button';
approvePlanBtn.hidden = true;
approvePlanBtn.addEventListener('click', () => {
  approvePlanBtn.hidden = true;
  post({ type: 'plan:approve', tabId: state.activeThreadId });
});
statusStrip.append(permSelect, planToggle, statusDivider1, costReadout, statusDividerMcp, mcpStatusLabel);

const suggest = el('div', 'suggest');
const slashMenu = el('div', 'slash-menu');
slashMenu.id = 'slash-menu';

composerCard.append(attachStrip, textarea, footer, ctxPopover, suggest, slashMenu, attachMenu);
composerWrap.append(composerHint, terminalBanner, queueTray, composerCard, statusStrip);
app.appendChild(dropOverlay);

const subagentDrawer = el('div', 'subagent-drawer hidden') as HTMLDivElement;
subagentDrawer.id = 'subagent-drawer';
subagentDrawer.setAttribute('role', 'dialog');
subagentDrawer.setAttribute('aria-label', 'Subagent history');

const agentsRail = el('aside', 'agents-rail') as HTMLElement;
agentsRail.setAttribute('aria-label', 'Agents and sub-agents');
const planStrip = el('div', 'plan-strip hidden');
planStrip.id = 'plan-strip';
app.append(
  agentsRail,
  tabBar,
  historyPanel,
  mcpPanel,
  settingsPanel,
  bannerHost,
  busyBanner,
  botProfile,
  transcript,
  planStrip,
  liveTaskHost,
  reviewDock,
  approvalDock,
  composerWrap,
  subagentDrawer,
);
showEmptyState();
applyChatFontSize(state.chatFontSize);
renderModelOptions();
renderChrome();
renderTabs();
renderCtxRing();
renderReview();
renderApprovalDock();
renderTurnStatus();

function scrollTranscriptToBottom(): void {
  scrollPin = beginProgrammaticScroll(scrollPin);
  transcript.scrollTop = transcript.scrollHeight;
  requestAnimationFrame(() => {
    scrollPin = endProgrammaticScroll(scrollPin);
  });
}

function renderElicitationCard(
  msg: Extract<import('../src/types').HostToWebviewMessage, { type: 'elicitation:request' }>,
): void {
  if (msg.tabId && msg.tabId !== state.activeThreadId) return;
  if (document.querySelector(`[data-elicitation-id="${msg.requestId}"]`)) return;
  const card = el('form', 'elicitation-card') as HTMLFormElement;
  card.dataset.elicitationId = msg.requestId;
  card.appendChild(el('div', 'elicitation-title', msg.message));
  const inputs = new Map<string, () => unknown>();
  for (const field of msg.fields) {
    const wrap = el('label', 'elicitation-field');
    wrap.appendChild(el('span', 'elicitation-label', field.title + (field.required ? ' *' : '')));
    if (field.description) wrap.appendChild(el('span', 'elicitation-desc', field.description));
    if (field.type === 'enum') {
      const group = el('div', 'elicitation-options');
      const name = `${msg.requestId}-${field.key}`;
      for (const option of field.options || []) {
        const choice = el('label', 'elicitation-choice');
        const radio = document.createElement('input');
        radio.type = 'radio';
        radio.name = name;
        radio.value = option;
        radio.checked = field.default === option;
        choice.append(radio, document.createTextNode(option));
        group.appendChild(choice);
      }
      inputs.set(field.key, () => {
        const checked = group.querySelector('input:checked') as HTMLInputElement | null;
        return checked?.value;
      });
      wrap.appendChild(group);
    } else if (field.type === 'boolean') {
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.checked = field.default === true;
      wrap.appendChild(box);
      inputs.set(field.key, () => box.checked);
    } else {
      const input = document.createElement('input');
      input.type = field.type === 'number' ? 'number' : 'text';
      if (field.default !== undefined) input.value = String(field.default);
      wrap.appendChild(input);
      inputs.set(field.key, () => input.value);
    }
    card.appendChild(wrap);
  }
  const actions = el('div', 'elicitation-actions');
  const submit = el('button', 'elicitation-btn', 'Submit') as HTMLButtonElement;
  submit.type = 'submit';
  const decline = el('button', 'elicitation-btn', 'Decline') as HTMLButtonElement;
  decline.type = 'button';
  const cancel = el('button', 'elicitation-btn', 'Cancel') as HTMLButtonElement;
  cancel.type = 'button';
  const respond = (action: 'accept' | 'decline' | 'cancel') => {
    const content: Record<string, unknown> = {};
    for (const [key, read] of inputs) {
      const value = read();
      if (value !== undefined && value !== '') content[key] = value;
    }
    post({ type: 'elicitation:respond', requestId: msg.requestId, action, content });
  };
  card.addEventListener('submit', (event) => {
    event.preventDefault();
    respond('accept');
  });
  decline.addEventListener('click', () => respond('decline'));
  cancel.addEventListener('click', () => respond('cancel'));
  actions.append(submit, decline, cancel);
  card.appendChild(actions);
  hideEmptyState();
  transcript.appendChild(card);
  maybeAutoScrollTranscript();
}

function maybeAutoScrollTranscript(): void {
  if (!shouldAutoScroll(scrollPin)) return;
  scrollTranscriptToBottom();
}

function pinAndScrollToBottom(): void {
  scrollPin = pinOnSend(scrollPin);
  scrollTranscriptToBottom();
}

function noteTranscriptUserScroll(): void {
  const dist = distanceFromBottom(
    transcript.scrollHeight,
    transcript.scrollTop,
    transcript.clientHeight,
  );
  scrollPin = noteUserScroll(scrollPin, dist, { unpinPx: 36, pinPx: 24 });
}

function applyPopoverPlacement(
  node: HTMLElement,
  placement: PopoverPlacement,
): void {
  node.style.position = 'fixed';
  node.style.right = 'auto';
  node.style.left = `${Math.round(placement.left)}px`;
  node.style.maxHeight = `${Math.round(placement.maxHeight)}px`;
  node.style.maxWidth = `${Math.round(placement.maxWidth)}px`;
  if (placement.openUp && placement.bottom != null) {
    node.style.top = 'auto';
    node.style.bottom = `${Math.round(placement.bottom)}px`;
  } else {
    node.style.bottom = 'auto';
    node.style.top = `${Math.round(placement.top ?? 0)}px`;
  }
}

/** Viewport-clamped popover near an anchor; footer menus prefer upward. */
function placePopoverNear(
  node: HTMLElement,
  anchor: HTMLElement,
  opts: { preferUp?: boolean; width?: number; height?: number } = {},
): void {
  if (!anchor.isConnected) {
    node.classList.remove('open');
    if (openPopoverKind === 'ctx') {
      state.ctxOpen = false;
      state.ctxPinned = false;
    }
    if (openPopoverKind === 'slash') state.slashOpen = false;
    if (openPopoverKind === 'attach') closeAttachMenu();
    openPopoverKind = null;
    return;
  }
  const rect = anchor.getBoundingClientRect();
  const preferUp = opts.preferUp !== false;
  const width = opts.width ?? Math.max(node.offsetWidth || 0, 240);
  const height = opts.height ?? Math.max(node.offsetHeight || 0, 160);
  const placement = positionPopover({
    anchor: {
      top: rect.top,
      bottom: rect.bottom,
      left: rect.left,
      right: rect.right,
      width: rect.width,
      height: rect.height,
    },
    popoverWidth: width,
    popoverHeight: height,
    viewportW: window.innerWidth,
    viewportH: window.innerHeight,
    preferUp,
  });
  applyPopoverPlacement(node, placement);
}

function repositionOpenPopover(): void {
  if (openPopoverKind === 'ctx' && state.ctxOpen) {
    const sizes = clampContextPopupSize({
      viewportW: window.innerWidth,
      viewportH: window.innerHeight,
    });
    ctxPopover.style.width = sizes.width;
    ctxPopover.style.maxWidth = sizes.maxWidth;
    ctxPopover.style.maxHeight = sizes.maxHeight;
    placePopoverNear(ctxPopover, costReadout, {
      preferUp: true,
      width: parseFloat(sizes.width) || 280,
      height: 220,
    });
  } else if (openPopoverKind === 'suggest' && suggest.classList.contains('open')) {
    placePopoverNear(suggest, textarea, {
      preferUp: true,
      width: Math.max(200, composerCard.clientWidth - 16),
    });
  } else if (openPopoverKind === 'slash' && state.slashOpen) {
    placePopoverNear(slashMenu, textarea, {
      preferUp: true,
      width: Math.max(200, composerCard.clientWidth - 16),
    });
  } else if (openPopoverKind === 'attach' && attachMenu.classList.contains('open')) {
    placePopoverNear(attachMenu, attachBtn, {
      preferUp: true,
      width: 240,
      height: 140,
    });
  }
}

transcript.addEventListener('scroll', () => noteTranscriptUserScroll(), { passive: true });
transcript.addEventListener('wheel', () => noteTranscriptUserScroll(), { passive: true });
transcript.addEventListener('touchmove', () => noteTranscriptUserScroll(), { passive: true });
window.addEventListener('resize', () => repositionOpenPopover());
if (typeof ResizeObserver !== 'undefined') {
  new ResizeObserver(() => repositionOpenPopover()).observe(document.body);
}

let assistantEl: HTMLDivElement | null = null;
/** Live steps host mounted above the in-flight assistant message. */
let liveStepsHost: HTMLDivElement | null = null;
let mdTimer: number | undefined;

document.addEventListener('click', () => {
  if (state.ctxOpen || state.ctxPinned) {
    cancelCtxCloseTimer();
    applyCtxUiState(onCtxDismiss(ctxUiState()));
  }
  if (attachMenu.classList.contains('open')) {
    closeAttachMenu();
  }
});

function autosize(): void {
  textarea.style.height = 'auto';
  textarea.style.height = `${Math.min(160, Math.max(44, textarea.scrollHeight))}px`;
}

function isViewingRunningTab(): boolean {
  if (!state.running) return false;
  const busyId = state.runningThreadId || state.activeThreadId;
  return Boolean(busyId && busyId === state.activeThreadId);
}

function isBusyElsewhere(): boolean {
  if (!state.running) return false;
  const busyId = state.runningThreadId;
  return Boolean(busyId && state.activeThreadId && busyId !== state.activeThreadId);
}

function renderBusyElsewhereBanner(): void {
  busyBanner.classList.toggle('hidden', !isBusyElsewhere());
  const viewingBusy = isViewingRunningTab();
  // Composer stays unlocked on the running tab so users can queue follow-ups.
  // Never hold send disabled for the whole turn — isSubmitting is a brief double-fire guard only.
  sendBtn.disabled = isBusyElsewhere();
  stopBtn.classList.toggle('hidden', !viewingBusy);
  sendBtn.classList.toggle('stop', false);
  sendBtn.classList.toggle('queue-mode', viewingBusy);
  sendBtn.title = isBusyElsewhere()
    ? 'Another tab is busy'
    : viewingBusy
      ? 'Queue message'
      : 'Send (Enter)';
  sendBtn.innerHTML = ICONS.send;
  textarea.disabled = isBusyElsewhere();
  attachBtn.disabled = isBusyElsewhere();
  renderQueueTray();
}

function collectAttachedPaths(text: string): string[] {
  return [
    ...new Set([
      ...extractAtFiles(text),
      ...state.attachedPills,
      ...state.attachments.map((a) => a.filePath),
    ]),
  ];
}

function clearComposerAttachments(): void {
  state.attachedPills = [];
  state.attachments = [];
  resetComposerTriggerDismissal();
  renderAttachStrip();
}

/** Accidental double-fire guard — same fingerprint within a short window only. */
let lastSubmitFingerprint = '';
let lastSubmitAtMs = 0;

function submitFingerprint(text: string, attachedFiles: string[]): string {
  return `${text}\0${attachedFiles.join('\0')}`;
}

function isDuplicateSubmit(text: string, attachedFiles: string[]): boolean {
  const fp = submitFingerprint(text, attachedFiles);
  const now = Date.now();
  if (fp === lastSubmitFingerprint && now - lastSubmitAtMs < 400) {
    return true;
  }
  lastSubmitFingerprint = fp;
  lastSubmitAtMs = now;
  return false;
}

/** `/restart-mcp`, `/restart-auggie`, and `/mcp` stay in the extension — never session/prompt. */
function interceptLocalMcpSlash(text: string): boolean {
  const parsed = parseLeadingSlashCommand(text);
  if (!parsed || !isLocalSlashAction(parsed.name)) return false;
  const action = routeLocalSlash(parsed.name);
  if (action !== 'restart-mcp' && action !== 'mcp') return false;
  post({ type: 'slash:action', action });
  return true;
}

function dispatchTurnSend(
  text: string,
  attachedFiles: string[],
  attachments?: AttachmentChip[],
): void {
  if (interceptLocalMcpSlash(text)) return;
  hideEmptyState();
  pinAndScrollToBottom();
  appendUserMessage(text, attachments);
  autosize();
  closeSuggest();
  state.slashOpen = false;
  resetComposerTriggerDismissal();
  renderSlashMenu();
  state.streamPlain = '';
  state.streamTurnId = '';
  assistantEl = null;
  beginLiveTurn();
  const selectedModel = modelSelect.value || state.manualModel || state.activeModel;
  state.streamModel = isAutoProfileId(selectedModel) ? undefined : selectedModel;
  state.streamEffort = isAutoProfileId(selectedModel) ? undefined : state.thinkingEffort;
  state.streamRouteReason = undefined;
  state.streamRouteProfile = isAutoProfileId(selectedModel) ? autoLabel(selectedModel) : undefined;
  const submitId = `s_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  // Brief flag for legacy idle handlers — never held across the turn.
  state.isSubmitting = true;
  post({
    type: 'turn:send',
    tabId: state.activeThreadId,
    text,
    attachedFiles,
    submitId,
    manualModel: selectedModel || undefined,
    ...(isAutoProfileId(selectedModel) ? {} : { thinkingEffort: state.thinkingEffort }),
  });
  state.isSubmitting = false;
  renderBusyElsewhereBanner();
}

function onSubmitPrompt(): void {
  if (isBusyElsewhere()) return;
  const text = textarea.value.trim();
  if (!text && !state.attachments.length && !state.attachedPills.length) return;

  // Clear composer synchronously before any postMessage to avoid double-submit races.
  const attachedSnapshot = state.attachments.map((a) => ({ ...a }));
  const attachedFiles = collectAttachedPaths(text);
  if (isDuplicateSubmit(text, attachedFiles)) return;
  textarea.value = '';
  clearComposerAttachments();
  autosize();
  clearComposerDraft(state.activeThreadId);

  if (interceptLocalMcpSlash(text)) return;

  if (
    state.running &&
    isViewingRunningTab() &&
    canEnqueueWhileStreaming({
      isStreaming: true,
      hasComposerPayload: true,
    })
  ) {
    const item = {
      id: `q_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
      text,
      attachments: attachedSnapshot,
      manualModel: modelSelect.value || state.manualModel || state.activeModel || undefined,
      thinkingEffort: state.thinkingEffort,
    };
    const next = enqueueWhileStreaming(
      { items: state.pendingQueue, paused: state.queuePaused },
      item,
    );
    state.pendingQueue = next.items;
    state.queuePaused = next.paused;
    sendQueueAction({ op: 'enqueue', item });
    renderQueueTray();
    return;
  }

  if (state.running) return;
  dispatchTurnSend(text, attachedFiles, attachedSnapshot);
}

function queueControllerState(): QueueState<(typeof state.pendingQueue)[number]> {
  return { items: state.pendingQueue, paused: state.queuePaused };
}

function renderQueueTray(): void {
  const q = queueControllerState();
  const show = shouldShowQueueTray(q);
  queueTray.hidden = !show;
  if (!show) {
    // Invariant: empty queue never stays paused / visible.
    state.queuePaused = false;
    return;
  }
  const n = q.items.length;
  queueTrayTitle.textContent = state.queuePaused
    ? `Queued (${n}) · Paused`
    : `Queued (${n})`;
  resumeQueueBtn.hidden = !state.queuePaused;
  queueList.innerHTML = '';
  state.pendingQueue.forEach((item, index) => {
    const row = el('div', 'queue-item') as HTMLDivElement;
    row.dataset.queueId = item.id;
    row.appendChild(el('span', 'queue-index', String(index + 1)));
    row.appendChild(el('span', 'queue-preview', item.text || '(attachment only)'));
    if (item.attachments.length) {
      const badge = el('button', 'queue-attach-chip') as HTMLButtonElement;
      badge.type = 'button';
      badge.title = 'Open attachment in preview tab';
      const first = item.attachments[0]!;
      badge.dataset.filePath = first.filePath;
      badge.innerHTML = `${fileKindIcon(first.kind)}<span>${item.attachments.length}</span>`;
      badge.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        post({ type: 'openAttachment', filePath: first.filePath });
      });
      row.appendChild(badge);
    }
    const actions = el('div', 'queue-actions');
    const editBtn = el('button', 'icon-btn-muted') as HTMLButtonElement;
    editBtn.type = 'button';
    editBtn.title = 'Edit in composer';
    editBtn.innerHTML = ICONS.pencil;
    editBtn.addEventListener('click', () => {
      const next = removeQueueItem(queueControllerState(), item.id);
      state.pendingQueue = next.items;
      state.queuePaused = next.paused;
      textarea.value = item.text;
      state.attachments = item.attachments.map((a) => ({ ...a }));
      state.attachedPills = [];
      sendQueueAction({ op: 'editQueued', id: item.id });
      saveComposerDraft();
      renderAttachStrip();
      renderQueueTray();
      autosize();
      textarea.focus();
    });
    const sendNowBtn = el('button', 'icon-btn-muted') as HTMLButtonElement;
    sendNowBtn.type = 'button';
    sendNowBtn.title = 'Stop current turn and send now';
    sendNowBtn.innerHTML = ICONS.play;
    sendNowBtn.addEventListener('click', () => {
      const next = removeQueueItem(queueControllerState(), item.id);
      state.pendingQueue = next.items;
      state.queuePaused = false;
      state.sendNowItem = undefined;
      renderQueueTray();
      sendQueueAction({ op: 'sendNow', id: item.id });
    });
    const removeBtn = el('button', 'icon-btn-muted') as HTMLButtonElement;
    removeBtn.type = 'button';
    removeBtn.title = 'Remove from queue';
    removeBtn.innerHTML = ICONS.close;
    removeBtn.addEventListener('click', () => {
      const next = removeQueueItem(queueControllerState(), item.id);
      state.pendingQueue = next.items;
      state.queuePaused = next.paused;
      sendQueueAction({ op: 'removeQueued', id: item.id });
      for (const att of item.attachments) {
        if (att.ephemeral) {
          post({
            type: 'attachment:remove',
            id: att.id,
            filePath: att.filePath,
            ephemeral: true,
          });
        }
      }
      renderQueueTray();
    });
    const upBtn = el('button', 'icon-btn-muted', '↑') as HTMLButtonElement;
    upBtn.type = 'button';
    upBtn.title = 'Move up';
    upBtn.disabled = index === 0;
    upBtn.addEventListener('click', () => {
      state.pendingQueue = moveQueueItem(queueControllerState(), item.id, 'up').items;
      sendQueueAction({ op: 'moveQueued', id: item.id, direction: 'up' });
      renderQueueTray();
    });
    const downBtn = el('button', 'icon-btn-muted', '↓') as HTMLButtonElement;
    downBtn.type = 'button';
    downBtn.title = 'Move down';
    downBtn.disabled = index === state.pendingQueue.length - 1;
    downBtn.addEventListener('click', () => {
      state.pendingQueue = moveQueueItem(queueControllerState(), item.id, 'down').items;
      sendQueueAction({ op: 'moveQueued', id: item.id, direction: 'down' });
      renderQueueTray();
    });
    actions.append(editBtn, upBtn, downBtn, sendNowBtn, removeBtn);
    row.appendChild(actions);
    queueList.appendChild(row);
  });
}

type QueueActionMessage =
  | TabQueueAction
  | { op: 'sendNow'; id: string };

function sendQueueAction(action: QueueActionMessage, tabId = state.activeThreadId): void {
  if (!tabId) return;
  queuesByTabId.set(tabId, {
    tabId,
    items: state.pendingQueue.map((item) => ({ ...item, attachments: item.attachments.map((a) => ({ ...a })) })),
    paused: state.queuePaused,
  });
  post({ type: 'queue:action', tabId, action: action as Extract<WebviewToHostMessage, { type: 'queue:action' }>['action'] });
}

function queueItemsForView(items: TabQueueEntry[]): typeof state.pendingQueue {
  return items.map((item) => ({
    id: item.id,
    text: item.text,
    manualModel: item.manualModel,
    thinkingEffort: item.thinkingEffort,
    attachments: (item.attachments || []).map((a) => ({
      id: a.id,
      name: a.name || a.label || a.filePath,
      filePath: a.filePath,
      kind: a.kind || (/\.(png|jpe?g|gif|webp|bmp|svg)$/i.test(a.filePath) ? 'image' : 'file'),
      ephemeral: Boolean(a.ephemeral),
    })),
  }));
}

/** Replace the queue strip with the queue belonging to this tab. */
function showQueueForTab(tabId: string | undefined): void {
  const snapshot = tabId ? queuesByTabId.get(tabId) : undefined;
  state.pendingQueue = snapshot ? queueItemsForView(snapshot.items) : [];
  state.queuePaused = snapshot ? snapshot.paused : false;
  renderQueueTray();
}

/** The host dispatches each tab's queue. The webview only displays it. */
function drainQueueIfIdle(): void {
  renderQueueTray();
}

function saveComposerDraft(): void {
  const tabId = draftOwnerTabId || state.activeThreadId;
  if (!tabId) return;
  composerDrafts.save(tabId, {
    text: textarea.value,
    selectionStart: textarea.selectionStart ?? undefined,
    selectionEnd: textarea.selectionEnd ?? undefined,
  });
  post({
    type: 'draft:update',
    tabId,
    text: textarea.value,
    selectionStart: textarea.selectionStart ?? undefined,
    selectionEnd: textarea.selectionEnd ?? undefined,
    source: viewSourceId,
  });
}

function clearComposerDraft(tabId: string | undefined): void {
  if (!tabId) return;
  composerDrafts.clear(tabId);
  post({ type: 'draft:update', tabId, text: '', source: viewSourceId });
}

function restoreComposerDraft(tabId: string | undefined): void {
  const draft = composerDrafts.get(tabId);
  textarea.value = draft.text;
  draftOwnerTabId = tabId;
  autosize();
  if (draft.selectionStart != null) {
    const end = draft.selectionEnd ?? draft.selectionStart;
    try {
      textarea.setSelectionRange(draft.selectionStart, end);
    } catch {
      // Selection is unavailable while the textarea is detached.
    }
  }
  closeSuggest();
  state.slashOpen = false;
  renderSlashMenu();
  resetComposerTriggerDismissal();
}

function switchComposerTab(nextTabId: string | undefined): void {
  const previous = draftOwnerTabId;
  if (previous && previous !== nextTabId) {
    saveComposerDraft();
  }
  if (!previous || previous !== nextTabId) restoreComposerDraft(nextTabId);
  else draftOwnerTabId = nextTabId;
  showQueueForTab(nextTabId);
}

/** @deprecated dual-purpose handler — prefer onSubmitPrompt / stopBtn */
function onSendOrStop(): void {
  if (state.running && isViewingRunningTab()) {
    stopBtn.click();
    return;
  }
  onSubmitPrompt();
}

function extractAtFiles(text: string): string[] {
  const files: string[] = [];
  const re = /@([^\s]+)/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(text))) files.push(match[1]);
  return files;
}

function showEmptyState(): void {
  if (!transcript.contains(emptyState) && transcript.childElementCount === 0) {
    transcript.appendChild(emptyState);
  }
}

function hideEmptyState(): void {
  emptyState.remove();
}

function clearTranscript(): void {
  transcript.innerHTML = '';
  assistantEl = null;
  state.streamPlain = '';
  state.streamTurnId = '';
}

function paintThread(thread: ThreadSummary, freshContext?: boolean): void {
  const switchingTab = Boolean(state.activeThreadId && state.activeThreadId !== thread.id);
  switchComposerTab(thread.id);
  if (switchingTab || (state.liveTaskTabId && state.liveTaskTabId !== thread.id)) {
    clearLiveTaskBar();
  }
  const switchingUsageTab = state.activeThreadId !== thread.id;
  state.activeThreadId = thread.id;
  if (freshContext != null) state.freshContext = freshContext;
  clearTranscript();
  clearLiveTurn();
  if (switchingUsageTab) {
    state.liveTask = null;
    clearLiveTaskBar();
    state.contextPct = undefined;
    state.contextUsed = undefined;
    state.contextSize = undefined;
    state.contextLabel = undefined;
    state.cost = undefined;
    state.contextBreakdown = undefined;
    state.sessionTotals = undefined;
    state.sessionTotalsLabel = undefined;
    renderCtxRing();
  }
  post({ type: 'tab:focus', threadId: thread.id });
  resetComposerTriggerDismissal();
  renderBotProfile();
  pinAndScrollToBottom();
  if (!thread.messages.length) {
    showEmptyState();
  } else {
    hideEmptyState();
    let lastUserAt = 0;
    for (const message of thread.messages) {
      if (message.role === 'user') {
        lastUserAt = Date.parse(message.at) || lastUserAt;
        const attachments = (message as { attachments?: AttachmentChip[] }).attachments;
        appendUserMessage(message.text, attachments, { turnId: message.turnId });
      } else {
        const msgAt = Date.parse(message.at) || 0;
        const durationMs =
          msgAt && lastUserAt && msgAt > lastUserAt ? msgAt - lastUserAt : undefined;
        appendAssistantMessage(message.text, {
          model: message.model,
          effort: message.effort,
          routeReason: message.routeReason,
          routeProfile: message.routeProfile,
          steps: message.steps,
          activityNotes: message.activityNotes,
          at: message.at,
          durationMs,
          costLabel: message.costLabel,
        });
      }
    }
  }
  renderChrome();
  renderTabs();
  planModeEnabled = Boolean(thread.planMode);
  planToggle.classList.toggle('active', planModeEnabled);
  planToggle.setAttribute('aria-pressed', planModeEnabled ? 'true' : 'false');
  if (!planModeEnabled) approvePlanBtn.remove();
  renderPanels();
  renderTerminalBanner();
  pinAndScrollToBottom();
}

function appendUserMessage(
  text: string,
  attachments?: Array<{
    id?: string;
    name?: string;
    filePath?: string;
    path?: string;
    kind?: 'image' | 'file';
    ephemeral?: boolean;
  }>,
  opts?: { turnId?: string },
): HTMLDivElement {
  hideEmptyState();
  const node = el('div', 'msg user') as HTMLDivElement;
  if (opts?.turnId) node.dataset.turnId = opts.turnId;
  const body = el('div', 'user-body', text);
  const actionsRow = el('div', 'msg-actions');
  const copy = iconBtn('Copy message', ICONS.copy);
  copy.classList.add('msg-act');
  copy.setAttribute('aria-label', 'Copy message');
  copy.innerHTML = ICONS.copy;
  copy.addEventListener('click', async (e) => {
    e.stopPropagation();
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      // ignore
    }
    copy.innerHTML = ICONS.check;
    copy.title = 'Copied';
    window.setTimeout(() => {
      copy.innerHTML = ICONS.copy;
      copy.title = 'Copy message';
    }, 1500);
  });
  const rewindBtn = iconBtn('Edit & Rewind', ICONS.pencil);
  rewindBtn.classList.add('msg-act', 'msg-rewind');
  rewindBtn.setAttribute('aria-label', 'Edit & Rewind this message');
  rewindBtn.innerHTML = ICONS.pencil;
  rewindBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    requestRewindForBubble(node, text, attachments);
  });
  const forkBtn = iconBtn('Fork to new tab', ICONS.fork);
  forkBtn.classList.add('msg-act', 'msg-edit-fork');
  forkBtn.setAttribute('aria-label', 'Fork to a new tab');
  forkBtn.innerHTML = ICONS.fork;
  forkBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    const userBubbles = [...transcript.querySelectorAll('.msg.user')];
    const userIndex = userBubbles.indexOf(node);
    post({
      type: 'bubble:editFork',
      text,
      threadId: state.activeThreadId,
      userIndex: userIndex >= 0 ? userIndex : undefined,
    });
  });
  actionsRow.append(copy, rewindBtn, forkBtn);
  node.append(body, actionsRow);
  if (attachments?.length) {
    const chips = el('div', 'msg-attach-chips');
    for (const raw of attachments) {
      const filePath = raw.filePath || raw.path || '';
      if (!filePath) continue;
      const name = raw.name || basename(filePath);
      const kind =
        raw.kind ||
        (/\.(png|jpe?g|gif|webp|bmp|svg)$/i.test(name) ? 'image' : 'file');
      const chip = el('button', 'msg-attach-chip') as HTMLButtonElement;
      chip.type = 'button';
      chip.title = filePath;
      const attachIcon = el('span', 'msg-attach-icon');
      attachIcon.innerHTML = fileKindIcon(kind === 'image' ? 'image' : 'file');
      chip.appendChild(attachIcon);
      chip.appendChild(el('span', 'msg-attach-name', name));
      chip.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        post({ type: 'openAttachment', filePath });
      });
      chips.appendChild(chip);
    }
    if (chips.childElementCount) node.appendChild(chips);
  }
  transcript.appendChild(node);
  maybeAutoScrollTranscript();
  return node;
}

// ── Edit & Rewind ──────────────────────────────────────────────────────────

type RewindCardContext = {
  threadId: string;
  turnId: string;
  userIndex: number;
  text: string;
  attachedFiles: string[];
};

/** Context captured at rewind:request time — used when rewind:state arrives. */
let pendingRewindCtx: RewindCardContext | undefined;

function requestRewindForBubble(
  node: HTMLElement,
  text: string,
  attachments?: Array<{ filePath?: string; path?: string }>,
): void {
  const userBubbles = [...transcript.querySelectorAll<HTMLElement>('.msg.user')];
  const userIndex = userBubbles.indexOf(node);
  const ctx: RewindCardContext = {
    threadId: state.activeThreadId || '',
    turnId: node.dataset.turnId || '',
    userIndex: userIndex >= 0 ? userIndex : 0,
    text,
    attachedFiles: (attachments || [])
      .map((a) => a.filePath || a.path || '')
      .filter(Boolean),
  };
  pendingRewindCtx = ctx;
  post({
    type: 'rewind:request',
    threadId: ctx.threadId || undefined,
    turnId: ctx.turnId,
    userIndex: ctx.userIndex,
    text: ctx.text,
  });
}

function closeRewindCard(): void {
  const card = transcript.querySelector('.rewind-card');
  card?.closest('.msg.user')?.classList.remove('rewind-open');
  card?.remove();
  pendingRewindCtx = undefined;
}

function openRewindCard(
  msg: Extract<HostToWebviewMessage, { type: 'rewind:state' }>,
): void {
  if (!msg.threadId || msg.threadId !== state.activeThreadId) return;
  closeRewindCard();
  const bubbles = [...transcript.querySelectorAll<HTMLElement>('.msg.user')];
  let node: HTMLElement | undefined;
  if (msg.turnId) {
    node = bubbles.find((b) => b.dataset.turnId === msg.turnId);
  }
  if (!node && msg.userIndex != null) node = bubbles[msg.userIndex];
  if (!node) return;

  const ctx = pendingRewindCtx;
  const card = el('div', 'rewind-card');
  card.appendChild(el('div', 'rewind-card-title', 'Edit & Rewind'));

  const input = el('textarea', 'rewind-input') as HTMLTextAreaElement;
  input.value = ctx?.text ?? '';
  input.rows = 3;
  input.setAttribute('aria-label', 'Edit message');
  card.appendChild(input);

  if (ctx?.attachedFiles.length) {
    card.appendChild(
      el('div', 'rewind-note', `${ctx.attachedFiles.length} attachment(s) will be re-sent.`),
    );
  }

  let restore: HTMLInputElement | undefined;
  if (msg.files.length) {
    const row = el('label', 'rewind-restore');
    restore = el('input') as HTMLInputElement;
    restore.type = 'checkbox';
    restore.checked = true;
    row.appendChild(restore);
    row.appendChild(
      el(
        'span',
        '',
        `Restore ${msg.files.length} file${msg.files.length === 1 ? '' : 's'} modified from this turn onward`,
      ),
    );
    card.appendChild(row);
    const names = msg.files.slice(0, 5).map((f) => f.path).join(', ');
    card.appendChild(
      el(
        'div',
        'rewind-files',
        names + (msg.files.length > 5 ? ` +${msg.files.length - 5} more` : ''),
      ),
    );
  }

  if (msg.overlappingTabs.length) {
    const titles = msg.overlappingTabs.map((t) => t.title).join(', ');
    card.appendChild(
      el('div', 'rewind-warn', `Also modified by: ${titles}`),
    );
  }

  const note = msg.isFirstTurn
    ? 'Rewind to the first message — starts a fresh session.'
    : msg.canForkSession
      ? 'Keeps earlier turns in Auggie context.'
      : 'Starts a fresh Auggie context from here.';
  card.appendChild(el('div', 'rewind-note', note));

  const actions = el('div', 'rewind-actions');
  const save = el('button', 'rewind-save', 'Save & Rewind') as HTMLButtonElement;
  save.type = 'button';
  const cancel = el('button', 'rewind-cancel', 'Cancel') as HTMLButtonElement;
  cancel.type = 'button';
  cancel.addEventListener('click', () => {
    post({ type: 'rewind:cancel', threadId: msg.threadId });
    closeRewindCard();
  });
  save.addEventListener('click', () => {
    post({
      type: 'rewind:confirm',
      threadId: msg.threadId,
      turnId: msg.turnId,
      userIndex: msg.userIndex,
      text: input.value,
      restoreFiles: Boolean(restore?.checked),
      attachedFiles: ctx?.attachedFiles,
    });
    closeRewindCard();
  });
  actions.append(save, cancel);
  card.appendChild(actions);

  node.classList.add('rewind-open');
  node.appendChild(card);
  input.focus();
  input.setSelectionRange(input.value.length, input.value.length);
  card.scrollIntoView({ block: 'nearest' });
}

function modelLabelFor(id: string | undefined): string {
  if (!id) return '';
  return (state.models.find((m) => m.id === id)?.label || id).replace(/^augment\//i, '');
}

function assistantFooter(node: HTMLElement): HTMLDivElement {
  let footer = node.querySelector(':scope > .assistant-footer') as HTMLDivElement | null;
  if (!footer) {
    footer = el('div', 'assistant-footer') as HTMLDivElement;
    const actions = el('div', 'assistant-footer-actions');
    const meta = el('div', 'assistant-footer-meta');
    footer.append(actions, meta);
    node.appendChild(footer);
  }
  return footer;
}

function assistantMetaEl(node: HTMLElement): HTMLDivElement {
  const footer = assistantFooter(node);
  let meta = footer.querySelector(':scope > .assistant-footer-meta') as HTMLDivElement | null;
  if (!meta) {
    meta = el('div', 'assistant-footer-meta') as HTMLDivElement;
    footer.appendChild(meta);
  }
  return meta;
}

function formatClockTime(iso: string | undefined): string {
  const ms = iso ? Date.parse(iso) : NaN;
  if (!Number.isFinite(ms)) return '';
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function addResponseCopyButton(node: HTMLElement): void {
  const actions = assistantFooter(node).querySelector('.assistant-footer-actions') as HTMLElement;
  if (actions.querySelector('.response-copy')) return;
  const copy = el('button', 'response-copy act-btn') as HTMLButtonElement;
  copy.type = 'button';
  copy.title = 'Copy the full response as Markdown';
  copy.setAttribute('aria-label', 'Copy the full response');
  copy.innerHTML = `${ICONS.copy}<span class="act-label">Copy</span>`;
  copy.addEventListener('click', async (event) => {
    event.preventDefault();
    event.stopPropagation();
    const text = node.dataset.rawMarkdown || node.querySelector('.md')?.textContent || '';
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      post({ type: 'clipboard:write', text });
    }
    copy.innerHTML = `${ICONS.check}<span class="act-label">Copied</span>`;
    copy.title = 'Copied';
    window.setTimeout(() => {
      copy.innerHTML = `${ICONS.copy}<span class="act-label">Copy</span>`;
      copy.title = 'Copy the full response as Markdown';
    }, 1500);
  });
  actions.prepend(copy);
}

function ensureRetryStronger(node: HTMLElement): void {
  const actions = assistantFooter(node).querySelector('.assistant-footer-actions') as HTMLElement;
  if (actions.querySelector('.retry-stronger')) return;
  const retry = el('button', 'retry-stronger act-btn') as HTMLButtonElement;
  retry.type = 'button';
  retry.title = 'Retry with a stronger model';
  retry.setAttribute('aria-label', 'Retry stronger');
  retry.innerHTML = `${ICONS.retry}<span class="act-label">Retry stronger</span>`;
  retry.addEventListener('click', () => {
    post({ type: 'turn:retryStronger', tabId: state.activeThreadId });
  });
  actions.appendChild(retry);
}

function ensureHandoffButton(node: HTMLElement): void {
  const actions = assistantFooter(node).querySelector('.assistant-footer-actions') as HTMLElement;
  if (actions.querySelector('.handoff-btn')) return;
  const btn = el('button', 'handoff-btn act-btn') as HTMLButtonElement;
  btn.type = 'button';
  btn.title = 'Hand off this work to a bot';
  btn.setAttribute('aria-label', 'Hand off to a bot');
  btn.innerHTML = `${ICONS.handoff}<span class="act-label">Hand off…</span>`;
  btn.addEventListener('click', (event) => {
    event.preventDefault();
    event.stopPropagation();
    post({ type: 'bot:handoff', threadId: state.activeThreadId });
  });
  actions.appendChild(btn);
}

function setAssistantBadge(
  node: HTMLElement,
  meta?: {
    model?: string;
    effort?: string;
    routeReason?: string;
    routeProfile?: string;
    at?: string;
    durationMs?: number;
    costLabel?: string;
  },
): void {
  addResponseCopyButton(node);
  ensureRetryStronger(node);
  ensureHandoffButton(node);
  const metaEl = assistantMetaEl(node);
  const modelBit = modelLabelFor(meta?.model);
  const profile = (meta?.routeProfile || '').trim();
  const modelText = profile
    ? `${profile} · ${modelBit}`
    : formatModelEffortBadge(modelBit, meta?.effort);
  const parts: string[] = [];
  const time = formatClockTime(meta?.at);
  if (time) parts.push(time);
  const cleanModel = modelText.replace(/\baugment\//gi, '').trim();
  if (cleanModel && cleanModel !== 'Model') parts.push(cleanModel);
  const cost = (meta?.costLabel || '').trim();
  if (cost) parts.push(cost);
  if (meta?.durationMs != null && meta.durationMs > 0) {
    parts.push(formatActivityDuration(meta.durationMs));
  }
  if (!parts.length) {
    metaEl.textContent = '';
    metaEl.removeAttribute('title');
    return;
  }
  metaEl.textContent = parts.join(' · ');
  metaEl.title = meta?.routeReason ? `${parts.join(' · ')} — ${meta.routeReason}` : parts.join(' · ');
}

/** Compact "N files changed +X -Y" link above the footer → opens Change Review. */
function appendFilesChangedLink(node: HTMLElement, steps: StepSummary[] | undefined): void {
  if (!steps?.length) return;
  const diff = turnDiffTotals(steps);
  if (!diff.hasDiff || !diff.fileCount) return;
  const link = el(
    'button',
    'files-changed-link',
    `${diff.fileCount} file${diff.fileCount === 1 ? '' : 's'} changed +${diff.additions} -${diff.deletions}`,
  ) as HTMLButtonElement;
  link.type = 'button';
  link.title = 'Open Change Review';
  link.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    state.isChangesDockCollapsed = false;
    reviewSideCollapsed = false;
    post({ type: 'review:expanded', expanded: true });
    renderReview();
  });
  node.appendChild(link);
}

function renderMarkdownHtml(text: string): string {
  try {
    const normalized = normalizeFenceMarkdown(stripDelegationDirectives(text));
    const html = marked.parse(normalized, { async: false }) as string;
    return sanitizeRenderedHtml(enhanceCodeBlockHtml(html));
  } catch {
    return '';
  }
}

/** Apply chat font size as a CSS variable without resetting scroll. */
function applyChatFontSize(raw: unknown): number {
  const px = clampChatFontSize(raw);
  state.chatFontSize = px;
  const scroll = transcript.scrollTop;
  document.documentElement.style.setProperty('--auggie-chat-font-size', formatChatFontSizeCss(px));
  scrollPin = beginProgrammaticScroll(scrollPin);
  requestAnimationFrame(() => {
    transcript.scrollTop = scroll;
    scrollPin = endProgrammaticScroll(scrollPin);
  });
  return px;
}

function clearLiveTaskBar(): void {
  state.liveTasks = [];
  state.liveTaskTabId = state.activeThreadId;
  state.liveTaskExpanded = false;
  liveTaskBar.classList.add('hidden');
  liveTaskBar.innerHTML = '';
}

function applyLiveTaskState(msg: {
  tabId: string;
  tasks: LiveTaskView[];
  visible: boolean;
  keepExpanded: boolean;
}): void {
  const hydrated = hydrateLiveTasksForTab(state.activeThreadId, {
    tabId: msg.tabId,
    tasks: msg.tasks,
    backgroundAgents: [],
    visible: msg.visible,
    keepExpanded: msg.keepExpanded,
  });
  state.liveTaskTabId = hydrated.tabId;
  state.liveTasks = hydrated.tasks;
  if (!hydrated.visible || !hydrated.keepExpanded) {
    if (!hydrated.keepExpanded) state.liveTaskExpanded = false;
  }
  if (!hydrated.visible) state.liveTaskExpanded = false;
  renderLiveTaskBar();
}

function renderLiveTaskBar(): void {
  if (state.liveTaskTabId && state.activeThreadId && state.liveTaskTabId !== state.activeThreadId) {
    clearLiveTaskBar();
    return;
  }
  const tasks = state.liveTasks;
  if (!tasks.length) {
    liveTaskBar.classList.add('hidden');
    liveTaskBar.classList.remove('expanded');
    liveTaskBar.innerHTML = '';
    return;
  }
  const task = tasks[0];
  const prevPre = liveTaskBar.querySelector('.live-task-output') as HTMLPreElement | null;
  const stick = prevPre
    ? prevPre.scrollHeight - prevPre.scrollTop - prevPre.clientHeight < 24
    : true;
  liveTaskBar.classList.remove('hidden');
  liveTaskBar.classList.toggle('expanded', state.liveTaskExpanded);
  liveTaskBar.innerHTML = '';

  const header = el('button', 'live-task-header') as HTMLButtonElement;
  header.type = 'button';
  header.setAttribute('aria-expanded', state.liveTaskExpanded ? 'true' : 'false');
  if (task.status === 'running') header.appendChild(el('span', 'spin'));
  const summary = el(
    'span',
    'live-task-summary',
    tasks.length > 1 ? `${task.command || 'Running'} · ${tasks.length} tasks` : task.command || 'Running',
  );
  header.appendChild(summary);
  header.appendChild(el('span', 'live-task-chevron', state.liveTaskExpanded ? 'Hide' : 'Show'));
  header.addEventListener('click', () => {
    state.liveTaskExpanded = !state.liveTaskExpanded;
    renderLiveTaskBar();
  });
  liveTaskBar.appendChild(header);

  if (!state.liveTaskExpanded) return;

  const drawer = el('div', 'live-task-drawer');
  for (const item of tasks) {
    const row = el('div', 'live-task-row');
    const command = el('div', 'live-task-command', item.command || 'command');
    const openLog = el('button', 'live-task-open-log', 'Open in Log') as HTMLButtonElement;
    openLog.type = 'button';
    openLog.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      post({ type: 'terminal:showLog' });
    });
    row.append(command, openLog);
    drawer.appendChild(row);
  }
  const output = el('pre', 'live-task-output') as HTMLPreElement;
  output.textContent = tasks.map((t) => t.output).filter(Boolean).join('\n');
  drawer.appendChild(output);
  liveTaskBar.appendChild(drawer);
  if (stick) output.scrollTop = output.scrollHeight;
}

function renderTurnStatus(): void {
  const task = state.liveTask;
  const tabId = state.activeThreadId;
  const expanded = Boolean(tabId && state.liveTaskExpandedByTab[tabId]);
  if (task && task.tabId === tabId) {
    const sec = task.sticky
      ? 0
      : Math.max(0, Math.round((Date.now() - (task.startedAt || Date.now())) / 1000));
    const full = task.sticky
      ? task.displayLabel
      : `${task.displayLabel || 'Running'} · ${sec}s`;
    turnStatus.classList.remove('hidden');
    turnStatus.title = task.fullCommand || full;
    turnStatus.innerHTML = '';
    const toggle = el('button', 'turn-status-toggle') as HTMLButtonElement;
    toggle.type = 'button';
    if (!task.sticky) {
      toggle.appendChild(el('span', 'chevron', expanded ? '▾' : '▸'));
      toggle.appendChild(el('span', 'spin'));
    }
    const labelSpan = el('span', 'turn-status-text', full);
    labelSpan.title = task.fullCommand || full;
    if (!task.sticky && task.startedAt) {
      labelSpan.dataset.startedAt = String(task.startedAt);
      labelSpan.dataset.elapsedMode = 'running';
      labelSpan.dataset.elapsedPrefix = task.displayLabel || 'Running';
    }
    toggle.appendChild(labelSpan);
    if (task.extraCount > 0) {
      const badge = el('span', 'plus-badge', `+${task.extraCount}`);
      badge.title = `${task.extraCount} more running`;
      toggle.appendChild(badge);
    }
    toggle.addEventListener('click', () => {
      if (task.sticky || !tabId) return;
      const next = !state.liveTaskExpandedByTab[tabId];
      state.liveTaskExpandedByTab[tabId] = next;
      state.liveTaskStick = true;
      post({ type: 'liveTask:expanded', tabId, expanded: next });
      renderTurnStatus();
    });
    turnStatus.appendChild(toggle);
    if (task.needsInteractiveTerminal) {
      const openBtn = el('button', 'stall-open-link', 'Open in Terminal') as HTMLButtonElement;
      openBtn.type = 'button';
      openBtn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        post({ type: 'openStallTerminal', terminalId: task.id });
      });
      turnStatus.appendChild(openBtn);
    }
    const showDrawer = expanded && !task.sticky;
    liveTaskDrawer.classList.toggle('hidden', !showDrawer);
    liveTaskDrawer.innerHTML = '';
    if (showDrawer) {
      const head = el('div', 'live-task-head');
      head.appendChild(el('span', 'live-task-cmd', task.fullCommand || task.displayLabel));
      const logBtn = el('button', 'text-btn muted', 'Open in Log') as HTMLButtonElement;
      logBtn.type = 'button';
      logBtn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        post({ type: 'terminal:showLog' });
      });
      head.appendChild(logBtn);
      const pre = el('pre', 'live-task-output', task.output || '') as HTMLPreElement;
      pre.id = 'live-task-output';
      pre.addEventListener('scroll', () => {
        const dist = pre.scrollHeight - pre.scrollTop - pre.clientHeight;
        state.liveTaskStick = dist < 12;
      });
      liveTaskDrawer.append(head, pre);
      if (state.liveTaskStick) {
        requestAnimationFrame(() => {
          pre.scrollTop = pre.scrollHeight;
        });
      }
    }
    syncLiveClock();
    return;
  }

  liveTaskDrawer.classList.add('hidden');
  liveTaskDrawer.innerHTML = '';
  if (!state.running) {
    turnStatus.classList.add('hidden');
    turnStatus.innerHTML = '';
    turnStatus.removeAttribute('title');
    if (state.turnStatusTimer != null) {
      window.clearInterval(state.turnStatusTimer);
      state.turnStatusTimer = undefined;
    }
    syncLiveClock();
    return;
  }
  const text = formatTurnRunningStatusLine({
    running: true,
    elapsedMs: Date.now() - (state.turnStartedAt || Date.now()),
  });
  const full = text || 'Running';
  turnStatus.classList.remove('hidden');
  turnStatus.title = full;
  turnStatus.innerHTML = '';
  turnStatus.appendChild(el('span', 'spin'));
  const labelSpan = el('span', 'turn-status-text', full);
  labelSpan.title = full;
  turnStatus.appendChild(labelSpan);
  if (state.turnStatusTimer == null) {
    state.turnStatusTimer = window.setInterval(() => renderTurnStatus(), 1000);
  }
  syncLiveClock();
}

function syncLiveClock(): void {
  const need = document.querySelector('[data-started-at][data-elapsed-mode="running"]');
  if (!need) {
    if (state.liveClock != null) {
      window.clearInterval(state.liveClock);
      state.liveClock = undefined;
    }
    return;
  }
  if (state.liveClock != null) return;
  state.liveClock = window.setInterval(tickLiveClocks, 1000);
}

function tickLiveClocks(): void {
  const now = Date.now();
  const nodes = document.querySelectorAll<HTMLElement>('[data-started-at][data-elapsed-mode="running"]');
  if (!nodes.length) {
    syncLiveClock();
    return;
  }
  nodes.forEach((node) => {
    const started = Number(node.dataset.startedAt || 0);
    if (!started) return;
    const elapsed = formatElapsed(now - started);
    if (node.dataset.elapsedPrefix) {
      node.textContent = `${node.dataset.elapsedPrefix} · ${Math.max(0, Math.round((now - started) / 1000))}s`;
    } else if (node.classList.contains('agent-elapsed')) {
      node.textContent = `running · ${elapsed}`;
    } else {
      node.textContent = elapsed;
    }
  });
}

function stepRowIcon(kind: StepRowView['kind']): string {
  if (kind === 'thinking') return ICONS.thought;
  if (kind === 'edit') return ICONS.tools;
  if (kind === 'read') return ICONS.book;
  if (kind === 'command') return ICONS.terminal;
  if (kind === 'agent') return ICONS.agent;
  return ICONS.gearStroke;
}

function renderStepRow(row: StepRowView): HTMLElement {
  const block = el('div', 'step-row-block activity-row');
  if (row.callIds[0]) block.dataset.toolCallId = row.callIds[0];
  const btn = el('button', `step-row ${row.status}`) as HTMLButtonElement;
  btn.type = 'button';
  const icon = el('span', `codicon${row.kind === 'thinking' || row.status === 'running' ? ' pulse' : ''}`);
  icon.innerHTML = stepRowIcon(row.kind);
  btn.appendChild(icon);
  btn.appendChild(el('span', 'verb activity-verb', row.verb));
  const isMcp = row.verb === 'MCP' || /^MCP\b/i.test(row.primary);
  if ((row.kind === 'command' || isMcp) && (row.pill || row.primary)) {
    if (isMcp) {
      const expand = el('button', 'activity-expand-btn') as HTMLButtonElement;
      expand.type = 'button';
      expand.title = 'Toggle inline preview';
      expand.innerHTML = ICONS.chevronRight;
      expand.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        block.classList.toggle('open');
      });
      btn.appendChild(expand);
      btn.appendChild(el('span', 'primary activity-target', row.primary));
    }
    const terminalId = row.terminalId || row.callIds[0];
    const pillBtn = el('button', 'command-pill') as HTMLButtonElement;
    pillBtn.type = 'button';
    if (terminalId) pillBtn.dataset.terminalId = terminalId;
    if (isMcp && row.callIds[0]) pillBtn.dataset.toolCallId = row.callIds[0];
    pillBtn.title = isMcp
      ? 'Open full MCP log in terminal tab'
      : 'Open dedicated terminal output for this command';
    const code = el('code', 'command-pill-text', row.pill || row.primary);
    pillBtn.appendChild(code);
    const statusDot = el(
      'span',
      `command-pill-status ${
        row.status === 'running'
          ? 'status-running'
          : row.status === 'error'
            ? 'status-err'
            : 'status-ok'
      }`,
      '',
    );
    statusDot.classList.add('status-dot');
    statusDot.setAttribute(
      'aria-label',
      row.status === 'running' ? 'Running' : row.status === 'error' ? 'Failed' : 'Done',
    );
    pillBtn.appendChild(statusDot);
    const openIcon = el('span', 'command-pill-open');
    openIcon.innerHTML = ICONS.external;
    pillBtn.appendChild(openIcon);
    pillBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (isMcp && row.callIds[0]) {
        post({ type: 'openMcpLog', toolCallId: row.callIds[0] });
      } else if (
        terminalId &&
        (state.stalledTerminalIds[terminalId] ||
          state.needsInteractiveTerminalIds[terminalId] ||
          row.needsInteractiveTerminal)
      ) {
        post({ type: 'openStallTerminal', terminalId });
      } else if (terminalId) {
        post({ type: 'openCommandTerminal', terminalId });
      }
    });
    btn.appendChild(pillBtn);
    const needsInteractive =
      Boolean(terminalId) &&
      !isMcp &&
      (Boolean(state.stalledTerminalIds[terminalId!]) ||
        Boolean(state.needsInteractiveTerminalIds[terminalId!]) ||
        Boolean(row.needsInteractiveTerminal));
    if (needsInteractive && terminalId) {
      const live = Boolean(state.stalledTerminalIds[terminalId]);
      const stall = el(
        'button',
        'stall-open-link',
        live ? 'Waiting for input · Open in Terminal' : 'Open in Terminal',
      ) as HTMLButtonElement;
      stall.type = 'button';
      stall.title = live
        ? 'Kill hung process and open an interactive terminal'
        : 'Open an interactive terminal with this command pre-filled';
      stall.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        post({ type: 'openStallTerminal', terminalId });
      });
      btn.appendChild(stall);
    }
    if (isMcp) {
      btn.appendChild(el('span', 'activity-badge', row.status === 'running' ? '…' : 'ok'));
    }
  } else {
    btn.appendChild(el('span', 'primary', row.primary));
    if (row.pill) {
      btn.appendChild(el('span', 'pill', row.pill));
    }
  }
  if (row.statsAdd != null || row.statsDel != null) {
    const stats = el('span', 'stats');
    if (row.statsAdd != null) stats.appendChild(el('span', 'add', `+${row.statsAdd}`));
    if (row.statsDel != null) stats.appendChild(el('span', 'del', `−${row.statsDel}`));
    btn.appendChild(stats);
  }
  if (row.kind === 'agent') {
    btn.appendChild(el('span', 'chevron', '›'));
    const elapsed = el('span', 'agent-elapsed muted');
    if (row.runStatus === 'running' && row.startedAt) {
      elapsed.dataset.startedAt = String(row.startedAt);
      elapsed.dataset.elapsedMode = 'running';
      elapsed.textContent = `running · ${formatElapsed(Date.now() - row.startedAt)}`;
    } else if (row.elapsedMs != null) {
      elapsed.dataset.elapsedMode = 'frozen';
      elapsed.textContent = formatElapsed(row.elapsedMs);
    }
    if (elapsed.textContent) btn.appendChild(elapsed);
  }
  const detail = el(
    'div',
    'step-row-detail',
    row.paths?.join('\n') || row.pill || row.latestLine || '',
  );
  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    if (row.kind === 'agent') {
      const id = row.callIds[0];
      if (id) openSubagentDrawer(id);
      return;
    }
    if (row.kind === 'command') {
      const terminalId = row.terminalId || row.callIds[0];
      if (terminalId) {
        post({ type: 'openCommandTerminal', terminalId });
        return;
      }
    }
    block.classList.toggle('open');
  });
  block.append(btn, detail);
  appendStepPreviews(detail, row);
  return block;
}

function bindCodeCopyButtons(root: HTMLElement): void {
  root.querySelectorAll<HTMLButtonElement>('button.code-copy-btn').forEach((btn) => {
    if (btn.dataset.bound === '1') return;
    btn.dataset.bound = '1';
    btn.addEventListener('click', async (e) => {
      e.preventDefault();
      e.stopPropagation();
      const raw = btn.getAttribute('data-code') || '';
      const text = raw
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"')
        .replace(/&#39;/g, "'")
        .replace(/&amp;/g, '&');
      try {
        await navigator.clipboard.writeText(text);
        const prev = btn.textContent;
        btn.textContent = 'Copied';
        btn.classList.add('copied');
        window.setTimeout(() => {
          btn.textContent = prev || 'Copy';
          btn.classList.remove('copied');
        }, 1500);
      } catch {
        btn.textContent = 'Copy failed';
      }
    });
  });
}

function appendAssistantMessage(
  text: string,
  meta?: {
    model?: string;
    effort?: string;
    routeReason?: string;
    routeProfile?: string;
    steps?: StepSummary[];
    activityNotes?: ActivityNoteEntry[];
    at?: string;
    durationMs?: number;
    costLabel?: string;
  },
): HTMLDivElement {
  hideEmptyState();
  if (meta?.steps?.length) {
    transcript.appendChild(
      buildTurnActivityBlock({
        notes: meta.activityNotes,
        steps: meta.steps,
        durationMs: meta.durationMs,
      }),
    );
  }
  const node = el('div', 'msg assistant') as HTMLDivElement;
  const md = el('div', 'md');
  const html = renderMarkdownHtml(text);
  if (html) {
    md.innerHTML = html;
    bindCodeCopyButtons(md);
  } else {
    md.textContent = text;
  }
  node.appendChild(md);
  node.dataset.rawMarkdown = text;
  appendFilesChangedLink(node, meta?.steps);
  setAssistantBadge(node, meta);
  transcript.appendChild(node);
  maybeAutoScrollTranscript();
  return node;
}

function ensureAssistant(): HTMLDivElement {
  if (!assistantEl) {
    ensureLiveStepsHost();
    assistantEl = el('div', 'msg assistant') as HTMLDivElement;
    assistantEl.appendChild(el('div', 'md'));
    hideEmptyState();
    transcript.appendChild(assistantEl);
  }
  return assistantEl;
}

function beginLiveTurn(): void {
  state.liveSteps.clear();
  state.liveNotes = [];
  state.liveStepsOpen = true;
  state.liveStepsUserToggled = false;
  state.liveTurnId = '';
  state.turnStartedAt = Date.now();
  // Keep historical subagentRuns; only clear when a new live agent id arrives.
  liveStepsHost?.remove();
  liveStepsHost = null;
  renderTurnStatus();
}

function clearLiveTurn(): void {
  state.liveSteps.clear();
  state.liveNotes = [];
  state.liveStepsUserToggled = false;
  state.liveTurnId = '';
  liveStepsHost?.remove();
  liveStepsHost = null;
}

function ensureLiveStepsHost(): HTMLDivElement {
  if (liveStepsHost && transcript.contains(liveStepsHost)) {
    return liveStepsHost;
  }
  liveStepsHost = el('div', 'turn-steps live') as HTMLDivElement;
  hideEmptyState();
  // Insert above the in-flight assistant bubble when present.
  if (assistantEl && transcript.contains(assistantEl)) {
    transcript.insertBefore(liveStepsHost, assistantEl);
  } else {
    transcript.appendChild(liveStepsHost);
  }
  return liveStepsHost;
}

function collapseLiveStepsIntoHistory(): void {
  const steps = visibleActivitySteps([...state.liveSteps.values()]);
  const notes = state.liveNotes.map((n) => ({
    text: n.text,
    ...(n.beforeCallId ? { beforeCallId: n.beforeCallId } : {}),
  }));
  // Preserve the user's last explicit open/collapsed choice; untouched turns
  // auto-collapse (buildTurnActivityBlock still force-opens on failure).
  const pinnedOpen = state.liveStepsUserToggled ? state.liveStepsOpen : undefined;
  const durationMs = state.lastTurnDurationMs || undefined;
  state.liveSteps.clear();
  state.liveNotes = [];
  state.liveStepsUserToggled = false;
  if (steps.length === 0 && notes.length === 0) {
    liveStepsHost?.remove();
    liveStepsHost = null;
    return;
  }
  const collapsed = buildTurnActivityBlock({ notes, steps, durationMs, defaultOpen: pinnedOpen });
  if (liveStepsHost && transcript.contains(liveStepsHost)) {
    liveStepsHost.replaceWith(collapsed);
  } else {
    // Insert above the in-flight assistant bubble when present.
    if (assistantEl && transcript.contains(assistantEl)) {
      transcript.insertBefore(collapsed, assistantEl);
    } else {
      transcript.appendChild(collapsed);
    }
  }
  liveStepsHost = null;
}

/**
 * After a mid-turn tab switch, `flushLiveTurnToStore` persists the in-flight
 * turn as a collapsed-history block + partial assistant bubble. When live
 * events resume, seed liveSteps/liveNotes from that persisted message, adopt
 * the partial bubble, and drop the frozen block so the timeline continues
 * in place instead of duplicating.
 */
function hydrateLiveTurnFromTranscript(expectedTurnId?: string): void {
  if (state.liveSteps.size || state.liveNotes.length || liveStepsHost) return;
  const blocks = transcript.querySelectorAll<HTMLElement>('.turn-steps.collapsed-history');
  const last = blocks[blocks.length - 1];
  if (!last) return;
  // Only hydrate when the block belongs to the in-flight turn — i.e. no user
  // message was sent after it.
  for (let n = last.nextElementSibling; n; n = n.nextElementSibling) {
    if (n.classList.contains('msg') && n.classList.contains('user')) return;
  }
  const thread = state.threads.find((t) => t.id === state.activeThreadId);
  const msg = thread?.messages.filter((m) => m.role === 'assistant').pop();
  if (expectedTurnId && msg?.turnId && msg.turnId !== expectedTurnId) return;
  const bubbles = transcript.querySelectorAll<HTMLElement>('.msg.assistant');
  const bubble = bubbles[bubbles.length - 1];
  const adopt = Boolean(
    bubble &&
      msg?.turnId &&
      (last.compareDocumentPosition(bubble) & Node.DOCUMENT_POSITION_FOLLOWING),
  );
  last.remove();
  if (!msg) return;
  for (const step of msg.steps ?? []) {
    state.liveSteps.set(step.callId, { ...step } as StepState);
  }
  state.liveNotes = (msg.activityNotes ?? []).map((n, i) => ({
    id: `note-${i}`,
    text: n.text,
    beforeCallId: n.beforeCallId,
  }));
  if (adopt && bubble && msg.turnId) {
    assistantEl = bubble as HTMLDivElement;
    state.streamTurnId = msg.turnId;
    state.streamPlain = msg.text;
    bubble.dataset.rawMarkdown = msg.text;
  }
}

function finalizeStreamBadge(): void {
  if (!assistantEl) return;
  assistantEl.dataset.rawMarkdown = state.streamPlain;
  appendFilesChangedLink(assistantEl, [...state.liveSteps.values()]);
  setAssistantBadge(assistantEl, {
    model: state.streamModel || state.activeModel,
    effort: state.streamEffort || state.activeEffort || state.thinkingEffort,
    routeReason: state.streamRouteReason,
    routeProfile: state.streamRouteProfile,
    at: new Date().toISOString(),
    durationMs: state.turnStartedAt ? Date.now() - state.turnStartedAt : state.lastTurnDurationMs || undefined,
  });
}

let streamRaf: number | undefined;
let streamPlainPending = false;
let streamMdPending = false;

/** Patch only the active streaming bubble — never rebuild the whole transcript. */
function paintStream(plain: boolean): void {
  const node = ensureAssistant();
  const md = node.querySelector('.md') as HTMLDivElement;
  if (!md) return;
  if (plain) md.textContent = state.streamPlain;
  else {
    const html = renderMarkdownHtml(state.streamPlain);
    if (html) {
      md.innerHTML = html;
      bindCodeCopyButtons(md);
    } else {
      md.textContent = state.streamPlain;
    }
  }
  maybeAutoScrollTranscript();
}

function flushStreamPaint(): void {
  streamRaf = undefined;
  if (streamPlainPending) {
    streamPlainPending = false;
    paintStream(true);
  }
  if (streamMdPending) {
    streamMdPending = false;
    paintStream(false);
  }
}

function scheduleStreamPlain(): void {
  streamPlainPending = true;
  if (streamRaf == null) {
    streamRaf = window.requestAnimationFrame(flushStreamPaint);
  }
}

function scheduleMarkdown(): void {
  streamMdPending = true;
  if (mdTimer != null) return;
  mdTimer = window.setTimeout(() => {
    mdTimer = undefined;
    if (streamRaf != null) {
      cancelAnimationFrame(streamRaf);
      streamRaf = undefined;
    }
    streamPlainPending = false;
    streamMdPending = false;
    paintStream(false);
  }, 120);
}

function renderModelOptions(): void {
  // Prefer explicit state (defaults / user pick) — never the stale DOM value from a prior tab.
  const previous = state.manualModel || state.activeModel || state.defaultModelId || '';
  modelSelect.innerHTML = '';
  const catalog = liveModels();
  if (!catalog.length) {
    const opt = el('option', '', 'Loading models…') as HTMLOptionElement;
    opt.value = '';
    opt.disabled = true;
    modelSelect.appendChild(opt);
    modelSelect.disabled = true;
    renderEffortOptions();
    return;
  }
  modelSelect.disabled = false;

  const excl = currentExclusions();
  const selectable = filterModelsForComposer(catalog, excl);
  const previousExcluded =
    Boolean(previous) &&
    !isAutoProfileId(previous) &&
    catalog.some((m) => m.id === previous) &&
    !isModelAllowed(
      catalog.find((m) => m.id === previous) || { id: previous },
      excl,
      { forAuto: false },
    );

  const autoGroup = document.createElement('optgroup');
  autoGroup.label = 'Auto';
  for (const profile of AUTO_PROFILE_OPTIONS) {
    const opt = el('option', '', profile.label) as HTMLOptionElement;
    opt.value = profile.id;
    autoGroup.appendChild(opt);
  }
  modelSelect.appendChild(autoGroup);

  const manualGroup = document.createElement('optgroup');
  manualGroup.label = 'Models';
  for (const model of selectable) {
    const opt = el('option', '', model.label || model.id) as HTMLOptionElement;
    opt.value = model.id;
    manualGroup.appendChild(opt);
  }
  // Keep a pinned excluded selection visible until the user switches.
  if (previousExcluded) {
    const pinned = catalog.find((m) => m.id === previous)!;
    const opt = el(
      'option',
      '',
      `${pinned.label || pinned.id} (excluded)`,
    ) as HTMLOptionElement;
    opt.value = pinned.id;
    manualGroup.appendChild(opt);
  }
  modelSelect.appendChild(manualGroup);

  const known =
    isAutoProfileId(previous) ||
    selectable.some((m) => m.id === previous) ||
    previousExcluded;
  const preferred =
    (previous && known && previous) ||
    (isAutoProfileId(state.defaultModelId) && state.defaultModelId) ||
    (state.defaultModelId &&
      selectable.some((m) => m.id === state.defaultModelId) &&
      state.defaultModelId) ||
    (isAutoProfileId(state.activeModel) && state.activeModel) ||
    (state.activeModel &&
      selectable.some((m) => m.id === state.activeModel) &&
      state.activeModel) ||
    'auto:regular';
  modelSelect.value = preferred;
  state.manualModel = preferred;
  renderEffortOptions();
}

function renderEffortOptions(): void {
  const selected = modelSelect.value;
  const control = resolveComposerEffortControl(
    selected,
    (state.thinkingEffort || state.activeEffort || 'medium') as ThinkingEffort,
  );

  if (control.disabled) {
    // Lock to Auto — keep underlying manual effort in state; never store "auto".
    effortSelect.innerHTML = '';
    const opt = el('option', '', control.display) as HTMLOptionElement;
    opt.value = control.storedEffort;
    effortSelect.appendChild(opt);
    effortSelect.value = control.storedEffort;
    effortSelect.disabled = true;
    effortSelect.classList.add('effort-auto');
    effortSelect.title = control.title || AUTO_EFFORT_TOOLTIP;
    effortSelect.setAttribute('aria-label', 'Thinking effort (managed by Auto)');
    state.thinkingEffort = control.storedEffort;
    permSelect.value = state.permissionPreset;
    return;
  }

  effortSelect.disabled = false;
  effortSelect.classList.remove('effort-auto');
  effortSelect.title = control.title;
  effortSelect.setAttribute('aria-label', 'Thinking effort');

  const model = state.models.find((m) => m.id === selected);
  const levels = model?.effortLevels?.filter(Boolean).length
    ? model.effortLevels!
    : ['low', 'medium', 'high', 'max'];
  const previous = control.storedEffort;
  effortSelect.innerHTML = '';
  // Empty = account/model default when settings allow it.
  if (!levels.includes('') && previous === '') {
    const def = el('option', '', 'default') as HTMLOptionElement;
    def.value = '';
    effortSelect.appendChild(def);
  }
  for (const level of levels) {
    const opt = el('option', '', level || 'default') as HTMLOptionElement;
    opt.value = level;
    effortSelect.appendChild(opt);
  }
  const values = [...effortSelect.options].map((o) => o.value);
  const next = values.includes(previous)
    ? previous
    : values.includes('medium')
      ? 'medium'
      : values[0] || '';
  effortSelect.value = next;
  state.thinkingEffort = next as ThinkingEffort;
  permSelect.value = state.permissionPreset;
}

function renderChrome(): void {
  // Active chat title lives on the Open Session Tabs bar — chrome keeps actions only.
  freshPill.classList.toggle('show', state.freshContext);
}

function renderCtxRing(): void {
  const hasPct = state.contextPct != null && Number.isFinite(state.contextPct);
  const pct = hasPct ? Math.max(0, Math.min(100, state.contextPct!)) : undefined;
  const sizeLabel =
    state.contextSize != null && state.contextSize > 0
      ? formatTokenCountShort(state.contextSize)
      : undefined;
  const cost = (state.cost || '').trim();
  const bits: string[] = [];
  if (pct != null) {
    const pctLabel = formatPctShort(pct);
    bits.push(sizeLabel ? `${pctLabel}% · ${sizeLabel}` : `${pctLabel}%`);
  }
  // Only append cost when Auggie reported a real value — never fake `cr`.
  if (cost) bits.push(cost);
  costReadout.textContent = bits.join('  |  ') || '—';
  const used = state.contextUsed;
  const surcharge = typeof used === 'number' && used >= 272_000;
  const compaction = pct != null && pct >= 75;
  costReadout.classList.toggle('context-meter--warn', surcharge || compaction);
  costReadout.classList.toggle('warn', pct != null && pct >= 55 && pct < 85);
  costReadout.classList.toggle('hot', pct != null && pct >= 85);
  const tips: string[] = [];
  if (state.contextLabel) tips.push(state.contextLabel);
  if (surcharge) tips.push('>272k tokens — long-context surcharge threshold for GPT-6.1 Sol');
  if (compaction) tips.push('>75% context — approaching auto-compaction');
  costReadout.title = tips.join(' · ') || costReadout.textContent;
  permSelect.value = state.permissionPreset;
  renderBusyElsewhereBanner();
}

function formatPctShort(pct: number): string {
  if (pct < 10) return (Math.round(pct * 10) / 10).toFixed(1);
  return String(Math.round(pct));
}

function formatTokenCountShort(n: number): string {
  if (n >= 1_000_000) {
    return `${(n / 1_000_000).toFixed(1)}M`;
  }
  if (n >= 1_000) {
    const k = n / 1_000;
    if (k < 10) return `${k.toFixed(1)}k`;
    return `${Number.isInteger(k) ? k.toFixed(0) : k.toFixed(1).replace(/\.0$/, '')}k`;
  }
  return String(Math.round(n));
}

function renderCtxPopover(): void {
  ctxPopover.classList.toggle('open', state.ctxOpen);
  if (!state.ctxOpen) {
    if (openPopoverKind === 'ctx') openPopoverKind = null;
    return;
  }
  openPopoverKind = 'ctx';
  ctxPopover.innerHTML = '';
  const pctRow = el('div', 'row');
  const contextText =
    state.contextLabel ||
    (state.contextPct != null ? `${formatPctShort(state.contextPct)}%` : '—');
  pctRow.append(el('span', '', 'Context'), el('strong', '', contextText));
  ctxPopover.append(pctRow);

  const bd = state.contextBreakdown;
  if (bd) {
    const section = el('div', 'ctx-breakdown');
    section.appendChild(el('div', 'ctx-breakdown-title', 'Breakdown'));
    const rows: Array<[string, number | undefined]> = [
      ['System prompt', bd.systemPromptTokens],
      ['Tool definitions', bd.toolDefinitionsTokens],
      ['Chat history', bd.chatHistoryTokens],
      ['Tool results', bd.toolResultTokens],
      ['Last response', bd.assistantResponseTokens],
    ];
    for (const [label, value] of rows) {
      if (value == null) continue;
      const row = el('div', 'row ctx-breakdown-row');
      row.append(
        el('span', '', label),
        el('strong', 'tabular', formatTokenCountShort(value)),
      );
      section.appendChild(row);
    }
    ctxPopover.appendChild(section);
  }

  if (state.sessionTotalsLabel) {
    const totalsRow = el('div', 'row');
    totalsRow.append(
      el('span', '', 'Session tokens'),
      el('strong', 'tabular', state.sessionTotalsLabel),
    );
    ctxPopover.appendChild(totalsRow);
  }

  const costRow = el('div', 'row');
  const costValue = (state.cost || '').trim();
  costRow.append(
    el('span', '', 'Cost / Credits'),
    el('strong', '', costValue || 'N/A'),
  );
  ctxPopover.appendChild(costRow);
  if (!costValue) {
    ctxPopover.appendChild(
      el('div', 'ctx-note', 'Billing: N/A (not reported by Auggie CLI)'),
    );
  }

  const compact = el('button', 'primary-btn', 'Compact') as HTMLButtonElement;
  compact.type = 'button';
  compact.style.width = '100%';
  compact.style.marginTop = '6px';
  compact.addEventListener('click', (e) => {
    e.stopPropagation();
    cancelCtxCloseTimer();
    applyCtxUiState(onCtxDismiss(ctxUiState()));
    post({ type: 'session:action', op: 'compact' });
  });
  ctxPopover.append(compact);
  requestAnimationFrame(() => repositionOpenPopover());
}

function renderApprovalDock(): void {
  approvalDock.innerHTML = '';
  const list = state.pendingApprovals.list();
  if (!list.length) {
    approvalDock.classList.add('hidden');
    return;
  }
  approvalDock.classList.remove('hidden');
  approvalDock.appendChild(el('div', 'approval-dock-title', 'Approval required'));
  for (const approval of list) {
    approvalDock.appendChild(renderApprovalCard(approval));
  }
}

function renderApprovalCard(approval: PendingApproval): HTMLElement {
  const card = el('div', 'approval-card');
  const headline =
    approval.headline ||
    approval.command ||
    approval.label ||
    approval.toolName ||
    'Tool request';
  // Never show raw options JSON — prefer structured body / command / path.
  const rawBody =
    approval.body ||
    approval.command ||
    approval.argsPreview ||
    approval.path ||
    approval.detail ||
    '';
  const body = /options\s*:\s*\[/.test(rawBody) ? '' : rawBody;
  const title = el('div', 'approval-title', headline);
  const detail = el('pre', 'approval-detail', body);
  const actions = el('div', 'approval-actions');
  const decisions: Array<{ label: string; decision: ToolDecision; muted?: boolean; primary?: boolean }> =
    approval.mcpAllowActions
      ? [
          { label: 'Allow once', decision: 'allow', primary: true },
          { label: 'Allow similar (session)', decision: 'allow_session' },
          { label: 'Always allow', decision: 'allow_always' },
          { label: 'Deny', decision: 'deny', muted: true },
        ]
      : approval.allowBroad
        ? [
            { label: 'Allow once', decision: 'allow', primary: true },
            { label: 'Allow for session', decision: 'allow_session' },
            { label: 'Allow for workspace', decision: 'allow_workspace' },
            { label: 'Deny', decision: 'deny', muted: true },
          ]
        : [
            { label: 'Allow once', decision: 'allow', primary: true },
            { label: 'Deny', decision: 'deny', muted: true },
          ];
  for (const item of decisions) {
    const btn = el(
      'button',
      item.primary ? 'primary-btn' : item.muted ? 'text-btn muted' : 'text-btn',
      item.label,
    ) as HTMLButtonElement;
    btn.type = 'button';
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      state.pendingApprovals.resolve(approval.requestId);
      renderApprovalDock();
      renderLiveSteps();
      post({
        type: 'tool:approve',
        callId: approval.callId,
        decision: item.decision,
        ...(approval.toolName ? { toolName: approval.toolName } : {}),
        ...(approval.mcpSessionKey ? { mcpSessionKey: approval.mcpSessionKey } : {}),
        ...(approval.mcpRuleName ? { mcpRuleName: approval.mcpRuleName } : {}),
      });
    });
    actions.appendChild(btn);
  }
  const modeTab = state.activeThreadId;
  const mode =
    (modeTab && state.tabPermissionModes[modeTab]) || state.permissionPreset;
  const escalateRow = el('div', 'approval-escalate');
  for (const decision of escalationButtons(mode)) {
    const label =
      decision === 'allow_for_session'
        ? 'Allow for Session'
        : decision === 'allow_interactive_plus'
          ? 'Allow & Interactive+'
          : 'Allow & Autopilot';
    const btn = el('button', 'text-btn muted escalate-pill', label) as HTMLButtonElement;
    btn.type = 'button';
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (decision === 'allow_interactive_plus' || decision === 'allow_autopilot') {
        const next = decision === 'allow_autopilot' ? 'autopilot' : 'interactive_plus';
        state.permissionPreset = next;
        permSelect.value = next;
        if (state.activeThreadId) state.tabPermissionModes[state.activeThreadId] = next;
      }
      state.pendingApprovals.resolve(approval.requestId);
      renderApprovalDock();
      renderLiveSteps();
      renderTabs();
      post({
        type: 'tool:approve',
        callId: approval.callId,
        decision,
        ...(approval.toolName ? { toolName: approval.toolName } : {}),
        ...(approval.mcpSessionKey ? { mcpSessionKey: approval.mcpSessionKey } : {}),
        ...(approval.mcpRuleName ? { mcpRuleName: approval.mcpRuleName } : {}),
      });
    });
    escalateRow.appendChild(btn);
  }
  card.append(title, detail, actions, escalateRow);
  return card;
}

function renderActivityNote(text: string): HTMLElement {
  const note = el('div', 'activity-note', text) as HTMLDivElement;
  note.title = text;
  return note;
}

/**
 * Vertical timeline rail: muted narration notes interleaved with grouped step
 * rows. Notes emit right before the step whose callId they precede; unmatched
 * notes (filtered steps, missing ids) collect at the end.
 */
function buildActivityRail(
  steps: ReadonlyArray<StepSummary>,
  notes: ReadonlyArray<Pick<ActivityNoteEntry, 'text' | 'beforeCallId'>>,
): HTMLElement {
  const rail = el('div', 'step-rail');
  const pendingNotes = notes.map((n) => ({ text: n.text, beforeCallId: n.beforeCallId }));
  let run: StepSummary[] = [];
  const flushRun = () => {
    if (!run.length) return;
    for (const row of formatStepRows(run)) {
      rail.appendChild(renderStepRow(row));
    }
    run = [];
  };
  const emitNotesFor = (callId: string | undefined) => {
    const hits = pendingNotes
      .map((n, i) => ({ n, i }))
      .filter(({ n }) => callId && n.beforeCallId === callId);
    if (!hits.length) return;
    flushRun();
    for (const { n } of hits) {
      rail.appendChild(renderActivityNote(n.text));
    }
    for (let i = hits.length - 1; i >= 0; i--) {
      pendingNotes.splice(hits[i]!.i, 1);
    }
  };
  // Notes without a resolvable step precede all tool rows.
  for (let i = pendingNotes.length - 1; i >= 0; i--) {
    if (!pendingNotes[i]!.beforeCallId) {
      rail.appendChild(renderActivityNote(pendingNotes[i]!.text));
      pendingNotes.splice(i, 1);
    }
  }
  // Walk steps in arrival order; flush formatStepRows runs between note
  // boundaries so consecutive reads/edits still group into one row.
  const visible = visibleActivitySteps(steps);
  for (const step of visible) {
    emitNotesFor(step.callId);
    run.push(step);
  }
  flushRun();
  for (const note of pendingNotes) {
    rail.appendChild(renderActivityNote(note.text));
  }
  return rail;
}

function renderLiveSteps(): void {
  const visibleSteps = visibleActivitySteps([...state.liveSteps.values()]);
  if (visibleSteps.length === 0 && state.liveNotes.length === 0) {
    liveStepsHost?.remove();
    liveStepsHost = null;
    renderTurnStatus();
    return;
  }
  const host = ensureLiveStepsHost();
  host.innerHTML = '';
  const forceOpen = shouldKeepStepsExpanded({
    turnRunning: state.running,
    pendingApprovalCount: state.pendingApprovals.size,
  });
  if (forceOpen) state.liveStepsOpen = true;
  host.classList.toggle('collapsed', !state.liveStepsOpen);

  // Quiet single-line live header: `Working · <current step> · <elapsed>`.
  const header = el('button', 'activity-header') as HTMLButtonElement;
  header.type = 'button';
  header.setAttribute('aria-expanded', state.liveStepsOpen ? 'true' : 'false');
  header.title = state.liveStepsOpen ? 'Collapse activity' : 'Expand activity';
  header.appendChild(el('span', 'spin'));
  const statusText = formatWorkingStatus({
    steps: visibleSteps,
    elapsedMs: Date.now() - (state.turnStartedAt || Date.now()),
  });
  const label = el('span', 'activity-header-label', statusText);
  const startedAt = state.turnStartedAt || Date.now();
  label.dataset.startedAt = String(startedAt);
  label.dataset.elapsedMode = 'running';
  label.dataset.elapsedPrefix = statusText.replace(/ · \d+s$/, '');
  header.appendChild(label);
  header.appendChild(el('span', 'activity-chevron', state.liveStepsOpen ? '▾' : '▸'));
  header.addEventListener('click', () => {
    state.liveStepsOpen = !state.liveStepsOpen;
    state.liveStepsUserToggled = true;
    renderLiveSteps();
  });

  const body = el('div', 'step-body');
  body.appendChild(
    buildActivityRail(
      visibleSteps,
      state.liveNotes.map((n) => ({ text: n.text, beforeCallId: n.beforeCallId })),
    ),
  );
  host.append(header, body);
  renderTurnStatus();
  maybeAutoScrollTranscript();
  syncLiveClock();
}

/**
 * Collapsed turn-activity block above a finished assistant response.
 * Auto-collapses to `Completed N steps in <duration> +A -D` unless a step
 * failed or the user pinned it open.
 */
function buildTurnActivityBlock(input: {
  notes?: ActivityNoteEntry[];
  steps: StepSummary[];
  durationMs?: number;
  defaultOpen?: boolean;
}): HTMLDivElement {
  const host = el('div', 'turn-steps collapsed-history') as HTMLDivElement;
  const steps = visibleActivitySteps(input.steps);
  const notes = input.notes ?? [];
  const failed = steps.some((s) => s.status === 'error');
  const diff = turnDiffTotals(steps);
  const summaryText = formatActivitySummary({
    stepCount: steps.length,
    durationMs: input.durationMs,
    additions: diff.hasDiff ? diff.additions : undefined,
    deletions: diff.hasDiff ? diff.deletions : undefined,
    failed,
  });
  let open = Boolean(input.defaultOpen) || failed;
  host.classList.toggle('open', open);

  const header = el('div', 'steps-summary-row');
  const toggle = el('button', 'steps-toggle text-btn muted', summaryText) as HTMLButtonElement;
  toggle.type = 'button';
  toggle.setAttribute('aria-expanded', open ? 'true' : 'false');
  toggle.title = open ? 'Collapse activity' : 'Expand activity';
  header.appendChild(toggle);
  const interactiveStep = steps.find((s) => {
    const id = s.terminalId || s.callId;
    return (
      Boolean(s.needsInteractiveTerminal) ||
      Boolean(state.needsInteractiveTerminalIds[id]) ||
      Boolean(state.stalledTerminalIds[id])
    );
  });
  if (interactiveStep) {
    const terminalId = interactiveStep.terminalId || interactiveStep.callId;
    const openBtn = el('button', 'stall-open-link', 'Open in Terminal') as HTMLButtonElement;
    openBtn.type = 'button';
    openBtn.title = 'Open an interactive terminal with the failed command pre-filled';
    openBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      post({ type: 'openStallTerminal', terminalId });
    });
    header.appendChild(openBtn);
  }
  toggle.addEventListener('click', () => {
    open = !open;
    host.classList.toggle('open', open);
    toggle.setAttribute('aria-expanded', open ? 'true' : 'false');
  });
  const body = el('div', 'step-body');
  body.appendChild(buildActivityRail(steps, notes));
  host.append(header, body);
  return host;
}

function openSubagentDrawer(subagentId: string): void {
  const run = state.subagentRuns.get(subagentId);
  if (!run) {
    // Seed a stub from the step rail so the drawer still opens.
    const step = state.liveSteps.get(subagentId) as StepState | undefined;
    if (!step?.subagent) return;
    state.subagentRuns.set(subagentId, {
      subagentId,
      agentType: step.subagent.agentType,
      delegatedPrompt: '',
      status: step.subagent.runStatus,
      startedAt: Date.now() - (step.subagent.elapsedMs || 0),
      completedAt:
        step.subagent.runStatus === 'running'
          ? undefined
          : Date.now(),
      streamLines: [],
      subSteps: [],
      outputMarkdown: '',
      latestLine: step.subagent.latestLine,
    });
  }
  state.transcriptScrollBeforeInspect = transcript.scrollTop;
  state.inspectingSubagentId = subagentId;
  const opened = state.subagentRuns.get(subagentId);
  const agentId = opened?.background?.agentId;
  if (agentId && state.activeThreadId && opened?.background?.outputFile) {
    state.subscribedAgent = { tabId: state.activeThreadId, agentId };
    state.subagentTailStick = true;
    post({ type: 'subscribeSubagentOutput', tabId: state.activeThreadId, agentId });
  }
  renderSubagentDrawer();
}

function openSubagentFromRailMessage(msg: Extract<HostToWebviewMessage, { type: 'subagent:open' }>): void {
  const target = subagentOpenTarget(msg.agentId, [...state.subagentRuns.values()]);
  if (target && !state.subagentRuns.has(target)) {
    state.subagentRuns.set(target, {
      subagentId: target,
      agentType: 'background',
      delegatedPrompt: msg.title,
      status: msg.status,
      startedAt: msg.startedAt ?? Date.now(),
      streamLines: [],
      subSteps: [],
      outputMarkdown: '',
      background: {
        agentId: msg.agentId,
        description: msg.title,
        ...(msg.outputFile ? { outputFile: msg.outputFile } : {}),
      },
    });
  }
  if (!target) return;
  unsubscribeSubagentOutput();
  openSubagentDrawer(target);
  const run = state.subagentRuns.get(target);
  // Subscribe even when the output file is not known yet; the host ignores missing files.
  if (run && !state.subscribedAgent && state.activeThreadId) {
    const agentId = run.background?.agentId || msg.agentId;
    state.subscribedAgent = { tabId: state.activeThreadId, agentId };
    state.subagentTailStick = true;
    post({ type: 'subscribeSubagentOutput', tabId: state.activeThreadId, agentId });
  }
}

function unsubscribeSubagentOutput(): void {
  const sub = state.subscribedAgent;
  if (!sub) return;
  post({ type: 'unsubscribeSubagentOutput', tabId: sub.tabId, agentId: sub.agentId });
  state.subscribedAgent = undefined;
}

function closeSubagentDrawer(): void {
  unsubscribeSubagentOutput();
  state.inspectingSubagentId = undefined;
  renderSubagentDrawer();
  requestAnimationFrame(() => {
    transcript.scrollTop = state.transcriptScrollBeforeInspect;
  });
}

function formatElapsed(ms: number): string {
  const sec = Math.max(0, Math.round(ms / 1000));
  if (sec < 60) return `${sec}s`;
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return s ? `${m}m ${s}s` : `${m}m`;
}

function renderSubagentDrawer(): void {
  const id = state.inspectingSubagentId;
  if (!id) {
    subagentDrawer.classList.add('hidden');
    subagentDrawer.innerHTML = '';
    return;
  }
  const run = state.subagentRuns.get(id);
  if (!run) {
    subagentDrawer.classList.add('hidden');
    return;
  }
  subagentDrawer.classList.remove('hidden');
  subagentDrawer.innerHTML = '';

  const top = el('div', 'subagent-top');
  const back = el('button', 'text-btn subagent-back', 'Back to chat') as HTMLButtonElement;
  back.type = 'button';
  back.addEventListener('click', () => closeSubagentDrawer());
  const badge = el('span', 'subagent-badge', run.agentType || 'general-purpose');
  const statusPill = el(
    'span',
    `subagent-status ${run.status}`,
    run.status === 'running' ? 'running' : run.status === 'failed' ? 'failed' : 'completed',
  );
  const end = run.completedAt ?? Date.now();
  const duration = el('span', 'subagent-duration muted', formatElapsed(end - run.startedAt));
  if (run.status === 'running') {
    duration.dataset.startedAt = String(run.startedAt);
    duration.dataset.elapsedMode = 'running';
  } else {
    duration.dataset.elapsedMode = 'frozen';
  }
  top.append(back, badge, statusPill, duration);

  const body = el('div', 'subagent-body');
  if (run.permissionHint) {
    body.appendChild(el('div', 'subagent-permission-hint', run.permissionHint));
  }

  const task = el('div', 'subagent-task-card');
  task.appendChild(el('div', 'subagent-section-title', 'Task'));
  task.appendChild(
    el('div', 'subagent-task-body', run.background?.description || run.delegatedPrompt || '—'),
  );

  const stream = el('div', 'subagent-stream');
  const streamTitle = el('div', 'subagent-section-title');
  streamTitle.appendChild(el('span', '', 'Execution & Output'));
  if (run.background?.outputFile) {
    const openFile = el('button', 'text-btn muted subagent-output-link', 'Open Output File') as HTMLButtonElement;
    openFile.type = 'button';
    const filePath = run.background.outputFile;
    openFile.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      post({ type: 'subagent:openFile', filePath });
    });
    streamTitle.appendChild(openFile);
  }
  stream.appendChild(streamTitle);
  if (run.subSteps.length) {
    const rail = el('div', 'step-rail subagent-step-rail');
    for (const step of run.subSteps) {
      const kind =
        step.kind === 'edit'
          ? 'edit'
          : step.kind === 'read'
            ? 'read'
            : step.kind === 'command'
              ? 'command'
              : step.kind === 'tool'
                ? 'other'
                : 'other';
      const verb =
        kind === 'edit'
          ? 'Edited'
          : kind === 'read'
            ? 'Read'
            : kind === 'command'
              ? 'Ran'
              : 'Tool';
      rail.appendChild(
        renderStepRow({
          kind,
          verb,
          primary: step.label,
          callIds: [step.id],
          status: step.status,
        }),
      );
    }
    stream.appendChild(rail);
  }
  const tailText = run.background?.agentId ? state.subagentTail[run.background.agentId] : '';
  if (run.background?.outputFile || tailText) {
    const pre = el('pre', 'subagent-live-output', tailText || 'Waiting for output…') as HTMLPreElement;
    pre.id = 'subagent-live-output';
    pre.addEventListener('scroll', () => {
      const dist = pre.scrollHeight - pre.scrollTop - pre.clientHeight;
      state.subagentTailStick = dist < 12;
    });
    stream.appendChild(pre);
    if (state.subagentTailStick) {
      requestAnimationFrame(() => {
        pre.scrollTop = pre.scrollHeight;
      });
    }
  }
  if (!run.background?.outputFile) {
    const md = el('div', 'md subagent-output');
    const output = (run.outputMarkdown || '').replace(/\[object Object\]/g, '');
    const html = renderMarkdownHtml(output);
    if (html) {
      md.innerHTML = html;
      bindCodeCopyButtons(md);
    } else {
      md.textContent = output || (run.status === 'running' ? 'Waiting for output…' : '—');
    }
    stream.appendChild(md);
  }

  body.append(task, stream);
  subagentDrawer.append(top, body);
  syncLiveClock();
}

document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  // Priority: Subagent → slash/@ menus → Settings → History → MCP → ctx
  if (state.inspectingSubagentId) {
    e.preventDefault();
    closeSubagentDrawer();
    return;
  }
  if (state.slashOpen) {
    e.preventDefault();
    state.slashOpen = false;
    renderSlashMenu();
    return;
  }
  if (state.ctxOpen) {
    e.preventDefault();
    cancelCtxCloseTimer();
    applyCtxUiState(onCtxDismiss(ctxUiState()));
    return;
  }
  if (state.settingsOpen) {
    e.preventDefault();
    state.settingsOpen = false;
    renderPanels();
    return;
  }
  if (state.historyOpen) {
    e.preventDefault();
    state.historyOpen = false;
    renderPanels();
    return;
  }
  if (state.mcpOpen) {
    e.preventDefault();
    state.mcpOpen = false;
    renderPanels();
  }
});

const planEntriesByTab = new Map<string, import('../src/planEntries').PlanEntry[]>();
const planExpandedByTab = new Set<string>();
const toolImagesByCall = new Map<string, Array<{ filePath: string; uri: string }>>();
let agentsRailCollapsed = false;
let reviewSideCollapsed = false;

function renderPlanStrip(): void {
  const tabId = state.activeThreadId || '';
  const entries = planEntriesByTab.get(tabId) ?? [];
  planStrip.innerHTML = '';
  if (!entries.length) {
    planStrip.classList.add('hidden');
    return;
  }
  planStrip.classList.remove('hidden');
  const summary = planSummary(entries);
  const expanded = planExpandedByTab.has(tabId);
  const header = el('button', 'plan-strip-header') as HTMLButtonElement;
  header.type = 'button';
  header.setAttribute('aria-expanded', expanded ? 'true' : 'false');
  const title = el('span', 'plan-strip-title');
  title.appendChild(el('span', 'plan-strip-prefix', 'Plan · '));
  title.appendChild(el('span', 'plan-strip-count', `${summary.completed} / ${summary.total} completed`));
  title.appendChild(el('span', 'plan-strip-count-short', `${summary.completed}/${summary.total}`));
  header.appendChild(title);
  header.title = [summary.label, !expanded && summary.current ? summary.current : ''].filter(Boolean).join(' · ');
  if (!expanded && summary.current) {
    header.appendChild(el('span', 'plan-strip-current', summary.current));
  }
  header.appendChild(el('span', 'plan-strip-chevron', expanded ? '▾' : '▸'));
  header.addEventListener('click', () => {
    if (planExpandedByTab.has(tabId)) planExpandedByTab.delete(tabId);
    else planExpandedByTab.add(tabId);
    renderPlanStrip();
  });
  planStrip.appendChild(header);
  if (expanded) {
    const list = el('ul', 'plan-strip-list');
    for (const entry of entries) {
      const item = el('li', `plan-entry ${entry.status}`);
      const mark =
        entry.status === 'completed' ? '✓' : entry.status === 'in_progress' ? '◐' : entry.status === 'failed' ? '✕' : '○';
      item.appendChild(el('span', 'plan-entry-mark', mark));
      item.appendChild(el('span', 'plan-entry-text', entry.content));
      list.appendChild(item);
    }
    planStrip.appendChild(list);
  }
}

let agentsRailQuery = '';
let agentsRailFilter: RailFilter = 'all';
const agentsRailCollapsedGroups = new Set<string>(['recent']);
let agentsRecentSessions: import('../src/agentsRail').RecentSession[] = [];
let agentsRecentLoaded = false;
let agentsRecentError = '';
let agentsRailFocusKey = '';
let agentsRailMenu: HTMLElement | undefined;
let pendingSubagentOpen: Extract<HostToWebviewMessage, { type: 'subagent:open' }> | undefined;

function closeAgentsRailMenu(): void {
  agentsRailMenu?.remove();
  agentsRailMenu = undefined;
}

function openAgentsRailMenu(
  anchor: HTMLElement,
  items: Array<{ label: string; run: () => void; heading?: boolean }>,
): void {
  closeAgentsRailMenu();
  const menu = el('div', 'agents-rail-menu');
  menu.setAttribute('role', 'menu');
  for (const item of items) {
    if (item.heading) {
      menu.appendChild(el('div', 'agents-rail-menu-heading', item.label));
      continue;
    }
    const button = el('button', 'agents-rail-menu-item', item.label) as HTMLButtonElement;
    button.type = 'button';
    button.setAttribute('role', 'menuitem');
    button.addEventListener('click', (e) => {
      e.stopPropagation();
      closeAgentsRailMenu();
      item.run();
    });
    menu.appendChild(button);
  }
  document.body.appendChild(menu);
  placePopoverNear(menu, anchor, {
    preferUp: false,
    width: 220,
    height: Math.max(menu.offsetHeight, 32 * items.length),
  });
  agentsRailMenu = menu;
  menu.querySelector<HTMLButtonElement>('button')?.focus();
  const dismiss = (event: MouseEvent) => {
    if (menu.contains(event.target as Node) || anchor.contains(event.target as Node)) return;
    closeAgentsRailMenu();
    document.removeEventListener('mousedown', dismiss);
  };
  setTimeout(() => document.addEventListener('mousedown', dismiss), 0);
  menu.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      closeAgentsRailMenu();
      anchor.focus();
      return;
    }
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    event.preventDefault();
    const buttons = [...menu.querySelectorAll<HTMLButtonElement>('button')];
    const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const next = moveRailFocus(index, event.key === 'ArrowDown' ? 1 : -1, buttons.length);
    buttons[next]?.focus();
  });
}

function worktreeMenuItems(tabId: string): Array<{ label: string; run: () => void; heading?: boolean }> {
  const send = (action: 'copyBranch' | 'openFolder' | 'merge' | 'remove') => () =>
    post({ type: 'worktree:action', tabId, action });
  return [
    { label: 'Worktree', run: () => undefined, heading: true },
    { label: 'Copy Branch Name', run: send('copyBranch') },
    { label: 'Open Worktree Folder', run: send('openFolder') },
    { label: 'Merge Worktree into Base Branch', run: send('merge') },
    { label: 'Remove Worktree', run: send('remove') },
  ];
}

function agentMenuItems(agent: import('../src/types').AgentRailItem): Array<{ label: string; run: () => void; heading?: boolean }> {
  const act = (action: 'pin' | 'unpin' | 'rename' | 'fork' | 'export' | 'close') => () =>
    post({ type: 'agents:action', tabId: agent.id, action });
  const items: Array<{ label: string; run: () => void; heading?: boolean }> = [
    { label: agent.pinned ? 'Unpin' : 'Pin', run: act(agent.pinned ? 'unpin' : 'pin') },
    { label: 'Rename', run: act('rename') },
    { label: 'Fork Session', run: act('fork') },
    { label: 'Export Session', run: act('export') },
    { label: 'Close Tab', run: act('close') },
  ];
  if (agent.worktreeVerified) items.push(...worktreeMenuItems(agent.id));
  return items;
}

function railNavigableRows(): HTMLElement[] {
  return [...agentsRail.querySelectorAll<HTMLElement>('.agents-rail-item[data-rail-key]')].filter(
    (row) => row.offsetParent !== null,
  );
}

function focusRailRow(key: string): void {
  const rows = railNavigableRows();
  const target = rows.find((row) => row.dataset.railKey === key) ?? rows[0];
  for (const row of rows) row.tabIndex = row === target ? 0 : -1;
  agentsRailFocusKey = target?.dataset.railKey || '';
}

function renderAgentsRail(): void {
  const active = document.activeElement as HTMLElement | null;
  const searchFocused = Boolean(active?.classList.contains('agents-rail-search'));
  const searchSelection = searchFocused ? (active as HTMLInputElement).selectionStart : null;
  const focusedKey = active?.closest<HTMLElement>('.agents-rail-item[data-rail-key]')?.dataset.railKey;

  agentsRail.innerHTML = '';
  agentsRail.classList.toggle('collapsed', agentsRailCollapsed);
  const head = el('div', 'agents-rail-head');
  head.appendChild(el('span', 'agents-rail-title', agentsRailCollapsed ? '' : 'Agents and sub-agents'));
  const collapse = el('button', 'agents-rail-toggle', agentsRailCollapsed ? '›' : '‹') as HTMLButtonElement;
  collapse.type = 'button';
  collapse.title = agentsRailCollapsed ? 'Expand agents list' : 'Collapse agents list';
  collapse.setAttribute('aria-label', collapse.title);
  collapse.addEventListener('click', () => {
    agentsRailCollapsed = !agentsRailCollapsed;
    renderAgentsRail();
  });
  head.appendChild(collapse);
  agentsRail.appendChild(head);
  if (agentsRailCollapsed) return;

  const searchWrap = el('div', 'agents-rail-filter');
  const search = el('input', 'agents-rail-search') as HTMLInputElement;
  search.type = 'search';
  search.placeholder = 'Filter agents';
  search.setAttribute('aria-label', 'Filter agents by title, worktree, or model');
  search.value = agentsRailQuery;
  search.addEventListener('input', () => {
    agentsRailQuery = search.value;
    renderAgentsRail();
  });
  search.addEventListener('keydown', (event) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      const rows = railNavigableRows();
      focusRailRow(rows[0]?.dataset.railKey || '');
      rows[0]?.focus();
    }
  });
  searchWrap.appendChild(search);
  const pills = el('div', 'agents-rail-pills');
  pills.setAttribute('role', 'group');
  pills.setAttribute('aria-label', 'Agent status filter');
  for (const option of [
    { id: 'all' as const, label: 'All' },
    { id: 'attention' as const, label: 'Attention' },
    { id: 'running' as const, label: 'Running' },
  ]) {
    const pill = el('button', `agents-rail-pill${agentsRailFilter === option.id ? ' selected' : ''}`, option.label) as HTMLButtonElement;
    pill.type = 'button';
    pill.setAttribute('aria-pressed', agentsRailFilter === option.id ? 'true' : 'false');
    pill.addEventListener('click', () => {
      agentsRailFilter = option.id;
      renderAgentsRail();
    });
    pills.appendChild(pill);
  }
  searchWrap.appendChild(pills);
  agentsRail.appendChild(searchWrap);

  const list = el('div', 'agents-rail-list');
  list.setAttribute('role', 'list');
  const now = Date.now();
  const visibleAgents = filterRailAgents(agentsRailItems, agentsRailQuery, agentsRailFilter);
  const recentCollapsed = agentsRailCollapsedGroups.has('recent') && !agentsRailQuery.trim();
  const visibleRecent = recentCollapsed
    ? agentsRecentSessions
    : filterRecentSessions(agentsRecentSessions, agentsRailQuery, agentsRailFilter);
  const groups = groupRailAgents(visibleAgents, agentsRecentLoaded || !recentCollapsed ? visibleRecent : []);
  if (!agentsRecentLoaded && agentsRailFilter === 'all' && !groups.some((group) => group.id === 'recent')) {
    groups.push({ id: 'recent', label: 'Recent', agents: [], recent: [] });
  }

  // ── Bots section (Named Specialist Bots) ──────────────────────────────
  const botQuery = agentsRailQuery.trim().toLowerCase();
  const visibleBots = botsRailItems.filter(
    (bot) =>
      !botQuery ||
      bot.name.toLowerCase().includes(botQuery) ||
      (bot.role || '').toLowerCase().includes(botQuery) ||
      bot.accessLabel.toLowerCase().includes(botQuery),
  );
  {
    const section = el('div', 'agents-rail-group group-bots');
    const collapsed = agentsRailCollapsedGroups.has('bots') && !botQuery;
    const header = el('button', 'agents-rail-group-title') as HTMLButtonElement;
    header.type = 'button';
    header.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
    header.appendChild(el('span', 'agents-rail-group-chevron', collapsed ? '▸' : '▾'));
    header.appendChild(el('span', '', 'Bots'));
    header.appendChild(el('span', 'agents-rail-group-count', String(visibleBots.length)));
    header.addEventListener('click', () => {
      if (agentsRailCollapsedGroups.has('bots')) agentsRailCollapsedGroups.delete('bots');
      else agentsRailCollapsedGroups.add('bots');
      renderAgentsRail();
    });
    section.appendChild(header);
    if (!collapsed) {
      if (!visibleBots.length) {
        section.appendChild(el('div', 'agents-rail-empty', botsRailItems.length ? 'No bots match' : 'No bots yet'));
      }
      for (const bot of visibleBots) {
        const row = el('div', `agents-rail-item bot${bot.tabId === state.activeThreadId ? ' active' : ''}`);
        row.dataset.railKey = `bot:${bot.id}`;
        row.tabIndex = -1;
        row.setAttribute('role', 'listitem');
        const open = el('button', 'agents-rail-open') as HTMLButtonElement;
        open.type = 'button';
        open.tabIndex = -1;
        open.title = `${bot.name}${bot.role ? ` · ${bot.role}` : ''} — ${bot.status}`;
        const line1 = el('span', 'agents-rail-line');
        line1.appendChild(botGlyphEl(bot));
        const nameWrap = el('span', 'agents-rail-text');
        const nameLine = el('span', 'agents-rail-line');
        nameLine.appendChild(el('span', 'agents-rail-name', bot.name));
        if (bot.accessLabel && bot.accessLabel !== 'Full') {
          nameLine.appendChild(el('span', 'bot-pill', bot.accessLabel));
        }
        if (bot.scopeLabel === 'Workspace') {
          nameLine.appendChild(el('span', 'bot-pill', 'Workspace'));
        }
        nameWrap.appendChild(nameLine);
        const metaParts = [bot.role, bot.scopeLabel].filter(Boolean) as string[];
        metaParts.push(bot.status);
        const meta = el('span', 'agents-rail-meta');
        metaParts.forEach((part, index) => {
          if (index > 0) meta.appendChild(el('span', 'agents-rail-sep', '·'));
          meta.appendChild(el('span', index === metaParts.length - 1 ? 'agents-rail-status' : 'agents-rail-meta-part', part));
        });
        nameWrap.appendChild(meta);
        line1.appendChild(nameWrap);
        open.appendChild(line1);
        const openBot = () => post({ type: 'bot:open', botId: bot.id });
        open.addEventListener('click', openBot);
        row.appendChild(open);
        if (bot.unread) row.appendChild(el('span', 'bot-unread-dot'));
        const actions = el('span', 'agents-rail-row-actions');
        const more = el('button', 'agents-rail-row-action', '⋯') as HTMLButtonElement;
        more.type = 'button';
        more.tabIndex = -1;
        more.title = `Actions for ${bot.name}`;
        more.setAttribute('aria-label', more.title);
        more.setAttribute('aria-haspopup', 'menu');
        more.addEventListener('click', (e) => {
          e.stopPropagation();
          if (agentsRailMenu) closeAgentsRailMenu();
          else {
            openAgentsRailMenu(more, [
              { label: 'New Thread', run: () => post({ type: 'bot:open', botId: bot.id }) },
              { label: 'Edit Bot', run: () => post({ type: 'bot:action', botId: bot.id, action: 'edit' }) },
              { label: 'Open rules.md', run: () => post({ type: 'bot:action', botId: bot.id, action: 'editRules' }) },
              { label: 'Delete Bot', run: () => post({ type: 'bot:action', botId: bot.id, action: 'delete' }) },
            ]);
          }
        });
        actions.appendChild(more);
        row.appendChild(actions);
        row.addEventListener('keydown', (event) => {
          if (event.key === 'Enter' && event.target === row) {
            event.preventDefault();
            openBot();
          }
        });
        section.appendChild(row);
      }
    }
    list.appendChild(section);
  }

  for (const group of groups) {
    const section = el('div', `agents-rail-group group-${group.id}`);
    const collapsed = agentsRailCollapsedGroups.has(group.id) && !(group.id === 'recent' && agentsRailQuery.trim());
    const count = group.id === 'recent' ? group.recent.length : group.agents.length;
    const header = el('button', 'agents-rail-group-title') as HTMLButtonElement;
    header.type = 'button';
    header.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
    header.appendChild(el('span', 'agents-rail-group-chevron', collapsed ? '▸' : '▾'));
    header.appendChild(el('span', '', group.label));
    if (group.id !== 'recent' || agentsRecentLoaded) header.appendChild(el('span', 'agents-rail-group-count', String(count)));
    header.addEventListener('click', () => {
      if (agentsRailCollapsedGroups.has(group.id)) {
        agentsRailCollapsedGroups.delete(group.id);
        if (group.id === 'recent' && !agentsRecentLoaded) post({ type: 'agents:recent' });
      } else {
        agentsRailCollapsedGroups.add(group.id);
      }
      renderAgentsRail();
    });
    section.appendChild(header);
    if (!collapsed) {
      if (group.id === 'recent') {
        if (agentsRecentError) section.appendChild(el('div', 'agents-rail-empty', agentsRecentError));
        else if (!agentsRecentLoaded) section.appendChild(el('div', 'agents-rail-empty', 'Loading recent sessions'));
        else if (!group.recent.length) section.appendChild(el('div', 'agents-rail-empty', 'No other recent sessions'));
        for (const session of group.recent) {
          const row = el('div', 'agents-rail-item recent');
          row.dataset.railKey = `recent:${session.id}`;
          row.tabIndex = -1;
          row.setAttribute('role', 'listitem');
          const open = el('button', 'agents-rail-open') as HTMLButtonElement;
          open.type = 'button';
          open.tabIndex = -1;
          open.appendChild(el('span', 'agents-status-dot'));
          const text = el('span', 'agents-rail-text');
          text.appendChild(el('span', 'agents-rail-name', session.title));
          const updated = Date.parse(session.updatedAt);
          if (Number.isFinite(updated)) {
            text.appendChild(el('span', 'agents-rail-meta', formatRelativeTime(updated, now)));
          }
          open.appendChild(text);
          const resume = () => post({ type: 'agents:resume', sessionId: session.id, title: session.title });
          open.title = `Resume ${session.title}`;
          open.addEventListener('click', resume);
          row.appendChild(open);
          const resumeButton = el('button', 'agents-rail-row-action agents-rail-resume', 'Resume') as HTMLButtonElement;
          resumeButton.type = 'button';
          resumeButton.tabIndex = -1;
          resumeButton.addEventListener('click', (e) => {
            e.stopPropagation();
            resume();
          });
          row.appendChild(resumeButton);
          row.addEventListener('keydown', (event) => {
            if (event.key === 'Enter' && event.target === row) {
              event.preventDefault();
              resume();
            }
          });
          section.appendChild(row);
        }
      }
      for (const agent of group.agents) {
        const row = el('div', `agents-rail-item${agent.active ? ' active' : ''}`);
        row.dataset.railKey = `agent:${agent.id}`;
        row.dataset.agentId = agent.id;
        row.tabIndex = -1;
        row.setAttribute('role', 'listitem');
        const open = el('button', 'agents-rail-open') as HTMLButtonElement;
        open.type = 'button';
        open.tabIndex = -1;
        const metaParts = railRowMeta(agent, now);
        if (!metaParts.length) metaParts.push(agent.status);
        const tooltip = [`${agent.title} · ${agent.status}`, metaParts.join(' · ')];
        if (agent.snippet) tooltip.push(agent.snippet);
        open.title = tooltip.join('\n');
        const line1 = el('span', 'agents-rail-line');
        line1.appendChild(el('span', `agents-status-dot status-${agent.status.toLowerCase().replace(/[^a-z]+/g, '-')}`));
        line1.appendChild(el('span', 'agents-rail-name', agent.title));
        line1.appendChild(el('span', 'agents-mode-badge', agent.badge));
        open.appendChild(line1);
        const meta = el('span', 'agents-rail-meta');
        metaParts.forEach((part, index) => {
          if (index > 0) meta.appendChild(el('span', 'agents-rail-sep', '·'));
          meta.appendChild(el('span', index === 0 ? 'agents-rail-status' : 'agents-rail-meta-part', part));
        });
        open.appendChild(meta);
        const openAgent = () => {
          unsubscribeSubagentOutput();
          state.inspectingSubagentId = undefined;
          renderSubagentDrawer();
          post({ type: 'thread:action', op: 'open', threadId: agent.id });
        };
        open.addEventListener('click', openAgent);
        row.appendChild(open);

        const actions = el('span', 'agents-rail-row-actions');
        const more = el('button', 'agents-rail-row-action', '⋯') as HTMLButtonElement;
        more.type = 'button';
        more.tabIndex = -1;
        more.title = `Actions for ${agent.title}`;
        more.setAttribute('aria-label', more.title);
        more.setAttribute('aria-haspopup', 'menu');
        more.addEventListener('click', (e) => {
          e.stopPropagation();
          if (agentsRailMenu) closeAgentsRailMenu();
          else openAgentsRailMenu(more, agentMenuItems(agent));
        });
        const close = el('button', 'agents-rail-row-action', '×') as HTMLButtonElement;
        close.type = 'button';
        close.tabIndex = -1;
        close.title = `Close ${agent.title}`;
        close.setAttribute('aria-label', close.title);
        close.addEventListener('click', (e) => {
          e.stopPropagation();
          post({ type: 'agents:action', tabId: agent.id, action: 'close' });
        });
        actions.append(more, close);
        row.appendChild(actions);
        row.addEventListener('keydown', (event) => {
          if (event.target !== row) return;
          if (event.key === 'Enter') {
            event.preventDefault();
            openAgent();
          } else if (event.key === 'Delete' || event.key === 'Backspace') {
            event.preventDefault();
            post({ type: 'agents:action', tabId: agent.id, action: 'closeConfirm' });
          } else if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
            event.preventDefault();
            openAgentsRailMenu(more, agentMenuItems(agent));
          }
        });
        section.appendChild(row);

        for (const sub of agent.subagents) {
          const child = el('div', 'agents-rail-item subagent');
          child.dataset.railKey = `sub:${agent.id}:${sub.id}`;
          child.tabIndex = -1;
          child.setAttribute('role', 'listitem');
          const childOpen = el('button', 'agents-rail-open') as HTMLButtonElement;
          childOpen.type = 'button';
          childOpen.tabIndex = -1;
          childOpen.title = `Open output for ${sub.title}`;
          childOpen.appendChild(el('span', 'agents-status-dot status-sub-agent-running'));
          const childText = el('span', 'agents-rail-text');
          childText.appendChild(el('span', 'agents-rail-name', sub.title));
          childText.appendChild(el('span', 'agents-rail-status', sub.status));
          childOpen.appendChild(childText);
          const openSub = () => {
            post({ type: 'agents:openSubagent', tabId: agent.id, agentId: sub.id });
          };
          childOpen.addEventListener('click', openSub);
          child.appendChild(childOpen);
          child.addEventListener('keydown', (event) => {
            if (event.key === 'Enter' && event.target === child) {
              event.preventDefault();
              openSub();
            }
          });
          section.appendChild(child);
        }
      }
    }
    list.appendChild(section);
  }
  if (!visibleAgents.length && agentsRailItems.length && (agentsRailQuery.trim() || agentsRailFilter !== 'all')) {
    list.appendChild(el('div', 'agents-rail-empty', 'No agents match'));
  }

  list.addEventListener('keydown', (event) => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp' && event.key !== 'Home' && event.key !== 'End') return;
    const target = (event.target as HTMLElement).closest<HTMLElement>('.agents-rail-item[data-rail-key]');
    if (!target) return;
    event.preventDefault();
    const rows = railNavigableRows();
    const index = rows.indexOf(target);
    let next = index;
    if (event.key === 'ArrowDown') next = moveRailFocus(index, 1, rows.length);
    else if (event.key === 'ArrowUp') next = moveRailFocus(index, -1, rows.length);
    else if (event.key === 'Home') next = 0;
    else next = rows.length - 1;
    const row = rows[next];
    if (!row) return;
    focusRailRow(row.dataset.railKey || '');
    row.focus();
  });
  list.addEventListener('focusin', (event) => {
    const row = (event.target as HTMLElement).closest<HTMLElement>('.agents-rail-item[data-rail-key]');
    if (row) focusRailRow(row.dataset.railKey || '');
  });
  agentsRail.appendChild(list);
  focusRailRow(focusedKey || agentsRailFocusKey);

  const actionsRow = el('div', 'agents-rail-actions');
  for (const action of [
    { label: '+ New Agent', kind: 'agent' as const },
    { label: '+ New Bot', kind: 'bot' as const },
    { label: '+ New Worktree', kind: 'worktree' as const },
    { label: '+ Read-Only', kind: 'readonly' as const },
  ]) {
    const button = el('button', 'agents-rail-action', action.label) as HTMLButtonElement;
    button.type = 'button';
    button.addEventListener('click', () =>
      action.kind === 'bot' ? post({ type: 'bot:new' }) : post({ type: 'agents:new', kind: action.kind }),
    );
    actionsRow.appendChild(button);
  }
  agentsRail.appendChild(actionsRow);

  if (searchFocused) {
    const input = agentsRail.querySelector<HTMLInputElement>('.agents-rail-search');
    input?.focus();
    if (input && searchSelection != null) input.setSelectionRange(searchSelection, searchSelection);
  } else if (focusedKey) {
    agentsRail.querySelector<HTMLElement>(`.agents-rail-item[data-rail-key="${CSS.escape(focusedKey)}"]`)?.focus();
  }
}

window.setInterval(() => {
  if (!document.body.classList.contains('view-panel') || agentsRailCollapsed || agentsRailMenu) return;
  if (document.activeElement?.closest('.agents-rail-menu')) return;
  renderAgentsRail();
}, 15_000);

function appendStepPreviews(detail: HTMLElement, row: StepRowView): void {
  if (row.kind === 'edit' && row.status !== 'running' && row.diffPreview?.lines.length) {
    const preview = el('div', 'inline-diff');
    if (detail.textContent?.trim() !== row.diffPreview.path) {
      preview.appendChild(el('div', 'inline-diff-path', row.diffPreview.path));
    }
    for (const line of row.diffPreview.lines) {
      const sign = line.kind === 'add' ? '+' : line.kind === 'del' ? '−' : ' ';
      preview.appendChild(el('div', `inline-diff-line ${line.kind}`, `${sign} ${line.text}`));
    }
    if (row.diffPreview.truncated) {
      preview.appendChild(el('div', 'inline-diff-line ctx', `… ${row.diffPreview.totalLines - row.diffPreview.lines.length} more lines`));
    }
    const open = el('button', 'inline-diff-open', 'Open Full Diff') as HTMLButtonElement;
    open.type = 'button';
    const diffPath = row.diffPreview.path;
    open.addEventListener('click', (e) => {
      e.stopPropagation();
      post({ type: 'preview:openDiff', path: diffPath, tabId: state.activeThreadId, beside: true });
    });
    preview.appendChild(open);
    detail.appendChild(preview);
  }
  const images = row.callIds.flatMap((id) => toolImagesByCall.get(id) ?? []);
  const paths = row.imagePaths ?? [];
  const shown = images.length ? images : [];
  if (shown.length || (paths.length && !images.length && row.callIds.some((id) => toolImagesByCall.has(id)))) {
    const gallery = el('div', 'tool-image-previews');
    for (const image of shown) {
      const button = el('button', 'tool-image-thumb') as HTMLButtonElement;
      button.type = 'button';
      button.title = 'Open image';
      const img = el('img') as HTMLImageElement;
      img.src = image.uri;
      img.alt = basename(image.filePath);
      button.appendChild(img);
      button.addEventListener('click', (e) => {
        e.stopPropagation();
        post({ type: 'preview:openImage', filePath: image.filePath });
      });
      gallery.appendChild(button);
    }
    if (shown.length) detail.appendChild(gallery);
  }
}

function renderReview(): void {
  reviewDock.innerHTML = '';
  reviewDock.classList.toggle('side-collapsed', reviewSideCollapsed);
  const worktreeAgent = document.body.classList.contains('view-panel')
    ? agentsRailItems.find((agent) => agent.id === state.activeThreadId && agent.worktreeVerified)
    : undefined;
  if (!state.review.length && worktreeAgent) {
    reviewDock.classList.remove('hidden', 'collapsed');
    const bar = el('div', 'review-bar');
    bar.appendChild(el('span', 'label', `Worktree ${worktreeAgent.worktree || ''}`.trim()));
    const actionsRow = el('div', 'actions');
    const menuButton = el('button', 'pill-btn muted', 'Worktree ⋯') as HTMLButtonElement;
    menuButton.type = 'button';
    menuButton.setAttribute('aria-haspopup', 'menu');
    menuButton.addEventListener('click', (e) => {
      e.stopPropagation();
      openAgentsRailMenu(menuButton, worktreeMenuItems(worktreeAgent.id).filter((item) => !item.heading));
    });
    actionsRow.appendChild(menuButton);
    bar.appendChild(actionsRow);
    reviewDock.appendChild(bar);
    return;
  }
  if (!state.review.length) {
    reviewDock.classList.add('hidden');
    reviewDock.classList.remove('collapsed');
    state.reviewOpen = false;
    return;
  }
  reviewDock.classList.remove('hidden');
  reviewDock.classList.toggle('collapsed', state.isChangesDockCollapsed);
  state.reviewOpen = !state.isChangesDockCollapsed;

  const totals = aggregateReviewDiffTotals(state.review);
  const bar = el('div', 'review-bar');
  const toggle = el('button', 'toggle') as HTMLButtonElement;
  toggle.type = 'button';
  toggle.title = state.isChangesDockCollapsed ? 'Expand changes' : 'Collapse changes';
  const reviewChev = el('span', 'chevron');
  reviewChev.innerHTML = chevronIcon(!state.isChangesDockCollapsed);
  toggle.appendChild(reviewChev);
  toggle.appendChild(
    el(
      'span',
      'label',
      `${totals.fileCount} file${totals.fileCount === 1 ? '' : 's'} changed`,
    ),
  );
  const agg = el('span', 'agg');
  agg.appendChild(el('span', 'add', `+${totals.additions}`));
  agg.appendChild(document.createTextNode(' '));
  agg.appendChild(el('span', 'del', `−${totals.deletions}`));
  toggle.appendChild(agg);
  toggle.addEventListener('click', () => {
    state.isChangesDockCollapsed = nextReviewDockCollapsed({
      currentlyCollapsed: state.isChangesDockCollapsed,
      userToggled: true,
    });
    post({ type: 'review:expanded', expanded: !state.isChangesDockCollapsed });
    renderReview();
  });

  const actionsRow = el('div', 'actions');
  const multi = state.review.length > 1;
  const undoAll = el('button', 'pill-btn muted', multi ? 'Undo all' : 'Undo') as HTMLButtonElement;
  undoAll.type = 'button';
  undoAll.addEventListener('click', (e) => {
    e.stopPropagation();
    post({ type: 'review:action', op: 'undo' });
  });
  const keepAll = el('button', 'pill-btn', multi ? 'Keep all' : 'Keep') as HTMLButtonElement;
  keepAll.type = 'button';
  keepAll.addEventListener('click', (e) => {
    e.stopPropagation();
    post({ type: 'review:action', op: 'keep' });
  });
  actionsRow.append(undoAll, keepAll);
  const sideToggle = el('button', 'review-side-toggle', reviewSideCollapsed ? '‹' : '›') as HTMLButtonElement;
  sideToggle.type = 'button';
  sideToggle.title = reviewSideCollapsed ? 'Expand changed files' : 'Collapse changed files';
  sideToggle.addEventListener('click', (e) => {
    e.stopPropagation();
    reviewSideCollapsed = !reviewSideCollapsed;
    renderReview();
  });
  if (worktreeAgent) {
    const worktreeButton = el('button', 'pill-btn muted', 'Worktree ⋯') as HTMLButtonElement;
    worktreeButton.type = 'button';
    worktreeButton.title = 'Worktree actions';
    worktreeButton.setAttribute('aria-haspopup', 'menu');
    worktreeButton.addEventListener('click', (e) => {
      e.stopPropagation();
      openAgentsRailMenu(worktreeButton, worktreeMenuItems(worktreeAgent.id).filter((item) => !item.heading));
    });
    actionsRow.appendChild(worktreeButton);
  }
  actionsRow.appendChild(sideToggle);
  bar.append(toggle, actionsRow);

  const body = el('div', 'review-body');
  for (const file of state.review) {
    const row = el('div', 'review-row');
    const label = file.displayPath || basename(file.path);
    const pathBtn = el('span', 'path', label);
    pathBtn.title = file.absPath || file.path;
    pathBtn.addEventListener('click', () =>
      post(
        window.innerWidth >= 720 && document.body.classList.contains('view-panel')
          ? { type: 'review:openDiffBeside', path: file.path }
          : { type: 'review:openDiff', path: file.path },
      ),
    );
    if (file.external) {
      pathBtn.appendChild(el('span', 'suggest-badge', 'External'));
    }
    const stats = el('span', 'stats');
    stats.innerHTML = `<span class="add">+${file.additions ?? 0}</span> <span class="del">−${file.deletions ?? 0}</span>`;
    const rowActions = el('div', 'row-actions');
    const keep = iconBtn('Keep', ICONS.check);
    keep.addEventListener('click', (e) => {
      e.stopPropagation();
      post({ type: 'review:action', op: 'keep', paths: [file.path] });
    });
    const undo = iconBtn('Undo', ICONS.revert);
    undo.addEventListener('click', (e) => {
      e.stopPropagation();
      post({ type: 'review:action', op: 'undo', paths: [file.path] });
    });
    rowActions.append(keep, undo);
    row.append(pathBtn, stats, rowActions);
    body.appendChild(row);
  }
  reviewDock.append(bar, body);
}

function truncateTabTitle(title: string, max = 18): string {
  const t = (title || 'New chat').trim() || 'New chat';
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}

function resolveOpenThreadIds(): string[] {
  const fromMsg = Array.isArray(state.openThreadIds) ? state.openThreadIds.filter(Boolean) : [];
  if (fromMsg.length) return fromMsg;
  if (state.activeThreadId) return [state.activeThreadId];
  return [];
}

let tabStripScrollLeft = 0;
let tabStripActiveId = '';

function updateTabOverflow(tabsRow: HTMLElement): void {
  const maxScroll = Math.max(0, tabsRow.scrollWidth - tabsRow.clientWidth);
  const left = tabsRow.scrollLeft;
  tabBar.classList.toggle('overflow-left', left > 1);
  tabBar.classList.toggle('overflow-right', left < maxScroll - 1);
}

function renderTabs(): void {
  const previousRow = tabBar.querySelector<HTMLElement>('.tab-bar-scroll');
  if (previousRow) tabStripScrollLeft = previousRow.scrollLeft;
  tabBar.innerHTML = '';
  const openIds = resolveOpenThreadIds();
  const tabsRow = el('div', 'tab-bar-scroll');
  tabsRow.addEventListener('scroll', () => {
    tabStripScrollLeft = tabsRow.scrollLeft;
    updateTabOverflow(tabsRow);
  });
  tabsRow.addEventListener(
    'wheel',
    (event) => {
      if (tabsRow.scrollWidth <= tabsRow.clientWidth) return;
      const delta = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY;
      if (!delta) return;
      event.preventDefault();
      tabsRow.scrollLeft += delta;
    },
    { passive: false },
  );
  // Tabs stay clickable while another tab streams / awaits approval.

  for (const threadId of openIds) {
    const thread = state.threads.find((t) => t.id === threadId);
    const title = thread?.title || 'New chat';
    const isActive = threadId === state.activeThreadId;
    const isBusyTab =
      state.running &&
      (state.runningThreadId === threadId ||
        (!state.runningThreadId && state.activeThreadId === threadId));
    const tab = el('div', `tab${isActive ? ' active' : ''}`);
    const mode =
      state.tabPermissionModes[threadId] ||
      (isActive ? state.permissionPreset : undefined);
    const isAutopilot = mode === 'autopilot';
    tab.title = isAutopilot ? `${title} · Autopilot` : title;
    tab.setAttribute('role', 'tab');
    tab.setAttribute('aria-selected', isActive ? 'true' : 'false');

    const label = el('button', 'tab-label', truncateTabTitle(title)) as HTMLButtonElement;
    label.type = 'button';
    label.title = tab.title;
    label.addEventListener('click', () => {
      if (threadId === state.activeThreadId) return;
      unsubscribeSubagentOutput();
      state.inspectingSubagentId = undefined;
      renderSubagentDrawer();
      switchComposerTab(threadId);
      state.activeThreadId = threadId;
      renderBotProfile();
      bannerHost.innerHTML = '';
      state.review = [];
      state.isChangesDockCollapsed = true;
      renderReview();
      resetComposerTriggerDismissal();
      clearLiveTaskBar();
      renderTabs();
      renderTerminalBanner();
      // Sync host immediately so Terminal / fork / telemetry target this tab.
      post({ type: 'tab:focus', threadId });
      post({ type: 'thread:action', op: 'open', threadId });
    });
    tab.appendChild(label);

    const attention = state.tabAttention[threadId];
    if (isAutopilot) {
      const ap = el('span', 'tab-autopilot-badge', 'A');
      ap.title = 'Autopilot';
      ap.setAttribute('aria-label', 'Autopilot');
      tab.appendChild(ap);
    }

    const bgCount = attention?.backgroundAgents ?? 0;
    if (bgCount > 0) {
      const bg = el('span', 'tab-bg-badge', String(bgCount));
      bg.title = bgCount === 1 ? '1 background agent running' : `${bgCount} background agents running`;
      bg.setAttribute('aria-label', bg.title);
      tab.appendChild(bg);
    }

    if (thread?.worktreeSlug) {
      const badge = el('span', 'tab-worktree-badge', `⎇ ${thread.worktreeSlug}`);
      badge.title = `Worktree: ${thread.worktreeSlug}`;
      tab.appendChild(badge);
    }

    const isRo = Boolean(thread?.isReadOnly || attention?.readOnly);
    if (isRo) {
      const ro = el('span', 'tab-ro-badge', 'RO');
      ro.title = 'Read-only tab';
      tab.appendChild(ro);
    }

    const needsApproval =
      state.pendingApprovalThreadIds.includes(threadId) ||
      Boolean(!isActive && attention?.approval);
    if (needsApproval) {
      const dot = el('span', 'tab-approval-dot');
      dot.title = 'Approval required';
      dot.setAttribute('aria-label', 'Approval required');
      tab.appendChild(dot);
    } else if (!isActive && attention?.streaming) {
      const dot = el('span', 'tab-attention-dot');
      dot.title = 'Streaming in background';
      tab.appendChild(dot);
    }

    if (isBusyTab) {
      tab.appendChild(el('span', 'tab-spinner'));
    }

    const close = el('button', 'tab-close') as HTMLButtonElement;
    close.type = 'button';
    close.title = 'Close tab';
    close.innerHTML = ICONS.close;
    close.addEventListener('click', (e) => {
      e.stopPropagation();
      post({ type: 'thread:action', op: 'closeTab', threadId });
    });
    tab.appendChild(close);
    tabsRow.appendChild(tab);
  }

  const addTab = el('button', 'tab-add') as HTMLButtonElement;
  addTab.type = 'button';
  addTab.title = 'New chat';
  addTab.innerHTML = ICONS.plus;
  addTab.addEventListener('click', () => {
    // Optimistic reset so + feels instant even when reusing an empty draft.
    state.historyOpen = false;
    state.mcpOpen = false;
    state.settingsOpen = false;
    renderPanels();
    textarea.value = '';
    autosize();
    post({ type: 'session:action', op: 'new' });
  });
  addTab.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    const menu = el('div', 'tab-add-menu');
    menu.style.position = 'fixed';
    menu.style.left = `${e.clientX}px`;
    menu.style.top = `${e.clientY}px`;
    const ro = el('button', 'tab-add-menu-item', 'New Read-Only Tab') as HTMLButtonElement;
    ro.type = 'button';
    ro.addEventListener('click', () => {
      menu.remove();
      post({ type: 'thread:newReadOnly' });
    });
    const wt = el('button', 'tab-add-menu-item', 'New Worktree Tab') as HTMLButtonElement;
    wt.type = 'button';
    wt.addEventListener('click', () => {
      menu.remove();
      post({ type: 'worktree:new' });
    });
    menu.append(ro, wt);
    document.body.appendChild(menu);
    const close = () => {
      menu.remove();
      document.removeEventListener('mousedown', close);
    };
    setTimeout(() => document.addEventListener('mousedown', close), 0);
  });
  addTab.title = 'New chat (right-click: read-only or worktree)';

  const overflowButton = (direction: -1 | 1) => {
    const button = el('button', `tab-overflow tab-overflow-${direction < 0 ? 'left' : 'right'}`, direction < 0 ? '‹' : '›') as HTMLButtonElement;
    button.type = 'button';
    button.title = direction < 0 ? 'Show earlier tabs' : 'Show more tabs';
    button.setAttribute('aria-label', button.title);
    button.addEventListener('click', () => {
      tabsRow.scrollBy({ left: direction * Math.max(80, tabsRow.clientWidth * 0.6), behavior: 'smooth' });
    });
    return button;
  };
  tabBar.append(overflowButton(-1), tabsRow, overflowButton(1), addTab);

  tabsRow.scrollLeft = tabStripScrollLeft;
  const activeChanged = tabStripActiveId !== state.activeThreadId;
  tabStripActiveId = state.activeThreadId || '';
  requestAnimationFrame(() => {
    if (activeChanged || tabStripScrollLeft === 0) {
      const activeTab = tabsRow.querySelector<HTMLElement>('.tab.active');
      activeTab?.scrollIntoView({ inline: 'nearest', block: 'nearest' });
      // A tab wider than the visible strip cannot fit, so keep its start (title) in view.
      if (activeTab && activeTab.offsetWidth > tabsRow.clientWidth) {
        tabsRow.scrollLeft = Math.max(
          0,
          tabsRow.scrollLeft + activeTab.getBoundingClientRect().left - tabsRow.getBoundingClientRect().left,
        );
      }
    }
    updateTabOverflow(tabsRow);
  });
  renderBusyElsewhereBanner();
}

window.addEventListener('resize', () => {
  const row = tabBar.querySelector<HTMLElement>('.tab-bar-scroll');
  if (row) updateTabOverflow(row);
});

function captureSettingsScroll(): void {
  const form = settingsPanel.querySelector('.settings-form') as HTMLElement | null;
  const list = settingsPanel.querySelector('.router-exclude-list') as HTMLElement | null;
  const details = settingsPanel.querySelector(
    'details.router-model-exclude',
  ) as HTMLDetailsElement | null;
  if (form) modelExclusionUi.panelScrollTop = form.scrollTop;
  if (list) modelExclusionUi.scrollTop = list.scrollTop;
  if (details) modelExclusionUi.dropdownOpen = details.open;
}

function restoreSettingsScroll(): void {
  requestAnimationFrame(() => {
    const form = settingsPanel.querySelector('.settings-form') as HTMLElement | null;
    const list = settingsPanel.querySelector('.router-exclude-list') as HTMLElement | null;
    const details = settingsPanel.querySelector(
      'details.router-model-exclude',
    ) as HTMLDetailsElement | null;
    if (form) form.scrollTop = modelExclusionUi.panelScrollTop;
    if (list) list.scrollTop = modelExclusionUi.scrollTop;
    if (details) details.open = modelExclusionUi.dropdownOpen;
  });
}

function makePillToggle(
  checked: boolean,
  onChange: (next: boolean) => void,
  ariaLabel: string,
): HTMLButtonElement {
  const btn = el('button', 'settings-switch') as HTMLButtonElement;
  btn.type = 'button';
  btn.setAttribute('role', 'switch');
  btn.setAttribute('aria-checked', checked ? 'true' : 'false');
  btn.setAttribute('aria-label', ariaLabel);
  btn.classList.toggle('on', checked);
  btn.appendChild(el('span', 'settings-switch-knob'));
  btn.addEventListener('click', () => {
    const next = btn.getAttribute('aria-checked') !== 'true';
    btn.setAttribute('aria-checked', next ? 'true' : 'false');
    btn.classList.toggle('on', next);
    const anchors = nextSettingsScrollAnchors(modelExclusionUi, {
      panelScrollTop: modelExclusionUi.panelScrollTop,
      scrollTop: modelExclusionUi.scrollTop,
      dropdownOpen: modelExclusionUi.dropdownOpen,
    });
    modelExclusionUi.panelScrollTop = anchors.panelScrollTop;
    modelExclusionUi.scrollTop = anchors.scrollTop;
    modelExclusionUi.dropdownOpen = anchors.dropdownOpen;
    onChange(next);
  });
  return btn;
}

function fmtSpendUsd(usd: number): string {
  return `$${(Number.isFinite(usd) ? usd : 0).toFixed(2)}`;
}

/** Paint the Estimated Spend card rows (also used for live spend:state patches). */
function paintSpendCard(
  card: HTMLElement,
  spend: import('../src/spendLedger').SpendView,
): void {
  card.innerHTML = '';
  const allRow = el('div', 'spend-row');
  allRow.append(
    el('span', 'spend-label', 'This month (all workspaces)'),
    el('span', 'spend-value', fmtSpendUsd(spend.totalUsd)),
  );
  card.appendChild(allRow);
  if (spend.workspaceUsd != null) {
    const wsRow = el('div', 'spend-row');
    wsRow.append(
      el('span', 'spend-label', 'This month (this workspace)'),
      el('span', 'spend-value', fmtSpendUsd(spend.workspaceUsd)),
    );
    card.appendChild(wsRow);
  }
  const metaBits = [spend.resetsLabel];
  if (spend.lastMonthLabel && spend.lastMonthTotalUsd != null) {
    metaBits.push(`${spend.lastMonthLabel}: ${fmtSpendUsd(spend.lastMonthTotalUsd)}`);
  }
  card.appendChild(el('div', 'spend-meta', metaBits.join(' · ')));
  const foot = el('div', 'spend-foot');
  foot.appendChild(
    el('span', 'spend-note', 'Estimated from verified models-guide.md rates.'),
  );
  const reset = el('button', 'spend-reset', 'Reset') as HTMLButtonElement;
  reset.type = 'button';
  reset.title = 'Clear monthly totals (session costs are kept)';
  reset.addEventListener('click', () => {
    if (reset.dataset.armed !== '1') {
      reset.dataset.armed = '1';
      reset.textContent = 'Sure?';
      window.setTimeout(() => {
        reset.dataset.armed = '';
        reset.textContent = 'Reset';
      }, 3000);
      return;
    }
    reset.dataset.armed = '';
    reset.textContent = 'Reset';
    post({ type: 'settings:action', op: 'resetSpend' });
  });
  foot.appendChild(reset);
  card.appendChild(foot);
}

function renderSettingsPanel(): void {
  captureSettingsScroll();
  settingsPanel.innerHTML = '';
  if (!state.settingsOpen) return;

  settingsPanel.classList.add('settings-drawer');

  const head = el('div', 'panel-head settings-drawer-head');
  const headLeft = el('div', 'settings-drawer-head-left');
  const back = el('button', 'settings-back-btn') as HTMLButtonElement;
  back.type = 'button';
  back.title = 'Back';
  back.setAttribute('aria-label', 'Back');
  back.innerHTML = ICONS.back;
  const closePanel = () => {
    state.settingsOpen = false;
    renderPanels();
  };
  back.addEventListener('click', closePanel);
  headLeft.append(back, el('span', 'settings-drawer-title', 'Settings'));
  const close = iconBtn('Close', ICONS.close);
  close.addEventListener('click', closePanel);
  head.append(headLeft, close);
  settingsPanel.appendChild(head);

  const body = el('div', 'panel-list settings-form');
  const settings = state.settings;
  if (!settings) {
    body.appendChild(el('div', 'panel-empty', 'Loading settings…'));
    settingsPanel.appendChild(body);
    return;
  }

  const projectWarn = settings.projectConfigWarning || state.mcpWarning;
  if (projectWarn) {
    body.appendChild(el('div', 'panel-warn muted', projectWarn));
  }

  // ── ESTIMATED SPEND ──────────────────────────────────────────────────────
  body.appendChild(el('div', 'settings-section-title', 'Estimated Spend'));
  const spendBlock = el('div', 'settings-block');
  const spendCard = el('div', 'spend-card') as HTMLDivElement;
  spendCard.id = 'spend-card';
  if (state.spendView) {
    paintSpendCard(spendCard, state.spendView);
  } else {
    spendCard.appendChild(el('div', 'settings-note', 'Loading spend…'));
  }
  spendBlock.appendChild(spendCard);
  body.appendChild(spendBlock);

  // ── GENERAL ──────────────────────────────────────────────────────────────
  body.appendChild(el('div', 'settings-section-title', 'General'));

  const restartBlock = el('div', 'settings-block');
  const restartRow = el('div', 'settings-row settings-row-inline');
  restartRow.appendChild(el('label', 'settings-label', 'Auggie CLI'));
  const restartCli = el('button', 'pill-btn', 'Restart Auggie CLI') as HTMLButtonElement;
  restartCli.type = 'button';
  restartCli.title = 'Restart auggie in every tab and reload MCP servers';
  restartCli.addEventListener('click', () => post({ type: 'agent:restartAll' }));
  restartRow.appendChild(restartCli);
  restartBlock.appendChild(restartRow);
  restartBlock.appendChild(
    el('div', 'settings-note', 'Reloads MCP servers from settings in every open tab.'),
  );
  body.appendChild(restartBlock);

  const fontBlock = el('div', 'settings-block');
  const fontRow = el('div', 'settings-row settings-row-inline');
  fontRow.appendChild(el('label', 'settings-label', 'Chat text size'));
  const fontStepper = el('div', 'font-stepper');
  const fontMinus = el('button', 'step-btn', '−') as HTMLButtonElement;
  fontMinus.type = 'button';
  fontMinus.title = 'Decrease chat font size';
  const fontValue = el('span', 'value', `${clampChatFontSize(state.chatFontSize)}px`);
  const fontPlus = el('button', 'step-btn', '+') as HTMLButtonElement;
  fontPlus.type = 'button';
  fontPlus.title = 'Increase chat font size';
  const fontReset = el('button', 'reset-btn', 'Reset') as HTMLButtonElement;
  fontReset.type = 'button';
  fontReset.title = 'Reset to 12.5px';
  const commitFont = (next: number) => {
    const px = applyChatFontSize(next);
    fontValue.textContent = `${px}px`;
    if (state.settings) state.settings = { ...state.settings, chatFontSize: px };
    post({ type: 'settings:action', op: 'setChatFontSize', value: px });
  };
  fontMinus.addEventListener('click', () =>
    commitFont(nudgeChatFontSize(state.chatFontSize, -CHAT_FONT_SIZE_STEP)),
  );
  fontPlus.addEventListener('click', () =>
    commitFont(nudgeChatFontSize(state.chatFontSize, CHAT_FONT_SIZE_STEP)),
  );
  fontReset.addEventListener('click', () => commitFont(CHAT_FONT_SIZE_DEFAULT));
  fontStepper.append(fontMinus, fontValue, fontPlus, fontReset);
  fontRow.appendChild(fontStepper);
  fontBlock.appendChild(fontRow);
  fontBlock.appendChild(
    el(
      'div',
      'settings-note',
      'Applies to assistant replies, user messages, and the composer (10–18px).',
    ),
  );
  body.appendChild(fontBlock);

  const modelRow = el('div', 'settings-row settings-row-inline');
  modelRow.appendChild(el('label', 'settings-label', 'Default model'));
  const modelSel = el('select', 'settings-select settings-select-compact') as HTMLSelectElement;
  modelSel.setAttribute('aria-label', 'Default model');
  const settingsCatalog = liveModels();
  if (!settingsCatalog.length) {
    const opt = el('option', '', 'Loading models…') as HTMLOptionElement;
    opt.value = '';
    opt.disabled = true;
    modelSel.appendChild(opt);
    modelSel.disabled = true;
  } else {
    const autoGroup = document.createElement('optgroup');
    autoGroup.label = 'Auto';
    for (const profile of AUTO_PROFILE_OPTIONS) {
      const opt = el('option', '', profile.label) as HTMLOptionElement;
      opt.value = profile.id;
      autoGroup.appendChild(opt);
    }
    modelSel.appendChild(autoGroup);
    const manualGroup = document.createElement('optgroup');
    manualGroup.label = 'Models';
    for (const model of settingsCatalog) {
      const opt = el('option', '', model.label || model.id) as HTMLOptionElement;
      opt.value = model.id;
      manualGroup.appendChild(opt);
    }
    modelSel.appendChild(manualGroup);
    const want = settings.autoRouterDefault || settings.defaultModel || '';
    const preferred =
      (want && (isAutoProfileId(want) || settingsCatalog.some((m) => m.id === want)) && want) ||
      (state.defaultModelId &&
        (isAutoProfileId(state.defaultModelId) ||
          settingsCatalog.some((m) => m.id === state.defaultModelId)) &&
        state.defaultModelId) ||
      settingsCatalog[0]?.id ||
      '';
    modelSel.value = preferred;
  }
  modelSel.addEventListener('change', () => {
    if (state.settings) {
      state.settings = {
        ...state.settings,
        defaultModel: modelSel.value,
        autoRouterDefault: isAutoProfileId(modelSel.value) ? modelSel.value : '',
      };
    }
    post({ type: 'settings:action', op: 'setDefaultModel', value: modelSel.value });
    renderSettingsPanel();
  });
  modelRow.appendChild(modelSel);
  body.appendChild(modelRow);

  const effortRow = el('div', 'settings-row settings-row-inline');
  effortRow.appendChild(el('label', 'settings-label', 'Thinking'));
  const defaultIsAuto = isAutoProfileId(modelSel.value);
  if (defaultIsAuto) {
    const pill = el('span', 'settings-status-pill', 'Auto');
    pill.title =
      'Managed by Auto when Default Model is an Auto profile. Switching back to a manual default re-enables effort selection.';
    effortRow.appendChild(pill);
  } else {
    const effortSel = el('select', 'settings-select settings-select-compact') as HTMLSelectElement;
    effortSel.setAttribute('aria-label', 'Default thinking effort');
    effortSel.title = 'Default thinking effort';
    const selectedModel =
      state.models.find((m) => m.id === modelSel.value) ||
      state.models.find((m) => m.id === settings.defaultModel);
    const modelLevels = (selectedModel?.effortLevels || [])
      .map((v) => v.trim().toLowerCase())
      .filter(Boolean);
    const effortOptions = SETTINGS_EFFORT_OPTIONS.filter((level) =>
      modelLevels.length ? modelLevels.includes(level) : true,
    );
    const efforts: string[] = effortOptions.length
      ? [...effortOptions]
      : [...SETTINGS_EFFORT_OPTIONS];
    for (const level of efforts) {
      const opt = el('option', '', level) as HTMLOptionElement;
      opt.value = level;
      effortSel.appendChild(opt);
    }
    const wantEffort = (settings.defaultEffort || '').trim().toLowerCase();
    effortSel.value = efforts.includes(wantEffort)
      ? wantEffort
      : efforts.includes('medium')
        ? 'medium'
        : efforts[0] || 'medium';
    effortSel.addEventListener('change', () => {
      post({ type: 'settings:action', op: 'setDefaultEffort', value: effortSel.value });
    });
    effortRow.appendChild(effortSel);
  }
  body.appendChild(effortRow);

  const permBlock = el('div', 'settings-block');
  const permRow = el('div', 'settings-row settings-row-inline');
  permRow.appendChild(el('label', 'settings-label', 'Permissions'));
  const seg = el('div', 'settings-segmented');
  seg.setAttribute('role', 'radiogroup');
  seg.setAttribute('aria-label', 'Default permission mode');
  const activePreset = (settings.permissionPreset || 'assisted') as PermissionPreset;
  for (const segment of PERMISSION_SEGMENTS) {
    const btn = el('button', 'settings-segment', segment.label) as HTMLButtonElement;
    btn.type = 'button';
    btn.dataset.preset = segment.id;
    btn.setAttribute('role', 'radio');
    btn.setAttribute('aria-checked', segment.id === activePreset ? 'true' : 'false');
    btn.classList.toggle('active', segment.id === activePreset);
    btn.addEventListener('click', () => {
      if (segment.id === activePreset) return;
      const anchors = nextSettingsScrollAnchors(modelExclusionUi, {
        panelScrollTop: body.scrollTop,
      });
      modelExclusionUi.panelScrollTop = anchors.panelScrollTop;
      if (state.settings) {
        state.settings = { ...state.settings, permissionPreset: segment.id };
      }
      state.permissionPreset = segment.id;
      for (const sibling of seg.querySelectorAll('button.settings-segment')) {
        const elBtn = sibling as HTMLButtonElement;
        const on = elBtn.dataset.preset === segment.id;
        elBtn.classList.toggle('active', on);
        elBtn.setAttribute('aria-checked', on ? 'true' : 'false');
      }
      post({
        type: 'settings:action',
        op: 'setPermissionPreset',
        value: segment.id,
      });
    });
    seg.appendChild(btn);
  }
  permRow.appendChild(seg);
  permBlock.appendChild(permRow);
  permBlock.appendChild(
    el(
      'div',
      'settings-note',
      'Hard deny rules in Augment settings always apply, even in Autopilot.',
    ),
  );
  body.appendChild(permBlock);

  // ── BEHAVIOR ─────────────────────────────────────────────────────────────
  body.appendChild(el('div', 'settings-section-title', 'Behavior'));

  const compactRow = el('div', 'settings-row settings-row-inline');
  compactRow.appendChild(el('label', 'settings-label', 'Auto-compact context'));
  compactRow.appendChild(
    makePillToggle(Boolean(settings.compactionEnabled), (next) => {
      if (state.settings) state.settings = { ...state.settings, compactionEnabled: next };
      post({ type: 'settings:action', op: 'setCompaction', value: next });
    }, 'Auto-compact context'),
  );
  body.appendChild(compactRow);

  const stickyRow = el('div', 'settings-row settings-row-inline');
  stickyRow.appendChild(el('label', 'settings-label', 'Follow-up cache stickiness'));
  stickyRow.appendChild(
    makePillToggle(
      (settings.routerStickyFollowUps ?? settings.routerStickiness) !== false,
      (next) => {
        if (state.settings) {
          state.settings = {
            ...state.settings,
            routerStickyFollowUps: next,
            routerStickiness: next,
          };
        }
        post({ type: 'settings:action', op: 'setRouterStickyFollowUps', value: next });
      },
      'Follow-up cache stickiness',
    ),
  );
  body.appendChild(stickyRow);

  const include500k = Boolean(
    settings.routerInclude500k ?? settings.routerIncludeLongContext,
  );
  const longCtxRow = el('div', 'settings-row settings-row-inline');
  longCtxRow.appendChild(el('label', 'settings-label', 'Include 500k in Auto'));
  longCtxRow.appendChild(
    makePillToggle(include500k, (next) => {
      if (state.settings) {
        state.settings = {
          ...state.settings,
          routerInclude500k: next,
          routerIncludeLongContext: next,
        };
      }
      renderExcludeList();
      post({ type: 'settings:action', op: 'setRouterInclude500k', value: next });
    }, 'Include 500k long-context in Auto'),
  );
  body.appendChild(longCtxRow);

  // ── ENABLED PROVIDERS & MODELS ───────────────────────────────────────────
  body.appendChild(el('div', 'settings-section-title', 'Enabled providers and models'));
  body.appendChild(
    el(
      'div',
      'settings-note',
      'Auto picks a concrete model per turn from the live ACP catalog.',
    ),
  );

  const vendorPills = el('div', 'router-vendor-pills');
  vendorPills.id = 'router-vendor-pills';
  const catalogModels = liveModels();
  const healed = normalizeExclusions(
    settings.routerExcludedVendors,
    settings.routerExcludedModels,
    catalogModels,
  );
  const excludedVendors = new Set(healed.excludedVendors);
  const excludedModelKeys = new Set(healed.excludedModels);
  const showPrism = catalogHasPrism(catalogModels);
  const vendorPillsList = ROUTER_VENDOR_PILLS.filter(
    (v) => v.id !== 'prism' || showPrism,
  );

  const syncLocalSets = (vendors: string[], models: string[]): void => {
    excludedVendors.clear();
    for (const v of vendors) excludedVendors.add(v);
    excludedModelKeys.clear();
    for (const k of models) excludedModelKeys.add(k);
  };

  const paintVendorChip = (pill: HTMLButtonElement): void => {
    const id = pill.dataset.vendorId || '';
    const progress = vendorExclusionProgress(
      id,
      [...excludedVendors],
      [...excludedModelKeys],
      catalogModels,
    );
    const isExcluded = progress.vendorExcluded;
    const isPrism = id === 'prism';
    pill.classList.toggle('excluded', isExcluded);
    pill.classList.toggle('enabled', !isExcluded && !isPrism);
    pill.classList.toggle('partial', progress.partial);
    pill.classList.toggle('prism', isPrism);
    pill.setAttribute('aria-pressed', isExcluded ? 'true' : 'false');
    const base = vendorPillsList.find((v) => v.id === id)?.label || id;
    const label =
      progress.partial && progress.total > 0
        ? `${base} (${progress.excludedCount}/${progress.total})`
        : base;
    pill.textContent = label;
    if (isPrism) {
      pill.title = 'Manual picker only';
    } else if (isExcluded) {
      pill.title = `${base} is excluded — click to enable all`;
    } else if (progress.partial) {
      pill.title = `${base} partially excluded — click to exclude all`;
    } else {
      pill.title = `${base} is enabled — click to exclude`;
    }
  };

  const paintVendorPills = (): void => {
    for (const pill of vendorPills.querySelectorAll(
      'button.router-vendor-pill',
    ) as NodeListOf<HTMLButtonElement>) {
      paintVendorChip(pill);
    }
  };

  const updateExcludeSummary = (): void => {
    const label = settingsPanel.querySelector(
      'details.router-model-exclude > summary .settings-exclude-label',
    );
    const summary = settingsPanel.querySelector(
      'details.router-model-exclude > summary',
    ) as HTMLElement | null;
    const text = formatExcludedModelsSummary(excludedModelKeys.size);
    if (label) {
      label.textContent = text;
    } else if (summary) {
      // Never leave <summary> blank — restore full labeled title.
      summary.textContent = text;
    }
    const reset = settingsPanel.querySelector(
      '#router-exclude-reset',
    ) as HTMLButtonElement | null;
    if (reset) {
      const hasExclusions = excludedVendors.size > 0 || excludedModelKeys.size > 0;
      reset.disabled = !hasExclusions;
      reset.classList.toggle('disabled', !hasExclusions);
    }
  };

  const paintCountNote = (): void => {
    const note = settingsPanel.querySelector('#router-auto-count-note');
    if (!note || !state.settings) return;
    const count = state.settings.allowedAutoCandidateCount;
    if (typeof count !== 'number') {
      note.textContent = '';
      return;
    }
    note.textContent =
      count > 0
        ? `Auto can use ${count} model${count === 1 ? '' : 's'}.`
        : state.settings.routerBlockedReason ||
          'Auto has no eligible models with the current exclusions.';
  };

  const excludeList = el('div', 'router-exclude-list');

  const applyExclusionLocally = (next: {
    excludedVendors: string[];
    excludedModels: string[];
  }): void => {
    const normalized = normalizeExclusions(
      next.excludedVendors,
      next.excludedModels,
      catalogModels,
    );
    syncLocalSets(normalized.excludedVendors, normalized.excludedModels);
    modelExclusionUi.pendingVendors = normalized.excludedVendors;
    modelExclusionUi.pendingModels = normalized.excludedModels;
    const anchors = nextSettingsScrollAnchors(modelExclusionUi, {
      panelScrollTop: body.scrollTop,
      scrollTop: excludeList.scrollTop,
      dropdownOpen: true,
    });
    modelExclusionUi.dropdownOpen = anchors.dropdownOpen;
    modelExclusionUi.scrollTop = anchors.scrollTop;
    modelExclusionUi.panelScrollTop = anchors.panelScrollTop;
    if (state.settings) {
      state.settings = {
        ...state.settings,
        routerExcludedVendors: normalized.excludedVendors,
        routerExcludedModels: normalized.excludedModels,
      };
    }
    paintVendorPills();
    updateExcludeSummary();
    renderExcludeList();
    paintCountNote();
    renderModelOptions();
  };

  for (const vendor of vendorPillsList) {
    const pill = el('button', 'router-vendor-pill') as HTMLButtonElement;
    pill.type = 'button';
    pill.dataset.vendorId = vendor.id;
    paintVendorChip(pill);
    pill.addEventListener('click', () => {
      const excluding = !excludedVendors.has(vendor.id);
      const next = toggleVendorExclusion(
        vendor.id,
        excluding,
        [...excludedVendors],
        [...excludedModelKeys],
        catalogModels,
      );
      applyExclusionLocally(next);
      post({
        type: 'settings:action',
        op: 'toggleRouterExcludedVendor',
        vendorId: vendor.id,
        excluded: excluding,
      });
    });
    vendorPills.appendChild(pill);
  }
  body.appendChild(vendorPills);

  const excludeBlock = el('div', 'settings-exclude-block');
  const excludeBar = el('div', 'settings-exclude-bar');
  const excludeDetails = document.createElement('details');
  excludeDetails.className = 'router-model-exclude';
  excludeDetails.open = modelExclusionUi.dropdownOpen;
  const excludeSummary = document.createElement('summary');
  const chev = el('span', 'settings-exclude-chev');
  chev.innerHTML = chevronIcon(modelExclusionUi.dropdownOpen);
  const excludeLabel = el(
    'span',
    'settings-exclude-label',
    formatExcludedModelsSummary(excludedModelKeys.size),
  );
  excludeSummary.append(chev, excludeLabel);
  excludeDetails.appendChild(excludeSummary);
  excludeDetails.addEventListener('toggle', () => {
    modelExclusionUi.dropdownOpen = excludeDetails.open;
    chev.innerHTML = chevronIcon(excludeDetails.open);
  });

  const resetBtn = el('button', 'settings-link-btn', 'Reset') as HTMLButtonElement;
  resetBtn.type = 'button';
  resetBtn.id = 'router-exclude-reset';
  resetBtn.title = 'Clear all vendor and model exclusions';
  const hasExclusions = excludedVendors.size > 0 || excludedModelKeys.size > 0;
  resetBtn.disabled = !hasExclusions;
  resetBtn.classList.toggle('disabled', !hasExclusions);
  resetBtn.addEventListener('click', (ev) => {
    ev.preventDefault();
    ev.stopPropagation();
    applyExclusionLocally({ excludedVendors: [], excludedModels: [] });
    if (state.settings) {
      state.settings = {
        ...state.settings,
        allowedAutoCandidateCount: undefined,
        routerBlockedReason: undefined,
      };
    }
    post({ type: 'settings:action', op: 'resetRouterExclusions' });
  });
  excludeBar.append(excludeDetails, resetBtn);
  // Place summary+reset on one row: wrap details summary area with flex bar.
  excludeBlock.appendChild(excludeBar);

  const excludeSearch = el('input', 'settings-select') as HTMLInputElement;
  excludeSearch.type = 'search';
  excludeSearch.placeholder = 'Filter models';
  excludeDetails.appendChild(excludeSearch);

  const renderExcludeList = (): void => {
    const keepScroll = excludeList.scrollTop || modelExclusionUi.scrollTop;
    excludeList.innerHTML = '';
    const q = excludeSearch.value.trim().toLowerCase();
    if (!catalogModels.length) {
      excludeList.appendChild(
        el('div', 'settings-note', 'Waiting for live ACP model catalog…'),
      );
      return;
    }
    for (const model of catalogModels) {
      const hay = `${model.label || ''} ${model.id}`.toLowerCase();
      if (q && !hay.includes(q)) continue;
      const key = normalizeModelId(model.id);
      const vendor = exclusionVendorForModel(model);
      const vendorExcluded = vendor !== 'other' && excludedVendors.has(vendor);
      const modelExcluded = excludedModelKeys.has(key);
      const effectivelyExcluded = modelExcluded || vendorExcluded;
      const prism = isPrismModel(model.id, model.label);
      const longCtxOff =
        is500kVariant(model) &&
        !(state.settings?.routerInclude500k ?? state.settings?.routerIncludeLongContext);
      const unreviewed = Boolean(state.settings?.unreviewedModels?.includes(model.id));

      const row = el('label', 'router-exclude-row');
      row.classList.toggle('is-excluded', effectivelyExcluded);
      row.classList.toggle('via-vendor', vendorExcluded && !modelExcluded);
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.checked = effectivelyExcluded;
      cb.disabled = longCtxOff;
      row.classList.toggle('is-unavailable', longCtxOff);
      cb.dataset.modelId = key;
      cb.setAttribute('aria-label', `Exclude ${model.label || model.id}`);
      cb.addEventListener('change', () => {
        const excluding = cb.checked;
        const next = toggleModelExclusion(
          key,
          excluding,
          [...excludedVendors],
          [...excludedModelKeys],
          catalogModels,
        );
        applyExclusionLocally(next);
        post({
          type: 'settings:action',
          op: 'toggleRouterExcludedModel',
          modelId: key,
          excluded: excluding,
        });
      });
      row.appendChild(cb);
      const text = el('span', 'router-exclude-text');
      const name = document.createElement('span');
      name.className = 'router-exclude-name';
      name.textContent = model.label || model.id;
      if (effectivelyExcluded) name.classList.add('struck');
      text.appendChild(name);
      row.appendChild(text);

      const meta = document.createElement('span');
      meta.className = 'router-exclude-meta';
      if (vendorExcluded && !modelExcluded) {
        meta.textContent = `Excluded via ${vendorLabel(vendor)}`;
      } else if (prism) {
        meta.textContent = 'Manual only (not used by Auto)';
      } else if (longCtxOff) {
        meta.textContent = 'Requires "Include 500k" toggle';
      } else if (unreviewed) {
        meta.textContent = 'New / Unreviewed (Auto off)';
      }
      if (meta.textContent) text.appendChild(meta);
      excludeList.appendChild(row);
    }
    excludeList.scrollTop = keepScroll;
  };
  excludeSearch.addEventListener('input', renderExcludeList);
  updateExcludeSummary();
  renderExcludeList();
  excludeDetails.appendChild(excludeList);

  excludeDetails.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape') {
      excludeDetails.open = false;
      modelExclusionUi.dropdownOpen = false;
      chev.innerHTML = ICONS.chevronRight;
    }
  });
  body.appendChild(excludeBlock);

  const countNote = el('div', 'settings-note');
  countNote.id = 'router-auto-count-note';
  if (typeof settings.allowedAutoCandidateCount === 'number') {
    countNote.textContent =
      settings.allowedAutoCandidateCount > 0
        ? `Auto can use ${settings.allowedAutoCandidateCount} model${settings.allowedAutoCandidateCount === 1 ? '' : 's'}.`
        : settings.routerBlockedReason ||
          'Auto has no eligible models with the current exclusions.';
  }
  body.appendChild(countNote);

  // ── AUGGIE CLI ───────────────────────────────────────────────────────────
  body.appendChild(el('div', 'settings-section-title', 'Auggie CLI'));
  const cliCard = el('div', 'settings-cli-card');
  cliCard.id = 'cli-version-row';
  const cliLeft = el('div', 'cli-status');
  const cliDot = el('span', 'cli-status-dot');
  cliDot.classList.toggle('update', Boolean(settings.cliUpdateAvailable));
  cliDot.classList.toggle('warn', Boolean(settings.cliCheckFailed));
  cliDot.classList.toggle(
    'ok',
    !settings.cliUpdateAvailable && !settings.cliCheckFailed,
  );
  const cliText = el(
    'span',
    'cli-status-text',
    formatCliStatusLine({
      installedVersion: settings.cliInstalledVersion,
      updateAvailable: settings.cliUpdateAvailable,
      latestVersion: settings.cliLatestVersion,
      checkFailed: settings.cliCheckFailed,
    }),
  );
  cliLeft.append(cliDot, cliText);
  const cliActions = el('div', 'settings-cli-actions');
  cliActions.id = 'cli-version-actions';
  const actionBtn = el('button', 'settings-outline-btn') as HTMLButtonElement;
  actionBtn.type = 'button';
  actionBtn.id = 'cli-update-btn';
  paintCliActionButton(actionBtn, settings);
  // Read the op at click time: in-place patches repaint the button.
  actionBtn.addEventListener('click', () => {
    post({
      type: 'settings:action',
      op: actionBtn.dataset.op === 'updateCli' ? 'updateCli' : 'checkCliUpdate',
    });
  });
  cliActions.append(actionBtn);
  if (settings.cliShowUpdateBadge && settings.cliLatestVersion) {
    const dismiss = el('button', 'settings-link-btn muted', 'Dismiss') as HTMLButtonElement;
    dismiss.type = 'button';
    dismiss.title = `Hide the update badge for v${settings.cliLatestVersion} this session`;
    dismiss.addEventListener('click', () => {
      post({
        type: 'settings:action',
        op: 'dismissCliUpdate',
        value: settings.cliLatestVersion,
      });
    });
    cliActions.appendChild(dismiss);
  }
  cliCard.append(cliLeft, cliActions);
  body.appendChild(cliCard);

  // ── PERMISSIONS & INDEX ──────────────────────────────────────────────────
  body.appendChild(el('div', 'settings-section-title', 'Permissions and index'));
  if (!settings.toolPermissions.length) {
    body.appendChild(el('div', 'settings-note', 'No tool permission overrides.'));
  } else {
    for (const rule of settings.toolPermissions) {
      const row = el('div', 'settings-perm-row');
      const info = el('div', 'settings-perm-info');
      info.appendChild(el('span', 'settings-perm-name', rule.toolName));
      info.appendChild(
        el('span', 'settings-perm-meta', `${rule.permissionType} · ${rule.source}`),
      );
      row.appendChild(info);
      if (rule.removable) {
        const del = el('button', 'settings-link-btn muted', 'Remove') as HTMLButtonElement;
        del.type = 'button';
        del.addEventListener('click', () => {
          post({
            type: 'settings:action',
            op: 'deleteLocalPermission',
            toolName: rule.toolName,
          });
        });
        row.appendChild(del);
      }
      body.appendChild(row);
    }
  }

  if (settings.indexingAllowDirs.length) {
    const list = el('ul', 'settings-dirs');
    for (const dir of settings.indexingAllowDirs) {
      list.appendChild(el('li', '', dir));
    }
    body.appendChild(list);
  }

  const fileActions = el('div', 'settings-footer-links');
  const openHome = el('button', 'settings-link-btn', 'settings.json') as HTMLButtonElement;
  openHome.type = 'button';
  openHome.title = 'Open ~/.augment/settings.json';
  openHome.addEventListener('click', () =>
    post({ type: 'settings:action', op: 'openHomeSettings' }),
  );
  const openLocal = el('button', 'settings-link-btn', 'settings.local.json') as HTMLButtonElement;
  openLocal.type = 'button';
  openLocal.title = 'Open .augment/settings.local.json';
  openLocal.addEventListener('click', () =>
    post({ type: 'settings:action', op: 'openLocalSettings' }),
  );
  fileActions.append(openHome, openLocal);
  body.appendChild(fileActions);

  settingsPanel.appendChild(body);
  restoreSettingsScroll();
}

function renderPanels(): void {
  btnHistory.classList.toggle('active', state.historyOpen);
  btnMcp.classList.toggle('active', state.mcpOpen);
  btnSettings.classList.toggle('active', state.settingsOpen);
  historyPanel.classList.toggle('open', state.historyOpen);
  mcpPanel.classList.toggle('open', state.mcpOpen);
  settingsPanel.classList.toggle('open', state.settingsOpen);
  historyPanel.innerHTML = '';
  mcpPanel.innerHTML = '';

  if (state.settingsOpen) {
    renderSettingsPanel();
  } else {
    settingsPanel.innerHTML = '';
  }

  if (state.historyOpen) {
    historyPanel.classList.add('history-drawer');
    const head = el('div', 'panel-head history-drawer-head');
    const headLeft = el('div', 'settings-drawer-head-left');
    const back = el('button', 'settings-back-btn') as HTMLButtonElement;
    back.type = 'button';
    back.title = 'Back';
    back.setAttribute('aria-label', 'Back');
    back.innerHTML = ICONS.back;
    const closeHistory = () => {
      state.historyOpen = false;
      renderPanels();
    };
    back.addEventListener('click', closeHistory);
    headLeft.append(back, el('span', 'settings-drawer-title', 'Sessions'));
    const close = iconBtn('Close', ICONS.close);
    close.addEventListener('click', closeHistory);
    head.append(headLeft, close);
    historyPanel.appendChild(head);

    const filterWrap = el('div', 'history-filter-bar');
    const filterInput = el('input', 'history-filter-input') as HTMLInputElement;
    filterInput.type = 'search';
    filterInput.placeholder = 'Filter sessions';
    filterInput.setAttribute('aria-label', 'Filter sessions');
    filterInput.value = historyFilterQuery;
    filterWrap.appendChild(filterInput);
    historyPanel.appendChild(filterWrap);

    const list = el('div', 'panel-list history-list');
    const renderHistoryList = (): void => {
      list.innerHTML = '';
      const historyThreads = filterHistoryThreads(state.threads, historyFilterQuery);
      if (!historyThreads.length) {
        list.appendChild(
          el(
            'div',
            'panel-empty',
            historyFilterQuery.trim()
              ? 'No sessions match this filter.'
              : 'No chats yet. Click + on the tabs bar to start one.',
          ),
        );
        return;
      }
      for (const thread of historyThreads) {
        const item = el(
          'div',
          `history-item${thread.id === state.activeThreadId ? ' active' : ''}`,
        );
        item.tabIndex = 0;
        item.setAttribute('role', 'button');
        const main = el('div', 'history-main');
        const titleRow = el('span', 'history-title-row');
        titleRow.appendChild(el('span', 'history-title', thread.title || 'New chat'));
        if (thread.botName || thread.botId) {
          const badge = el('span', 'bot-pill history-bot-badge', `◈ ${thread.botName || thread.botId}`);
          badge.title = `Bot session${thread.botName ? ` — ${thread.botName}` : ''}`;
          titleRow.appendChild(badge);
        }
        main.appendChild(titleRow);
        main.appendChild(el('span', 'history-time', relativeTime(thread.updatedAt)));
        main.appendChild(el('span', 'history-sub', formatHistoryMeta(thread)));
        const rowActions = el('div', 'history-actions');
        const fork = iconBtn('Fork session', ICONS.fork);
        fork.classList.add('icon-fill');
        fork.addEventListener('click', (e) => {
          e.stopPropagation();
          post({
            type: 'session:action',
            op: 'fork',
            sessionId: thread.nativeSessionId || thread.id,
          });
        });
        const rename = iconBtn('Rename', ICONS.rename);
        rename.addEventListener('click', (e) => {
          e.stopPropagation();
          post({ type: 'thread:action', op: 'rename', threadId: thread.id });
        });
        const del = iconBtn('Delete', ICONS.trash);
        del.addEventListener('click', (e) => {
          e.stopPropagation();
          post({ type: 'thread:action', op: 'delete', threadId: thread.id });
        });
        rowActions.append(fork, rename, del);
        item.append(main, rowActions);
        const openThread = () => {
          paintThread(thread);
          state.historyOpen = false;
          renderPanels();
          post({ type: 'session:action', op: 'resume', sessionId: thread.id });
        };
        main.addEventListener('click', openThread);
        item.addEventListener('keydown', (e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            openThread();
          }
        });
        list.appendChild(item);
      }
    };
    filterInput.addEventListener('input', () => {
      historyFilterQuery = filterInput.value;
      renderHistoryList();
    });
    renderHistoryList();
    historyPanel.appendChild(list);
  } else {
    historyPanel.classList.remove('history-drawer');
  }

  if (state.mcpOpen) {
    const head = el('div', 'panel-head');
    head.appendChild(el('span', '', 'MCP'));
    const close = iconBtn('Close', ICONS.close);
    close.addEventListener('click', () => {
      state.mcpOpen = false;
      renderPanels();
    });
    head.appendChild(close);
    mcpPanel.appendChild(head);
    const list = el('div', 'panel-list');
    const actionsRow = el('div', 'mcp-actions');
    const openCfg = el('button', 'text-btn', 'Open config') as HTMLButtonElement;
    const reload = el('button', 'text-btn', 'Reload') as HTMLButtonElement;
    openCfg.type = 'button';
    reload.type = 'button';
    openCfg.addEventListener('click', () => post({ type: 'mcp:action', op: 'openConfig' }));
    reload.addEventListener('click', () => post({ type: 'mcp:action', op: 'reloadSession' }));
    actionsRow.append(openCfg, reload);
    list.appendChild(actionsRow);
    if (state.mcpWarning || state.settings?.projectConfigWarning) {
      list.appendChild(
        el(
          'div',
          'panel-warn muted',
          state.mcpWarning || state.settings?.projectConfigWarning || '',
        ),
      );
    }
    if (!state.mcp.length) {
      list.appendChild(
        el(
          'div',
          'panel-empty',
          'No MCP servers configured yet. Add them in ~/.augment/settings.json, then Reload.',
        ),
      );
    } else {
      for (const server of state.mcp) {
        const row = el('div', 'mcp-row');
        // Names + origin + status only — never headers/env.
        const origin = server.origin ? ` · ${server.origin}` : '';
        row.append(
          el('span', '', server.name),
          el('span', 'muted', `${server.status}${origin}`),
        );
        list.appendChild(row);
      }
    }
    mcpPanel.appendChild(list);
  }
}

function showBanner(
  message: string,
  opts?: { openSettings?: boolean; resetExclusions?: boolean },
): void {
  bannerHost.innerHTML = '';
  if (!message.trim()) return;
  const soft =
    /native session resume failed|ui history is unchanged|started a fresh acp session/i.test(
      message,
    );
  const banner = el('div', soft ? 'banner soft' : 'banner');
  banner.appendChild(el('span', '', message));
  if (opts?.openSettings) {
    const open = el('button', 'text-btn', 'Open settings') as HTMLButtonElement;
    open.type = 'button';
    open.addEventListener('click', () => {
      bannerHost.innerHTML = '';
      state.settingsOpen = true;
      state.historyOpen = false;
      state.mcpOpen = false;
      renderPanels();
      post({ type: 'settings:action', op: 'get' });
    });
    banner.appendChild(open);
  }
  if (opts?.resetExclusions) {
    const reset = el('button', 'text-btn', 'Reset exclusions') as HTMLButtonElement;
    reset.type = 'button';
    reset.addEventListener('click', () => {
      bannerHost.innerHTML = '';
      modelExclusionUi.pendingModels = [];
      modelExclusionUi.pendingVendors = [];
      if (state.settings) {
        state.settings = {
          ...state.settings,
          routerExcludedModels: [],
          routerExcludedVendors: [],
        };
      }
      post({ type: 'settings:action', op: 'resetRouterExclusions' });
      if (state.settingsOpen) renderSettingsPanel();
      renderModelOptions();
    });
    banner.appendChild(reset);
  }
  const dismiss = el('button', 'icon-btn') as HTMLButtonElement;
  dismiss.type = 'button';
  dismiss.title = 'Dismiss';
  dismiss.innerHTML = ICONS.close;
  dismiss.addEventListener('click', () => {
    bannerHost.innerHTML = '';
  });
  banner.appendChild(dismiss);
  bannerHost.appendChild(banner);
}

/** Undo optimistic send UI when host aborts before ACP prompt. */
function restoreComposerAfterAbort(text: string): void {
  const last = transcript.querySelector('.msg.user:last-of-type') as HTMLElement | null;
  if (last) {
    const body = last.querySelector('.user-body');
    if (body && body.textContent === text) {
      last.remove();
    }
  }
  if (!transcript.querySelector('.msg')) {
    showEmptyState();
  }
  clearLiveTurn();
  assistantEl = null;
  state.streamPlain = '';
  state.streamTurnId = '';
  textarea.value = text;
  autosize();
  textarea.focus();
}

function closeSuggest(): void {
  suggest.classList.remove('open');
  suggest.innerHTML = '';
  if (openPopoverKind === 'suggest') openPopoverKind = null;
}

function filteredSlashCommands(): import('../src/types').SlashCommandView[] {
  const q = state.slashQuery.trim().toLowerCase();
  const all = state.slashCommands;
  if (!q) return all.slice();
  return all.filter((c) => {
    const hay = `${c.name} ${c.description}`.toLowerCase();
    if (hay.includes(q)) return true;
    let i = 0;
    for (const ch of c.name.toLowerCase()) {
      if (ch === q[i]) i += 1;
      if (i >= q.length) return true;
    }
    return false;
  });
}

function renderSlashMenu(): void {
  slashMenu.innerHTML = '';
  if (!state.slashOpen) {
    slashMenu.classList.remove('open');
    if (openPopoverKind === 'slash') openPopoverKind = null;
    return;
  }
  const filtered = filteredSlashCommands();
  slashMenu.classList.add('open');
  openPopoverKind = 'slash';
  if (!filtered.length) {
    slashMenu.appendChild(el('div', 'slash-empty', 'No matching commands'));
    requestAnimationFrame(() => repositionOpenPopover());
    return;
  }
  const groups: Array<{ key: 'actions' | 'commands'; label: string }> = [
    { key: 'actions', label: 'ACTIONS' },
    { key: 'commands', label: 'COMMANDS & SKILLS' },
  ];
  let flatIndex = 0;
  for (const group of groups) {
    const items = filtered.filter((c) => c.group === group.key);
    if (!items.length) continue;
    const section = el('div', 'slash-section');
    section.appendChild(el('div', 'slash-label', group.label));
    for (const cmd of items) {
      const idx = flatIndex++;
      const item = el('button', `slash-item${idx === state.slashIndex ? ' active' : ''}`) as HTMLButtonElement;
      item.type = 'button';
      const row = el('div', 'slash-row');
      row.appendChild(el('span', 'slash-name', `/${cmd.name}`));
      const tag = el(
        'span',
        `slash-credit ${cmd.creditTag === 'local' ? 'local' : 'llm'}`,
        cmd.creditTag === 'local' ? 'Local' : 'Uses credits',
      );
      row.appendChild(tag);
      item.appendChild(row);
      item.appendChild(el('span', 'slash-desc', cmd.description));
      item.addEventListener('mousedown', (e) => {
        e.preventDefault();
        selectSlashCommand(cmd);
      });
      section.appendChild(item);
    }
    slashMenu.appendChild(section);
  }
  requestAnimationFrame(() => repositionOpenPopover());
}

function selectSlashCommand(cmd: import('../src/types').SlashCommandView): void {
  state.slashOpen = false;
  resetComposerTriggerDismissal();
  renderSlashMenu();
  if (cmd.action === 'refresh-models') {
    textarea.value = `/${cmd.name} `;
    autosize();
    textarea.focus();
    return;
  }
  if (cmd.action === 'worktree') {
    textarea.value = '/worktree ';
    autosize();
    textarea.focus();
    return;
  }
  if (cmd.action) {
    textarea.value = '';
    autosize();
    // Local actions never go through turn:send / ACP.
    post({ type: 'slash:action', action: cmd.action });
    return;
  }
  if (cmd.takesArgs) {
    textarea.value = `/${cmd.name} `;
    autosize();
    textarea.focus();
    return;
  }
  textarea.value = '';
  autosize();
  hideEmptyState();
  pinAndScrollToBottom();
  appendUserMessage(`/${cmd.name}`);
  beginLiveTurn();
  post({
    type: 'turn:send',
    text: `/${cmd.name}`,
    attachedFiles: [],
    manualModel: modelSelect.value || state.manualModel || undefined,
    ...(isAutoProfileId(modelSelect.value) ? {} : { thinkingEffort: state.thinkingEffort }),
  });
}

function renderAttachStrip(): void {
  attachChips.innerHTML = '';
  const legacy = state.attachedPills.map((filePath) => ({
    id: `legacy-${filePath}`,
    name: basename(filePath),
    filePath,
    kind: 'file' as const,
    ephemeral: false,
  }));
  const seen = new Set(state.attachments.map((a) => a.filePath));
  const all = [
    ...state.attachments,
    ...legacy.filter((l) => !seen.has(l.filePath)),
  ];
  const has = all.length > 0;
  attachStrip.classList.toggle('hidden', !has);
  if (!has) return;
  for (const att of all) {
    const pill = el('div', 'attachment-chip attach-chip') as HTMLDivElement;
    pill.dataset.attachId = att.id;
    pill.title = att.filePath;
    const chipIcon = el('span', 'attachment-chip-icon');
    chipIcon.innerHTML = fileKindIcon(att.kind);
    pill.appendChild(chipIcon);
    const nameBtn = el('button', 'attachment-chip-name') as HTMLButtonElement;
    nameBtn.type = 'button';
    nameBtn.textContent = att.name;
    nameBtn.title = `Open ${att.filePath}`;
    nameBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      post({ type: 'openAttachment', filePath: att.filePath });
    });
    pill.appendChild(nameBtn);
    const remove = el('button', 'attachment-chip-remove') as HTMLButtonElement;
    remove.innerHTML = ICONS.close;
    remove.type = 'button';
    remove.setAttribute('aria-label', 'Remove attachment');
    remove.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      state.attachments = state.attachments.filter((a) => a.id !== att.id);
      state.attachedPills = state.attachedPills.filter((f) => f !== att.filePath);
      if (att.ephemeral) {
        post({
          type: 'attachment:remove',
          id: att.id,
          filePath: att.filePath,
          ephemeral: true,
        });
      }
      renderAttachStrip();
    });
    pill.appendChild(remove);
    attachChips.appendChild(pill);
  }
}

function pushStagedAttachment(att: {
  id: string;
  name: string;
  filePath: string;
  kind: 'image' | 'file';
  ephemeral: boolean;
}): void {
  state.attachments = [
    ...state.attachments.filter((a) => a.filePath !== att.filePath && a.id !== att.id),
    att,
  ];
  renderAttachStrip();
}

function renderTerminalBanner(): void {
  const active = state.activeThreadId;
  const show = Boolean(active && state.handedOffTabIds.includes(active));
  terminalBanner.classList.toggle('hidden', !show);
  terminalBannerText.textContent = show
    ? 'Session opened in Terminal · Refresh when done'
    : '';
  terminalRefreshBtn.classList.toggle('hidden', !show);
}

function insertAtMention(token: string): void {
  const value = textarea.value;
  const caret = textarea.selectionStart ?? value.length;
  const trigger = detectComposerTrigger(value, caret);
  const at =
    trigger?.kind === 'mention' ? trigger.start : value.lastIndexOf('@');
  const prefix =
    at >= 0
      ? value.slice(0, at)
      : value.endsWith(' ') || !value
        ? value
        : `${value} `;
  const suffix = at >= 0 ? value.slice(caret) : '';
  textarea.value = `${prefix}@${token} ${suffix}`;
  const nextCaret = `${prefix}@${token} `.length;
  textarea.setSelectionRange(nextCaret, nextCaret);
  resetComposerTriggerDismissal();
  autosize();
  closeSuggest();
  textarea.focus();
}

function insertPickedFiles(files: string[]): void {
  if (!files.length) return;
  for (const filePath of files) {
    const name = basename(filePath);
    pushStagedAttachment({
      id: `pick-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
      name,
      filePath,
      kind: /\.(png|jpe?g|gif|webp|bmp|svg)$/i.test(name) ? 'image' : 'file',
      ephemeral: false,
    });
  }
  closeSuggest();
  textarea.focus();
}

function renderSuggest(
  files: Array<
    | string
    | {
        path: string;
        label?: string;
        detail?: string;
        badge?: string;
        external?: boolean;
      }
  >,
  opts?: { keepOpen?: boolean },
): void {
  // @ menu is files-only (typeahead). Always include Current File / Selection.
  suggest.innerHTML = '';
  const local = el('div', 'suggest-section');
  local.appendChild(el('div', 'suggest-label', 'Context'));
  for (const localOpt of [
    {
      label: 'Current file',
      detail: 'Attach the active editor file',
      op: 'currentFile' as const,
    },
    {
      label: 'Current selection',
      detail: 'Attach the selected lines',
      op: 'currentSelection' as const,
    },
  ]) {
    const item = el('button', 'suggest-item') as HTMLButtonElement;
    item.type = 'button';
    item.title = localOpt.detail;
    const meta = el('div', 'suggest-meta');
    meta.appendChild(el('span', 'suggest-text', localOpt.label));
    meta.appendChild(el('span', 'suggest-detail', localOpt.detail));
    item.appendChild(meta);
    item.addEventListener('mousedown', (e) => {
      e.preventDefault();
      closeSuggest();
      resetComposerTriggerDismissal();
      post({ type: 'attach:quick', op: localOpt.op, tabId: state.activeThreadId });
    });
    local.appendChild(item);
  }
  for (const provider of [
    { label: '@problems', detail: 'Workspace errors and warnings', provider: 'problems' as const },
    { label: '@git', detail: 'Git status and diff summary', provider: 'git' as const },
    { label: '@git:log', detail: 'Recent commits', provider: 'git:log' as const },
    { label: '@terminal', detail: 'Recent task terminal output', provider: 'terminal' as const },
    { label: '@url', detail: 'URL for the agent to fetch', provider: 'url' as const },
  ]) {
    const item = el('button', 'suggest-item') as HTMLButtonElement;
    item.type = 'button';
    item.title = provider.detail;
    const meta = el('div', 'suggest-meta');
    meta.appendChild(el('span', 'suggest-text', provider.label));
    meta.appendChild(el('span', 'suggest-detail', provider.detail));
    item.appendChild(meta);
    item.addEventListener('mousedown', (e) => {
      e.preventDefault();
      closeSuggest();
      resetComposerTriggerDismissal();
      post({ type: 'context:insert', provider: provider.provider });
    });
    local.appendChild(item);
  }
  suggest.appendChild(local);

  if (!files.length && !opts?.keepOpen) {
    // Keep local options visible while streaming results; only close when
    // explicitly dismissed / trigger gone.
  }
  suggest.classList.add('open');
  openPopoverKind = 'suggest';

  if (files.length) {
    const recent = el('div', 'suggest-section');
    recent.appendChild(el('div', 'suggest-label', 'Files'));
    for (const raw of files.slice(0, 20)) {
      const hit =
        typeof raw === 'string'
          ? {
              path: raw,
              label: raw,
              detail: undefined as string | undefined,
              badge: undefined as string | undefined,
            }
          : raw;
      const item = el('button', 'suggest-item') as HTMLButtonElement;
      item.type = 'button';
      item.title = hit.path;
      const meta = el('div', 'suggest-meta');
      meta.appendChild(el('span', 'suggest-text', hit.label || hit.path));
      if (hit.detail && hit.detail !== hit.label) {
        meta.appendChild(el('span', 'suggest-detail', hit.detail));
      }
      item.appendChild(meta);
      if (hit.badge) {
        item.appendChild(el('span', 'suggest-badge', hit.badge));
      }
      item.addEventListener('mousedown', (e) => {
        e.preventDefault();
        insertAtMention(hit.path);
      });
      recent.appendChild(item);
    }
    suggest.appendChild(recent);
  }
  requestAnimationFrame(() => repositionOpenPopover());
}

window.addEventListener('message', (event: MessageEvent<HostToWebviewMessage>) => {
  const incoming = event.data;
  if (incoming?.type === 'plan:entries') {
    planEntriesByTab.set(incoming.tabId, incoming.entries);
    if (incoming.tabId === state.activeThreadId) renderPlanStrip();
    return;
  }
  if (incoming?.type === 'agents:state') {
    agentsRailItems = incoming.agents;
    botsRailItems = incoming.bots ?? [];
    renderAgentsRail();
    renderBotProfile();
    renderReview();
    return;
  }
  if (incoming?.type === 'agents:recent') {
    agentsRecentSessions = incoming.sessions;
    agentsRecentLoaded = true;
    agentsRecentError = incoming.error ? `Could not load recent sessions: ${incoming.error}` : '';
    renderAgentsRail();
    return;
  }
  if (incoming?.type === 'subagent:open') {
    if (incoming.tabId !== state.activeThreadId) {
      pendingSubagentOpen = incoming;
      return;
    }
    pendingSubagentOpen = undefined;
    openSubagentFromRailMessage(incoming);
    return;
  }
  if (incoming?.type === 'view:layout') {
    document.body.classList.toggle('view-panel', incoming.mode === 'panel');
    document.body.classList.toggle('view-sidebar', incoming.mode === 'sidebar');
    btnExpand.hidden = incoming.mode === 'panel';
    renderBotProfile();
    return;
  }
  if (incoming?.type === 'preview:image') {
    if (incoming.tabId && state.activeThreadId && incoming.tabId !== state.activeThreadId) return;
    toolImagesByCall.set(incoming.callId, incoming.images);
    document.querySelectorAll<HTMLElement>(`.step-row-block[data-tool-call-id="${CSS.escape(incoming.callId)}"]`).forEach((block) => {
      const detail = block.querySelector<HTMLElement>('.step-row-detail');
      if (!detail) return;
      detail.querySelector('.tool-image-previews')?.remove();
      appendStepPreviews(detail, { kind: 'other', verb: 'MCP', primary: '', callIds: [incoming.callId], status: 'done', imagePaths: incoming.images.map((image) => image.filePath) });
    });
    return;
  }
  const msg = event.data;
  switch (msg.type) {
    case 'stream:chunk':
      if (!msg.threadId || msg.threadId !== state.activeThreadId) break;
      hideEmptyState();
      if (msg.turnId !== state.streamTurnId) {
        hydrateLiveTurnFromTranscript(msg.turnId);
        if (msg.turnId !== state.streamTurnId) {
          state.streamTurnId = msg.turnId;
          state.streamPlain = '';
          assistantEl = null;
        }
      }
      state.streamPlain += msg.delta;
      scheduleStreamPlain();
      scheduleMarkdown();
      break;
    case 'step:update': {
      if (!msg.threadId || msg.threadId !== state.activeThreadId) break;
      // Never materialize synthetic "requires approval" echoes as step cards.
      if (
        isSyntheticApprovalEcho(msg.label) ||
        isSyntheticApprovalEcho(msg.toolName) ||
        msg.status === 'pending_approval'
      ) {
        break;
      }
      if (msg.turnId && msg.turnId !== state.liveTurnId) {
        state.liveTurnId = msg.turnId;
      }
      if (!state.liveSteps.size) {
        hydrateLiveTurnFromTranscript(msg.turnId);
      }
      const prev = state.liveSteps.get(msg.callId) as StepState | undefined;
      // A brand-new tool invocation seals streamed narration into the turn's
      // activity block — the bubble keeps only the final answer segment.
      if (!prev && msg.turnId && state.streamPlain.trim()) {
        state.liveNotes.push({
          id: `note-${state.liveNotes.length}`,
          text: state.streamPlain.trim(),
          beforeCallId: msg.callId,
        });
        state.streamPlain = '';
        streamPlainPending = false;
        streamMdPending = false;
        if (streamRaf != null) {
          cancelAnimationFrame(streamRaf);
          streamRaf = undefined;
        }
        paintStream(true);
      }
        upsertStep(state.liveSteps, {
        callId: msg.callId,
        status: msg.status,
        label: msg.label || prev?.label || 'Tool',
        command: msg.command ?? prev?.command,
        path: msg.path ?? prev?.path,
        kind: msg.kind ?? prev?.kind ?? 'other',
        toolName: msg.toolName ?? prev?.toolName,
        argsPreview: msg.argsPreview ?? prev?.argsPreview,
        terminalId: msg.terminalId ?? prev?.terminalId,
        needsInteractiveTerminal:
          Boolean(msg.needsInteractiveTerminal) ||
          Boolean(prev?.needsInteractiveTerminal),
        diffCounts: msg.diffCounts ?? prev?.diffCounts,
        subagent: msg.subagent ?? prev?.subagent,
      });
      const updated = state.liveSteps.get(msg.callId) as StepState | undefined;
      if (updated) {
        if (prev?.open) updated.open = prev.open;
        const toolName = msg.toolName ?? prev?.toolName;
        if (toolName) updated.toolName = toolName;
        const argsPreview = msg.argsPreview ?? prev?.argsPreview;
        if (argsPreview) updated.argsPreview = argsPreview;
        const terminalId = msg.terminalId ?? prev?.terminalId;
        if (terminalId) updated.terminalId = terminalId;
        if (msg.subagent) updated.subagent = msg.subagent;
        if (updated.needsInteractiveTerminal && terminalId) {
          state.needsInteractiveTerminalIds[terminalId] = true;
        }
        if (typeof msg.stalledOnInput === 'boolean' && terminalId) {
          if (msg.stalledOnInput) state.stalledTerminalIds[terminalId] = true;
          else delete state.stalledTerminalIds[terminalId];
        }
        if (typeof msg.needsInteractiveTerminal === 'boolean' && terminalId) {
          if (msg.needsInteractiveTerminal) {
            state.needsInteractiveTerminalIds[terminalId] = true;
          }
        }
      }
      renderLiveSteps();
      break;
    }
    case 'tabs:attention': {
      state.tabAttention = msg.attention || {};
      renderTabs();
      break;
    }
    case 'permission:mode': {
      if (msg.tabId) state.tabPermissionModes[msg.tabId] = msg.permissionPreset;
      if (!msg.tabId || msg.tabId === state.activeThreadId) {
        state.permissionPreset = msg.permissionPreset;
        permSelect.value = msg.permissionPreset;
      }
      renderTabs();
      renderApprovalDock();
      break;
    }
    case 'liveTask:state': {
      if (!msg.tabId || msg.tabId !== state.activeThreadId) break;
      if (Array.isArray(msg.tasks)) {
        applyLiveTaskState({
          tabId: msg.tabId,
          tasks: msg.tasks,
          visible: Boolean(msg.visible),
          keepExpanded: Boolean(msg.keepExpanded),
        });
        break;
      }
      const next = reduceLiveTaskState(state.liveTask, state.activeThreadId || '', {
        tabId: msg.tabId,
        task: msg.task ?? null,
        output: msg.output,
      });
      if (next === state.liveTask && msg.tabId !== state.activeThreadId) break;
      state.liveTask = next;
      if (msg.tabId === state.activeThreadId && typeof msg.expanded === 'boolean') {
        state.liveTaskExpandedByTab[msg.tabId] = msg.expanded;
      }
      if (!msg.task && msg.tabId === state.activeThreadId) {
        state.liveTaskExpandedByTab[msg.tabId] = false;
      }
      renderTurnStatus();
      break;
    }
    case 'liveTask:chunk': {
      if (!msg.tabId || msg.tabId !== state.activeThreadId) break;
      const next = reduceLiveTaskChunk(state.liveTask, state.activeThreadId || '', msg);
      if (next === state.liveTask) break;
      state.liveTask = next;
      const pre = document.getElementById('live-task-output');
      if (pre && state.liveTask) {
        pre.textContent = state.liveTask.output;
        if (state.liveTaskStick) pre.scrollTop = pre.scrollHeight;
      } else {
        renderTurnStatus();
      }
      break;
    }
    case 'subagent:tail': {
      if (msg.tabId !== state.activeThreadId) break;
      const prev = state.subagentTail[msg.agentId] || '';
      if (msg.text) {
        state.subagentTail[msg.agentId] = msg.mode === 'replace' ? msg.text : prev + msg.text;
      }
      if (msg.status === 'completed' || msg.status === 'failed') {
        for (const run of state.subagentRuns.values()) {
          if (run.background?.agentId === msg.agentId) {
            run.status = msg.status;
            run.completedAt = msg.finishedAt ?? run.completedAt ?? Date.now();
          }
        }
        renderSubagentDrawer();
        renderLiveSteps();
        break;
      }
      const pre = document.getElementById('subagent-live-output');
      const viewing = state.inspectingSubagentId
        ? state.subagentRuns.get(state.inspectingSubagentId)
        : undefined;
      if (pre && viewing?.background?.agentId === msg.agentId) {
        pre.textContent = state.subagentTail[msg.agentId] || '';
        if (state.subagentTailStick) pre.scrollTop = pre.scrollHeight;
      } else if (viewing?.background?.agentId === msg.agentId) {
        renderSubagentDrawer();
      }
      break;
    }
    case 'subagent:update': {
      state.subagentRuns.set(msg.run.subagentId, msg.run);
      if (state.inspectingSubagentId === msg.run.subagentId) {
        renderSubagentDrawer();
      }
      break;
    }
    case 'subagent:sync': {
      // A background sub-agent opened from the rail may be absent from the transcript snapshot.
      const inspected = state.inspectingSubagentId
        ? state.subagentRuns.get(state.inspectingSubagentId)
        : undefined;
      state.subagentRuns.clear();
      for (const run of msg.runs || []) {
        state.subagentRuns.set(run.subagentId, run);
      }
      if (inspected?.background && !state.subagentRuns.has(inspected.subagentId)) {
        state.subagentRuns.set(inspected.subagentId, inspected);
      }
      if (state.inspectingSubagentId && !state.subagentRuns.has(state.inspectingSubagentId)) {
        closeSubagentDrawer();
      } else if (state.inspectingSubagentId) {
        renderSubagentDrawer();
      }
      break;
    }
    case 'approval:request':
      if (msg.approval.threadId && state.activeThreadId && msg.approval.threadId !== state.activeThreadId) {
        if (!state.pendingApprovalThreadIds.includes(msg.approval.threadId)) {
          state.pendingApprovalThreadIds = [...state.pendingApprovalThreadIds, msg.approval.threadId];
        }
        renderTabs();
        break;
      }
      state.pendingApprovals.upsert(msg.approval);
      if (msg.approval.threadId && !state.pendingApprovalThreadIds.includes(msg.approval.threadId)) {
        state.pendingApprovalThreadIds = [...state.pendingApprovalThreadIds, msg.approval.threadId];
      }
      renderApprovalDock();
      renderLiveSteps();
      renderTabs();
      break;
    case 'approval:resolved':
      state.pendingApprovals.resolve(msg.requestId);
      renderApprovalDock();
      renderLiveSteps();
      break;
    case 'approval:clear':
      state.pendingApprovals.clear();
      state.pendingApprovalThreadIds = [];
      renderApprovalDock();
      renderLiveSteps();
      renderTabs();
      break;
    case 'approvals:sync':
      if (msg.threadId && state.activeThreadId && msg.threadId !== state.activeThreadId) {
        state.pendingApprovalThreadIds = Array.isArray(msg.pendingApprovalThreadIds)
          ? msg.pendingApprovalThreadIds.filter(Boolean)
          : state.pendingApprovalThreadIds;
        renderTabs();
        break;
      }
      state.pendingApprovals.replaceAll(msg.approvals);
      state.pendingApprovalThreadIds = Array.isArray(msg.pendingApprovalThreadIds)
        ? msg.pendingApprovalThreadIds.filter(Boolean)
        : [];
      renderApprovalDock();
      renderLiveSteps();
      renderTabs();
      break;
    case 'mcp:warning':
      state.mcpWarning = msg.message;
      if (state.mcpOpen || state.settingsOpen) renderPanels();
      break;
    case 'turn:state':
      if (!msg.activeThreadId || msg.activeThreadId !== state.activeThreadId) break;
      state.running = msg.status === 'running';
      if (msg.status === 'running' && !state.turnStartedAt) {
        state.turnStartedAt = Date.now();
      }
      if (msg.status === 'idle') {
        if (state.turnStartedAt) {
          state.lastTurnDurationMs = Date.now() - state.turnStartedAt;
        }
        state.turnStartedAt = 0;
        state.isSubmitting = false;
      }
      state.activeModel = msg.activeModel;
      // Keep composer on Auto when the tab selection is an Auto profile.
      if (isAutoProfileId(msg.activeModel)) {
        state.manualModel = msg.activeModel;
        if (modelSelect.value !== msg.activeModel) {
          modelSelect.value = msg.activeModel;
        }
      }
      if (msg.activeEffort != null) state.activeEffort = msg.activeEffort as ThinkingEffort;
      if (msg.routeReason != null) state.streamRouteReason = msg.routeReason;
      if (msg.routeProfile != null) state.streamRouteProfile = msg.routeProfile;
      state.contextPct = msg.contextPct;
      state.contextUsed = msg.contextUsed;
      state.contextSize = msg.contextSize;
      state.contextLabel = msg.contextLabel;
      state.cost = msg.cost;
      state.contextBreakdown = msg.contextBreakdown;
      state.sessionTotals = msg.sessionTotals;
      state.sessionTotalsLabel = msg.sessionTotalsLabel;
      if (msg.cliVersion != null) state.cliVersion = msg.cliVersion;
      if (msg.freshContext != null) state.freshContext = msg.freshContext;
      if (msg.status === 'running') {
        state.runningThreadId =
          msg.runningThreadId || state.runningThreadId || msg.activeThreadId || state.activeThreadId;
        state.streamModel = msg.resolvedModel || msg.activeModel;
        // Only show · effort when ACP thought_level was applied (badgeEffort).
        state.streamEffort = msg.badgeEffort;
        state.streamRouteProfile = msg.routeProfile || state.streamRouteProfile;
      } else {
        state.runningThreadId = undefined;
      }
      renderChrome();
      renderTabs();
      renderCtxRing();
      renderBusyElsewhereBanner();
      if (msg.status === 'idle') {
        // Do not wipe pendingApprovals here — host `approvals:sync` / `approval:clear`
        // owns lifecycle so tab switches & sidebar toggles can restore open prompts.
        if (state.streamPlain || state.liveNotes.length) {
          paintStream(false);
          finalizeStreamBadge();
        }
        collapseLiveStepsIntoHistory();
        renderLiveSteps();
        renderTurnStatus();
        renderLiveTaskBar();
        // FIFO queue / Send Now — only when this tab is idle and not pause-locked.
        queueMicrotask(() => drainQueueIfIdle());
      } else {
        renderLiveSteps();
        renderTurnStatus();
      }
      break;
    case 'review:files': {
      if (msg.tabId && state.activeThreadId && msg.tabId !== state.activeThreadId) break;
      const next = msg.files;
      state.review = next;
      if (typeof msg.expanded === 'boolean') {
        state.isChangesDockCollapsed = !msg.expanded;
      } else if (!next.length) {
        state.reviewOpen = false;
        state.isChangesDockCollapsed = true;
      }
      renderReview();
      break;
    }
    case 'feed:system': {
      if (!msg.tabId || msg.tabId !== state.activeThreadId) break;
      appendSystemCard(msg);
      break;
    }
    case 'sessions:list':
      break;
    case 'threads:list': {
      const previous = state.activeThreadId;
      state.threads = msg.threads;
      state.activeThreadId = msg.activeThreadId;
      const openIds = Array.isArray(msg.openThreadIds)
        ? msg.openThreadIds.filter(Boolean)
        : [];
      state.openThreadIds =
        openIds.length > 0
          ? openIds
          : msg.activeThreadId
            ? [msg.activeThreadId]
            : [];
      if (msg.activeThreadId && state.permissionPreset) {
        state.tabPermissionModes[msg.activeThreadId] =
          state.tabPermissionModes[msg.activeThreadId] || state.permissionPreset;
      }
      renderPanels();
      renderChrome();
      renderTabs();
      renderBotProfile();
      if (msg.activeThreadId) {
        const active = msg.threads.find((t) => t.id === msg.activeThreadId);
        if (
          active &&
          !state.running &&
          (msg.activeThreadId !== previous ||
            transcript.childElementCount === 0 ||
            transcript.contains(emptyState))
        ) {
          paintThread(active, state.freshContext);
        }
      }
      break;
    }
    case 'settings:state': {
      const merged = applySettingsSyncExclusions(modelExclusionUi, msg.settings || {});
      const catalog = liveModels();
      const healed = normalizeExclusions(
        merged.routerExcludedVendors,
        merged.routerExcludedModels,
        catalog,
      );
      state.settings = {
        ...msg.settings,
        routerExcludedModels: healed.excludedModels,
        routerExcludedVendors: healed.excludedVendors,
      };
      if (msg.settings?.spend) state.spendView = msg.settings.spend;
      if (typeof msg.settings?.chatFontSize === 'number') {
        applyChatFontSize(msg.settings.chatFontSize);
      }
      // Settings Default Permission Mode must NEVER overwrite the composer dropdown.
      // Composer permission is per-open-tab and is restored via models:catalog applyDefaults.
      // Preserve model-exclusion dropdown open/scroll across this sync re-render.
      modelExclusionUi.dropdownOpen = merged.dropdownOpen;
      modelExclusionUi.scrollTop = merged.scrollTop;
      modelExclusionUi.panelScrollTop = merged.panelScrollTop;
      if ((state.settings.allowedAutoCandidateCount ?? 0) > 0) {
        bannerHost.innerHTML = '';
      }
      updateCliBadge();
      if (state.settingsOpen) {
        const pills = settingsPanel.querySelector('#router-vendor-pills');
        const note = settingsPanel.querySelector('#router-auto-count-note');
        if (note && typeof state.settings.allowedAutoCandidateCount === 'number') {
          const count = state.settings.allowedAutoCandidateCount;
          note.textContent =
            count > 0
              ? `Auto can use ${count} model${count === 1 ? '' : 's'}.`
              : state.settings.routerBlockedReason ||
                'Auto has no eligible models with the current exclusions.';
        }
        const cliRow = settingsPanel.querySelector('#cli-version-row');
        if (cliRow || pills) {
          // In-place CLI / exclusion sync — avoid full re-render jump.
          patchCliSettingsDom(state.settings);
        }
        if (!pills) {
          // First paint / shell missing — full render with scroll restore.
          renderSettingsPanel();
          restoreSettingsScroll();
        }
        // When pills already exist, leave exclusion DOM alone (toggles update in place).
      }
      renderModelOptions();
      break;
    }
    case 'spend:state': {
      state.spendView = msg.spend;
      if (state.settings) state.settings = { ...state.settings, spend: msg.spend };
      if (state.settingsOpen) {
        const card = settingsPanel.querySelector('#spend-card');
        if (card) paintSpendCard(card as HTMLElement, msg.spend);
        else renderSettingsPanel();
      }
      break;
    }
    case 'rewind:state':
      openRewindCard(msg);
      break;
    case 'rewind:clear':
      closeRewindCard();
      break;
    case 'thread:show':
      if (!state.threads.some((t) => t.id === msg.thread.id)) {
        state.threads = [msg.thread, ...state.threads];
      } else {
        state.threads = state.threads.map((t) => (t.id === msg.thread.id ? msg.thread : t));
      }
      // Keep the active tab visible even if threads:list races behind this paint.
      if (!state.openThreadIds.includes(msg.thread.id)) {
        state.openThreadIds = [...state.openThreadIds, msg.thread.id];
      }
      state.activeThreadId = msg.thread.id;
      bannerHost.innerHTML = '';
      paintThread(msg.thread, msg.freshContext);
      if (pendingSubagentOpen) {
        const pending = pendingSubagentOpen;
        pendingSubagentOpen = undefined;
        if (pending.tabId === msg.thread.id) openSubagentFromRailMessage(pending);
      }
      break;
    case 'models:catalog':
      state.models = msg.models;
      if (msg.models?.length) lastKnownModels = msg.models;
      state.defaultModelId = msg.defaultModelId;
      if (msg.applyDefaults) {
        // Tab switch / new draft — host sends THIS tab's openTabControls prefs.
        if (msg.defaultModelId) {
          state.activeModel = msg.defaultModelId;
          state.manualModel = msg.defaultModelId;
        }
        if (msg.thinkingEffort != null) {
          state.thinkingEffort = msg.thinkingEffort;
          state.activeEffort = msg.thinkingEffort;
        }
        if (msg.permissionPreset) {
          state.permissionPreset = msg.permissionPreset;
          permSelect.value = msg.permissionPreset;
          if (state.activeThreadId) {
            state.tabPermissionModes[state.activeThreadId] = msg.permissionPreset;
          }
        }
      } else if (msg.defaultModelId) {
        // Catalog refresh only — do not clobber composer model/effort/permission.
        state.activeModel = msg.defaultModelId;
      }
      renderModelOptions();
      // Live catalog arrival while Settings is open — refresh exclusion list without
      // losing dropdown open state (modelExclusionUi.dropdownOpen already tracked).
      if (state.settingsOpen) renderSettingsPanel();
      break;
    case 'mcp:status':
      state.mcp = msg.servers.map((s) => ({
        name: s.name,
        status: s.status,
        origin: s.origin,
      }));
      mcpStatusLabel.textContent = msg.label || (state.mcp.length ? `MCP: ${state.mcp.map((s) => s.name).join(', ')}` : 'MCP: none');
      renderPanels();
      break;
    case 'files:results': {
      const reqId = (msg as { requestId?: number }).requestId;
      if (reqId != null && reqId !== state.fileSearchRequestId) break;
      renderSuggest(msg.files, { keepOpen: true });
      break;
    }
    case 'files:picked':
      if (!shouldAcceptTabScopedAttachment(msg.tabId, state.activeThreadId)) break;
      insertPickedFiles(msg.files);
      break;
    case 'attachment:staged':
      if (!shouldAcceptTabScopedAttachment(msg.tabId, state.activeThreadId)) break;
      if (msg.attachment?.filePath) {
        pushStagedAttachment(msg.attachment);
      }
      break;
    case 'attachments:staged':
      if (!shouldAcceptTabScopedAttachment(msg.tabId, state.activeThreadId)) break;
      for (const att of msg.attachments || []) {
        if (att?.filePath) pushStagedAttachment(att);
      }
      break;
    case 'composer:attachSelection': {
      if (!shouldAcceptTabScopedAttachment(msg.tabId, state.activeThreadId)) break;
      const chip = String(msg.chip || '').trim();
      if (chip) {
        state.attachedPills = [...new Set([...state.attachedPills, chip])];
        renderAttachStrip();
      }
      const slice = String(msg.selectedText || '');
      if (slice && !textarea.value.includes(slice.slice(0, Math.min(80, slice.length)))) {
        const block = chip ? `\`\`\`${chip}\n${slice.trimEnd()}\n\`\`\`\n\n` : `${slice.trimEnd()}\n\n`;
        textarea.value = `${textarea.value}${textarea.value && !textarea.value.endsWith('\n') ? '\n' : ''}${block}`;
        autosize();
      }
      textarea.focus();
      break;
    }
    case 'composer:prefill':
      textarea.value = msg.append && textarea.value.trim()
        ? `${textarea.value.trimEnd()}\n\n${msg.text}`
        : msg.text;
      autosize();
      textarea.focus();
      break;
    case 'plan:state':
      if (!msg.tabId || msg.tabId === state.activeThreadId) {
        planToggle.classList.toggle('active', msg.enabled);
        planToggle.setAttribute('aria-pressed', msg.enabled ? 'true' : 'false');
        planModeEnabled = msg.enabled;
        approvePlanBtn.remove();
        if (msg.enabled && msg.showApprove) {
          approvePlanBtn.hidden = false;
          transcript.appendChild(approvePlanBtn);
          maybeAutoScrollTranscript();
        }
      }
      break;
    case 'elicitation:request':
      renderElicitationCard(msg);
      break;
    case 'elicitation:clear':
      document.querySelector(`[data-elicitation-id="${msg.requestId}"]`)?.remove();
      break;
    case 'session:statsCard': {
      if (!msg.tabId || msg.tabId !== state.activeThreadId) break;
      const card = el('div', 'msg system-card');
      if (msg.rows?.length) {
        const table = el('div', 'session-stats-card session-stats-table');
        table.appendChild(el('div', 'session-stats-title', 'Session stats'));
        for (const row of msg.rows) {
          const line = el('div', 'session-stats-row');
          line.appendChild(el('span', 'session-stats-key', row.label));
          line.appendChild(el('span', 'session-stats-value', row.value));
          table.appendChild(line);
        }
        card.appendChild(table);
      } else {
        card.appendChild(el('div', 'session-stats-card session-stats-notice', msg.text));
      }
      hideEmptyState();
      transcript.appendChild(card);
      maybeAutoScrollTranscript();
      break;
    }
    case 'mcp:restartBanner': {
      if (msg.tabId !== state.activeThreadId && !msg.external) break;
      bannerHost.innerHTML = '';
      if (!msg.message) break;
      const banner = el('div', 'banner mcp-restart-banner');
      banner.appendChild(el('span', '', msg.message));
      if (msg.canRestart) {
        const action = el('button', 'mcp-restart-action', msg.external ? 'Restart Auggie CLI' : 'Restart & Continue') as HTMLButtonElement;
        action.type = 'button';
        action.addEventListener('click', () => {
          bannerHost.innerHTML = '';
          post({ type: 'mcp:restartContinue', tabId: state.activeThreadId, external: Boolean(msg.external) });
        });
        banner.appendChild(action);
      }
      if (msg.external) {
        const dismiss = el('button', 'mcp-restart-dismiss', '×') as HTMLButtonElement;
        dismiss.type = 'button';
        dismiss.title = 'Dismiss';
        dismiss.setAttribute('aria-label', 'Dismiss MCP restart notice');
        dismiss.addEventListener('click', () => {
          bannerHost.innerHTML = '';
          post({ type: 'mcp:restartDismiss', tabId: state.activeThreadId });
        });
        banner.appendChild(dismiss);
      }
      bannerHost.appendChild(banner);
      break;
    }
    case 'queue:drain':
      break;
    case 'queueUpdated': {
      queuesByTabId.set(msg.tabId, { tabId: msg.tabId, items: msg.items, paused: msg.paused });
      if (!acceptQueueUpdate(msg, state.activeThreadId)) break;
      state.pendingQueue = queueItemsForView(msg.items);
      state.queuePaused = msg.paused;
      renderQueueTray();
      break;
    }
    case 'queue:dispatched': {
      if (msg.tabId !== state.activeThreadId) break;
      hideEmptyState();
      appendUserMessage(
        msg.item.text,
        queueItemsForView([msg.item])[0]?.attachments,
      );
      pinAndScrollToBottom();
      break;
    }
    case 'draft:state': {
      if (msg.closed) {
        composerDrafts.close(msg.tabId);
        if (draftOwnerTabId === msg.tabId) {
          textarea.value = '';
          autosize();
        }
        break;
      }
      if (msg.source === viewSourceId) break;
      composerDrafts.save(msg.tabId, {
        text: msg.text,
        selectionStart: msg.selectionStart,
        selectionEnd: msg.selectionEnd,
      });
      if (msg.tabId === draftOwnerTabId) {
        if (textarea.value !== msg.text) {
          textarea.value = msg.text;
          autosize();
        }
        if (msg.selectionStart != null) {
          const end = msg.selectionEnd ?? msg.selectionStart;
          try {
            textarea.setSelectionRange(msg.selectionStart, end);
          } catch {
            // Selection is unavailable while the textarea is detached.
          }
        }
      }
      break;
    }
    case 'streamEnded':
      if (msg.tabId === state.activeThreadId) {
        state.running = false;
        renderChrome();
        renderTabs();
      }
      break;
    case 'composer:hint': {
      const hint = msg.message?.trim();
      const span = composerHint.querySelector('span');
      if (span) {
        span.textContent = hint || '';
      }
      composerHint.classList.toggle('hidden', !hint);
      break;
    }
    case 'error:banner':
      if (msg.tabId && state.activeThreadId && msg.tabId !== state.activeThreadId) break;
      if (msg.restoreComposerText) {
        restoreComposerAfterAbort(msg.restoreComposerText);
      }
      showBanner(msg.message, {
        openSettings: Boolean(msg.openSettings),
        resetExclusions: Boolean(msg.resetExclusions),
      });
      break;
    case 'error:clear':
      if (msg.tabId && state.activeThreadId && msg.tabId !== state.activeThreadId) break;
      bannerHost.innerHTML = '';
      break;
    case 'feed:divider':
      if (!msg.tabId || msg.tabId !== state.activeThreadId) break;
      appendDivider(msg.text, msg.reason);
      state.freshContext = true;
      renderChrome();
      break;
    case 'slash:commands':
      state.slashCommands = Array.isArray(msg.commands) ? msg.commands : [];
      if (state.slashOpen) renderSlashMenu();
      break;
    case 'terminal:banner':
      if (Array.isArray(msg.handedOffTabIds)) {
        state.handedOffTabIds = msg.handedOffTabIds.filter(Boolean);
      } else if (msg.tabId) {
        const id = msg.tabId;
        const on = Boolean(msg.showRefresh && msg.message?.trim());
        if (on && !state.handedOffTabIds.includes(id)) {
          state.handedOffTabIds = [...state.handedOffTabIds, id];
        } else if (!on) {
          state.handedOffTabIds = state.handedOffTabIds.filter((t) => t !== id);
        }
      }
      renderTerminalBanner();
      break;
    default:
      break;
  }
});

function appendSystemCard(msg: Extract<HostToWebviewMessage, { type: 'feed:system' }>): void {
  hideEmptyState();
  const card = el('div', 'sys-card');
  if (msg.kind === 'mcp' && msg.servers?.length) {
    card.appendChild(el('div', 'sys-card-title', 'MCP servers'));
    const list = el('ul', 'sys-card-list');
    for (const server of msg.servers) {
      const sources = server.sources.length ? ` · ${server.sources.join(', ')}` : '';
      list.appendChild(el('li', '', `${server.name} · ${server.transport}${sources}`));
    }
    card.appendChild(list);
    const restart = el('button', 'pill-btn', 'Restart Auggie CLI (/restart-mcp)') as HTMLButtonElement;
    restart.type = 'button';
    restart.addEventListener('click', () => post({ type: 'slash:action', action: 'restart-mcp' }));
    card.appendChild(restart);
  } else {
    card.appendChild(el('div', 'sys-card-text', msg.text));
  }
  transcript.appendChild(card);
  maybeAutoScrollTranscript();
}

function appendDivider(text: string, reason?: string): void {
  hideEmptyState();
  const node = el('div', 'feed-divider');
  node.title = reason || text;
  node.appendChild(el('span', '', text));
  if (reason) {
    node.appendChild(el('small', '', reason));
  }
  transcript.appendChild(node);
  maybeAutoScrollTranscript();
}

renderModelOptions();
renderAttachStrip();
renderQueueTray();
renderTerminalBanner();

let dragDepth = 0;
function showDropOverlay(show: boolean): void {
  dropOverlay.hidden = !show;
}

app.addEventListener('dragenter', (e) => {
  e.preventDefault();
  dragDepth += 1;
  showDropOverlay(true);
});
app.addEventListener('dragleave', (e) => {
  e.preventDefault();
  dragDepth = Math.max(0, dragDepth - 1);
  if (dragDepth === 0) showDropOverlay(false);
});
app.addEventListener('dragover', (e) => {
  e.preventDefault();
  if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
});
app.addEventListener('drop', (e) => {
  e.preventDefault();
  dragDepth = 0;
  showDropOverlay(false);
  const dt = e.dataTransfer;
  if (!dt) return;

  const uris = collectDropUris({
    resourceUrlsJson: dt.getData('ResourceURLs') || '',
    codeUriList: dt.getData('application/vnd.code.uri-list') || '',
    uriList: dt.getData('text/uri-list') || '',
  });
  const fromUris = urisToDropItems(uris);

  const staged: Array<{
    filePath?: string;
    name?: string;
    mimeType?: string;
    base64?: string;
  }> = fromUris.map((item) => ({
    filePath: item.filePath,
    name: item.name,
    mimeType: item.mimeType,
  }));

  const files = [...(dt.files || [])];
  if (!files.length && !staged.length) return;

  if (!files.length) {
    post({
      type: 'stageDroppedFiles',
      files: staged,
      tabId: state.activeThreadId,
    });
    return;
  }

  let pending = files.length;
  const payloads: Array<{
    filePath?: string;
    name?: string;
    mimeType?: string;
    base64?: string;
  }> = [...staged];
  const maxBytes = maxDropFileBytes();
  let warnedOversize = false;

  const flush = () => {
    if (pending > 0) return;
    if (!payloads.length) return;
    post({
      type: 'stageDroppedFiles',
      files: payloads,
      tabId: state.activeThreadId,
    });
  };

  const warnOversize = (name: string) => {
    if (warnedOversize) return;
    warnedOversize = true;
    const span = composerHint.querySelector('span');
    if (span) {
      span.textContent = `"${name}" exceeds 20 MB and was skipped.`;
    }
    composerHint.classList.remove('hidden');
  };

  for (const file of files) {
    const anyFile = file as File & { path?: string };
    const diskPath = typeof anyFile.path === 'string' ? anyFile.path : undefined;
    if (diskPath) {
      payloads.push({ filePath: diskPath, name: file.name, mimeType: file.type });
      pending -= 1;
      flush();
      continue;
    }
    // Pathless Finder/OS files — read ALL types (not just images) with size guard.
    if (file.size > maxBytes) {
      warnOversize(file.name || 'file');
      pending -= 1;
      flush();
      continue;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result || '');
      const base64 = result.includes(',') ? result.slice(result.indexOf(',') + 1) : result;
      if (base64) {
        payloads.push({
          name: file.name,
          mimeType: file.type || 'application/octet-stream',
          base64,
        });
      }
      pending -= 1;
      flush();
    };
    reader.onerror = () => {
      pending -= 1;
      flush();
    };
    reader.readAsDataURL(file);
  }
});

post({ type: 'session:action', op: 'list' });
post({ type: 'slash:list' });
post({ type: 'view:ready' });
post({ type: 'draft:request' });
renderAgentsRail();
renderPlanStrip();

const planTabObserver = window.setInterval(() => {
  const current = state.activeThreadId || '';
  if (planStrip.dataset.tabId !== current) {
    planStrip.dataset.tabId = current;
    renderPlanStrip();
  }
}, 400);
