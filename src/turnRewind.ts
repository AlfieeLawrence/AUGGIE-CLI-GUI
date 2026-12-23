/**
 * Edit & Rewind support: per-turn file checkpoints + restore planning.
 * Pure logic — the host supplies fs + path resolution.
 *
 * Checkpoints are recorded at end-of-turn: for every file the turn edited,
 * the content on disk BEFORE that turn's first edit (null = did not exist).
 * Rewinding to turn N restores, for each path touched in turns >= N, the
 * `before` snapshot of the earliest such turn — i.e. the pre-turn-N state.
 */

import type { ChangedFileRecord } from './changeMonitor';
import { lineDiffStats } from './reviewTracker';

/** turnKey (message turnId) → review path key → pre-turn content (null = absent). */
export type TurnCheckpoints = Map<string, Map<string, string | null>>;

export function emptyTurnCheckpoints(): TurnCheckpoints {
  return new Map();
}

/** Merge one turn's per-path pre-edit snapshots into the checkpoint map. */
export function recordTurnCheckpoints(
  checkpoints: TurnCheckpoints,
  turnKey: string,
  entries: ReadonlyArray<{ path: string; before: string | null }>,
): TurnCheckpoints {
  const key = String(turnKey || '').trim();
  const usable = entries.filter((e) => String(e.path || '').trim());
  if (!key || !usable.length) return checkpoints;
  const next = new Map(checkpoints);
  const perTurn = new Map(next.get(key) ?? []);
  for (const e of usable) {
    const p = String(e.path).trim();
    if (!perTurn.has(p)) perTurn.set(p, e.before ?? null);
  }
  next.set(key, perTurn);
  return next;
}

/**
 * Ordered turn keys as they appear in the thread's user messages.
 * `targetTurnKey` is the user message being edited/rewound to.
 */
export function turnKeysFromMessages(
  messages: ReadonlyArray<{ role: string; turnId?: string }>,
): string[] {
  const keys: string[] = [];
  const seen = new Set<string>();
  for (const m of messages) {
    if (m.role !== 'user') continue;
    const key = String(m.turnId || '').trim();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    keys.push(key);
  }
  return keys;
}

/**
 * Restore plan for rewinding to `targetTurnKey`.
 * `orderedTurnKeys` must be the full ordered list of turn keys; everything at
 * index >= targetIndex is being re-run, so its file edits are rolled back.
 * Returns path → content to write (null = delete the file).
 */
export function rewindRestorePlan(
  checkpoints: TurnCheckpoints,
  orderedTurnKeys: readonly string[],
  targetTurnKey: string,
): Map<string, string | null> {
  const targetIndex = orderedTurnKeys.indexOf(targetTurnKey);
  const plan = new Map<string, string | null>();
  if (targetIndex < 0) return plan;
  for (let i = targetIndex; i < orderedTurnKeys.length; i++) {
    const perTurn = checkpoints.get(orderedTurnKeys[i]!);
    if (!perTurn) continue;
    for (const [path, before] of perTurn) {
      // Earliest turn >= target wins — its `before` is the pre-target state.
      if (!plan.has(path)) plan.set(path, before);
    }
  }
  return plan;
}

/** Drop checkpoints for turns >= target (they will re-record when re-run). */
export function pruneTurnCheckpoints(
  checkpoints: TurnCheckpoints,
  orderedTurnKeys: readonly string[],
  targetTurnKey: string,
): TurnCheckpoints {
  const targetIndex = orderedTurnKeys.indexOf(targetTurnKey);
  if (targetIndex < 0) return checkpoints;
  const drop = new Set(orderedTurnKeys.slice(targetIndex));
  const next = new Map<string, Map<string, string | null>>();
  for (const [turnKey, perTurn] of checkpoints) {
    if (!drop.has(turnKey)) next.set(turnKey, perTurn);
  }
  return next;
}

export interface RewindFileOp {
  path: string;
  /** Content to restore; null = delete the file (created in a truncated turn). */
  before: string | null;
}

export interface RewindFs {
  exists(absPath: string): boolean;
  write(absPath: string, content: string): void;
  unlink(absPath: string): void;
  mkdirp(dir: string): void;
}

export interface RewindRestoreResult {
  restored: number;
  deleted: number;
  failed: string[];
}

/**
 * Apply a restore plan to disk. `resolveAbs` maps a review path key to an
 * absolute filesystem path. Best-effort per file — failures are collected.
 */
export function restoreCheckpointedFiles(
  plan: ReadonlyMap<string, string | null>,
  resolveAbs: (key: string) => string,
  fs: RewindFs,
): RewindRestoreResult {
  const result: RewindRestoreResult = { restored: 0, deleted: 0, failed: [] };
  for (const [key, before] of plan) {
    const abs = resolveAbs(key);
    try {
      if (before == null) {
        if (fs.exists(abs)) {
          fs.unlink(abs);
          result.deleted += 1;
        }
      } else {
        fs.mkdirp(dirName(abs));
        fs.write(abs, before);
        result.restored += 1;
      }
    } catch {
      result.failed.push(key);
    }
  }
  return result;
}

/**
 * Recompute a tab's changedFiles after a rewind restore.
 * For every tracked path, refresh `after` from the restored disk content;
 * entries that are net-zero vs their first-ever baseline, or files created in
 * truncated turns that no longer exist, are dropped.
 */
export function changedFilesAfterRewind(
  changedFiles: ReadonlyMap<string, ChangedFileRecord>,
  readAfter: (key: string) => string | null,
  exists: (key: string) => boolean,
): Map<string, ChangedFileRecord> {
  const next = new Map<string, ChangedFileRecord>();
  for (const [key, change] of changedFiles) {
    const after = readAfter(key);
    const fileExists = after != null || exists(key);
    // Created in a truncated turn and now gone → drop entirely.
    if (change.createdThisTurn && change.before == null && !fileExists) {
      continue;
    }
    // Restored to the first-ever baseline → no longer a pending change.
    if (change.before != null && after != null && change.before === after) {
      continue;
    }
    const status =
      change.createdThisTurn || change.status === 'added'
        ? 'added'
        : after == null
          ? 'deleted'
          : change.status;
    const stats = lineDiffStats(change.before, after);
    next.set(key, {
      ...change,
      after,
      additions: stats.additions,
      deletions: stats.deletions,
      status,
      deletedThisTurn: after == null && !change.createdThisTurn,
    });
  }
  return next;
}

function dirName(abs: string): string {
  const idx = Math.max(abs.lastIndexOf('/'), abs.lastIndexOf('\\'));
  return idx >= 0 ? abs.slice(0, idx) : abs;
}
