import * as fs from 'fs';
import * as path from 'path';

export interface WorktreeEntry {
  path: string;
  branch: string;
}

/** Treat `\` as a separator so Windows-style paths compare equal on POSIX too. */
export function normalizeFilesystemPath(target: string): string {
  return String(target || '').replace(/\\/g, '/');
}

export function realPathOrResolved(target: string): string {
  const resolved = path.resolve(normalizeFilesystemPath(target));
  try {
    return fs.realpathSync.native ? fs.realpathSync.native(resolved) : fs.realpathSync(resolved);
  } catch {
    let current = resolved;
    const missing: string[] = [];
    while (!fs.existsSync(current)) {
      const parent = path.dirname(current);
      if (parent === current) return resolved;
      missing.unshift(path.basename(current));
      current = parent;
    }
    try {
      const real = fs.realpathSync.native ? fs.realpathSync.native(current) : fs.realpathSync(current);
      return path.join(real, ...missing);
    } catch {
      return resolved;
    }
  }
}

export function sameFilesystemPath(a: string, b: string): boolean {
  const left = realPathOrResolved(a).replace(/\\/g, '/').replace(/\/+$/, '');
  const right = realPathOrResolved(b).replace(/\\/g, '/').replace(/\/+$/, '');
  return process.platform === 'win32' ? left.toLowerCase() === right.toLowerCase() : left === right;
}

export function parseWorktreeList(stdout: string): WorktreeEntry[] {
  const entries: WorktreeEntry[] = [];
  let current: WorktreeEntry | undefined;
  for (const line of stdout.split(/\r?\n/)) {
    if (line.startsWith('worktree ')) {
      current = { path: line.slice('worktree '.length).trim(), branch: '' };
      entries.push(current);
    } else if (line.startsWith('branch ') && current) {
      current.branch = line.slice('branch '.length).replace(/^refs\/heads\//, '').trim();
    }
  }
  return entries;
}

/** Find the worktree created or reused for a tab. The primary checkout never counts as a match. */
export function matchWorktree(input: {
  before: readonly WorktreeEntry[];
  after: readonly WorktreeEntry[];
  slug: string;
  primaryRoot: string;
}): WorktreeEntry | undefined {
  const candidates = input.after.filter((item) => !sameFilesystemPath(item.path, input.primaryRoot));
  const slug = input.slug.trim();
  if (slug) {
    const wanted = slug.toLowerCase();
    const named = candidates.find(
      (item) =>
        item.branch.toLowerCase() === wanted ||
        path.basename(item.path.replace(/\\/g, '/').replace(/\/+$/, '')).toLowerCase() === wanted ||
        item.branch.toLowerCase().endsWith(`/${wanted}`),
    );
    if (named) return named;
  }
  const created = candidates.filter(
    (item) => !input.before.some((previous) => sameFilesystemPath(previous.path, item.path)),
  );
  if (!slug && created.length === 1) return created[0];
  if (slug && created.length === 1) {
    const only = created[0]!;
    const base = path.basename(only.path).toLowerCase();
    if (base.includes(slug.toLowerCase()) || only.branch.toLowerCase().includes(slug.toLowerCase())) return only;
  }
  return undefined;
}

export interface GitResult {
  code: number;
  stdout: string;
  stderr: string;
}

export type GitRunner = (args: string[], cwd: string) => Promise<GitResult>;

export function isDirtyStatus(porcelain: string): boolean {
  return porcelain.split(/\r?\n/).some((line) => line.trim().length > 0);
}

export function mergeWorktreeGuard(input: {
  primaryStatus: string;
  branch: string;
  worktreePath: string;
  primaryRoot: string;
  verified: boolean;
}): { ok: true } | { ok: false; reason: string } {
  if (!input.verified || !input.worktreePath || sameFilesystemPath(input.worktreePath, input.primaryRoot)) {
    return { ok: false, reason: 'This tab is not a verified worktree, so there is nothing to merge.' };
  }
  if (!input.branch.trim()) {
    return { ok: false, reason: 'The worktree has no branch checked out, so it cannot be merged.' };
  }
  if (isDirtyStatus(input.primaryStatus)) {
    return {
      ok: false,
      reason: 'The primary checkout has uncommitted changes. Commit or stash them before merging the worktree.',
    };
  }
  return { ok: true };
}

export function removeWorktreeGuard(input: {
  worktreeStatus: string;
  worktreePath: string;
  primaryRoot: string;
  verified: boolean;
  confirmedDirty: boolean;
}): { ok: true; force: boolean } | { ok: false; needsConfirmation: boolean; reason: string } {
  if (!input.verified || !input.worktreePath || sameFilesystemPath(input.worktreePath, input.primaryRoot)) {
    return { ok: false, needsConfirmation: false, reason: 'This tab is not a verified worktree, so it cannot be removed.' };
  }
  if (isDirtyStatus(input.worktreeStatus) && !input.confirmedDirty) {
    return {
      ok: false,
      needsConfirmation: true,
      reason: 'The worktree has uncommitted changes. Removing it discards those changes.',
    };
  }
  return { ok: true, force: isDirtyStatus(input.worktreeStatus) };
}

export type WorktreeRemovalOutcome =
  | { removed: true }
  | { removed: false; recovery: 'hibernated' | 'respawned' | 'hibernated-after-respawn-failure'; error: string; respawnError?: string };

/**
 * Stop the tab's process, then remove its worktree. Windows holds a directory lock while
 * the child process runs there, so the process has to stop first.
 * If removal fails, keep the tab usable: hibernate a background tab, or respawn the active tab.
 */
export async function removeWorktreeAndRecover(input: {
  stopProcess: () => Promise<void>;
  remove: () => Promise<GitResult>;
  isActive: boolean;
  hibernate: () => void | Promise<void>;
  respawn: () => Promise<void>;
}): Promise<WorktreeRemovalOutcome> {
  await input.stopProcess();
  let result: GitResult;
  try {
    result = await input.remove();
  } catch (err) {
    result = { code: 1, stdout: '', stderr: err instanceof Error ? err.message : String(err) };
  }
  if (result.code === 0) return { removed: true };

  const error = (result.stderr || result.stdout).trim() || `git worktree remove exited with code ${result.code}`;
  if (input.isActive) {
    try {
      await input.respawn();
      return { removed: false, recovery: 'respawned', error };
    } catch (err) {
      await input.hibernate();
      return {
        removed: false,
        recovery: 'hibernated-after-respawn-failure',
        error,
        respawnError: err instanceof Error ? err.message : String(err),
      };
    }
  }
  await input.hibernate();
  return { removed: false, recovery: 'hibernated', error };
}

export function mergeHasConflicts(result: GitResult): boolean {
  return result.code !== 0 && /conflict/i.test(`${result.stdout}\n${result.stderr}`);
}

export function worktreePermissionMode(
  requested: string,
  unresolved: boolean,
): string {
  return unresolved ? 'assisted' : requested;
}
