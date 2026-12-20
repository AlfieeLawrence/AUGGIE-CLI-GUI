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

export function editQueueItem<T extends { id: string; text: string }>(
  state: QueueState<T>,
  id: string,
  text: string,
): QueueState<T> {
  return {
    ...state,
    items: state.items.map((item) => (item.id === id ? { ...item, text } : item)),
  };
}

export function moveQueueItem<T extends { id: string }>(
  state: QueueState<T>,
  id: string,
  direction: 'up' | 'down',
): QueueState<T> {
  const index = state.items.findIndex((item) => item.id === id);
  if (index < 0) return state;
  const target = direction === 'up' ? index - 1 : index + 1;
  if (target < 0 || target >= state.items.length) return state;
  const items = [...state.items];
  const [item] = items.splice(index, 1);
  items.splice(target, 0, item!);
  return { ...state, items };
}

/** Queue tray is visible only when there is at least one queued item. */
export function shouldShowQueueTray(state: QueueState<unknown>): boolean {
  return state.items.length > 0;
}
