import * as fs from 'fs';
import * as path from 'path';
import { isReadOnlySql } from './sqlReadOnly';

export type InteractivePlusToolKind = 'file' | 'shell' | 'mcp' | 'other';

export interface PermissionDecision {
  decision: 'allow' | 'ask';
  reason: string;
}

/** Local schema/metadata tools that are always read-only when `_local`. */
const LOCAL_READONLY_TOOL_RE =
  /^(?:search_objects_local|list_\w+_local|describe_\w+_local|get_\w+_local|show_\w+_local)$/i;

const LOCAL_SQL_TOOLS = /^(?:execute_sql_local|run_sql_local|query_local)$/i;

/** Non-local / remote environments that must always ask. */
const REMOTE_SOURCE_RE =
  /(?:^|_)(?:dev|prod|staging|remote|cloud)(?:_|$)|playwright|browser_|http|sse/i;

export function isLocalMcpTool(toolName: string, server?: string): boolean {
  const tool = (toolName || '').trim();
  const srv = (server || '').trim();
  if (/_local$/i.test(tool)) return true;
  if (/_local$/i.test(srv) || /^local$/i.test(srv)) return true;
  return false;
}

export function isRemoteOrUntrustedMcp(toolName: string, server?: string): boolean {
  const blob = `${server || ''} ${toolName || ''}`.trim();
  if (!blob) return true;
  if (REMOTE_SOURCE_RE.test(blob)) return true;
  if (/playwright/i.test(blob)) return true;
  return false;
}

function extractSqlFromRawInput(rawInput: unknown): string | undefined {
  if (rawInput == null) return undefined;
  if (typeof rawInput === 'string') {
    const t = rawInput.trim();
    return t || undefined;
  }
  if (typeof rawInput === 'object') {
    const obj = rawInput as Record<string, unknown>;
    for (const key of ['sql', 'query', 'statement', 'text']) {
      const v = obj[key];
      if (typeof v === 'string' && v.trim()) return v;
    }
    const nested = obj.input ?? obj.arguments ?? obj.args;
    if (nested && nested !== rawInput) return extractSqlFromRawInput(nested);
  }
  return undefined;
}

/**
 * Interactive+ MCP auto-allow: local read-only schema tools + local SELECT/EXPLAIN/SHOW only.
 * Never trusts remote `readOnlyHint`.
 */
export function evaluateInteractivePlusMcp(input: {
  toolName?: string;
  server?: string;
  rawInput?: unknown;
  readOnlyHint?: boolean;
}): PermissionDecision {
  const toolName = (input.toolName || '').trim();
  const server = (input.server || '').trim();

  if (!toolName && !server) {
    return { decision: 'ask', reason: 'Unknown MCP tool requires approval' };
  }
  if (isRemoteOrUntrustedMcp(toolName, server)) {
    return {
      decision: 'ask',
      reason: 'Non-local or remote MCP requires approval',
    };
  }
  if (!isLocalMcpTool(toolName, server)) {
    return {
      decision: 'ask',
      reason: 'Non-local MCP source requires approval',
    };
  }

  if (LOCAL_READONLY_TOOL_RE.test(toolName)) {
    return {
      decision: 'allow',
      reason: 'Local read-only schema/metadata MCP tool',
    };
  }

  if (LOCAL_SQL_TOOLS.test(toolName)) {
    const sql = extractSqlFromRawInput(input.rawInput);
    if (!sql) {
      return { decision: 'ask', reason: 'Local SQL tool missing query text' };
    }
    if (isReadOnlySql(sql)) {
      return {
        decision: 'allow',
        reason: 'Local single-statement read-only SQL',
      };
    }
    return {
      decision: 'ask',
      reason: 'Local SQL is multi-statement, write, or unrecognized',
    };
  }

  // Do not treat readOnlyHint as blanket approve — unknown local tools still ask.
  void input.readOnlyHint;
  return {
    decision: 'ask',
    reason: 'Unrecognized local MCP tool requires approval',
  };
}

const GATED_GIT_PATTERNS: RegExp[] = [
  /\bgit\s+(?:-[^\s]+\s+)*(commit|push|merge|rebase|reset|clean|tag|cherry-pick|revert)\b/i,
  /\bgit\s+(?:-[^\s]+\s+)*checkout\s+--\b/i,
  /\bgit\s+(?:-[^\s]+\s+)*restore\b/i,
  /\bgit\s+(?:-[^\s]+\s+)*branch\s+.*-[dD]\b/i,
  /\bgit\s+(?:-[^\s]+\s+)*stash\s+(drop|clear)\b/i,
  /\b(gh|glab)\s+(pr|mr|issue|release)\s+(create|merge|close|delete|edit)\b/i,
];

const RISKY_CLI_PATTERNS: RegExp[] = [
  /\bsudo\b/i,
  /\brm\s+-[^\s]*r[^\s]*f|\brm\s+-[^\s]*f[^\s]*r/i,
  /\b(ssh|scp|rsync|psql|pg_dump|pg_restore)\b/i,
  /\baws\s+\S+\s+(deploy|put-|delete-|update-|create-|terminate-|remove-)/i,
];

export function canonicalizePath(targetPath: string, cwd: string): string {
  const resolved = path.resolve(cwd, targetPath);
  try {
    return fs.realpathSync(resolved);
  } catch {
    // A path that does not exist yet can still sit below a symlinked directory.
    let current = resolved;
    const missing: string[] = [];
    while (!fs.existsSync(current)) {
      const parent = path.dirname(current);
      if (parent === current) return resolved;
      missing.unshift(path.basename(current));
      current = parent;
    }
    try {
      return path.join(fs.realpathSync(current), ...missing);
    } catch {
      return resolved;
    }
  }
}

export function isInsideWorkspace(
  targetPath: string,
  workspaceRoot: string,
  cwd = workspaceRoot,
): boolean {
  const root = canonicalizePath(workspaceRoot, workspaceRoot);
  const target = canonicalizePath(targetPath, cwd);
  const rel = path.relative(root, target);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

// ─── Bot access enforcement (Named Specialist Bots) ─────────────────────────

/** Mirrors BotConfig.access without importing botRegistry (keeps this module pure). */
export interface BotAccessPolicy {
  access?: 'read_only' | 'full_workspace' | 'worktree' | 'subpaths';
  /** Glob/prefix patterns like `docs/**`, `tests/**` (access === 'subpaths'). */
  allowedPaths?: string[];
}

const BOT_FILE_MUTATION_TOOLS = new Set([
  'edit',
  'write',
  'write_file',
  'str_replace',
  'apply_patch',
  'create_file',
  'delete_file',
  'move_file',
  'rename_file',
]);

export function isBotFileMutation(kind: string, toolName: string): boolean {
  const k = kind.trim().toLowerCase();
  const n = toolName.trim().toLowerCase();
  if (k === 'edit' || k === 'write' || k === 'delete' || k === 'move') return true;
  return BOT_FILE_MUTATION_TOOLS.has(n);
}

const BOT_SHELL_KINDS = new Set(['bash', 'terminal', 'command', 'shell', 'process']);
const BOT_SHELL_TOOL_RE = /^(bash|shell|terminal|run_command|execute_command|launch_process)$/i;

export function isBotShellTool(kind: string, toolName: string, title: string): boolean {
  const k = kind.trim().toLowerCase();
  const n = toolName.trim().toLowerCase();
  if (BOT_SHELL_KINDS.has(k)) return true;
  if (BOT_SHELL_TOOL_RE.test(n)) return true;
  const t = title.trim().toLowerCase();
  return /^(run|execute|launch)\b.*\b(command|shell|terminal|process|script)\b/.test(t);
}

/**
 * Glob → RegExp for bot allowedPaths. `**` crosses separators, `*`/`?` stay
 * within a segment. Patterns without `/` also match the basename so `*.md`
 * covers `docs/guide.md`.
 */
export function botPatternToRegExp(pattern: string): RegExp {
  const p = String(pattern || '').trim().replace(/\\/g, '/').replace(/^\.\//, '');
  if (!p) return /(?!)/;
  let out = '';
  for (let i = 0; i < p.length; i++) {
    const c = p[i]!;
    if (c === '*') {
      if (p[i + 1] === '*') {
        out += '.*';
        i++;
        if (p[i + 1] === '/') i++; // `**/` also matches zero directories
      } else {
        out += '[^/]*';
      }
    } else if (c === '?') {
      out += '[^/]';
    } else {
      out += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
    }
  }
  return new RegExp(`^${out}$`, 'i');
}

/**
 * Does `targetPath` (relative to workspaceRoot, or absolute) match any of the
 * bot's allowedPaths patterns? Fails closed on unresolvable input.
 */
export function pathMatchesBotPatterns(
  targetPath: string,
  workspaceRoot: string,
  patterns: readonly string[] | undefined,
): boolean {
  const list = (patterns ?? []).map((p) => String(p || '').trim()).filter(Boolean);
  if (!list.length) return false;
  const root = canonicalizePath(workspaceRoot || '.', workspaceRoot || '.');
  const target = canonicalizePath(targetPath, workspaceRoot || '.');
  const rel = path.relative(root, target).replace(/\\/g, '/');
  const abs = target.replace(/\\/g, '/');
  const base = path.basename(target);
  for (const raw of list) {
    const pat = raw.replace(/\\/g, '/');
    const isAbsolute = path.isAbsolute(raw) || /^[A-Za-z]:\//.test(pat);
    const rx = botPatternToRegExp(isAbsolute ? pat : pat.replace(/^\/+/, ''));
    if (isAbsolute) {
      if (rx.test(abs)) return true;
      continue;
    }
    if (rx.test(rel)) return true;
    if (!pat.includes('/') && rx.test(base)) return true;
  }
  return false;
}

/**
 * Bot access gate evaluated inside the ACP permission flow.
 * Returns a block reason when the tool call must be denied outright
 * (fail closed), or undefined when normal permission policy applies.
 *
 * - read_only: blocks shell commands + file mutations (reads stay allowed;
 *   MCP tools remain governed by the preset policy).
 * - subpaths: file writes/edits restricted to allowedPaths (realpath-aware,
 *   symlink escapes fail closed); reads unrestricted inside the workspace.
 * - worktree / full_workspace / undefined: no extra restriction here —
 *   worktree isolation is enforced at spawn via `--worktree`.
 */
export function botAccessBlockReason(input: {
  policy?: BotAccessPolicy;
  kind: string;
  toolName: string;
  title: string;
  filePath?: string;
  workspaceRoot?: string;
  cwd?: string;
  /** MCP identity when the call is an MCP tool (from formatMcpToolCall). */
  mcpServer?: string;
  mcpTool?: string;
  rawInput?: unknown;
}): string | undefined {
  const policy = input.policy;
  const access = policy?.access;
  if (!access || access === 'full_workspace' || access === 'worktree') return undefined;

  const kind = input.kind || '';
  const toolName = input.toolName || '';
  const title = input.title || '';
  const shell = isBotShellTool(kind, toolName, title);

  if (access === 'read_only') {
    if (shell) return 'Bot is read-only: shell commands are not permitted';
    if (isBotFileMutation(kind, toolName)) {
      return 'Bot is read-only: file edits are not permitted';
    }
    // MCP tools can't be assumed read-only — only the ones the Interactive+
    // policy already proves safe (local read-only schema tools, single-statement
    // SELECT/EXPLAIN/SHOW) may run; everything else fails closed.
    const mcpServer = (input.mcpServer || '').trim();
    const isMcp =
      kind.trim().toLowerCase() === 'mcp' ||
      Boolean(mcpServer) ||
      /^mcp__/i.test(toolName) ||
      isLocalMcpTool(toolName, mcpServer) ||
      isRemoteOrUntrustedMcp(toolName, mcpServer);
    if (isMcp) {
      const verdict = evaluateInteractivePlusMcp({
        toolName: input.mcpTool || toolName,
        server: mcpServer || undefined,
        rawInput: input.rawInput,
      });
      if (verdict.decision === 'allow') return undefined;
      return `Bot is read-only: ${verdict.reason}`;
    }
    return undefined;
  }

  if (access === 'subpaths') {
    // Shell commands can't be path-verified — fail closed so a docs-scoped
    // bot can't write outside allowedPaths via `bash`/`run_command`.
    if (shell) {
      return 'Bot is restricted to specific paths: shell commands are not permitted';
    }
    if (!isBotFileMutation(kind, toolName)) return undefined;
    const target = (input.filePath || '').trim();
    const root = input.workspaceRoot || input.cwd || '';
    if (!target || !root) {
      return 'Bot is restricted to specific paths: unverifiable target';
    }
    if (!pathMatchesBotPatterns(target, root, policy?.allowedPaths)) {
      const pats = (policy?.allowedPaths ?? []).join(', ') || '(none configured)';
      return `Bot is restricted to ${pats}: ${target} is outside the allowed paths`;
    }
  }
  return undefined;
}

export function evaluateInteractivePlusPermission(input: {
  toolKind: InteractivePlusToolKind;
  workspaceRoot: string;
  explicitlyAllowedPaths: ReadonlySet<string>;
  targetPaths?: string[];
  command?: string;
  cwd?: string;
  /** MCP identity for Interactive+ local read split. */
  mcpToolName?: string;
  mcpServer?: string;
  mcpRawInput?: unknown;
  mcpReadOnlyHint?: boolean;
}): PermissionDecision {
  if (input.toolKind === 'mcp') {
    return evaluateInteractivePlusMcp({
      toolName: input.mcpToolName,
      server: input.mcpServer,
      rawInput: input.mcpRawInput,
      readOnlyHint: input.mcpReadOnlyHint,
    });
  }

  if (input.toolKind === 'file') {
    const paths = input.targetPaths ?? [];
    if (paths.length === 0) {
      return { decision: 'ask', reason: 'File tool target path could not be verified' };
    }
    for (const p of paths) {
      const canonical = canonicalizePath(p, input.cwd ?? input.workspaceRoot);
      const allowedExplicit =
        input.explicitlyAllowedPaths.has(canonical) ||
        input.explicitlyAllowedPaths.has(path.normalize(p));
      if (!isInsideWorkspace(canonical, input.workspaceRoot) && !allowedExplicit) {
        return { decision: 'ask', reason: `Path outside workspace: ${p}` };
      }
    }
    return {
      decision: 'allow',
      reason: 'File operation scoped to workspace or explicit attachment',
    };
  }

  if (input.toolKind === 'shell') {
    const cmd = (input.command ?? '').trim();
    const cwd = input.cwd ?? input.workspaceRoot;
    if (!cmd || !isInsideWorkspace(cwd, input.workspaceRoot)) {
      return { decision: 'ask', reason: 'Shell working directory is outside workspace' };
    }

    const segments = cmd.split(/(?:&&|\|\||;|\|)/);
    for (const seg of segments) {
      const trimmed = seg.trim();
      if (GATED_GIT_PATTERNS.some((rx) => rx.test(trimmed))) {
        return { decision: 'ask', reason: 'Git mutation/remote command requires approval' };
      }
      if (RISKY_CLI_PATTERNS.some((rx) => rx.test(trimmed))) {
        return {
          decision: 'ask',
          reason: 'Privileged, remote, or destructive CLI requires approval',
        };
      }
      const cdMatch = trimmed.match(/^cd\s+(['"]?)([^'"\s]+)\1/);
      if (cdMatch && !isInsideWorkspace(cdMatch[2]!, input.workspaceRoot, cwd)) {
        return {
          decision: 'ask',
          reason: `Directory change outside workspace: ${cdMatch[2]}`,
        };
      }
      const absPaths = trimmed.match(/(?:^|\s)(\/[A-Za-z]:[^\s'"`]+|\/[^\s'"`]+|[A-Za-z]:\\[^\s'"`]+)/g) ?? [];
      for (const raw of absPaths) {
        const candidate = raw.trim();
        if (candidate.startsWith('/dev/') || candidate === '/usr/bin/env') continue;
        const canonical = canonicalizePath(candidate, cwd);
        if (
          !isInsideWorkspace(canonical, input.workspaceRoot) &&
          !input.explicitlyAllowedPaths.has(canonical)
        ) {
          return {
            decision: 'ask',
            reason: `Absolute path outside workspace: ${candidate}`,
          };
        }
      }
    }
    return { decision: 'allow', reason: 'Workspace-scoped shell command' };
  }

  return { decision: 'ask', reason: 'Unclassified tool requires approval' };
}
