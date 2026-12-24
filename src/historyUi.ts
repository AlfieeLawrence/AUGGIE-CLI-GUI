/**
 * Pure Session History drawer helpers (filter + row metadata).
 */

export type HistoryThreadLike = {
  id: string;
  title?: string;
  updatedAt?: string;
  isDraft?: boolean;
  nativeSessionId?: string;
  workspacePath?: string;
  messages?: ReadonlyArray<unknown>;
  /** Last known context % from ACP/jsonl (optional). */
  lastContextPct?: number;
  /** Bot backing this thread (bot DM tabs only). */
  botId?: string;
  botName?: string;
};

/** Real-time filter by title, session id, or workspace path. */
export function filterHistoryThreads<T extends HistoryThreadLike>(
  threads: readonly T[],
  query: string,
): T[] {
  const q = String(query || '')
    .trim()
    .toLowerCase();
  const base = threads.filter((t) => !t.isDraft && (t.messages?.length ?? 0) > 0);
  if (!q) return [...base];
  return base.filter((t) => {
    const hay = [
      t.title || '',
      t.id || '',
      t.nativeSessionId || '',
      t.workspacePath || '',
      t.botId ? `bot:${t.botId}` : '',
      t.botName || '',
    ]
      .join('\n')
      .toLowerCase();
    return hay.includes(q);
  });
}

/** Second-line muted metadata: `52 messages · 6.6% ctx`. */
export function formatHistoryMeta(thread: HistoryThreadLike): string {
  const count = thread.messages?.length ?? 0;
  const msg = `${count} message${count === 1 ? '' : 's'}`;
  const pct = thread.lastContextPct;
  if (typeof pct === 'number' && Number.isFinite(pct)) {
    const clamped = Math.max(0, Math.min(100, pct));
    const shown =
      clamped >= 10 ? clamped.toFixed(0) : clamped >= 1 ? clamped.toFixed(1) : clamped.toFixed(1);
    return `${msg} · ${shown}% ctx`;
  }
  return msg;
}

/** True when the row matches the active open session. */
export function isActiveHistoryThread(
  thread: HistoryThreadLike,
  activeThreadId: string | undefined,
): boolean {
  return Boolean(activeThreadId && thread.id === activeThreadId);
}
