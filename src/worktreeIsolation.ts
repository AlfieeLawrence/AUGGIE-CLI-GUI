import * as fs from 'fs';
import * as path from 'path';

export interface WorktreeEntry {
  path: string;
  branch: string;
}

export function realPathOrResolved(target: string): string {
  // Git worktree paths may use either slash style. Normalize before resolve so
  // Linux does not treat `\` as a literal filename character.
  const resolved = path.resolve(target.replace(/\\/g, '/'));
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

export function worktreePermissionMode(
  requested: string,
  unresolved: boolean,
): string {
  return unresolved ? 'assisted' : requested;
}
