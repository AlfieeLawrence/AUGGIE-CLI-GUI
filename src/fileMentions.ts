import * as os from 'os';
import * as path from 'path';

/**
 * Structured `@` mention hit — workspace-relative paths for in-workspace files,
 * absolute fsPaths for external tabs / Attach picks (never broken `../../`).
 */
export interface FileMentionHit {
  /** Token inserted after `@`. */
  path: string;
  /** Basename (or short label). */
  label: string;
  /** Secondary line: rel path or `~/…/file`. */
  detail?: string;
  /** e.g. `Open` / `Open · External`. */
  badge?: string;
  external: boolean;
  open: boolean;
  active?: boolean;
}

export interface OpenTabFile {
  fsPath: string;
  isActive?: boolean;
}

export function canonicalFsPath(fsPath: string): string {
  const resolved = path.resolve(fsPath.trim());
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

export function pathsEqual(a: string, b: string): boolean {
  return canonicalFsPath(a) === canonicalFsPath(b);
}

/** Display absolute paths as `~/…` when under the home directory. */
export function shortenHomePath(absPath: string, homeDir = os.homedir()): string {
  const abs = path.resolve(absPath);
  const home = path.resolve(homeDir);
  const rel = path.relative(home, abs);
  if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) {
    return `~/${rel.replace(/\\/g, '/')}`;
  }
  return abs.replace(/\\/g, '/');
}

/**
 * Resolve an `@` / Attach token to an absolute filesystem path.
 * Absolute tokens stay absolute; relative tokens join the workspace root.
 */
export function resolveAttachmentPath(
  raw: string,
  workspaceRoot?: string,
): string {
  const trimmed = raw.trim().replace(/^@/, '');
  if (!trimmed) return trimmed;
  if (path.isAbsolute(trimmed)) {
    return path.resolve(trimmed);
  }
  // Windows drive-relative already absolute via path.isAbsolute.
  if (workspaceRoot?.trim()) {
    return path.resolve(workspaceRoot.trim(), trimmed);
  }
  return path.resolve(trimmed);
}

export function isPathInsideWorkspace(
  filePath: string,
  workspaceRoot: string | undefined,
): boolean {
  if (!workspaceRoot?.trim() || !filePath?.trim()) return false;
  try {
    const root = path.resolve(workspaceRoot.trim());
    const target = path.isAbsolute(filePath)
      ? path.resolve(filePath)
      : path.resolve(root, filePath);
    const rel = path.relative(root, target);
    return Boolean(rel) && !rel.startsWith('..') && !path.isAbsolute(rel);
  } catch {
    return false;
  }
}

/**
 * True when `filePath` is exactly one of the user-attached paths for this turn
 * (Assisted may auto-allow **read** only on these external files).
 */
export function isExactAttachedPath(
  filePath: string | undefined,
  attachedAbsPaths: ReadonlyArray<string> | ReadonlySet<string> | undefined,
  workspaceRoot?: string,
): boolean {
  if (!filePath?.trim() || !attachedAbsPaths) return false;
  const target = resolveAttachmentPath(filePath, workspaceRoot);
  for (const attached of attachedAbsPaths) {
    if (!attached?.trim()) continue;
    if (pathsEqual(target, resolveAttachmentPath(attached, workspaceRoot))) {
      return true;
    }
  }
  return false;
}

export function matchesMentionQuery(hit: FileMentionHit, query: string): boolean {
  const q = query.trim().replace(/^@/, '').toLowerCase();
  if (!q) return true;
  const hay = `${hit.label} ${hit.detail || ''} ${hit.path}`.toLowerCase();
  return hay.includes(q);
}

/**
 * Merge open editor tabs (active first) ahead of workspace findFiles results.
 * Dedupes by canonical fsPath. External open tabs keep absolute `path`.
 */
export function buildFileMentionHits(options: {
  query: string;
  workspaceRoot?: string;
  openTabs: OpenTabFile[];
  /** Workspace-relative paths from findFiles. */
  workspaceRels: string[];
  homeDir?: string;
  limit?: number;
}): FileMentionHit[] {
  const limit = Math.max(1, options.limit ?? 40);
  const root = options.workspaceRoot?.trim();
  const home = options.homeDir ?? os.homedir();
  const seen = new Set<string>();
  const hits: FileMentionHit[] = [];

  const push = (hit: FileMentionHit, absForDedupe: string): void => {
    if (!matchesMentionQuery(hit, options.query)) return;
    const key = canonicalFsPath(absForDedupe);
    if (seen.has(key)) return;
    seen.add(key);
    hits.push(hit);
  };

  const tabs = [...options.openTabs].sort((a, b) => {
    if (a.isActive === b.isActive) return 0;
    return a.isActive ? -1 : 1;
  });

  for (const tab of tabs) {
    if (hits.length >= limit) break;
    const abs = path.resolve(tab.fsPath);
    const external = !isPathInsideWorkspace(abs, root);
    const label = path.basename(abs);
    const rel =
      root && !external
        ? path.relative(root, abs).replace(/\\/g, '/')
        : undefined;
    const detail = external ? shortenHomePath(abs, home) : rel || label;
    push(
      {
        path: external ? abs : rel || abs,
        label,
        detail,
        badge: external ? 'Open · External' : 'Open',
        external,
        open: true,
        active: Boolean(tab.isActive),
      },
      abs,
    );
  }

  for (const rel of options.workspaceRels) {
    if (hits.length >= limit) break;
    const norm = rel.replace(/\\/g, '/').replace(/^\.\//, '');
    if (!norm || norm.startsWith('..')) continue;
    const abs = root ? path.resolve(root, norm) : path.resolve(norm);
    push(
      {
        path: norm,
        label: path.basename(norm),
        detail: norm,
        external: false,
        open: false,
      },
      abs,
    );
  }

  return hits;
}

/** Collect open `TabInputText` file tabs from VS Code tab groups (pure shape). */
export function collectOpenTextTabFiles(
  groups: ReadonlyArray<{
    activeTab?: { input?: unknown } | undefined;
    tabs: ReadonlyArray<{ input?: unknown }>;
  }>,
  isTextFileTab: (input: unknown) => input is { uri: { scheme: string; fsPath: string } },
): OpenTabFile[] {
  const out: OpenTabFile[] = [];
  const seen = new Set<string>();
  for (const group of groups) {
    for (const tab of group.tabs) {
      const input = tab.input;
      if (!isTextFileTab(input)) continue;
      if (input.uri.scheme !== 'file') continue;
      const fsPath = input.uri.fsPath;
      const key = canonicalFsPath(fsPath);
      if (seen.has(key)) continue;
      seen.add(key);
      const activeInput = group.activeTab?.input;
      const isActive =
        Boolean(activeInput) &&
        isTextFileTab(activeInput) &&
        activeInput.uri.scheme === 'file' &&
        pathsEqual(activeInput.uri.fsPath, fsPath);
      out.push({ fsPath, isActive });
    }
  }
  return out;
}
