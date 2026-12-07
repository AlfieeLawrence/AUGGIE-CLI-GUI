import * as fs from 'fs';
import { isSessionFilePath, isSessionUuid } from './sessionFiles';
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

/**
 * Resolve the session reference for Terminal handoff STRICTLY from the active tab.
 * Never accepts a global/transport fallback — empty tabs return undefined (fresh auggie).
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
  // Prefer on-disk jsonl for this tab's UUID; otherwise pass the UUID itself.
  const jsonl = findSessionJsonlPath(id, { homeDir: options?.homeDir });
  if (jsonl) return jsonl;
  if (isSessionUuid(id) || id.length >= 8) return id;
  return undefined;
}

/** @deprecated Prefer resolveTabSessionForHandoff — kept for older call sites. */
export function resolveSessionPathForHandoff(
  nativeSessionId: string | undefined,
  options?: { homeDir?: string },
): string | undefined {
  return resolveTabSessionForHandoff(
    nativeSessionId
      ? { tabId: 'legacy', sessionId: nativeSessionId }
      : undefined,
    options,
  );
}

/** Escape a single argument for the user's default shell (POSIX-ish + Windows-safe quotes). */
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
 * - With a session path/id → `auggie --session <ref> …`
 * - Empty/new tab → plain `auggie …` (NO `--session`, NO `--resume`) so we never
 *   reopen another tab's UUID.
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
  if (options.sessionPath?.trim()) {
    args.push('--session', options.sessionPath.trim());
  }
  // Intentionally no --resume fallback — that reused the wrong workspace session.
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

export const TERMINAL_BUSY_MESSAGE =
  'Stop or wait for the current response before handing off to Terminal';

export const FORK_BUSY_MESSAGE =
  'Wait for the current turn to finish before forking';
