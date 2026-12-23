import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { runAuggie } from './cli';
import type { LocalSlashAction } from './types';

export {
  isLocalSlashAction,
  LOCAL_SLASH_ACTIONS,
  parseLeadingSlashCommand,
  routeLocalSlash,
} from './slashLocal';

export type SlashGroup = 'actions' | 'commands';

export type SlashCreditTag = 'local' | 'llm';

export type SlashCommand = {
  id: string;
  /** Display name without leading slash, e.g. `fork` or `skill:sql-audit`. */
  name: string;
  description: string;
  group: SlashGroup;
  /** Built-in GUI action id, or undefined for pass-through to Auggie. */
  action?: LocalSlashAction;
  /** When true, insert `/name ` and wait for args instead of sending immediately. */
  takesArgs?: boolean;
  argumentHint?: string;
  source?: 'builtin' | 'acp' | 'augment-cmd' | 'claude-cmd' | 'auggie-cli' | 'skill';
  /** Credit transparency for the slash popover. */
  creditTag: SlashCreditTag;
};

export const BUILTIN_SLASH_ACTIONS: SlashCommand[] = [
  {
    id: 'action:worktree',
    name: 'worktree',
    description: 'Open a new tab in a git worktree',
    group: 'actions',
    action: 'worktree',
    source: 'builtin',
    creditTag: 'local',
    takesArgs: true,
    argumentHint: '[slug]',
  },
  {
    id: 'action:ro',
    name: 'ro',
    description: 'Open a Read-Only tab',
    group: 'actions',
    action: 'ro',
    source: 'builtin',
    creditTag: 'local',
  },
  {
    id: 'action:bot',
    name: 'bot',
    description: 'Open or delegate to a named specialist bot',
    group: 'actions',
    action: 'bot',
    source: 'builtin',
    creditTag: 'local',
    takesArgs: true,
    argumentHint: '[name] [task]',
  },
  {
    id: 'action:new',
    name: 'new',
    description: 'Open a fresh session tab',
    group: 'actions',
    action: 'new',
    source: 'builtin',
    creditTag: 'local',
  },
  {
    id: 'action:clear',
    name: 'clear',
    description: 'Clear / start a fresh session in this tab',
    group: 'actions',
    action: 'clear',
    source: 'builtin',
    creditTag: 'local',
  },
  {
    id: 'action:compact',
    name: 'compact',
    description: 'Summarize conversation context',
    group: 'actions',
    action: 'compact',
    source: 'builtin',
    creditTag: 'llm',
  },
  {
    id: 'action:fork',
    name: 'fork',
    description: 'Branch session into a new tab',
    group: 'actions',
    action: 'fork',
    source: 'builtin',
    creditTag: 'local',
  },
  {
    id: 'action:terminal',
    name: 'terminal',
    description: 'Open session in integrated terminal',
    group: 'actions',
    action: 'terminal',
    source: 'builtin',
    creditTag: 'local',
  },
  {
    id: 'action:export',
    name: 'export',
    description: 'Export transcript',
    group: 'actions',
    action: 'export',
    source: 'builtin',
    creditTag: 'local',
  },
  {
    id: 'action:restart-mcp',
    name: 'restart-mcp',
    description: 'Restart Auggie CLI in every tab and reload MCP servers',
    group: 'actions',
    action: 'restart-mcp',
    source: 'builtin',
    creditTag: 'local',
  },
  {
    id: 'action:restart-auggie',
    name: 'restart-auggie',
    description: 'Restart Auggie CLI in every tab and reload MCP servers',
    group: 'actions',
    action: 'restart-mcp',
    source: 'builtin',
    creditTag: 'local',
  },
  {
    id: 'action:mcp',
    name: 'mcp',
    description: 'List configured MCP servers and transports',
    group: 'actions',
    action: 'mcp',
    source: 'builtin',
    creditTag: 'local',
  },
  {
    id: 'action:models',
    name: 'models',
    description: 'Inspect Auto tiers',
    group: 'actions',
    action: 'models',
    source: 'builtin',
    creditTag: 'local',
  },
  {
    id: 'action:stats',
    name: 'stats',
    description: 'Show session stats',
    group: 'actions',
    action: 'stats',
    source: 'builtin',
    creditTag: 'local',
  },
  {
    id: 'action:diagnostics',
    name: 'diagnostics',
    description: 'Run startup diagnostics',
    group: 'actions',
    action: 'diagnostics',
    source: 'builtin',
    creditTag: 'local',
  },
  {
    id: 'action:open-config',
    name: 'open-config',
    description: 'Open settings, models guide, or events log',
    group: 'actions',
    action: 'open-config',
    source: 'builtin',
    creditTag: 'local',
  },
  {
    id: 'action:refresh-models',
    name: 'refresh-models',
    description: 'Refresh ~/.augment/models-guide.md from live CLI models & official pricing',
    group: 'actions',
    action: 'refresh-models',
    source: 'builtin',
    creditTag: 'llm',
    takesArgs: true,
    argumentHint: '[optional notes or preferred family]',
  },
  {
    id: 'action:update-models',
    name: 'update-models',
    description: 'Refresh ~/.augment/models-guide.md from live CLI models & official pricing',
    group: 'actions',
    action: 'refresh-models',
    source: 'builtin',
    creditTag: 'llm',
    takesArgs: true,
    argumentHint: '[optional notes or preferred family]',
  },
];

let acpCommands: SlashCommand[] = [];
let discoveredCache: { at: number; commands: SlashCommand[] } | undefined;
const DISCOVER_TTL_MS = 5 * 60 * 1000;

export function setAcpAvailableCommands(
  entries: Array<{ name?: string; description?: string; input?: { hint?: string } | null }>,
): void {
  const next: SlashCommand[] = [];
  for (const e of entries) {
    const name = String(e.name || '')
      .trim()
      .replace(/^\//, '');
    if (!name) continue;
    next.push({
      id: `acp:${name}`,
      name,
      description: String(e.description || '').trim() || 'ACP command',
      group: 'commands',
      takesArgs: Boolean(e.input?.hint),
      argumentHint: e.input?.hint || undefined,
      source: 'acp',
      creditTag: 'llm',
    });
  }
  acpCommands = next;
}

export function clearSlashCommandCaches(): void {
  acpCommands = [];
  discoveredCache = undefined;
}

/** Fuzzy filter: query may include leading `/`. */
export function filterSlashCommands(
  commands: SlashCommand[],
  query: string,
): SlashCommand[] {
  const q = query.trim().replace(/^\//, '').toLowerCase();
  if (!q) return commands.slice();
  return commands.filter((c) => {
    const hay = `${c.name} ${c.description}`.toLowerCase();
    if (hay.includes(q)) return true;
    // Simple subsequence match on name
    let i = 0;
    for (const ch of c.name.toLowerCase()) {
      if (ch === q[i]) i += 1;
      if (i >= q.length) return true;
    }
    return false;
  });
}

export function groupSlashCommands(commands: SlashCommand[]): {
  actions: SlashCommand[];
  commands: SlashCommand[];
} {
  return {
    actions: commands.filter((c) => c.group === 'actions'),
    commands: commands.filter((c) => c.group === 'commands'),
  };
}

export function mergeSlashCommands(parts: SlashCommand[][]): SlashCommand[] {
  const seen = new Set<string>();
  const out: SlashCommand[] = [];
  for (const list of parts) {
    for (const cmd of list) {
      const key = cmd.name.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(cmd);
    }
  }
  return out;
}

export async function discoverSlashCommands(options?: {
  workspaceRoot?: string;
  auggiePath?: string;
  homeDir?: string;
  force?: boolean;
  now?: number;
  run?: typeof runAuggie;
}): Promise<SlashCommand[]> {
  const now = options?.now ?? Date.now();
  if (!options?.force && discoveredCache && now - discoveredCache.at < DISCOVER_TTL_MS) {
    return mergeSlashCommands([BUILTIN_SLASH_ACTIONS, acpCommands, discoveredCache.commands]);
  }

  const home = options?.homeDir ?? os.homedir();
  const root = options?.workspaceRoot;
  const discovered: SlashCommand[] = [];

  discovered.push(...scanCommandMarkdownDirs(root, home));
  discovered.push(...scanSkills(root, home));

  try {
    const run = options?.run ?? runAuggie;
    const result = await run(['command', 'list'], {
      auggiePath: options?.auggiePath,
      cwd: root,
      timeoutMs: 5_000,
    });
    if (result.code === 0) {
      discovered.push(...parseAuggieCommandList(result.stdout));
    }
  } catch {
    // fail-silent
  }

  discoveredCache = { at: now, commands: discovered };
  return mergeSlashCommands([BUILTIN_SLASH_ACTIONS, acpCommands, discovered]);
}

export function parseFrontmatter(raw: string): {
  body: string;
  data: Record<string, string>;
} {
  const match = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (!match) return { body: raw, data: {} };
  const data: Record<string, string> = {};
  for (const line of match[1].split(/\r?\n/)) {
    const m = line.match(/^([A-Za-z0-9_-]+)\s*:\s*(.*)$/);
    if (!m) continue;
    data[m[1]] = m[2].trim().replace(/^['"]|['"]$/g, '');
  }
  return { body: match[2], data };
}

export function scanCommandMarkdownDirs(
  workspaceRoot: string | undefined,
  homeDir = os.homedir(),
): SlashCommand[] {
  const roots = [
    workspaceRoot ? path.join(workspaceRoot, '.augment', 'commands') : '',
    workspaceRoot ? path.join(workspaceRoot, '.claude', 'commands') : '',
    path.join(homeDir, '.augment', 'commands'),
    path.join(homeDir, '.claude', 'commands'),
  ].filter(Boolean);

  const out: SlashCommand[] = [];
  for (const dir of roots) {
    const source = dir.includes(`${path.sep}.claude${path.sep}`)
      ? ('claude-cmd' as const)
      : ('augment-cmd' as const);
    walkMarkdownCommands(dir, '', out, source);
  }
  return out;
}

function walkMarkdownCommands(
  dir: string,
  namespace: string,
  out: SlashCommand[],
  source: 'augment-cmd' | 'claude-cmd',
): void {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      const ns = namespace ? `${namespace}:${entry.name}` : entry.name;
      walkMarkdownCommands(full, ns, out, source);
      continue;
    }
    if (!entry.isFile() || !entry.name.endsWith('.md')) continue;
    const base = entry.name.replace(/\.md$/i, '');
    const name = namespace ? `${namespace}:${base}` : base;
    let description = 'Custom command';
    let argumentHint: string | undefined;
    try {
      const raw = fs.readFileSync(full, 'utf8');
      const fm = parseFrontmatter(raw);
      description = fm.data.description || description;
      argumentHint = fm.data['argument-hint'] || fm.data.argumentHint;
    } catch {
      // ignore
    }
    out.push({
      id: `${source}:${name}`,
      name,
      description,
      group: 'commands',
      takesArgs: Boolean(argumentHint),
      argumentHint,
      source,
      creditTag: 'llm',
    });
  }
}

export function scanSkills(
  workspaceRoot: string | undefined,
  homeDir = os.homedir(),
): SlashCommand[] {
  const roots = [
    workspaceRoot ? path.join(workspaceRoot, '.augment', 'skills') : '',
    path.join(homeDir, '.augment', 'skills'),
    workspaceRoot ? path.join(workspaceRoot, '.agents', 'skills') : '',
    path.join(homeDir, '.agents', 'skills'),
  ].filter(Boolean);
  const out: SlashCommand[] = [];
  for (const root of roots) {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(root, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const skillMd = path.join(root, entry.name, 'SKILL.md');
      if (!fs.existsSync(skillMd)) continue;
      let name = entry.name;
      let description = 'Skill';
      try {
        const fm = parseFrontmatter(fs.readFileSync(skillMd, 'utf8'));
        name = fm.data.name || name;
        description = fm.data.description || description;
      } catch {
        // ignore
      }
      const slashName = `skill:${name}`;
      out.push({
        id: `skill:${name}`,
        name: slashName,
        description,
        group: 'commands',
        source: 'skill',
        creditTag: 'llm',
      });
    }
  }
  return out;
}

export function parseAuggieCommandList(stdout: string): SlashCommand[] {
  const text = stdout.trim();
  if (!text) return [];
  if (text.startsWith('[') || text.startsWith('{')) {
    try {
      const parsed = JSON.parse(text) as unknown;
      const rows = Array.isArray(parsed)
        ? parsed
        : Array.isArray((parsed as { commands?: unknown }).commands)
          ? ((parsed as { commands: unknown[] }).commands)
          : [];
      const out: SlashCommand[] = [];
      for (const row of rows) {
        const r = row as Record<string, unknown>;
        const name = String(r.name ?? r.id ?? '')
          .trim()
          .replace(/^\//, '');
        if (!name) continue;
        out.push({
          id: `cli:${name}`,
          name,
          description: String(r.description ?? r.desc ?? 'Auggie command'),
          group: 'commands',
          takesArgs: Boolean(r.argumentHint || r['argument-hint']),
          argumentHint: String(r.argumentHint ?? r['argument-hint'] ?? '') || undefined,
          source: 'auggie-cli',
          creditTag: 'llm',
        });
      }
      return out;
    } catch {
      // fall through to text
    }
  }
  const out: SlashCommand[] = [];
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^\s*\/?([A-Za-z0-9_.:-]+)\s+[—\-:]?\s*(.*)$/);
    if (!m) continue;
    out.push({
      id: `cli:${m[1]}`,
      name: m[1],
      description: m[2].trim() || 'Auggie command',
      group: 'commands',
      source: 'auggie-cli',
      creditTag: 'llm',
    });
  }
  return out;
}
