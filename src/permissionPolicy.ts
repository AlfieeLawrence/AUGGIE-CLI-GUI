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
