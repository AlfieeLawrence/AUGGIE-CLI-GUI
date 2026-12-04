/**
 * Ephemeral draft-tab helpers (pure). Drafts stay out of History until the first prompt.
 */

export interface DraftThreadMessage {
  role: 'user' | 'assistant';
  text: string;
  turnId?: string;
  at: string;
}

export interface DraftThreadRecord {
  id: string;
  title: string;
  updatedAt: string;
  nativeSessionId?: string;
  messages: DraftThreadMessage[];
  /** True while the tab exists only in memory (not in threadStore). */
  isDraft: true;
}

export function newThreadId(): string {
  return `ui-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

/** In-memory blank tab — never written to History until promoted. */
export function createDraftThread(title = 'New chat'): DraftThreadRecord {
  return {
    id: newThreadId(),
    title,
    updatedAt: new Date().toISOString(),
    messages: [],
    isDraft: true,
  };
}

export function isEmptyThread(thread: { messages: readonly unknown[] }): boolean {
  return !thread.messages.length;
}

/** Drop previously saved 0-message History entries. */
export function pruneEmptyThreads<T extends { messages: readonly unknown[] }>(threads: T[]): T[] {
  return threads.filter((t) => t.messages.length > 0);
}

/** History list: persisted threads with at least one message (never drafts). */
export function historyThreads<T extends { messages: readonly unknown[]; isDraft?: boolean }>(
  threads: T[],
): T[] {
  return threads.filter((t) => !t.isDraft && t.messages.length > 0);
}

/**
 * Focus an existing empty draft instead of opening another blank tab.
 * Returns `{ draft, created }` where `created` is false when reusing.
 */
export function focusOrCreateDraft(
  existing: DraftThreadRecord | undefined,
  create: () => DraftThreadRecord = createDraftThread,
): { draft: DraftThreadRecord; created: boolean } {
  if (existing && isEmptyThread(existing)) {
    return { draft: existing, created: false };
  }
  return { draft: create(), created: true };
}

/**
 * Promote a draft into a History array (display-only persistence helper).
 * Cleared `isDraft` on the returned record.
 */
export function promoteDraftToHistory<T extends { id: string; messages: unknown[] }>(
  history: T[],
  draft: T & { isDraft?: boolean },
): T[] {
  const { isDraft: _drop, ...rest } = draft as T & { isDraft?: boolean };
  const without = history.filter((t) => t.id !== draft.id && t.messages.length > 0);
  return [{ ...(rest as T) }, ...without];
}
