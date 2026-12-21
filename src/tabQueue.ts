/**
 * Prompt queues owned by individual TabSession instances.
 * Every operation names the tab it mutates.
 */
import {
  clearQueue,
  editQueueItem,
  enqueueWhileStreaming,
  moveQueueItem,
  pauseQueueOnStop,
  removeQueueItem,
  shiftQueueItem,
  type QueueState,
} from './queueState';

export interface TabQueueAttachment {
  id: string;
  filePath: string;
  label?: string;
  name?: string;
  kind?: 'image' | 'file';
  ephemeral?: boolean;
}

export interface TabQueueEntry {
  id: string;
  text: string;
  attachments?: TabQueueAttachment[];
  manualModel?: string;
  thinkingEffort?: string;
}

export interface QueueOwner {
  tabId: string;
  pendingQueue: TabQueueEntry[];
  queuePaused: boolean;
}

export interface QueueSnapshot {
  tabId: string;
  items: TabQueueEntry[];
  paused: boolean;
}

export type TabQueueAction =
  | { op: 'enqueue'; item: TabQueueEntry }
  | { op: 'editQueued'; id: string; text?: string }
  | { op: 'moveQueued'; id: string; direction: 'up' | 'down' }
  | { op: 'removeQueued'; id: string }
  | { op: 'clear' }
  | { op: 'pause' }
  | { op: 'resume' };

function asState(owner: QueueOwner): QueueState<TabQueueEntry> {
  return { items: owner.pendingQueue, paused: owner.queuePaused };
}

function write(owner: QueueOwner, next: QueueState<TabQueueEntry>): void {
  owner.pendingQueue = next.items;
  owner.queuePaused = next.paused;
}

/** Apply one queue action to the named tab only. Unknown tab ids change nothing. */
export function applyTabQueueAction(
  tabs: ReadonlyMap<string, QueueOwner>,
  tabId: string,
  action: TabQueueAction,
): QueueSnapshot | undefined {
  const owner = tabs.get(tabId);
  if (!owner || owner.tabId !== tabId) return undefined;
  const current = asState(owner);
  switch (action.op) {
    case 'enqueue':
      write(owner, enqueueWhileStreaming(current, action.item));
      break;
    case 'editQueued':
      if (action.text === undefined) write(owner, removeQueueItem(current, action.id));
      else write(owner, editQueueItem(current, action.id, action.text));
      break;
    case 'moveQueued':
      write(owner, moveQueueItem(current, action.id, action.direction));
      break;
    case 'removeQueued':
      write(owner, removeQueueItem(current, action.id));
      break;
    case 'clear':
      write(owner, clearQueue());
      break;
    case 'pause':
      write(owner, pauseQueueOnStop(current));
      break;
    case 'resume':
      owner.queuePaused = false;
      break;
  }
  return queueSnapshotFor(owner);
}

export function queueSnapshotFor(owner: QueueOwner): QueueSnapshot {
  return {
    tabId: owner.tabId,
    items: owner.pendingQueue.map((item) => ({ ...item })),
    paused: owner.queuePaused,
  };
}

/**
 * Remove the next queued prompt from the tab whose turn finished.
 * A paused queue stays untouched until that tab resumes it.
 */
export function drainTabQueue(owner: QueueOwner | undefined, opts?: { force?: boolean }): TabQueueEntry | undefined {
  if (!owner) return undefined;
  if (owner.queuePaused && !opts?.force) return undefined;
  const next = shiftQueueItem(asState(owner));
  write(owner, next.state);
  return next.item;
}

/** Queue rendered for the active tab. Other tabs' updates are stored but not shown. */
export function visibleQueueFor(
  queues: ReadonlyMap<string, QueueSnapshot>,
  activeTabId: string | undefined,
): QueueSnapshot {
  if (activeTabId && queues.has(activeTabId)) return queues.get(activeTabId)!;
  return { tabId: activeTabId || '', items: [], paused: false };
}

export function acceptQueueUpdate(
  msg: { tabId?: string },
  activeTabId: string | undefined,
): boolean {
  return Boolean(msg.tabId) && msg.tabId === activeTabId;
}
