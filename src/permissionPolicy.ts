import * as fs from 'fs';
import * as path from 'path';

export type InteractivePlusToolKind = 'file' | 'shell' | 'mcp' | 'other';

export interface PermissionDecision {
  decision: 'allow' | 'ask';
  reason: string;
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
    return resolved;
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
}): PermissionDecision {
  if (input.toolKind === 'mcp') {
    return { decision: 'ask', reason: 'MCP tool calls require approval in Interactive+' };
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
