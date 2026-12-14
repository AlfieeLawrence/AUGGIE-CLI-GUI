/**
 * Viewport-clamped popover positioning (pure geometry — no DOM).
 */

export interface RectLike {
  top: number;
  bottom: number;
  left: number;
  right: number;
  width: number;
  height: number;
}

export interface PopoverPlacement {
  /** CSS `top` when opening downward; omit when using bottom anchoring. */
  top?: number;
  /** CSS `bottom` when opening upward (distance from viewport bottom). */
  bottom?: number;
  left: number;
  maxHeight: number;
  maxWidth: number;
  openUp: boolean;
}

export function positionPopover(input: {
  anchor: RectLike;
  popoverWidth: number;
  popoverHeight: number;
  viewportW: number;
  viewportH: number;
  gap?: number;
  margin?: number;
  /** Prefer upward when true (footer menus). */
  preferUp?: boolean;
}): PopoverPlacement {
  const gap = input.gap ?? 6;
  const margin = input.margin ?? 8;
  const vw = Math.max(0, input.viewportW);
  const vh = Math.max(0, input.viewportH);
  const spaceAbove = Math.max(0, input.anchor.top - margin);
  const spaceBelow = Math.max(0, vh - input.anchor.bottom - margin);
  const preferUp = input.preferUp !== false;

  let openUp = preferUp;
  if (preferUp && spaceAbove < 120 && spaceBelow > spaceAbove) {
    openUp = false;
  } else if (!preferUp && spaceBelow < 120 && spaceAbove > spaceBelow) {
    openUp = true;
  }

  const maxWidth = Math.max(80, vw - margin * 2);
  const width = Math.min(input.popoverWidth || 240, maxWidth);
  let left = input.anchor.left;
  left = Math.max(margin, Math.min(left, vw - width - margin));

  if (openUp) {
    const maxHeight = Math.max(120, spaceAbove - gap);
    const bottom = Math.max(margin, vh - input.anchor.top + gap);
    return { bottom, left, maxHeight, maxWidth, openUp: true };
  }
  const maxHeight = Math.max(120, spaceBelow - gap);
  const top = Math.max(margin, input.anchor.bottom + gap);
  return { top, left, maxHeight, maxWidth, openUp: false };
}

/** Clamp a context popup that is already absolutely positioned near the composer. */
export function clampContextPopupSize(input: {
  viewportW: number;
  viewportH: number;
  preferredWidth?: number;
  preferredMaxHeight?: number;
}): { width: string; maxWidth: string; maxHeight: string } {
  const vw = Math.max(0, input.viewportW);
  const vh = Math.max(0, input.viewportH);
  const prefW = input.preferredWidth ?? 320;
  const prefH = input.preferredMaxHeight ?? 260;
  const width = Math.min(prefW, Math.max(0, vw - 16));
  const maxHeight = Math.min(prefH, Math.max(120, vh * 0.42));
  return {
    width: `${width}px`,
    maxWidth: `calc(100vw - 16px)`,
    maxHeight: `${Math.round(maxHeight)}px`,
  };
}
