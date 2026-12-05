import { normalizeRel } from './reviewTracker';

/** In-memory registry for `auggie-before://` virtual documents (native Diff Editor). */
const beforeBaselineByKey = new Map<string, string>();

type BaselineListener = (info: { key: string; threadId?: string; relPath: string }) => void;
const listeners = new Set<BaselineListener>();

export function baselineStorageKey(relPath: string, threadId?: string): string {
  const rel = normalizeRel(relPath);
  const thread = (threadId || '').trim();
  return thread ? `${thread}::${rel}` : rel;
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

export function setBeforeBaseline(
  relPath: string,
  content: string,
  threadId?: string,
): void {
  const rel = normalizeRel(relPath);
  const key = baselineStorageKey(rel, threadId);
  beforeBaselineByKey.set(key, content);
  notify(key, threadId, rel);
}

export function getBeforeBaseline(relPath: string, threadId?: string): string | undefined {
  return beforeBaselineByKey.get(baselineStorageKey(relPath, threadId));
}

export function clearBeforeBaseline(relPath: string, threadId?: string): void {
  const rel = normalizeRel(relPath);
  const key = baselineStorageKey(rel, threadId);
  if (beforeBaselineByKey.delete(key)) {
    notify(key, threadId, rel);
  }
}

export function clearBeforeBaselines(): void {
  if (beforeBaselineByKey.size === 0) {
    return;
  }
  beforeBaselineByKey.clear();
  notify('*', undefined, '');
}

/**
 * Resolve content for an `auggie-before` URI.
 * Path is `/rel/path`; optional `thread` query scopes per chat tab.
 * Missing baselines return `""` (new-file / unknown → all green on the right).
 */
export function provideBeforeBaselineContent(
  uriPath: string,
  query?: string,
): string {
  const rel = normalizeRel(uriPath.replace(/^\//, ''));
  let threadId: string | undefined;
  if (query) {
    try {
      threadId = new URLSearchParams(query).get('thread') || undefined;
    } catch {
      threadId = undefined;
    }
  }
  if (threadId) {
    const scoped = getBeforeBaseline(rel, threadId);
    if (scoped != null) {
      return scoped;
    }
  }
  return getBeforeBaseline(rel) ?? '';
}

export interface ReviewDiffPlan {
  /** Scheme for the left (original) virtual document. */
  scheme: 'auggie-before';
  /** Virtual URI path (`/rel/path`). */
  beforePath: string;
  /** Query string including workspace + optional thread. */
  beforeQuery: string;
  /** Absolute workspace path for the live (modified) file. */
  afterFsPath: string;
  /** Exact baseline text registered for the provider (`""` for created files). */
  beforeContent: string;
  /** Diff editor title. */
  title: string;
  /** Always `vscode.diff` — never plain open. */
  command: 'vscode.diff';
}

/**
 * Build the native Diff Editor plan for a Change Tracker row.
 * Created files use an empty before baseline so all new lines highlight green.
 * Modified files use the exact pre-turn snapshot.
 */
export function buildNativeReviewDiff(opts: {
  workspaceRoot: string;
  relPath: string;
  /** Pre-turn baseline; null/undefined → treat as created (empty left side). */
  before: string | null | undefined;
  createdThisTurn?: boolean;
  threadId?: string;
  absPath?: string;
  pathSep?: string;
}): ReviewDiffPlan {
  const sep = opts.pathSep ?? '/';
  const rel = normalizeRel(opts.relPath);
  const root = opts.workspaceRoot.replace(/[\\/]+$/, '');
  const afterFsPath =
    opts.absPath ||
    `${root}${sep}${rel.split('/').join(sep)}`;
  const beforeContent =
    opts.before != null
      ? opts.before
      : ''; // newly created / unknown → empty original (all green)
  const thread = (opts.threadId || '').trim();
  const params = new URLSearchParams();
  params.set('ws', root);
  if (thread) {
    params.set('thread', thread);
  }
  const base = rel.split('/').pop() || rel;
  return {
    scheme: 'auggie-before',
    beforePath: `/${rel}`,
    beforeQuery: params.toString(),
    afterFsPath,
    beforeContent,
    title: `${base} (before ↔ current) · gutter ← reverts hunks`,
    command: 'vscode.diff',
  };
}
