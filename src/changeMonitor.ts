/**
 * Per-tab change monitor. Pure — no vscode, no workspace-wide git/watcher seeding.
 * A file enters `changedFiles` only when the caller attributes an edit to that tab.
 */

import { lineDiffStats, normalizeRel, type TrackedChange } from './reviewTracker';
import type { ReviewFile, ReviewFileStatus } from './types';

export interface ChangedFileRecord {
  path: string;
  status: ReviewFileStatus;
  /** Pre-edit baseline. Null means the file was created by this tab. */
  before: string | null;
  after: string | null;
  additions: number;
  deletions: number;
  createdThisTurn: boolean;
  deletedThisTurn: boolean;
  external?: boolean;
  absPath?: string;
}

export function emptyChangedFiles(): Map<string, ChangedFileRecord> {
  return new Map();
}

export function recordAttributedEdit(
  changedFiles: Map<string, ChangedFileRecord>,
  input: {
    path: string;
    status?: ReviewFileStatus;
    before?: string | null;
    after?: string | null;
    external?: boolean;
    absPath?: string;
  },
): Map<string, ChangedFileRecord> {
  const key = normalizeRel(input.path);
  if (!key) return changedFiles;
  const existing = changedFiles.get(key);
  const before =
    existing?.before != null
      ? existing.before
      : input.before !== undefined
        ? input.before
        : existing?.createdThisTurn
          ? null
          : null;
  const after = input.after !== undefined ? input.after : (existing?.after ?? null);
  const createdThisTurn =
    existing?.createdThisTurn ??
    (input.status === 'added' || (before == null && input.status !== 'deleted'));
  const deletedNow = input.status === 'deleted';
  const status: ReviewFileStatus =
    input.status === 'deleted'
      ? createdThisTurn
        ? 'added'
        : 'deleted'
      : createdThisTurn
        ? 'added'
        : input.status || existing?.status || 'modified';
  const stats = lineDiffStats(before, after);
  const next = new Map(changedFiles);
  // Net-zero: file matches its baseline again — drop it from this tab only.
  if (before != null && after != null && before === after) {
    next.delete(key);
    return next;
  }
  if (createdThisTurn && deletedNow) {
    next.delete(key);
    return next;
  }
  next.set(key, {
    path: key,
    status,
    before,
    after,
    additions: stats.additions,
    deletions: stats.deletions,
    createdThisTurn,
    deletedThisTurn: input.status === 'deleted',
    external: input.external ?? existing?.external,
    absPath: input.absPath ?? existing?.absPath,
  });
  return next;
}

/**
 * Refresh +/− counts for a path this tab already tracks.
 * Unknown paths are ignored — git status / watchers must not seed the dock.
 */
export function refreshTrackedLineStats(
  changedFiles: Map<string, ChangedFileRecord>,
  path: string,
  after: string | null,
): { updated: boolean; changedFiles: Map<string, ChangedFileRecord> } {
  const key = normalizeRel(path);
  const existing = key ? changedFiles.get(key) : undefined;
  if (!key || !existing) {
    return { updated: false, changedFiles };
  }
  return {
    updated: true,
    changedFiles: recordAttributedEdit(changedFiles, {
      path: key,
      status: after == null ? 'deleted' : existing.status === 'added' ? 'added' : 'modified',
      before: existing.before,
      after,
      external: existing.external,
      absPath: existing.absPath,
    }),
  };
}

/** Apply a batch of watcher/git refreshes. Paths not already tracked are skipped. */
export function refreshTrackedPathsOnly(
  changedFiles: Map<string, ChangedFileRecord>,
  events: ReadonlyArray<{ path: string; after: string | null }>,
): Map<string, ChangedFileRecord> {
  let next = changedFiles;
  for (const event of events) {
    next = refreshTrackedLineStats(next, event.path, event.after).changedFiles;
  }
  return next;
}

export function listChangedFiles(
  changedFiles: Map<string, ChangedFileRecord>,
): ReviewFile[] {
  const files: ReviewFile[] = [];
  for (const change of changedFiles.values()) {
    files.push({
      path: change.path,
      status: change.status,
      additions: change.additions,
      deletions: change.deletions,
      external: change.external,
      absPath: change.absPath,
    });
  }
  return files.sort((a, b) => a.path.localeCompare(b.path));
}

/** Keep accepts disk and drops entries. Only paths owned by this map are removed. */
export function keepChangedFiles(
  changedFiles: Map<string, ChangedFileRecord>,
  paths?: readonly string[],
): Map<string, ChangedFileRecord> {
  const next = new Map(changedFiles);
  const keys = paths?.length
    ? paths.map((p) => normalizeRel(p)).filter(Boolean)
    : [...next.keys()];
  for (const key of keys) {
    next.delete(key);
  }
  return next;
}

/** Undo targets are the intersection of the request with this tab's own entries. */
export function undoTargetPaths(
  changedFiles: Map<string, ChangedFileRecord>,
  paths?: readonly string[],
): string[] {
  if (!paths?.length) return [...changedFiles.keys()].sort();
  const owned: string[] = [];
  for (const raw of paths) {
    const key = normalizeRel(raw);
    if (key && changedFiles.has(key)) owned.push(key);
  }
  return owned;
}

export interface TabPathOwner {
  tabId: string;
  title: string;
  paths: readonly string[];
}

/** Other tabs that also track any of `paths` (same workspace path edited twice). */
export function overlappingChangedPaths(
  tabs: readonly TabPathOwner[],
  activeTabId: string,
  paths: readonly string[],
): Array<{ tabId: string; title: string; paths: string[] }> {
  const want = new Set(paths.map((p) => normalizeRel(p)).filter(Boolean));
  if (!want.size) return [];
  const out: Array<{ tabId: string; title: string; paths: string[] }> = [];
  for (const tab of tabs) {
    if (tab.tabId === activeTabId) continue;
    const hit = tab.paths.map((p) => normalizeRel(p)).filter((p) => want.has(p));
    if (hit.length) {
      out.push({ tabId: tab.tabId, title: tab.title || 'Chat', paths: hit });
    }
  }
  return out;
}

export function snapshotsToChangedFiles(
  snapshots: Map<string, TrackedChange> | undefined,
): Map<string, ChangedFileRecord> {
  const out = new Map<string, ChangedFileRecord>();
  if (!snapshots) return out;
  for (const [key, change] of snapshots) {
    const stats = lineDiffStats(change.before, change.after);
    out.set(key, {
      path: change.path || key,
      status: change.status,
      before: change.before,
      after: change.after,
      additions: stats.additions,
      deletions: stats.deletions,
      createdThisTurn: change.createdThisTurn,
      deletedThisTurn: change.deletedThisTurn,
    });
  }
  return out;
}

export function changedFilesToSnapshots(
  changedFiles: Map<string, ChangedFileRecord> | undefined,
): Map<string, TrackedChange> {
  const out = new Map<string, TrackedChange>();
  if (!changedFiles) return out;
  for (const [key, change] of changedFiles) {
    out.set(key, {
      path: change.path || key,
      status: change.status,
      before: change.before,
      after: change.after,
      createdThisTurn: change.createdThisTurn,
      deletedThisTurn: change.deletedThisTurn,
    });
  }
  return out;
}

const SHELL_WRITE = /^(?:mv|cp|rm|touch|mkdir|tee|install)$/i;

/**
 * Paths a shell command likely writes. Reads (`cat`, `git status`) are ignored.
 * Flags, URLs, and bare words are not treated as files.
 */
export function shellTouchedPaths(command: string): string[] {
  const out: string[] = [];
  const push = (raw: string) => {
    const t = String(raw || '').replace(/^['"]|['"]$/g, '').trim();
    if (!t || t.startsWith('-') || /^https?:/i.test(t)) return;
    if (!/[\\/]|\.[A-Za-z0-9]{1,8}$/.test(t)) return;
    if (!out.includes(t)) out.push(t);
  };
  const text = String(command || '');
  for (const match of text.matchAll(/(?:>>?)\s*(['"]?)([^\s'";]+)\1/g)) {
    push(match[2] || '');
  }
  for (const segment of text.split(/&&|\|\||;|\n/)) {
    const parts = segment.trim().split(/\s+/).filter(Boolean);
    const cmd = (parts[0] || '').replace(/^.*[\\/]/, '');
    if (!SHELL_WRITE.test(cmd)) continue;
    for (const part of parts.slice(1)) push(part);
  }
  return out;
}

export interface CliRestartTab {
  tabId: string;
  active: boolean;
  hasTransport: boolean;
  everSpawned: boolean;
  sessionId?: string;
  permissionMode: string;
  pendingQueue: readonly unknown[];
  changedFilePaths: readonly string[];
  explicitlyAllowedPaths: readonly string[];
  filesChangedExpanded: boolean;
  hibernated: boolean;
}

export interface CliRestartPlan {
  terminateTabIds: string[];
  /** Active tab to respawn immediately, when it already had a session or process. */
  respawnTabId?: string;
  hibernateTabIds: string[];
}

/** Full CLI restart: kill every live child, respawn the active tab, hibernate the rest. */
export function planRestartAllAuggie(tabs: readonly CliRestartTab[]): CliRestartPlan {
  const active = tabs.find((t) => t.active);
  const respawn =
    active && (active.everSpawned || Boolean(active.sessionId) || active.hasTransport)
      ? active.tabId
      : undefined;
  return {
    terminateTabIds: tabs.filter((t) => t.hasTransport).map((t) => t.tabId),
    respawnTabId: respawn,
    hibernateTabIds: tabs.filter((t) => t.tabId !== active?.tabId).map((t) => t.tabId),
  };
}

/** State that must survive a restart (transcript lives outside the process). */
export function stateAfterRestart(tab: CliRestartTab, plan: CliRestartPlan): CliRestartTab {
  const background = plan.hibernateTabIds.includes(tab.tabId);
  return {
    ...tab,
    hasTransport: tab.tabId === plan.respawnTabId,
    hibernated: background,
    sessionId: tab.sessionId,
    permissionMode: tab.permissionMode,
    pendingQueue: [...tab.pendingQueue],
    changedFilePaths: [...tab.changedFilePaths],
    explicitlyAllowedPaths: [...tab.explicitlyAllowedPaths],
    filesChangedExpanded: tab.filesChangedExpanded,
    everSpawned: tab.everSpawned || tab.tabId === plan.respawnTabId,
  };
}
