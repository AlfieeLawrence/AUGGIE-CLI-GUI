/**
 * Per-tab session controller for true multi-session isolation.
 * Pure lifecycle helpers + TabSession state (AcpTransport injected by host).
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { ActiveTask } from './activeTasks';
import type { BackgroundAgentRecord } from './backgroundAgent';
import type { ChangedFileRecord } from './changeMonitor';
import { emptyChangedFiles } from './changeMonitor';
import type { TurnCheckpoints } from './turnRewind';
import { emptyTurnCheckpoints } from './turnRewind';
import type { QueueState } from './queueState';
import { clearQueue } from './queueState';
import type { PermissionPreset } from './permissions';
import {
  createLiveTaskLedger,
  type LiveTaskLedger,
} from './liveTasks';

export interface InteractiveHold {
  id: string;
  fullCommand: string;
  displayLabel: string;
  needsInteractiveTerminal: true;
}

export interface TabQueueItem {
  id: string;
  text: string;
  attachments?: Array<{
    id: string;
    filePath: string;
    label?: string;
    name?: string;
    kind?: 'image' | 'file';
    ephemeral?: boolean;
  }>;
  manualModel?: string;
  thinkingEffort?: string;
}

export interface TabSessionState {
  tabId: string;
  title: string;
  sessionId?: string;
  workspaceRoot: string;
  isReadOnly: boolean;
  /** Independent permission mode for this tab (never shared across tabs). */
  permissionMode: PermissionPreset;
  pendingQueue: TabQueueItem[];
  queuePaused: boolean;
  /** Increments whenever this tab replaces its ACP transport. */
  transportGeneration: number;
  explicitlyAllowedPaths: Set<string>;
  /** Exact MCP ids approved via Allow for Session (`arcadedb / query`). */
  sessionApprovedMcpTools: Set<string>;
  /** Normalized shell prefixes approved via Allow for Session (`git push`). */
  sessionApprovedCommandPrefixes: Set<string>;
  /** Running shell / MCP / tool calls, keyed by toolCallId or terminalId. */
  activeTasks: Map<string, ActiveTask>;
  /** Live drawer open for this tab. Default collapsed. Survives hibernation. */
  liveTaskExpanded: boolean;
  /** Last task that ended needing an interactive terminal (Open in Terminal). */
  interactiveHold?: InteractiveHold;
  /** Background sub-agents keyed by agent id. */
  backgroundAgents: Map<string, BackgroundAgentRecord>;
  /**
   * Files this tab's own ACP process edited, with pre-edit baselines and line stats.
   * Never seeded from another tab or from workspace-wide git status.
   */
  changedFiles: Map<string, ChangedFileRecord>;
  /**
   * Per-turn pre-edit file snapshots for Edit & Rewind:
   * turnKey → review path → content before that turn's first edit (null = absent).
   */
  turnCheckpoints: TurnCheckpoints;
  /** Change-monitor drawer open state. Collapsed until the user expands it. */
  filesChangedExpanded: boolean;
  /** Last user/agent activity for idle hibernation. */
  lastActivityAt: number;
  /** True when auggie --acp child was shut down for idle. */
  hibernated: boolean;
  /** Transport has been spawned at least once this lifetime. */
  everSpawned: boolean;
  isTurning: boolean;
  hasPendingApproval: boolean;
  /** Local shell-task ledger, including toolCallId/terminalId aliases and child processes. */
  liveTaskLedger: LiveTaskLedger;
  worktreeSlug?: string;
  /** Worktree tab whose isolated path could not be verified. */
  worktreeUnresolved?: boolean;
  pendingPlanRestart?: boolean;
  mcpChangeFromTab?: boolean;
  mcpExternalChange?: boolean;
  planMode?: boolean;
  /** Named Specialist Bot backing this tab (registry id). */
  botId?: string;
  /** Bot-to-bot delegation depth — hard-capped at 1 (no recursive loops). */
  botHopDepth?: number;
  /** Set on a delegation target: threadId of the calling bot to return the result to. */
  delegationReturnTo?: string;
  /** Display name of the calling bot for the return message prefix. */
  delegationReturnFrom?: string;
  /** Auto-return deliveries into this thread without a human send — loop cap. */
  delegationReturnStreak?: number;
  priorPermissionMode?: PermissionPreset;
  mcpConfigDirty: boolean;
  consecutiveAutoRestarts: number;
  lastModelId?: string;
  lastTurnAt?: number;
  lastEffort?: string;
  recentFailures: number;
  wasInterrupted: boolean;
  lastComplexity?: number;
  previousUsage?: { input: number; output: number; cacheRead: number };
  mcpRestartWaitingForShells?: boolean;
}

export function createTabSessionState(input: {
  tabId: string;
  title?: string;
  workspaceRoot: string;
  isReadOnly?: boolean;
  sessionId?: string;
  permissionMode?: PermissionPreset;
  botId?: string;
  botHopDepth?: number;
}): TabSessionState {
  return {
    tabId: input.tabId,
    title: (input.title || 'Chat').trim() || 'Chat',
    sessionId: input.sessionId,
    workspaceRoot: input.workspaceRoot,
    isReadOnly: Boolean(input.isReadOnly),
    permissionMode: input.permissionMode || 'interactive_plus',
    pendingQueue: [],
    queuePaused: false,
    transportGeneration: 0,
    explicitlyAllowedPaths: new Set(),
    sessionApprovedMcpTools: new Set(),
    sessionApprovedCommandPrefixes: new Set(),
    activeTasks: new Map(),
    liveTaskExpanded: false,
    backgroundAgents: new Map(),
    changedFiles: emptyChangedFiles(),
    turnCheckpoints: emptyTurnCheckpoints(),
    filesChangedExpanded: false,
    lastActivityAt: Date.now(),
    hibernated: false,
    everSpawned: false,
    isTurning: false,
    hasPendingApproval: false,
    liveTaskLedger: createLiveTaskLedger(),
    mcpConfigDirty: false,
    consecutiveAutoRestarts: 0,
    recentFailures: 0,
    wasInterrupted: false,
    botId: input.botId,
    botHopDepth: input.botHopDepth ?? 0,
  };
}

export function tabAttachmentDir(tabId: string): string {
  const safe = String(tabId || 'tab').replace(/[^a-zA-Z0-9._-]+/g, '_');
  return path.join(os.tmpdir(), 'auggie-attachments', safe);
}

/** Per-tab auto-memory / ledger paths under global storage. */
export function tabScopedLogPaths(
  storageRoot: string,
  tabId: string,
  sessionId?: string,
): { eventsCsv: string; stateMd: string; dir: string } {
  const key = (sessionId || tabId || 'tab').replace(/[^a-zA-Z0-9._-]+/g, '_');
  const dir = path.join(storageRoot, 'tab-logs', key);
  return {
    dir,
    eventsCsv: path.join(dir, 'events.csv'),
    stateMd: path.join(dir, 'state.md'),
  };
}

export function ensureTabLogDir(storageRoot: string, tabId: string, sessionId?: string): string {
  const { dir } = tabScopedLogPaths(storageRoot, tabId, sessionId);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

/** Drop Allow-for-Session rules when the tab closes. Hibernate keeps them. */
export function clearTabSessionScopedAllows(state: TabSessionState): void {
  state.explicitlyAllowedPaths.clear();
  state.sessionApprovedMcpTools.clear();
  state.sessionApprovedCommandPrefixes.clear();
}

export function touchActivity(state: TabSessionState, now = Date.now()): TabSessionState {
  return { ...state, lastActivityAt: now, hibernated: false };
}

export function queueSnapshot(state: TabSessionState): QueueState<TabQueueItem> {
  return { items: state.pendingQueue, paused: state.queuePaused };
}

export function applyQueueSnapshot(
  state: TabSessionState,
  queue: QueueState<TabQueueItem>,
): TabSessionState {
  return {
    ...state,
    pendingQueue: queue.items,
    queuePaused: queue.paused,
  };
}

export function clearTabQueue(state: TabSessionState): TabSessionState {
  const empty = clearQueue<TabQueueItem>();
  return { ...state, pendingQueue: empty.items, queuePaused: empty.paused };
}

/**
 * Idle hibernation: non-active tabs with no turn and empty queue past threshold.
 * `idleHibernateMinutes === 0` disables.
 */
export function shouldHibernateTab(input: {
  state: TabSessionState;
  isActive: boolean;
  idleHibernateMinutes: number;
  now?: number;
}): boolean {
  const minutes = input.idleHibernateMinutes;
  if (!minutes || minutes <= 0) return false;
  if (input.isActive) return false;
  const s = input.state;
  if (s.hibernated || !s.everSpawned) return false;
  if (s.isTurning || s.hasPendingApproval) return false;
  if (s.pendingQueue.length > 0) return false;
  const now = input.now ?? Date.now();
  return now - s.lastActivityAt >= minutes * 60_000;
}

/** Transparent respawn needs the retained sessionId. */
export function hibernateTab(state: TabSessionState): TabSessionState {
  const next = { ...state, hibernated: true, isTurning: false };
  next.activeTasks.clear();
  next.liveTaskLedger.activeTasks.clear();
  next.liveTaskLedger.terminalToTaskId.clear();
  next.liveTaskLedger.toolCallToTaskId.clear();
  next.liveTaskLedger.backgroundAgents.clear();
  next.backgroundAgents.clear();
  return next;
}

export function markSpawned(state: TabSessionState, sessionId?: string): TabSessionState {
  return {
    ...state,
    everSpawned: true,
    hibernated: false,
    sessionId: sessionId || state.sessionId,
    lastActivityAt: Date.now(),
  };
}
