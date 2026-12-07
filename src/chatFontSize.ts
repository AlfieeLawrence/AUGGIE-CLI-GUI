/** Chat typography scale for the sidebar webview (px). */
export const CHAT_FONT_SIZE_DEFAULT = 12.5;
export const CHAT_FONT_SIZE_MIN = 10;
export const CHAT_FONT_SIZE_MAX = 18;
export const CHAT_FONT_SIZE_STEP = 0.5;

/** Clamp a raw setting to the supported chat font range. */
export function clampChatFontSize(raw: unknown): number {
  const n = typeof raw === 'number' ? raw : typeof raw === 'string' ? Number(raw) : NaN;
  if (!Number.isFinite(n)) return CHAT_FONT_SIZE_DEFAULT;
  const clamped = Math.min(CHAT_FONT_SIZE_MAX, Math.max(CHAT_FONT_SIZE_MIN, n));
  // Snap to 0.5px steps for a clean stepper UX.
  return Math.round(clamped * 2) / 2;
}

export function formatChatFontSizeCss(px: number): string {
  return `${clampChatFontSize(px)}px`;
}

export function nudgeChatFontSize(current: unknown, delta: number): number {
  return clampChatFontSize(clampChatFontSize(current) + delta);
}
