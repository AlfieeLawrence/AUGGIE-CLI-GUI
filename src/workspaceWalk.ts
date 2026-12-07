/**
 * Recursive workspace file walk for turn-start / turn-end Change Review diffs.
 * Skips heavy/generated dirs and binary extensions; files only (never directories).
 */

import * as fs from 'fs';
import * as path from 'path';
import { canonicalizeFsPath } from './pathCanonical';
import { shouldIgnore, toWorkspaceRel } from './reviewTracker';

export const REVIEW_SKIP_DIR_NAMES = new Set([
  '.git',
  'node_modules',
  '.venv',
  '__pycache__',
  '.next',
  'dist',
  'build',
  '.turbo',
  '.cache',
  'coverage',
  'site-packages',
  '.pytest_cache',
]);

const BINARY_EXTS = new Set([
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.webp',
  '.ico',
  '.bmp',
  '.pdf',
  '.zip',
  '.gz',
  '.tar',
  '.7z',
  '.rar',
  '.exe',
  '.dll',
  '.so',
  '.dylib',
  '.bin',
  '.wasm',
  '.parquet',
  '.csv',
  '.duckdb',
  '.sqlite',
  '.db',
  '.woff',
  '.woff2',
  '.ttf',
  '.eot',
  '.mp3',
  '.mp4',
  '.mov',
  '.avi',
  '.pyc',
  '.class',
  '.o',
  '.a',
]);

const MAX_WALK_FILES = 12_000;
const MAX_FILE_BYTES = 2 * 1024 * 1024;

export type WorkspaceWalkFs = {
  readdir: (
    dir: string,
    opts: { withFileTypes: true },
  ) => Promise<fs.Dirent[]>;
  stat: (abs: string) => Promise<{ isFile(): boolean; size: number }>;
};

const nodeWalkFs: WorkspaceWalkFs = {
  readdir: (dir, opts) => fs.promises.readdir(dir, opts),
  stat: (abs) => fs.promises.stat(abs),
};

function isBinaryExt(fileName: string): boolean {
  const dot = fileName.lastIndexOf('.');
  if (dot < 0) return false;
  return BINARY_EXTS.has(fileName.slice(dot).toLowerCase());
}

/**
 * Recursively list review keys (workspace-relative `/` paths, or absolute
 * external keys via canonicalize) for regular files under `root`.
 */
export async function listWorkspaceReviewFiles(
  root: string,
  opts?: { fsImpl?: WorkspaceWalkFs; maxFiles?: number },
): Promise<string[]> {
  const fsImpl = opts?.fsImpl || nodeWalkFs;
  const maxFiles = opts?.maxFiles ?? MAX_WALK_FILES;
  const resolvedRoot = path.resolve(root);
  const out: string[] = [];

  async function walk(dir: string): Promise<void> {
    if (out.length >= maxFiles) return;
    let entries: fs.Dirent[];
    try {
      entries = await fsImpl.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      if (out.length >= maxFiles) return;
      const name = ent.name;
      if (!name || name === '.' || name === '..') continue;
      if (name.includes('\0')) continue;
      const abs = path.join(dir, name);
      // Node Dirent: prefer methods; some test doubles only set flags.
      const isDir =
        typeof ent.isDirectory === 'function' ? ent.isDirectory() : false;
      const isFile = typeof ent.isFile === 'function' ? ent.isFile() : false;
      if (isDir) {
        if (REVIEW_SKIP_DIR_NAMES.has(name)) continue;
        await walk(abs);
        continue;
      }
      if (!isFile) continue;
      if (isBinaryExt(name)) continue;
      const rel = toWorkspaceRel(resolvedRoot, abs);
      if (!rel || shouldIgnore(rel)) continue;
      try {
        const st = await fsImpl.stat(abs);
        if (!st.isFile() || st.size > MAX_FILE_BYTES) continue;
      } catch {
        continue;
      }
      // Canonical key identical to Change Review / step rail.
      const key = canonicalizeFsPath(abs, resolvedRoot);
      const reviewKey = toWorkspaceRel(resolvedRoot, key) || rel;
      out.push(reviewKey.replace(/\\/g, '/'));
    }
  }

  await walk(resolvedRoot);
  return out;
}

/** Diff end-turn files against turn-start — returns only newly created file keys. */
export function newFilesSinceTurnStart(
  turnStartFiles: ReadonlySet<string>,
  endTurnFiles: readonly string[],
): string[] {
  const created: string[] = [];
  for (const key of endTurnFiles) {
    const n = key.replace(/\\/g, '/');
    if (!n || turnStartFiles.has(n)) continue;
    created.push(n);
  }
  return created;
}
