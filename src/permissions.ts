import * as path from 'path';

export type PermissionPreset = 'assisted' | 'strict' | 'autopilot';

export type ToolDecision = 'allow' | 'allow_session' | 'allow_workspace' | 'deny';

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

/** Native CLI `--permission` argv for a preset (never prompt-stuffed). */
export function permissionCliArgs(preset: PermissionPreset): string[] {
  const args: string[] = [];
  const push = (rule: string) => {
    args.push('--permission', rule);
  };

  if (preset === 'autopilot') {
    // Still surface ACP requests (auto-answered in-process). Native deny rules still apply.
    push('bash:ask-user');
    push('execute-tool:ask-user');
    push('read:allow');
    push('edit:allow');
    push('write:allow');
    push('grep:allow');
    push('find:allow');
    push('ls:allow');
    return args;
  }

  if (preset === 'strict') {
    push('bash:ask-user');
    push('execute-tool:ask-user');
    push('edit:ask-user');
    push('write:ask-user');
    return args;
  }

  // Assisted: let Auggie 1.x natively allow safe workspace file ops; still ask on bash/MCP.
  // When Auggie still raises ACP request_permission (e.g. outside workspace / unknown path),
  // the host shows a clear card and must NOT auto-approve without a safe path.
  push('bash:ask-user');
  push('execute-tool:ask-user');
  push('read:allow');
  push('edit:allow');
  push('write:allow');
  push('grep:allow');
  push('find:allow');
  push('ls:allow');
  return args;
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
 * - Assisted: ONLY closed file-ops with a safe in-workspace path (never `.augment/`, never outside)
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
}): 'allow_once' | undefined {
  const toolKey = input.toolName.trim();
  if (toolKey && input.sessionAllowed.has(toolKey)) {
    return 'allow_once';
  }
  // Workspace Allow must win over CLI `--permission *:ask-user` re-prompts.
  // Native hard deny still blocks upstream before ACP asks.
  if (toolKey && input.workspaceAllowed?.has(toolKey)) {
    return 'allow_once';
  }
  if (input.preset === 'autopilot') {
    return 'allow_once';
  }
  if (input.preset === 'strict') {
    return undefined;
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
  if (!isSafeWorkspaceToolPath(input.filePath, input.workspaceRoot)) {
    // Outside workspace, under .augment/, or missing path → always prompt
    return undefined;
  }
  return 'allow_once';
}
