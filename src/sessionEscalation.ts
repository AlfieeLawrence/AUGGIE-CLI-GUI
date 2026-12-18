/**
 * Tab-scoped permission escalations from the inline approval card.
 * Allow-for-session rules stay on one TabSession and never leak to another.
 */
import * as path from 'path';

export {
  escalationButtons,
  escalationResolvesWithAllowOnce,
  type EscalationDecision,
} from './escalationUi';

const BARE_SHELLS = new Set([
  'sh',
  'bash',
  'zsh',
  'fish',
  'dash',
  'ksh',
  'csh',
  'tcsh',
  'sudo',
  'su',
  'doas',
  'env',
  'command',
  'eval',
  'exec',
]);

/** CLIs whose first non-flag token is a subcommand (`git push`, `npm test`). */
const SUBCOMMAND_BINS = new Set([
  'git',
  'npm',
  'pnpm',
  'yarn',
  'bun',
  'npx',
  'gh',
  'glab',
  'docker',
  'kubectl',
  'cargo',
  'go',
  'uv',
  'pip',
]);

const FLAG_WITH_VALUE = new Set(['-C', '-c', '--git-dir', '--work-tree', '--config']);

/** Exact MCP identity stored for Allow for Session (`arcadedb / query`). */
export function mcpSessionToolId(server?: string, tool?: string): string | undefined {
  const s = String(server || '').trim();
  const t = String(tool || '').trim();
  if (s && t && s.toLowerCase() !== t.toLowerCase()) return `${s} / ${t}`;
  if (t) return t;
  if (s) return s;
  return undefined;
}

function tokenize(segment: string): string[] {
  const out: string[] = [];
  const re = /"([^"]*)"|'([^']*)'|(\S+)/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(segment))) {
    out.push(match[1] ?? match[2] ?? match[3] ?? '');
  }
  return out.filter(Boolean);
}

function exeName(token: string): string {
  const norm = token.replace(/\\/g, '/');
  const base = norm.slice(norm.lastIndexOf('/') + 1);
  return base.replace(/\.exe$/i, '').toLowerCase();
}

/** Drop a leading `cd <path> &&` chain so the real command is what we record. */
export function stripLeadingCdChain(command: string): string {
  let rest = String(command || '').trim();
  for (;;) {
    const match = rest.match(/^cd\s+(?:"[^"]+"|'[^']+'|\S+)\s*&&\s*/);
    if (!match) break;
    rest = rest.slice(match[0].length).trim();
  }
  return rest;
}

function firstSubcommand(tokens: string[]): string | undefined {
  let i = 1;
  while (i < tokens.length) {
    const token = tokens[i]!;
    if (token === '--') {
      i += 1;
      break;
    }
    if (token.startsWith('-')) {
      i += FLAG_WITH_VALUE.has(token) ? 2 : 1;
      continue;
    }
    return token;
  }
  return tokens[i];
}

/**
 * Narrow command prefix for Allow for Session.
 * `git push origin main` → `git push`. `pytest tests -q` → `pytest`.
 * Bare shells and sudo are refused so a single approval cannot wildcard them.
 */
export function normalizeCommandPrefix(command: string): string | undefined {
  const stripped = stripLeadingCdChain(command);
  if (!stripped) return undefined;
  const segment = stripped.split(/(?:&&|\|\||;|\|)/)[0]?.trim() ?? '';
  const tokens = tokenize(segment);
  if (!tokens.length) return undefined;
  const bin = exeName(tokens[0]!);
  if (!bin || BARE_SHELLS.has(bin)) return undefined;
  if (SUBCOMMAND_BINS.has(bin)) {
    const sub = firstSubcommand(tokens);
    if (!sub) return undefined;
    const subName = exeName(sub);
    if (!subName || BARE_SHELLS.has(subName) || sub.startsWith('-')) return undefined;
    return `${bin} ${subName}`;
  }
  return bin;
}

export function commandMatchesPrefix(
  command: string | undefined,
  prefixes: ReadonlySet<string> | undefined,
): boolean {
  if (!prefixes || prefixes.size === 0) return false;
  const prefix = normalizeCommandPrefix(command || '');
  if (!prefix) return false;
  return prefixes.has(prefix);
}

export function pathAllowed(
  filePath: string | undefined,
  allowed: ReadonlySet<string> | undefined,
  cwd?: string,
): boolean {
  const raw = String(filePath || '').trim();
  if (!raw || !allowed || allowed.size === 0) return false;
  if (allowed.has(raw) || allowed.has(path.normalize(raw))) return true;
  const abs = path.resolve(cwd || '', raw);
  if (allowed.has(abs)) return true;
  for (const entry of allowed) {
    if (path.resolve(cwd || '', entry) === abs) return true;
  }
  return false;
}

export function sessionAllowHit(input: {
  isFile: boolean;
  isShell: boolean;
  isMcp: boolean;
  filePath?: string;
  command?: string;
  mcpId?: string;
  explicitlyAllowedPaths?: ReadonlySet<string>;
  sessionApprovedMcpTools?: ReadonlySet<string>;
  sessionApprovedCommandPrefixes?: ReadonlySet<string>;
  workspaceRoot?: string;
}): boolean {
  if (
    input.isFile &&
    pathAllowed(input.filePath, input.explicitlyAllowedPaths, input.workspaceRoot)
  ) {
    return true;
  }
  if (input.isMcp && input.mcpId && input.sessionApprovedMcpTools?.has(input.mcpId)) {
    return true;
  }
  if (input.isShell && commandMatchesPrefix(input.command, input.sessionApprovedCommandPrefixes)) {
    return true;
  }
  return false;
}

export interface SessionAllowTarget {
  explicitlyAllowedPaths: Set<string>;
  sessionApprovedMcpTools: Set<string>;
  sessionApprovedCommandPrefixes: Set<string>;
}

/** Record the narrow rule for the prompt the user just approved. Returns the stored key. */
export function recordSessionAllow(
  tab: SessionAllowTarget,
  input: {
    isFile: boolean;
    isShell: boolean;
    isMcp: boolean;
    path?: string;
    command?: string;
    mcpId?: string;
    cwd?: string;
  },
): string | undefined {
  if (input.isMcp && input.mcpId?.trim()) {
    const id = input.mcpId.trim();
    tab.sessionApprovedMcpTools.add(id);
    return id;
  }
  if (input.isShell && input.command) {
    const prefix = normalizeCommandPrefix(input.command);
    if (!prefix) return undefined;
    tab.sessionApprovedCommandPrefixes.add(prefix);
    return prefix;
  }
  if (input.isFile && input.path?.trim()) {
    const raw = input.path.trim();
    const abs = path.resolve(input.cwd || '', raw);
    tab.explicitlyAllowedPaths.add(raw);
    tab.explicitlyAllowedPaths.add(abs);
    return abs;
  }
  return undefined;
}
