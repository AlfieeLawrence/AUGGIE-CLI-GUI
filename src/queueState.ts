export interface QueueState<T> {
  items: T[];
  paused: boolean;
}

/**
 * Composer may enqueue while a turn is streaming. Duplicate-submit guards must
 * never hold a lock across the turn — only dedupe accidental double-fires.
 */
export function canEnqueueWhileStreaming(input: {
  isStreaming: boolean;
  hasComposerPayload: boolean;
  busyElsewhere?: boolean;
}): boolean {
  if (input.busyElsewhere) return false;
  return input.isStreaming && input.hasComposerPayload;
}

/** Append a queued item; tray becomes visible. Does not pause the queue. */
export function enqueueWhileStreaming<T>(state: QueueState<T>, item: T): QueueState<T> {
  return {
    items: [...state.items, item],
    paused: state.paused,
  };
}

/** Stop pauses the queue only when there are still pending items. */
export function pauseQueueOnStop<T>(state: QueueState<T>): QueueState<T> {
  return {
    items: state.items,
    paused: state.items.length > 0,
  };
}

export function removeQueueItem<T extends { id: string }>(
  state: QueueState<T>,
  id: string,
): QueueState<T> {
  const nextItems = state.items.filter((item) => item.id !== id);
  return {
    items: nextItems,
    paused: nextItems.length === 0 ? false : state.paused,
  };
}

export function clearQueue<T>(): QueueState<T> {
  return { items: [], paused: false };
}

export function shiftQueueItem<T>(state: QueueState<T>): {
  state: QueueState<T>;
  item: T | undefined;
} {
  if (!state.items.length) {
    return { state: { items: [], paused: false }, item: undefined };
  }
  const [item, ...rest] = state.items;
  return {
    item,
    state: {
      items: rest,
      paused: rest.length === 0 ? false : state.paused,
    },
  };
}

/** Queue tray is visible only when there is at least one queued item. */
export function shouldShowQueueTray(state: QueueState<unknown>): boolean {
  return state.items.length > 0;
}
