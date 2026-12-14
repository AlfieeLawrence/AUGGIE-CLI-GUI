/**
 * Sticky-bottom auto-scroll state machine (pure).
 */

export interface ScrollPinState {
  isPinnedToBottom: boolean;
  isProgrammaticScroll: boolean;
}

export function createScrollPinState(pinned = true): ScrollPinState {
  return { isPinnedToBottom: pinned, isProgrammaticScroll: false };
}

export function pinOnSend(state: ScrollPinState): ScrollPinState {
  return { ...state, isPinnedToBottom: true };
}

/** Call before setting scrollTop programmatically. */
export function beginProgrammaticScroll(state: ScrollPinState): ScrollPinState {
  return { ...state, isProgrammaticScroll: true };
}

export function endProgrammaticScroll(state: ScrollPinState): ScrollPinState {
  return { ...state, isProgrammaticScroll: false };
}

export function distanceFromBottom(
  scrollHeight: number,
  scrollTop: number,
  clientHeight: number,
): number {
  return scrollHeight - scrollTop - clientHeight;
}

/**
 * User scroll: unpin when > unpinPx from bottom; re-pin when ≤ pinPx.
 * Ignores events while isProgrammaticScroll is true.
 */
export function noteUserScroll(
  state: ScrollPinState,
  distance: number,
  opts: { unpinPx?: number; pinPx?: number } = {},
): ScrollPinState {
  if (state.isProgrammaticScroll) return state;
  const unpinPx = opts.unpinPx ?? 36;
  const pinPx = opts.pinPx ?? 24;
  if (distance > unpinPx) {
    return { ...state, isPinnedToBottom: false };
  }
  if (distance <= pinPx) {
    return { ...state, isPinnedToBottom: true };
  }
  return state;
}

export function shouldAutoScroll(state: ScrollPinState): boolean {
  return state.isPinnedToBottom;
}
