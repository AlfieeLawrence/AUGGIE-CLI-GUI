/**
 * Per-tab session controller for true multi-session isolation.
 * Pure lifecycle helpers + TabSession state (AcpTransport injected by host).
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { ChangedFileRecord } from './changeMonitor';
import { emptyChangedFiles } from './changeMonitor';
import type { QueueState } from './queueState';
import { clearQueue } from './queueState';
import type { PermissionPreset } from './permissions';

export interface TabQueueItem {
  id: string;
  text: string;
  attachments?: Array<{ id: string; filePath: string; label: string }>;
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
  explicitlyAllowedPaths: Set<string>;
  /**
   * Files this tab's own ACP process edited, with pre-edit baselines and line stats.
   * Never seeded from another tab or from workspace-wide git status.
   */
  changedFiles: Map<string, ChangedFileRecord>;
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
}

export function createTabSessionState(input: {
  tabId: string;
  title?: string;
  workspaceRoot: string;
  isReadOnly?: boolean;
  sessionId?: string;
  permissionMode?: PermissionPreset;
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
    explicitlyAllowedPaths: new Set(),
    changedFiles: emptyChangedFiles(),
    filesChangedExpanded: false,
    lastActivityAt: Date.now(),
    hibernated: false,
    everSpawned: false,
    isTurning: false,
    hasPendingApproval: false,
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
  return { ...state, hibernated: true, isTurning: false };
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
