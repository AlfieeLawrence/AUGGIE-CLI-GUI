import * as fs from 'fs';
import { isSessionFilePath } from './sessionFiles';
import { findSessionJsonlPath } from './sessionTelemetry';
import type { PermissionPreset } from './permissions';
import { permissionCliArgs } from './permissions';

export type TerminalHandoffPlan = {
  name: string;
  cwd: string;
  shellArgs: string[];
  /** Full command line for logging / tests (shell-escaped). */
  commandLine: string;
};

export type TabSessionRef = {
  tabId: string;
  title?: string;
  /** Native Auggie UUID or on-disk session path owned by this tab only. */
  sessionId?: string;
  sessionFilePath?: string;
};

export type HandedOffTabState = {
  terminalName: string;
  openedAt: number;
  /** Pre-handoff `.jsonl` snapshot for post-TUI drift detection. */
  jsonlStat?: { path?: string; mtimeMs: number; size: number };
};

/**
 * Resolve a Terminal `--session` path STRICTLY from the active tab.
 * Returns a path/id ONLY when a persisted `.jsonl` exists on disk under
 * sessions-v2 or sessions. Never returns a bare UUID that would make Auggie
 * print "No session found matching…". Empty / new tabs → undefined (fresh auggie).
 */
export function resolveTabSessionForHandoff(
  tab: TabSessionRef | undefined,
  options?: { homeDir?: string },
): string | undefined {
  if (!tab?.tabId) return undefined;

  const file = tab.sessionFilePath?.trim();
  if (file && fs.existsSync(file)) {
    return file;
  }

  const id = tab.sessionId?.trim();
  if (!id) return undefined;

  if (isSessionFilePath(id) && fs.existsSync(id)) {
    return id;
  }

  const jsonl = findSessionJsonlPath(id, { homeDir: options?.homeDir });
  if (jsonl && fs.existsSync(jsonl)) {
    return jsonl;
  }

  // UUID without a persisted .jsonl → treat as empty tab (fresh auggie).
  return undefined;
}

/** @deprecated Prefer resolveTabSessionForHandoff. */
export function resolveSessionPathForHandoff(
  nativeSessionId: string | undefined,
  options?: { homeDir?: string },
): string | undefined {
  return resolveTabSessionForHandoff(
    nativeSessionId ? { tabId: 'legacy', sessionId: nativeSessionId } : undefined,
    options,
  );
}

export function shellEscape(arg: string): string {
  if (process.platform === 'win32') {
    if (!/[ \t"]/g.test(arg)) return arg;
    return `"${arg.replace(/"/g, '\\"')}"`;
  }
  if (/^[A-Za-z0-9_./:=+-]+$/.test(arg)) return arg;
  return `'${arg.replace(/'/g, `'\\''`)}'`;
}

/**
 * Build the Terminal handoff command for one tab.
 * - Persisted `.jsonl` exists → `auggie --session <path> …`
 * - Otherwise → plain `auggie …` (NO `--session`, NO `--resume`)
 */
export function buildTerminalHandoffCommand(options: {
  auggiePath?: string;
  sessionPath?: string;
  tabTitle: string;
  cwd: string;
  permissionPreset: PermissionPreset;
  extraWorkspaceRoots?: string[];
}): TerminalHandoffPlan {
  const bin = (options.auggiePath || 'auggie').trim() || 'auggie';
  const args: string[] = [bin];
  const sessionPath = options.sessionPath?.trim();
  // Only pass --session when the caller verified a persisted .jsonl path.
  if (sessionPath && fs.existsSync(sessionPath)) {
    args.push('--session', sessionPath);
  }
  for (const flag of permissionCliArgs(options.permissionPreset)) {
    args.push(flag);
  }
  for (const root of options.extraWorkspaceRoots || []) {
    if (root?.trim()) {
      args.push('--add-workspace', root.trim());
    }
  }
  const commandLine = args.map(shellEscape).join(' ');
  const safeTitle = (options.tabTitle || 'Chat').trim().slice(0, 40) || 'Chat';
  return {
    name: `Auggie — ${safeTitle}`,
    cwd: options.cwd,
    shellArgs: args,
    commandLine,
  };
}

/** Pure helper for per-tab handoff banner state (testable without vscode). */
export function setHandedOffTab(
  map: Record<string, HandedOffTabState>,
  tabId: string,
  state: HandedOffTabState,
): Record<string, HandedOffTabState> {
  return { ...map, [tabId]: state };
}

export function clearHandedOffTab(
  map: Record<string, HandedOffTabState>,
  tabId: string,
): Record<string, HandedOffTabState> {
  if (!map[tabId]) return map;
  const next = { ...map };
  delete next[tabId];
  return next;
}

export function isTabHandedOff(
  map: Record<string, HandedOffTabState>,
  tabId: string | undefined,
): boolean {
  return Boolean(tabId && map[tabId]);
}

export const TERMINAL_BUSY_MESSAGE =
  'Stop or wait for the current response before handing off to Terminal';

export const FORK_BUSY_MESSAGE =
  'Wait for the current turn to finish before forking';
