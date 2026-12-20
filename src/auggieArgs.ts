/**
 * Pure builder for `auggie --acp` spawn argv (no vscode import).
 * Verified against `auggie --help` (tools: read, bash, edit, write, grep, find, ls).
 */

/** Built-in read-only tools suitable for `--tools` on RO tabs. */
export const READ_ONLY_TOOLS = ['read', 'grep', 'find', 'ls'] as const;

export type DiscoverWorkspacesMode = 'off' | 'auto';

export interface AuggieArgsInput {
  /** Always include `--acp` when true (default true for ACP host spawns). */
  acp?: boolean;
  /** Disable cloud streaming for local GUI sessions. */
  noCloud?: boolean;
  /** Default true → `--allow-indexing`. */
  allowIndexing?: boolean;
  enableToolSearch?: boolean;
  discoverWorkspaces?: DiscoverWorkspacesMode;
  extraRules?: string[];
  /** Plan mode loads the bundled read-only planning rule. */
  planMode?: boolean;
  /** Absolute path to resources/rules/plan-mode.md. */
  planRulePath?: string;
  extraSkills?: string[];
  pluginDirs?: string[];
  /** Primary workspace (`--workspace-root`). */
  workspaceRoot?: string;
  /** Secondary folders → `--add-workspace` each. */
  additionalWorkspaces?: string[];
  /** Comma list or array for `--tools`. */
  tools?: string[] | string;
  /** Pin or resume a session file path (`--session`). UUID resumes prefer ACP bootstrap. */
  sessionPath?: string;
  forkFrom?: string;
  /** Git worktree slug. Empty string requests `--worktree` with an auto-generated slug. */
  worktree?: string;
  thinking?: string;
  /** Extra `--permission tool:policy` pairs already expanded as argv fragments. */
  permissionArgs?: string[];
  /** Prepended custom flags (rare). */
  extraArgs?: string[];
}

function pushRepeatable(args: string[], flag: string, values: string[] | undefined): void {
  for (const raw of values ?? []) {
    const v = String(raw || '').trim();
    if (v) args.push(flag, v);
  }
}

/**
 * Build the argv list passed after the auggie binary (or alongside SDK `cliArgs`).
 * Does not include the program name.
 */
export function buildAuggieAcpArgs(input: AuggieArgsInput = {}): string[] {
  const args: string[] = [];
  if (input.acp !== false) {
    // SDK may already inject --acp; callers that pass cliArgs to createClient
    // typically omit --acp here. Keep optional for pure CLI tests.
  }
  if (input.noCloud !== false) {
    args.push('--no-cloud');
  }
  if (input.allowIndexing !== false) {
    args.push('--allow-indexing');
  }
  if (input.enableToolSearch) {
    args.push('--enable-tool-search');
  }
  if (input.discoverWorkspaces === 'auto') {
    args.push('--discover-workspaces');
  }

  const primary = (input.workspaceRoot || '').trim();
  if (primary) {
    args.push('--workspace-root', primary);
  }
  for (const folder of input.additionalWorkspaces ?? []) {
    const p = String(folder || '').trim();
    if (!p || (primary && pathEquals(p, primary))) continue;
    args.push('--add-workspace', p);
  }

  pushRepeatable(args, '--rule', input.extraRules);
  if (input.planMode && input.planRulePath?.trim()) {
    const planRule = input.planRulePath.trim();
    if (!(input.extraRules ?? []).some((rule) => rule.trim() === planRule)) {
      args.push('--rule', planRule);
    }
  }
  pushRepeatable(args, '--skill', input.extraSkills);
  pushRepeatable(args, '--plugin-dir', input.pluginDirs);

  if (input.tools != null) {
    const list = Array.isArray(input.tools)
      ? input.tools.map((t) => String(t).trim()).filter(Boolean)
      : String(input.tools)
          .split(',')
          .map((t) => t.trim())
          .filter(Boolean);
    if (list.length) {
      args.push('--tools', list.join(','));
    }
  }

  if (input.permissionArgs?.length) {
    args.push(...input.permissionArgs);
  }

  const forkFrom = (input.forkFrom || '').trim();
  const sessionPath = (input.sessionPath || '').trim();
  if (forkFrom) {
    args.push('--fork', forkFrom);
    if (sessionPath && sessionPath !== forkFrom) {
      args.push('--session', sessionPath);
    }
  } else if (sessionPath) {
    args.push('--session', sessionPath);
  }

  if (input.worktree !== undefined) {
    const slug = input.worktree.trim();
    if (slug) args.push('--worktree', slug);
    else args.push('--worktree');
  }

  const thinking = (input.thinking || '').trim();
  if (thinking) {
    args.push('--thinking', thinking);
  }

  if (input.extraArgs?.length) {
    args.push(...input.extraArgs);
  }
  return args;
}

/** Read-only tab preset: verified built-ins only (no bash/edit/write). */
export function readOnlyToolsArg(): string {
  return READ_ONLY_TOOLS.join(',');
}

export function buildReadOnlyAcpArgs(
  input: Omit<AuggieArgsInput, 'tools'> = {},
): string[] {
  return buildAuggieAcpArgs({ ...input, tools: [...READ_ONLY_TOOLS] });
}

function pathEquals(a: string, b: string): boolean {
  const norm = (p: string) => p.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
  return norm(a) === norm(b);
}
