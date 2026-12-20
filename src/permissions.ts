import * as path from 'path';
import { isExactAttachedPath } from './fileMentions';
import {
  evaluateInteractivePlusPermission,
  type InteractivePlusToolKind,
} from './permissionPolicy';
import { mcpSessionToolId, sessionAllowHit } from './sessionEscalation';

export type PermissionPreset =
  | 'assisted'
  | 'interactive_plus'
  | 'strict'
  | 'autopilot';

export type ToolDecision =
  | 'allow'
  | 'allow_session'
  | 'allow_workspace'
  | 'allow_always'
  | 'allow_for_session'
  | 'allow_interactive_plus'
  | 'allow_autopilot'
  | 'deny';

/** Native file-ops Assisted may auto-approve (path-gated). */
const ASSISTED_FILE_KINDS = new Set(['read', 'edit', 'write', 'grep', 'find', 'ls']);

const ASSISTED_FILE_TOOL_NAMES = new Set([
  'read',
  'read_file',
  'view',
  'edit',
  'write',
  'write_file',
  'str_replace',
  'apply_patch',
  'grep',
  'find',
  'ls',
  'list_dir',
  'list-dir',
]);

/**
 * Warm ACP `--permission` argv — identical for every preset.
 * Assisted / Strict / Autopilot switch instantly per open tab in-process
 * (`shouldAutoAllowPermission` + active-tab permissionMode). Hard deny rules in
 * Augment settings remain enforced upstream by Auggie.
 *
 * `preset` is accepted for call-site compatibility but does not change argv.
 */
export function permissionCliArgs(_preset?: PermissionPreset): string[] {
  const args: string[] = [];
  const push = (rule: string) => {
    args.push('--permission', rule);
  };
  // Mutating file ops ask at CLI so Assisted can path-gate (incl. pathless 1.2.3).
  push('edit:ask-user');
  push('write:ask-user');
  push('bash:ask-user');
  push('execute-tool:ask-user');
  // Read-only workspace tools stay allowed natively.
  push('read:allow');
  push('grep:allow');
  push('find:allow');
  push('ls:allow');
  return args;
}

/**
 * Assisted path policy for file ops:
 * - Path omitted by Auggie CLI 1.2.3 → treat as safe (auto-approve)
 * - Path present inside workspace (not `.augment/`) → safe
 * - Path present under `.augment/` or outside workspace → unsafe (prompt)
 */
export function isAssistedAutoAllowPath(
  filePath: string | undefined,
  workspaceRoot: string | undefined,
): boolean {
  if (!filePath?.trim()) {
    return true;
  }
  return isSafeWorkspaceToolPath(filePath, workspaceRoot);
}

export function isBashOrShellTool(kind: string, toolName: string, title: string): boolean {
  const blob = `${kind} ${toolName} ${title}`.toLowerCase();
  return /bash|terminal|shell|\bcommand\b|launch-process|launch_process/.test(blob);
}

/**
 * MCP / execute-tool — always ask-user in Assisted and Strict.
 * Matches `execute-tool`, names containing `mcp`, and `{tool}_{server}` style ids.
 */
export function isMcpTool(kind: string, toolName: string, title: string): boolean {
  const name = toolName.trim();
  const blob = `${kind} ${name} ${title}`.toLowerCase();
  if (/\bmcp\b|execute[-_ ]?tool/.test(blob)) {
    return true;
  }
  // `{tool}_{server}` — underscore-separated MCP-style tool ids that aren't builtins.
  if (/^[a-z0-9]+_[a-z0-9][a-z0-9_-]*$/i.test(name) && !ASSISTED_FILE_TOOL_NAMES.has(name.toLowerCase())) {
    return true;
  }
  return false;
}

/**
 * Assisted auto-allow candidates: only read/edit/write/grep/find/ls (not bash/MCP/unknown).
 */
export function isAssistedFileOp(kind: string, toolName: string, title: string): boolean {
  if (isBashOrShellTool(kind, toolName, title) || isMcpTool(kind, toolName, title)) {
    return false;
  }
  const k = kind.trim().toLowerCase();
  const n = toolName.trim().toLowerCase();
  if (ASSISTED_FILE_KINDS.has(k)) {
    return true;
  }
  if (ASSISTED_FILE_TOOL_NAMES.has(n)) {
    return true;
  }
  // Title-only hints for the same closed set (e.g. "Read file", "Grep").
  const titleL = title.trim().toLowerCase();
  if (/^(read|edit|write|grep|find|ls)\b/.test(titleL) && !/\bmcp\b/.test(titleL)) {
    return ASSISTED_FILE_KINDS.has(titleL.split(/\s+/)[0]!);
  }
  return false;
}

/** @deprecated Prefer isAssistedFileOp — kept for older call sites/tests. */
export function isWorkspaceFileTool(kind: string, toolName: string, title: string): boolean {
  return isAssistedFileOp(kind, toolName, title);
}

export function isWorkspaceFileMutation(kind: string, toolName: string, title: string): boolean {
  if (isBashOrShellTool(kind, toolName, title) || isMcpTool(kind, toolName, title)) {
    return false;
  }
  const blob = `${kind} ${toolName} ${title}`.toLowerCase();
  return (
    /^(edit|write)$/i.test(kind) ||
    /\b(edit|write|write_file|str_replace|apply_patch)\b/i.test(toolName) ||
    /\b(edit|write)\b.*\bfile\b/i.test(blob)
  );
}

/** True for read / view-style file tools (not edit/write/grep shell). */
export function isReadFileTool(kind: string, toolName: string, title: string): boolean {
  if (isWorkspaceFileMutation(kind, toolName, title)) {
    return false;
  }
  if (isBashOrShellTool(kind, toolName, title) || isMcpTool(kind, toolName, title)) {
    return false;
  }
  const k = kind.trim().toLowerCase();
  const n = toolName.trim().toLowerCase();
  const t = title.trim().toLowerCase();
  if (k === 'read' || k === 'view') return true;
  if (/^(read|view|read_file|view_file)$/.test(n)) return true;
  if (/^read\b/.test(t) || /^view\b/.test(t)) return true;
  return false;
}

/**
 * True when `filePath` resolves strictly under `workspaceRoot` and is NOT under `.augment/`.
 * Missing path / root → false (Assisted must prompt).
 */
export function isSafeWorkspaceToolPath(
  filePath: string | undefined,
  workspaceRoot: string | undefined,
): boolean {
  if (!filePath?.trim() || !workspaceRoot?.trim()) {
    return false;
  }
  try {
    const root = path.resolve(workspaceRoot.trim());
    const raw = filePath.trim().replace(/^file:\/\//i, '');
    const target = path.isAbsolute(raw) ? path.resolve(raw) : path.resolve(root, raw);
    const rel = path.relative(root, target);
    if (!rel || rel === '') {
      // Workspace root itself — not a file under root we care to auto-edit.
      return false;
    }
    if (rel.startsWith('..') || path.isAbsolute(rel)) {
      return false;
    }
    const norm = rel.replace(/\\/g, '/');
    if (norm === '.augment' || norm.startsWith('.augment/')) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * Decide whether Assisted/Autopilot should auto-allow without showing a card.
 * - Autopilot: allow_once (native deny still enforced by Auggie before ACP asks)
 * - Assisted: closed file-ops when path is safe OR omitted by CLI 1.2.3
 *   (still prompt for explicit `.augment/` / outside-workspace paths; bash/MCP always ask)
 * - Strict: never auto (except in-memory session allow set)
 * - MCP / execute-tool / unrecognized: never auto in Assisted or Strict
 */
export function shouldAutoAllowPermission(input: {
  preset: PermissionPreset;
  kind: string;
  toolName: string;
  title: string;
  filePath?: string;
  workspaceRoot?: string;
  sessionAllowed: ReadonlySet<string>;
  /** Canonical names allowed in `.augment/settings.local.json` for this workspace. */
  workspaceAllowed?: ReadonlySet<string>;
  /** Home `~/.augment/settings.json` allow rules (Always allow). */
  homeAllowed?: ReadonlySet<string>;
  /**
   * Absolute paths the user explicitly attached via `@` / paperclip for this turn.
   * Assisted may auto-allow **read** on these exact paths even when outside the workspace.
   * edit/write and any other external path still prompt.
   */
  attachedReadAllowlist?: ReadonlyArray<string> | ReadonlySet<string>;
  /** Optional MCP identity for session pattern matching (`playwright:*`). */
  mcpSessionMatch?: (allowed: ReadonlySet<string>) => boolean;
  /** Interactive+ explicit attachment allowlist (canonical absolute paths). */
  explicitlyAllowedPaths?: ReadonlySet<string>;
  /** Shell command text when kind is bash/terminal. */
  command?: string;
  /** MCP identity for Interactive+ local read/write split. */
  mcpToolName?: string;
  mcpServer?: string;
  mcpRawInput?: unknown;
  mcpReadOnlyHint?: boolean;
  /** Tab-scoped Allow for Session MCP ids (`server / tool`). */
  sessionApprovedMcpTools?: ReadonlySet<string>;
  /** Tab-scoped Allow for Session command prefixes (`git push`). */
  sessionApprovedCommandPrefixes?: ReadonlySet<string>;
}): 'allow_once' | undefined {
  const toolKey = input.toolName.trim();
  if (toolKey && input.sessionAllowed.has(toolKey)) {
    return 'allow_once';
  }
  if (input.mcpSessionMatch?.(input.sessionAllowed)) {
    return 'allow_once';
  }
  // Workspace Allow must win over CLI `--permission *:ask-user` re-prompts.
  // Native hard deny still blocks upstream before ACP asks.
  if (toolKey && input.workspaceAllowed?.has(toolKey)) {
    return 'allow_once';
  }
  if (toolKey && input.homeAllowed?.has(toolKey)) {
    return 'allow_once';
  }
  if (input.mcpSessionMatch?.(input.homeAllowed ?? new Set())) {
    return 'allow_once';
  }
  if (input.preset === 'autopilot') {
    return 'allow_once';
  }
  const mcpId = mcpSessionToolId(input.mcpServer, input.mcpToolName);
  const shell = isBashOrShellTool(input.kind, input.toolName, input.title) || Boolean(input.command);
  const mcp = isMcpTool(input.kind, input.toolName, input.title) || Boolean(mcpId && input.mcpServer);
  if (
    sessionAllowHit({
      isFile: !shell && !mcp && isAssistedFileOp(input.kind, input.toolName, input.title),
      isShell: shell,
      isMcp: mcp,
      filePath: input.filePath,
      command: input.command,
      mcpId,
      explicitlyAllowedPaths: input.explicitlyAllowedPaths,
      sessionApprovedMcpTools: input.sessionApprovedMcpTools,
      sessionApprovedCommandPrefixes: input.sessionApprovedCommandPrefixes,
      workspaceRoot: input.workspaceRoot,
    })
  ) {
    return 'allow_once';
  }
  if (input.preset === 'strict') {
    return undefined;
  }

  if (input.preset === 'interactive_plus') {
    const toolKind: InteractivePlusToolKind = isMcpTool(
      input.kind,
      input.toolName,
      input.title,
    )
      ? 'mcp'
      : isBashOrShellTool(input.kind, input.toolName, input.title)
        ? 'shell'
        : isAssistedFileOp(input.kind, input.toolName, input.title)
          ? 'file'
          : 'other';
    const allowed = new Set<string>([
      ...(input.explicitlyAllowedPaths ?? []),
      ...[...(input.attachedReadAllowlist ?? [])].map((p) => String(p)),
    ]);
    const decision = evaluateInteractivePlusPermission({
      toolKind,
      workspaceRoot: input.workspaceRoot || '',
      explicitlyAllowedPaths: allowed,
      targetPaths: input.filePath ? [input.filePath] : undefined,
      command: input.command,
      cwd: input.workspaceRoot,
      mcpToolName: input.mcpToolName,
      mcpServer: input.mcpServer,
      mcpRawInput: input.mcpRawInput,
      mcpReadOnlyHint: input.mcpReadOnlyHint,
    });
    return decision.decision === 'allow' ? 'allow_once' : undefined;
  }

  // Assisted
  if (isMcpTool(input.kind, input.toolName, input.title)) {
    return undefined;
  }
  if (isBashOrShellTool(input.kind, input.toolName, input.title)) {
    return undefined;
  }
  if (!isAssistedFileOp(input.kind, input.toolName, input.title)) {
    // Unrecognized tool → ask-user
    return undefined;
  }
  // Path omitted by CLI → auto-approve; explicit .augment/ / outside → prompt,
  // except read on an exact user-attached external file for this turn.
  if (!isAssistedAutoAllowPath(input.filePath, input.workspaceRoot)) {
    if (
      isReadFileTool(input.kind, input.toolName, input.title) &&
      isExactAttachedPath(input.filePath, input.attachedReadAllowlist, input.workspaceRoot)
    ) {
      return 'allow_once';
    }
    return undefined;
  }
  return 'allow_once';
}
