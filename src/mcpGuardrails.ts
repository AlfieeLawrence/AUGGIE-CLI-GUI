import { spawn } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import {
  augmentSettingsPaths,
  readJsoncFile,
} from './augmentSettings';

export type McpOrigin = 'User' | 'Local' | 'Project';

/** Names only — never headers/env/command payloads. */
export function listMcpServerNamesFromSettings(settings: Record<string, unknown> | undefined): string[] {
  const raw = settings?.mcpServers;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return [];
  }
  return Object.keys(raw as Record<string, unknown>)
    .map((k) => k.trim())
    .filter(Boolean);
}

/**
 * Resolve MCP server origin without reading secret fields.
 * Precedence for a given name: Local > Project > User.
 */
export function resolveMcpServerOrigins(workspaceRoot?: string): Map<string, McpOrigin> {
  const paths = augmentSettingsPaths(workspaceRoot);
  const home = listMcpServerNamesFromSettings(readJsoncFile(paths.homePath));
  const project = paths.workspacePath
    ? listMcpServerNamesFromSettings(readJsoncFile(paths.workspacePath))
    : [];
  const local = paths.localPath
    ? listMcpServerNamesFromSettings(readJsoncFile(paths.localPath))
    : [];

  const out = new Map<string, McpOrigin>();
  for (const name of home) out.set(name, 'User');
  for (const name of project) out.set(name, 'Project');
  for (const name of local) out.set(name, 'Local');
  return out;
}

/**
 * Committed project config risks (workspace `.augment/settings.json` only — not local/home).
 * Detects keys without exposing values.
 */
export function projectAugmentConfigRisk(workspaceRoot?: string): {
  hasMcpServers: boolean;
  hasShellCommandPrefix: boolean;
  warning?: string;
} {
  if (!workspaceRoot) {
    return { hasMcpServers: false, hasShellCommandPrefix: false };
  }
  const projectPath = path.join(workspaceRoot, '.augment', 'settings.json');
  const data = readJsoncFile(projectPath);
  if (!data) {
    return { hasMcpServers: false, hasShellCommandPrefix: false };
  }
  const hasMcpServers =
    Boolean(data.mcpServers) &&
    typeof data.mcpServers === 'object' &&
    !Array.isArray(data.mcpServers) &&
    Object.keys(data.mcpServers as object).length > 0;
  const hasShellCommandPrefix =
    typeof data.shellCommandPrefix === 'string'
      ? Boolean(data.shellCommandPrefix.trim())
      : Array.isArray(data.shellCommandPrefix)
        ? data.shellCommandPrefix.length > 0
        : Boolean(data.shellCommandPrefix);

  const bits: string[] = [];
  if (hasMcpServers) bits.push('mcpServers');
  if (hasShellCommandPrefix) bits.push('shellCommandPrefix');
  return {
    hasMcpServers,
    hasShellCommandPrefix,
    warning: bits.length
      ? `This repo’s committed .augment/settings.json defines ${bits.join(' and ')}. Review before trusting MCP/shell behavior.`
      : undefined,
  };
}

/** Generic execute-tool meta-tool — session/workspace allow must never apply. */
export function isExecuteToolMeta(toolName: string, kind?: string, title?: string): boolean {
  const blob = `${kind ?? ''} ${toolName} ${title ?? ''}`.toLowerCase();
  return /(?:^|[\s_-])execute[-_ ]?tool(?:$|[\s_-])/.test(` ${blob} `) ||
    /^(execute-tool|execute_tool)$/i.test(toolName.trim());
}

const SECRET_KEY =
  /^(authorization|auth|token|password|passwd|secret|api[_-]?key|access[_-]?key|refresh[_-]?token|client[_-]?secret|headers|env|cookie|credential|bearer)$/i;

/** Redact sensitive keys recursively for logs / approval previews. */
export function redactSecrets<T>(value: T, depth = 0): T {
  if (depth > 8) {
    return '[truncated]' as T;
  }
  if (Array.isArray(value)) {
    return value.map((v) => redactSecrets(v, depth + 1)) as T;
  }
  if (!value || typeof value !== 'object') {
    if (typeof value === 'string' && looksSecretString(value)) {
      return '[redacted]' as T;
    }
    return value;
  }
  const out: Record<string, unknown> = {};
  for (const [key, v] of Object.entries(value as Record<string, unknown>)) {
    if (SECRET_KEY.test(key) || /token|password|secret|authorization|api[_-]?key/i.test(key)) {
      out[key] = '[redacted]';
    } else {
      out[key] = redactSecrets(v, depth + 1);
    }
  }
  return out as T;
}

function looksSecretString(value: string): boolean {
  return (
    /api[_-]?key|token|authorization|password|secret|bearer\s+[a-z0-9._-]+|AUGMENT_API/i.test(
      value,
    ) && value.length > 8
  );
}

/**
 * Formatted JSON args for approval cards only — never persisted to threadStore.
 * Secrets redacted; clipped for UI.
 */
export function formatToolArgsPreview(rawInput: unknown, maxChars = 2000): string | undefined {
  if (rawInput == null) {
    return undefined;
  }
  try {
    const redacted = redactSecrets(rawInput);
    const text =
      typeof redacted === 'string'
        ? redacted
        : JSON.stringify(redacted, null, 2);
    if (!text.trim()) {
      return undefined;
    }
    return text.length > maxChars ? `${text.slice(0, maxChars - 1)}…` : text;
  } catch {
    return undefined;
  }
}

/** `git rev-parse --is-inside-work-tree` — false for non-git folders. */
export function isInsideGitWorkTree(cwd: string): Promise<boolean> {
  return new Promise((resolve) => {
    const child = spawn('git', ['rev-parse', '--is-inside-work-tree'], {
      cwd,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    let out = '';
    child.stdout?.on('data', (chunk: Buffer | string) => {
      out += String(chunk);
    });
    child.on('close', (code) => {
      resolve(code === 0 && out.trim().toLowerCase() === 'true');
    });
    child.on('error', () => resolve(false));
  });
}

/** `git check-ignore` — true when path is ignored. */
export function isGitIgnored(cwd: string, relOrAbsPath: string): Promise<boolean> {
  return new Promise((resolve) => {
    const child = spawn('git', ['check-ignore', '-q', relOrAbsPath], {
      cwd,
      windowsHide: true,
      stdio: 'ignore',
    });
    child.on('close', (code) => resolve(code === 0));
    child.on('error', () => resolve(false));
  });
}

/**
 * Whether to show the `.augment/settings.local.json is not gitignored` warning.
 * Suppress outside git work trees; in git repos warn when the file is not ignored.
 */
export async function shouldWarnLocalSettingsNotGitignored(
  workspaceRoot: string,
  deps?: {
    isInsideGit?: (cwd: string) => Promise<boolean>;
    isIgnored?: (cwd: string, rel: string) => Promise<boolean>;
  },
): Promise<boolean> {
  const insideGit = deps?.isInsideGit ?? isInsideGitWorkTree;
  const ignored = deps?.isIgnored ?? isGitIgnored;
  if (!(await insideGit(workspaceRoot))) {
    return false;
  }
  return !(await ignored(workspaceRoot, localSettingsRelPath()));
}

export function localSettingsRelPath(): string {
  return path.join('.augment', 'settings.local.json');
}

export function localSettingsExists(workspaceRoot: string): boolean {
  try {
    return fs.existsSync(path.join(workspaceRoot, '.augment', 'settings.local.json'));
  } catch {
    return false;
  }
}
