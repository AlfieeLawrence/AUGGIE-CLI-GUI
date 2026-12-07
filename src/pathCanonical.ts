import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { normalizeRel, shouldIgnore, toWorkspaceRel } from './reviewTracker';

/**
 * Canonical absolute filesystem path for review / telemetry keys.
 * Strips `file://`, expands `~/`, resolves relative to `cwd`, and realpath's
 * existing parents so `/tmp` and `/private/tmp` collapse on macOS.
 */
export function canonicalizeFsPath(
  rawPath: string,
  cwd: string,
  homeDir = os.homedir(),
): string {
  let raw = String(rawPath ?? '').trim();
  if (!raw) {
    return path.resolve(cwd || process.cwd());
  }

  if (/^file:/i.test(raw)) {
    raw = fileUriToFsPath(raw);
  }

  if (raw === '~') {
    raw = homeDir;
  } else if (raw.startsWith('~/') || raw.startsWith('~\\')) {
    raw = path.join(homeDir, raw.slice(2));
  }

  const base = cwd?.trim() ? path.resolve(cwd.trim()) : process.cwd();
  const abs = path.isAbsolute(raw) ? path.resolve(raw) : path.resolve(base, raw);

  try {
    if (fs.existsSync(abs)) {
      return fs.realpathSync.native(abs);
    }
    const parent = path.dirname(abs);
    if (fs.existsSync(parent)) {
      return path.join(fs.realpathSync.native(parent), path.basename(abs));
    }
  } catch {
    // fall through to unresolved abs
  }
  return abs;
}

export function fileUriToFsPath(uri: string): string {
  try {
    const parsed = new URL(uri);
    let pathname = decodeURIComponent(parsed.pathname || '');
    // Windows: file:///C:/Users/... → /C:/Users/... → C:/Users/...
    if (process.platform === 'win32' && /^\/[A-Za-z]:\//.test(pathname)) {
      pathname = pathname.slice(1);
    }
    return pathname;
  } catch {
    return uri.replace(/^file:\/\//i, '');
  }
}

export function isAbsoluteReviewKey(key: string): boolean {
  const n = key.trim();
  return path.isAbsolute(n) || /^[A-Za-z]:[\\/]/.test(n);
}

/** Display key for maps: workspace-relative or absolute (never `../`). */
export function normalizeReviewKey(key: string): string {
  const trimmed = key.trim();
  if (!trimmed) return '';
  if (isAbsoluteReviewKey(trimmed)) {
    return path.resolve(trimmed);
  }
  return normalizeRel(trimmed);
}

export type ReviewPathRef = {
  /** Tracker / UI key: workspace-relative OR absolute for external. */
  key: string;
  absPath: string;
  external: boolean;
};

/**
 * Map any ACP / editor path onto a review key. External files keep absolute keys
 * (never silently dropped for being outside workspaceRoot).
 */
export function toReviewKey(
  workspaceRoot: string,
  rawPath: string,
  cwd?: string,
): ReviewPathRef | undefined {
  const raw = String(rawPath ?? '').trim();
  if (!raw) return undefined;
  const abs = canonicalizeFsPath(raw, cwd || workspaceRoot);
  const rel = toWorkspaceRel(workspaceRoot, abs);
  if (rel) {
    if (shouldIgnore(rel)) return undefined;
    return { key: rel, absPath: abs, external: false };
  }
  // Outside workspace — absolute key.
  if (shouldIgnore(normalizeRel(abs)) || shouldIgnore(path.basename(abs))) {
    return undefined;
  }
  return { key: abs, absPath: abs, external: true };
}

export function shortenHomePath(absPath: string, homeDir = os.homedir()): string {
  const abs = path.resolve(absPath);
  const home = path.resolve(homeDir);
  const rel = path.relative(home, abs);
  if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) {
    return `~/${rel.replace(/\\/g, '/')}`;
  }
  return abs.replace(/\\/g, '/');
}

/** Resolve tracker key → absolute path for disk I/O. */
export function absFromReviewKey(workspaceRoot: string, key: string): string {
  const k = key.trim();
  if (isAbsoluteReviewKey(k)) {
    return path.resolve(k);
  }
  return path.resolve(workspaceRoot, k);
}
