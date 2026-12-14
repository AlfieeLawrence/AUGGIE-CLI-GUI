/**
 * Pure @ / / trigger detection relative to caret.
 */

export type ComposerTrigger =
  | { kind: 'slash'; query: string; start: number }
  | { kind: 'mention'; query: string; start: number }
  | null;

/** Detect / or @ trigger immediately before caret. */
export function detectComposerTrigger(
  value: string,
  selectionStart: number,
): ComposerTrigger {
  const caret = Math.max(0, Math.min(selectionStart ?? 0, value.length));
  const before = value.slice(0, caret);

  const slash =
    before.match(/^\/([^\s]*)$/) || before.match(/(?:^|\n)\/([^\s]*)$/);
  if (slash) {
    const query = slash[1] || '';
    const start = before.lastIndexOf('/');
    return { kind: 'slash', query, start };
  }

  const mention = before.match(/(?:^|[\s(\["'])@([^\s]*)$/);
  if (mention) {
    const query = mention[1] || '';
    const start = before.lastIndexOf('@');
    return { kind: 'mention', query, start };
  }
  return null;
}

export function resetTriggerDismissal(
  dismissedAt: number | undefined,
  caret: number,
  value: string,
): number | undefined {
  if (dismissedAt == null) return undefined;
  // Clear dismissal when caret moves away or trigger char deleted.
  if (caret !== dismissedAt) return undefined;
  if (!value.slice(0, caret).includes('@') && !value.slice(0, caret).includes('/')) {
    return undefined;
  }
  return dismissedAt;
}
