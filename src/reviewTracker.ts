import * as path from 'path';
import type { ReviewFile, ReviewFileStatus } from './types';

export interface TrackedChange {
  path: string;
  status: ReviewFileStatus;
  /** Pre-edit snapshot; null = created this turn / unknown. */
  before: string | null;
  /** Current content snapshot for +/− counts (null if deleted / unread). */
  after: string | null;
  createdThisTurn: boolean;
  deletedThisTurn: boolean;
}

export interface ReviewTrackerFs {
  exists(absPath: string): boolean;
  read(absPath: string): string | null;
  write(absPath: string, content: string): void;
  unlink(absPath: string): void;
  mkdirp(dir: string): void;
}

/**
 * Pure Keep/Undo change tracker (no vscode). WorkspaceReview wraps this with FS watchers.
 */
export class ReviewTracker {
  private readonly changes = new Map<string, TrackedChange>();

  constructor(
    private readonly workspaceRoot: string,
    private readonly fs: ReviewTrackerFs,
    private readonly joinPath: (root: string, rel: string) => string,
  ) {}

  clear(): void {
    this.changes.clear();
  }

  listPending(): ReviewFile[] {
    const files: ReviewFile[] = [];
    for (const change of this.changes.values()) {
      if (change.createdThisTurn && change.deletedThisTurn) {
        continue;
      }
      const { additions, deletions } = lineDiffStats(change.before, change.after);
      const external = isAbsKey(change.path);
      files.push({
        path: change.path,
        status: change.status,
        additions,
        deletions,
        external,
        absPath: external ? change.path : undefined,
      });
    }
    return files.sort((a, b) => a.path.localeCompare(b.path));
  }

  get(path: string): TrackedChange | undefined {
    return this.changes.get(normalizeRel(path));
  }

  /** Full in-memory snapshots (path → change), for per-thread Keep/Undo isolation. */
  exportSnapshots(): Map<string, TrackedChange> {
    const out = new Map<string, TrackedChange>();
    for (const [key, change] of this.changes) {
      out.set(key, { ...change });
    }
    return out;
  }

  /** Replace pending set from an in-memory snapshot map (does not touch disk). */
  importSnapshots(snapshots: Map<string, TrackedChange> | undefined): void {
    this.changes.clear();
    if (!snapshots) {
      return;
    }
    for (const [key, change] of snapshots) {
      const rel = normalizeRel(key);
      if (!rel || shouldIgnore(rel)) {
        continue;
      }
      this.changes.set(rel, {
        path: rel,
        status: change.status,
        before: change.before,
        after: change.after,
        createdThisTurn: change.createdThisTurn,
        deletedThisTurn: change.deletedThisTurn,
      });
    }
  }

  /**
   * Apply a filesystem event. `beforeHint` is used when the caller already has a
   * pre-edit snapshot (e.g. git HEAD). `afterContent` is the post-event file body.
   */
  applyEvent(
    relPath: string,
    status: ReviewFileStatus,
    opts?: { beforeHint?: string | null; afterContent?: string | null },
  ): void {
    const key = normalizeRel(relPath);
    if (!key || shouldIgnore(key)) {
      return;
    }
    const existing = this.changes.get(key);

    if (status === 'added') {
      // If caller already has a pre-turn baseline, this is a replace/modify — not a create.
      if (opts?.beforeHint != null && !existing?.createdThisTurn) {
        this.changes.set(key, {
          path: key,
          status: 'modified',
          before: existing?.before ?? opts.beforeHint,
          after: opts.afterContent ?? existing?.after ?? null,
          createdThisTurn: false,
          deletedThisTurn: false,
        });
        this.dropIfNetZero(key);
        return;
      }
      this.changes.set(key, {
        path: key,
        status: 'added',
        before: null,
        after: opts?.afterContent ?? existing?.after ?? null,
        createdThisTurn: true,
        deletedThisTurn: existing?.deletedThisTurn ?? false,
      });
      this.dropIfNetZero(key);
      return;
    }

    if (status === 'deleted') {
      const before =
        existing?.before ??
        opts?.beforeHint ??
        null;
      this.changes.set(key, {
        path: key,
        status: existing?.createdThisTurn ? 'added' : 'deleted',
        before,
        after: null,
        createdThisTurn: existing?.createdThisTurn ?? false,
        deletedThisTurn: true,
      });
      return;
    }

    // modified — never overwrite an existing baseline until Keep/Undo
    const before =
      existing?.before != null
        ? existing.before
        : existing?.createdThisTurn
          ? null
          : (opts?.beforeHint ?? existing?.before ?? null);
    this.changes.set(key, {
      path: key,
      status: existing?.status === 'added' || existing?.createdThisTurn ? 'added' : 'modified',
      before: before ?? null,
      after: opts?.afterContent ?? existing?.after ?? null,
      createdThisTurn: existing?.createdThisTurn ?? false,
      deletedThisTurn: false,
    });
    this.dropIfNetZero(key);
  }

  /**
   * Refresh live `after` text for a pending file (manual edits / gutter reverts).
   * Returns whether the entry was removed (net-zero) or updated.
   * Created files use an empty-string baseline for net-zero comparison.
   */
  refreshAfter(relPath: string, afterContent: string | null): 'cleared' | 'updated' | 'missing' {
    const key = normalizeRel(relPath);
    const change = this.changes.get(key);
    if (!change) {
      return 'missing';
    }
    if (afterContent == null) {
      this.changes.set(key, {
        ...change,
        after: null,
        status: change.createdThisTurn ? 'added' : 'deleted',
        deletedThisTurn: true,
      });
      return 'updated';
    }
    const baseline = change.before ?? (change.createdThisTurn ? '' : null);
    if (baseline != null && afterContent === baseline) {
      this.changes.delete(key);
      return 'cleared';
    }
    this.changes.set(key, {
      ...change,
      after: afterContent,
      deletedThisTurn: false,
      status:
        change.createdThisTurn || change.status === 'added'
          ? 'added'
          : change.status === 'deleted'
            ? 'modified'
            : change.status,
    });
    return 'updated';
  }

  /**
   * Replace the recorded `before` baseline (Keep Change / Keep Selected).
   * Live document listeners must never call this — only Keep actions advance baseline.
   * Auto-clears when before === after.
   */
  updateBefore(relPath: string, beforeContent: string): 'cleared' | 'updated' | 'missing' {
    const key = normalizeRel(relPath);
    const change = this.changes.get(key);
    if (!change) {
      return 'missing';
    }
    this.changes.set(key, {
      ...change,
      before: beforeContent,
      createdThisTurn: false,
      status: change.deletedThisTurn ? 'deleted' : 'modified',
    });
    this.dropIfNetZero(key);
    return this.changes.has(key) ? 'updated' : 'cleared';
  }

  /** Drop pending entry when working tree matches the recorded baseline again. */
  private dropIfNetZero(key: string): void {
    const change = this.changes.get(key);
    if (!change || change.deletedThisTurn) {
      return;
    }
    if (change.before != null && change.after != null && change.before === change.after) {
      this.changes.delete(key);
    }
  }

  keep(paths?: string[]): void {
    const targets = paths?.length ? paths : this.listPending().map((f) => f.path);
    for (const p of targets) {
      this.changes.delete(normalizeRel(p));
    }
  }

  undo(paths?: string[]): void {
    const targets = paths?.length ? paths : this.listPending().map((f) => f.path);
    for (const rel of targets) {
      const key = normalizeRel(rel);
      const change = this.changes.get(key);
      if (!change) {
        continue;
      }
      const abs = this.absPathForKey(key);
      try {
        if (change.status === 'added' || (change.createdThisTurn && change.before == null)) {
          if (this.fs.exists(abs)) {
            this.fs.unlink(abs);
          }
        } else if (change.status === 'deleted') {
          if (change.before != null) {
            this.fs.mkdirp(dirnamePath(abs));
            this.fs.write(abs, change.before);
          }
        } else if (change.before != null) {
          this.fs.write(abs, change.before);
        }
      } catch {
        // Best-effort undo
      }
      this.changes.delete(key);
    }
  }

  /** Absolute disk path for a tracker key (workspace-relative or absolute/external). */
  absPathForKey(key: string): string {
    const k = normalizeRel(key);
    if (isAbsKey(k) || isAbsKey(key)) {
      return path.resolve(key);
    }
    return this.joinPath(this.workspaceRoot, k);
  }
}

function isAbsKey(p: string): boolean {
  const n = p.trim();
  return path.isAbsolute(n) || /^[A-Za-z]:[\\/]/.test(n) || n.startsWith('/');
}

export function normalizeRel(p: string): string {
  // Preserve absolute keys (external files) — only normalize separators.
  if (isAbsKey(p)) {
    return path.resolve(p);
  }
  return p.replace(/\\/g, '/').replace(/^\.\/+/, '').replace(/\/+$/, '');
}

/**
 * Resolve a path (absolute or relative) to a workspace-relative path.
 * Handles roots with spaces (e.g. `augment-test-location local`).
 * Returns undefined when outside the workspace.
 */
export function toWorkspaceRel(workspaceRoot: string, absOrRel: string): string | undefined {
  const raw = absOrRel.trim().replace(/^file:\/\//i, '');
  if (!raw) {
    return undefined;
  }
  try {
    const root = path.resolve(workspaceRoot);
    const abs = path.isAbsolute(raw) ? path.resolve(raw) : path.resolve(root, raw);
    const rel = path.relative(root, abs).replace(/\\/g, '/');
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
      return undefined;
    }
    return normalizeRel(rel);
  } catch {
    return undefined;
  }
}

/**
 * Pure reconcile helper: if disk `after` differs from `before`, record a modified change.
 * Used when a FileSystemWatcher event was missed but an Edited step reported the path.
 */
export function reconcileDiskEdit(
  tracker: ReviewTracker,
  relPath: string,
  before: string | null | undefined,
  after: string | null,
): boolean {
  const key = normalizeRel(relPath);
  if (!key || shouldIgnore(key)) {
    return false;
  }
  const existing = tracker.get(key);
  const baseline = existing?.before ?? before ?? null;

  // Disk matches baseline again — clear pending entry (net-zero).
  if (after != null && baseline != null && baseline === after) {
    if (existing) {
      tracker.keep([key]);
      return true;
    }
    return false;
  }

  if (existing?.before != null && existing.after != null && existing.before !== existing.after) {
    // Already tracked with a real diff — refresh after if disk moved again.
    if (after != null && existing.after !== after) {
      tracker.applyEvent(key, 'modified', { afterContent: after });
      return true;
    }
    return false;
  }
  if (after == null) {
    if (before != null || existing?.before != null) {
      tracker.applyEvent(key, 'deleted', {
        beforeHint: existing?.before ?? before ?? null,
      });
      return true;
    }
    return false;
  }
  if (baseline == null && !existing) {
    // No baseline — treat as added when we never saw the file.
    tracker.applyEvent(key, before == null ? 'added' : 'modified', {
      beforeHint: before ?? null,
      afterContent: after,
    });
    return Boolean(tracker.get(key));
  }
  tracker.applyEvent(key, 'modified', {
    beforeHint: baseline,
    afterContent: after,
  });
  return Boolean(tracker.get(key));
}

export function shouldIgnore(rel: string): boolean {
  const n = rel.replace(/\\/g, '/');
  const base = n.includes('/') ? n.slice(n.lastIndexOf('/') + 1) : n;
  // Office / Windows lock & owner files (e.g. .!96300!README.md, ~$doc.xlsx)
  if (/^\.!.*!/.test(base) || /^~\$./.test(base) || base.startsWith('.~')) return true;
  if (n.includes('/.venv/') || n.startsWith('.venv/')) return true;
  if (n.includes('/site-packages/')) return true;
  if (n.includes('/__pycache__/')) return true;
  if (n.includes('/.pytest_cache/')) return true;
  if (/(^|\/)data\//.test(n) || /(^|\/)logs\//.test(n)) return true;
  if (/(^|\/)node_modules\//.test(n) || /(^|\/)dist\//.test(n) || /(^|\/)\.git\//.test(n)) {
    return true;
  }
  if (/(^|\/)\.tmp[^/]*$/.test(n) || /(^|\/)\.tmp[^/]*\//.test(n)) return true;
  if (/\.(parquet|csv|duckdb|sqlite|db)$/i.test(n)) return true;
  return false;
}

export function lineDiffStats(
  before: string | null | undefined,
  after: string | null | undefined,
): { additions: number; deletions: number } {
  if (before == null && after == null) {
    return { additions: 0, deletions: 0 };
  }
  if (before == null && after != null) {
    return { additions: countLines(after), deletions: 0 };
  }
  if (before != null && after == null) {
    return { additions: 0, deletions: countLines(before) };
  }
  const a = splitLines(before ?? '');
  const b = splitLines(after ?? '');
  // LCS-lite line counts (adequate for dock badges).
  const m = a.length;
  const n = b.length;
  const prev = new Array<number>(n + 1).fill(0);
  const cur = new Array<number>(n + 1).fill(0);
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      cur[j] = a[i - 1] === b[j - 1] ? prev[j - 1] + 1 : Math.max(prev[j], cur[j - 1]);
    }
    for (let j = 0; j <= n; j++) {
      prev[j] = cur[j];
      cur[j] = 0;
    }
  }
  const common = prev[n];
  return { additions: n - common, deletions: m - common };
}

function splitLines(text: string): string[] {
  if (!text) return [];
  const parts = text.split(/\r?\n/);
  if (parts.length && parts[parts.length - 1] === '') {
    parts.pop();
  }
  return parts;
}

function countLines(text: string): number {
  return splitLines(text).length;
}

function dirnamePath(abs: string): string {
  const idx = Math.max(abs.lastIndexOf('/'), abs.lastIndexOf('\\'));
  return idx >= 0 ? abs.slice(0, idx) : abs;
}
