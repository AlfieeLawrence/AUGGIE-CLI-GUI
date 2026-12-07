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

/** Prefer an on-disk `.jsonl` path; fall back to UUID / undefined for `--resume`. */
export function resolveSessionPathForHandoff(
  nativeSessionId: string | undefined,
  options?: { homeDir?: string },
): string | undefined {
  const id = nativeSessionId?.trim();
  if (!id) return undefined;
  if (isSessionFilePath(id) && fs.existsSync(id)) {
    return id;
  }
  if (isSessionUuid(id) || id.length >= 8) {
    return findSessionJsonlPath(id, { homeDir: options?.homeDir }) || id;
  }
  return findSessionJsonlPath(id, { homeDir: options?.homeDir });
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
 * Build the exact `auggie --session <path>` (or `--resume`) handoff command
 * with current permission flags.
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
  } else {
    args.push('--resume');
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

export const TERMINAL_BUSY_MESSAGE =
  'Stop or wait for the current response before handing off to Terminal';

export const FORK_BUSY_MESSAGE =
  'Wait for the current turn to finish before forking';
