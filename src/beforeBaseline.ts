import { createHash } from 'crypto';
import { normalizeRel } from './reviewTracker';

/**
 * Single source of truth for `auggie-before://` content.
 * The provider NEVER caches file bodies — it always asks this authority
 * (wired to ReviewTracker `before` / per-thread snapshots in ChatViewProvider).
 */
export type BaselineAuthority = (
  relPath: string,
  threadId?: string,
) => string | undefined;

let baselineAuthority: BaselineAuthority | undefined;

/** Optional fallback used only by unit tests that call setBeforeBaseline directly. */
const testFallbackByKey = new Map<string, string>();

type BaselineListener = (info: { key: string; threadId?: string; relPath: string }) => void;
const listeners = new Set<BaselineListener>();

export function baselineStorageKey(relPath: string, threadId?: string): string {
  const rel = normalizeRel(relPath);
  const thread = (threadId || '').trim();
  return thread ? `${thread}::${rel}` : rel;
}

export function setBaselineAuthority(authority: BaselineAuthority | undefined): void {
  baselineAuthority = authority;
}

export function onBeforeBaselineChange(listener: BaselineListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function notify(key: string, threadId: string | undefined, relPath: string): void {
  for (const listener of listeners) {
    try {
      listener({ key, threadId, relPath: normalizeRel(relPath) });
    } catch {
      // ignore listener errors
    }
  }
}

/**
 * Invalidate `auggie-before://` views after Keep advances baseline (or entry clears).
 * Does NOT store content — authority is the only body source.
 */
export function notifyBaselineChanged(relPath: string, threadId?: string): void {
  const rel = normalizeRel(relPath);
  notify(baselineStorageKey(rel, threadId), threadId, rel);
}

/**
 * @deprecated Content must live in ReviewTracker.before. Kept for tests / migration:
 * writes test-fallback only and notifies. Production Keep/Undo must use tracker + notify.
 */
export function setBeforeBaseline(
  relPath: string,
  content: string,
  threadId?: string,
): void {
  const rel = normalizeRel(relPath);
  const key = baselineStorageKey(rel, threadId);
  testFallbackByKey.set(key, content);
  notify(key, threadId, rel);
}

/** Test/helper read of fallback map (production authority takes precedence). */
export function getBeforeBaseline(relPath: string, threadId?: string): string | undefined {
  const rel = normalizeRel(relPath);
  const fromAuthority = baselineAuthority?.(rel, threadId);
  if (fromAuthority != null) {
    return fromAuthority;
  }
  return testFallbackByKey.get(baselineStorageKey(rel, threadId));
}

export function clearBeforeBaseline(relPath: string, threadId?: string): void {
  const rel = normalizeRel(relPath);
  const key = baselineStorageKey(rel, threadId);
  testFallbackByKey.delete(key);
  notify(key, threadId, rel);
}

export function clearBeforeBaselines(): void {
  testFallbackByKey.clear();
  notify('*', undefined, '');
}

/**
 * Resolve content for an `auggie-before` URI from the live authority only.
 * Path is `/rel/path`; optional `thread` query scopes per chat tab.
 */
export function provideBeforeBaselineContent(
  uriPath: string,
  query?: string,
): string {
  let threadId: string | undefined;
  let fsPath: string | undefined;
  if (query) {
    try {
      const params = new URLSearchParams(query);
      threadId = params.get('thread') || undefined;
      fsPath = params.get('fsPath') || undefined;
    } catch {
      threadId = undefined;
      fsPath = undefined;
    }
  }
  // Prefer explicit absolute fsPath query (external files); else URI path.
  const rel = normalizeRel(fsPath || uriPath.replace(/^\//, ''));
  if (baselineAuthority) {
    const scoped = baselineAuthority(rel, threadId);
    if (scoped != null) {
      return scoped;
    }
    // Authority may still resolve without thread when the active tracker owns the file.
    if (threadId) {
      const unscoped = baselineAuthority(rel, undefined);
      if (unscoped != null) {
        return unscoped;
      }
    }
    return '';
  }
  // Test fallback only when no authority is registered.
  if (threadId) {
    const scoped = testFallbackByKey.get(baselineStorageKey(rel, threadId));
    if (scoped != null) {
      return scoped;
    }
  }
  return testFallbackByKey.get(baselineStorageKey(rel)) ?? '';
}

export interface ReviewDiffPlan {
  scheme: 'auggie-before';
  beforePath: string;
  beforeQuery: string;
  afterFsPath: string;
  beforeContent: string;
  title: string;
  command: 'vscode.diff';
}

/**
 * Build the native Diff Editor plan for a Change Tracker row.
 * `beforeContent` is informational for callers; the provider always re-reads authority.
 */
export function buildNativeReviewDiff(opts: {
  workspaceRoot: string;
  relPath: string;
  before: string | null | undefined;
  createdThisTurn?: boolean;
  threadId?: string;
  absPath?: string;
  pathSep?: string;
  external?: boolean;
}): ReviewDiffPlan {
  const sep = opts.pathSep ?? '/';
  const rel = normalizeRel(opts.relPath);
  const root = opts.workspaceRoot.replace(/[\\/]+$/, '');
  const external =
    Boolean(opts.external) ||
    (opts.absPath
      ? normalizeRel(opts.absPath) === rel && (rel.startsWith('/') || /^[A-Za-z]:/.test(rel))
      : false);
  const afterFsPath =
    opts.absPath ||
    (external ? rel : `${root}${sep}${rel.split('/').join(sep)}`);
  const beforeContent = opts.before != null ? opts.before : '';
  const thread = (opts.threadId || '').trim();
  const params = new URLSearchParams();
  params.set('ws', root);
  if (thread) {
    params.set('thread', thread);
  }
  // External rows must never path.join(workspaceRoot, …) — encode absolute fsPath.
  if (external || opts.absPath) {
    params.set('fsPath', afterFsPath);
  }
  const base = rel.split(/[\\/]/).pop() || rel;
  return {
    scheme: 'auggie-before',
    beforePath: external ? `/${base}` : `/${rel}`,
    beforeQuery: params.toString(),
    afterFsPath,
    beforeContent,
    title: `${base} (before ↔ current) · gutter ← reverts hunks`,
    command: 'vscode.diff',
  };
}

/** Compact content fingerprint for ACP diagnostic logs. */
export function baselineContentHash(text: string | null | undefined): string {
  const body = text ?? '';
  return createHash('sha1').update(body).digest('hex').slice(0, 8);
}

export function countTextLines(text: string | null | undefined): number {
  if (text == null || text === '') {
    return 0;
  }
  const parts = text.split('\n');
  if (text.endsWith('\n')) {
    return Math.max(0, parts.length - 1);
  }
  return parts.length;
}
