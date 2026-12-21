/** Footer context/cost popover: hover preview, click-to-pin, hover-out grace. */

export const CTX_POPOVER_GRACE_MS = 220;

export interface CtxPopoverUiState {
  open: boolean;
  pinned: boolean;
}

export function onCtxReadoutEnter(state: CtxPopoverUiState): CtxPopoverUiState {
  if (state.open) return state;
  return { open: true, pinned: state.pinned };
}

export function onCtxReadoutClick(state: CtxPopoverUiState): CtxPopoverUiState {
  if (state.pinned) return { open: false, pinned: false };
  return { open: true, pinned: true };
}

export function onCtxHoverLeave(
  state: CtxPopoverUiState,
  relatedInside: boolean,
): { next: CtxPopoverUiState; scheduleClose: boolean } {
  if (relatedInside || state.pinned || !state.open) {
    return { next: state, scheduleClose: false };
  }
  return { next: state, scheduleClose: true };
}

export function onCtxPopoverEnter(state: CtxPopoverUiState): CtxPopoverUiState {
  return { open: true, pinned: state.pinned };
}

export function onCtxGraceElapsed(state: CtxPopoverUiState, pointerInside: boolean): CtxPopoverUiState {
  if (state.pinned || pointerInside) return state;
  return { open: false, pinned: false };
}

export function onCtxDismiss(state: CtxPopoverUiState): CtxPopoverUiState {
  if (!state.open && !state.pinned) return state;
  return { open: false, pinned: false };
}
