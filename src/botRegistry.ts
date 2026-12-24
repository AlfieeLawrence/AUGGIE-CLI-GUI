/**
 * Named Specialist Bots — portable JSON + Markdown registry.
 *
 * Storage (merged at runtime; workspace overrides global on id collision):
 *   global:    <home>/.augment/bots/<botId>/{bot.json,rules.md}
 *   workspace: <workspace>/.augment/bots/<botId>/{bot.json,rules.md}
 *
 * No opaque state: bot.json is hand-editable, rules.md is passed to
 * `auggie --acp --rule <rules.md>` natively. Never mutates prompt text.
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

export type BotScope = 'global' | 'workspaces';
export type BotAccess = 'read_only' | 'full_workspace' | 'worktree' | 'subpaths';
export type BotDefaultMode = 'assisted' | 'interactive_plus' | 'autopilot' | 'plan';
export type BotOrigin = 'global' | 'workspace';

export interface BotConfig {
  id: string;
  name: string;
  role?: string;
  description?: string;
  /** Monochrome 1–2 letter monogram or Codicon name (e.g. `$(rocket)`). */
  avatarGlyph?: string;
  scope: BotScope;
  /** Normalized realpaths; only consulted when scope === 'workspaces'. */
  allowedWorkspaces?: string[];
  access: BotAccess;
  /** Glob/prefix patterns like `docs/**`, `tests/**` — used when access === 'subpaths'. */
  allowedPaths?: string[];
  /** Skill files/dirs passed to `auggie --skill` (a bot can be built around a skill). */
  skills?: string[];
  defaultMode: BotDefaultMode;
  /** `auto_efficient` | `auto_regular` | `auto_max` | concrete model id. */
  defaultAutoTier?: string;
  notifyOnComplete: boolean;
  allowDelegation: boolean;
  /** Native ACP session id to resume on next open (DM-like thread). */
  lastSessionId?: string;
}

/** Internal record: config + which directory it was loaded from. */
export interface LoadedBot extends BotConfig {
  origin: BotOrigin;
  dir: string;
}

export interface BotTemplate {
  id: string;
  name: string;
  role?: string;
  description?: string;
  avatarGlyph?: string;
  scope?: BotScope;
  access?: BotAccess;
  allowedPaths?: string[];
  skills?: string[];
  defaultMode?: BotDefaultMode;
  defaultAutoTier?: string;
  notifyOnComplete?: boolean;
  allowDelegation?: boolean;
  rulesMarkdown?: string;
  /** Pseudo-template: pick an existing .md rule file from disk to wrap. */
  importExisting?: boolean;
}

const BOT_ID_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/i;
const ACCESS_VALUES = new Set<BotAccess>(['read_only', 'full_workspace', 'worktree', 'subpaths']);
const MODE_VALUES = new Set<BotDefaultMode>(['assisted', 'interactive_plus', 'autopilot', 'plan']);
const SCOPE_VALUES = new Set<BotScope>(['global', 'workspaces']);

export function sanitizeBotId(raw: string): string {
  const cleaned = String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^[.-]+|[.-]+$/g, '')
    .slice(0, 64);
  return BOT_ID_RE.test(cleaned) ? cleaned : '';
}

export function defaultBotIdForName(name: string): string {
  return sanitizeBotId(name) || `bot-${Date.now().toString(36)}`;
}

/** realpath when possible, normalized absolute path otherwise. */
export function normalizeWorkspacePath(p: string | undefined): string {
  const raw = String(p || '').trim();
  if (!raw) return '';
  try {
    return fs.realpathSync(raw);
  } catch {
    return path.resolve(raw);
  }
}

function normalizeStringList(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const out = value.map((v) => String(v || '').trim()).filter(Boolean);
  return out.length ? out : undefined;
}

/** Parse + validate a bot.json payload. Returns undefined when unusable. */
export function parseBotConfig(raw: unknown): BotConfig | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const obj = raw as Record<string, unknown>;
  const id = sanitizeBotId(String(obj.id ?? ''));
  const name = String(obj.name ?? '').trim();
  if (!id || !name) return undefined;
  const access = ACCESS_VALUES.has(obj.access as BotAccess)
    ? (obj.access as BotAccess)
    : 'full_workspace';
  const scope = SCOPE_VALUES.has(obj.scope as BotScope) ? (obj.scope as BotScope) : 'global';
  const defaultMode = MODE_VALUES.has(obj.defaultMode as BotDefaultMode)
    ? (obj.defaultMode as BotDefaultMode)
    : 'interactive_plus';
  const allowedWorkspaces = normalizeStringList(obj.allowedWorkspaces)?.map(normalizeWorkspacePath);
  const allowedPaths = normalizeStringList(obj.allowedPaths);
  return {
    id,
    name: name.slice(0, 80),
    role: String(obj.role ?? '').trim().slice(0, 80) || undefined,
    description: String(obj.description ?? '').trim().slice(0, 400) || undefined,
    avatarGlyph: String(obj.avatarGlyph ?? '').trim().slice(0, 24) || undefined,
    scope,
    allowedWorkspaces: allowedWorkspaces?.length ? allowedWorkspaces : undefined,
    access,
    allowedPaths,
    skills: normalizeStringList(obj.skills),
    defaultMode,
    defaultAutoTier: String(obj.defaultAutoTier ?? '').trim() || undefined,
    notifyOnComplete: obj.notifyOnComplete !== false,
    allowDelegation: obj.allowDelegation !== false,
    lastSessionId: String(obj.lastSessionId ?? '').trim() || undefined,
  };
}

export function serializeBotConfig(bot: BotConfig): string {
  const clean: Record<string, unknown> = {
    id: bot.id,
    name: bot.name,
    scope: bot.scope,
    access: bot.access,
    defaultMode: bot.defaultMode,
    notifyOnComplete: bot.notifyOnComplete !== false,
    allowDelegation: bot.allowDelegation !== false,
  };
  if (bot.role) clean.role = bot.role;
  if (bot.description) clean.description = bot.description;
  if (bot.avatarGlyph) clean.avatarGlyph = bot.avatarGlyph;
  if (bot.allowedWorkspaces?.length) clean.allowedWorkspaces = bot.allowedWorkspaces;
  if (bot.allowedPaths?.length) clean.allowedPaths = bot.allowedPaths;
  if (bot.skills?.length) clean.skills = bot.skills;
  if (bot.defaultAutoTier) clean.defaultAutoTier = bot.defaultAutoTier;
  if (bot.lastSessionId) clean.lastSessionId = bot.lastSessionId;
  return `${JSON.stringify(clean, null, 2)}\n`;
}

export function botGlobalDir(homeDir: string): string {
  return path.join(homeDir, '.augment', 'bots');
}

export function botWorkspaceDir(workspaceRoot: string): string {
  return path.join(workspaceRoot, '.augment', 'bots');
}

export function loadBotTemplates(templatesPath: string | undefined): BotTemplate[] {
  if (!templatesPath) return [];
  try {
    const parsed = JSON.parse(fs.readFileSync(templatesPath, 'utf8')) as unknown;
    const list = Array.isArray(parsed)
      ? parsed
      : Array.isArray((parsed as { templates?: unknown })?.templates)
        ? ((parsed as { templates: unknown[] }).templates)
        : [];
    return list
      .map((entry): BotTemplate | undefined => {
        const t = entry as Record<string, unknown>;
        const id = sanitizeBotId(String(t.id ?? '')) || sanitizeBotId(String(t.name ?? ''));
        const name = String(t.name ?? '').trim();
        if (!id || !name) return undefined;
        return {
          id,
          name: name.slice(0, 80),
          role: String(t.role ?? '').trim().slice(0, 80) || undefined,
          description: String(t.description ?? '').trim().slice(0, 400) || undefined,
          avatarGlyph: String(t.avatarGlyph ?? '').trim().slice(0, 24) || undefined,
          scope: SCOPE_VALUES.has(t.scope as BotScope) ? (t.scope as BotScope) : 'global',
          access: ACCESS_VALUES.has(t.access as BotAccess) ? (t.access as BotAccess) : 'full_workspace',
          allowedPaths: normalizeStringList(t.allowedPaths),
          skills: normalizeStringList(t.skills),
          defaultMode: MODE_VALUES.has(t.defaultMode as BotDefaultMode)
            ? (t.defaultMode as BotDefaultMode)
            : 'interactive_plus',
          defaultAutoTier: String(t.defaultAutoTier ?? '').trim() || undefined,
          notifyOnComplete: t.notifyOnComplete !== false,
          allowDelegation: t.allowDelegation !== false,
          rulesMarkdown: typeof t.rulesMarkdown === 'string' ? t.rulesMarkdown : undefined,
          importExisting: t.importExisting === true,
        };
      })
      .filter((t): t is BotTemplate => Boolean(t));
  } catch {
    return [];
  }
}

export class BotRegistry {
  private readonly homeDir: string;
  private readonly workspaceRoot: string;
  private bots = new Map<string, LoadedBot>();

  constructor(input: { homeDir?: string; workspaceRoot?: string } = {}) {
    this.homeDir = input.homeDir || os.homedir();
    this.workspaceRoot = String(input.workspaceRoot || '').trim();
    this.reload();
  }

  get globalBotsDir(): string {
    return botGlobalDir(this.homeDir);
  }

  get workspaceBotsDir(): string {
    return this.workspaceRoot ? botWorkspaceDir(this.workspaceRoot) : '';
  }

  /** Re-scan both directories; workspace entries override global on id collision. */
  reload(): LoadedBot[] {
    const next = new Map<string, LoadedBot>();
    const scan = (dir: string, origin: BotOrigin) => {
      if (!dir || !fs.existsSync(dir)) return;
      let entries: fs.Dirent[] = [];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        const botDir = path.join(dir, entry.name);
        const configPath = path.join(botDir, 'bot.json');
        if (!fs.existsSync(configPath)) continue;
        try {
          const parsed = parseBotConfig(JSON.parse(fs.readFileSync(configPath, 'utf8')));
          if (!parsed) continue;
          const rulesPath = path.join(botDir, 'rules.md');
          void rulesPath;
          next.set(parsed.id, { ...parsed, origin, dir: botDir });
        } catch {
          // Corrupt bot.json — skip, never crash the panel.
        }
      }
    };
    scan(this.globalBotsDir, 'global');
    scan(this.workspaceBotsDir, 'workspace');
    this.bots = next;
    return this.list();
  }

  list(): LoadedBot[] {
    return [...this.bots.values()].sort((a, b) => a.name.localeCompare(b.name));
  }

  get(id: string): LoadedBot | undefined {
    return this.bots.get(sanitizeBotId(id));
  }

  /** Directory holding this bot's files (workspace dir when it overrides global). */
  dirFor(bot: BotConfig): string {
    const loaded = this.get(bot.id);
    if (loaded) return loaded.dir;
    return bot.scope === 'workspaces' && this.workspaceBotsDir
      ? path.join(this.workspaceBotsDir, bot.id)
      : path.join(this.globalBotsDir, bot.id);
  }

  rulesPathFor(bot: BotConfig): string | undefined {
    const file = path.join(this.dirFor(bot), 'rules.md');
    return fs.existsSync(file) ? file : undefined;
  }

  /** scope === 'workspaces' bots are hidden/locked outside their allowedWorkspaces. */
  isAllowedInWorkspace(bot: BotConfig, workspaceRoot?: string): boolean {
    if (bot.scope !== 'workspaces') return true;
    const root = normalizeWorkspacePath(workspaceRoot ?? this.workspaceRoot);
    if (!root) return false;
    const allowed = (bot.allowedWorkspaces ?? []).map(normalizeWorkspacePath).filter(Boolean);
    if (!allowed.length) return false;
    return allowed.includes(root);
  }

  /** Persist bot.json (+ optional rules.md) under the origin-appropriate dir. */
  save(bot: BotConfig, rulesMarkdown?: string, origin?: BotOrigin): LoadedBot {
    const id = sanitizeBotId(bot.id);
    if (!id) throw new Error('Invalid bot id');
    const name = String(bot.name || '').trim();
    if (!name) throw new Error('Bot name is required');
    const clean: BotConfig = { ...bot, id, name: name.slice(0, 80) };
    const useWorkspace =
      Boolean(this.workspaceBotsDir) &&
      (origin === 'workspace' ||
        (origin !== 'global' &&
          clean.scope === 'workspaces' &&
          this.isAllowedInWorkspace(clean)));
    const dir = useWorkspace
      ? path.join(this.workspaceBotsDir, id)
      : path.join(this.globalBotsDir, id);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'bot.json'), serializeBotConfig(clean), 'utf8');
    if (rulesMarkdown != null) {
      fs.writeFileSync(path.join(dir, 'rules.md'), rulesMarkdown, 'utf8');
    }
    this.reload();
    return this.get(id) ?? { ...clean, origin: useWorkspace ? 'workspace' : 'global', dir };
  }

  /** Create a bot from a starter template (or wrapped rules file). */
  createFromTemplate(
    template: BotTemplate,
    overrides: Partial<BotConfig> = {},
    rulesMarkdown?: string,
  ): LoadedBot {
    const name = String(overrides.name || template.name || '').trim();
    const id = sanitizeBotId(String(overrides.id || '')) || defaultBotIdForName(name);
    const bot: BotConfig = {
      id,
      name,
      role: overrides.role ?? template.role,
      description: overrides.description ?? template.description,
      avatarGlyph: overrides.avatarGlyph ?? template.avatarGlyph,
      scope: overrides.scope ?? template.scope ?? 'global',
      allowedWorkspaces: overrides.allowedWorkspaces ??
        (this.workspaceRoot ? [normalizeWorkspacePath(this.workspaceRoot)] : undefined),
      access: overrides.access ?? template.access ?? 'full_workspace',
      allowedPaths: overrides.allowedPaths ?? template.allowedPaths,
      skills: overrides.skills ?? template.skills,
      defaultMode: overrides.defaultMode ?? template.defaultMode ?? 'interactive_plus',
      defaultAutoTier: overrides.defaultAutoTier ?? template.defaultAutoTier,
      notifyOnComplete: overrides.notifyOnComplete ?? template.notifyOnComplete ?? true,
      allowDelegation: overrides.allowDelegation ?? template.allowDelegation ?? true,
    };
    return this.save(bot, rulesMarkdown ?? template.rulesMarkdown ?? `# ${bot.name}\n\n${bot.role || bot.description || ''}\n`, template.scope === 'workspaces' ? 'workspace' : 'global');
  }

  /** Update mutable fields without touching rules.md. */
  update(id: string, patch: Partial<BotConfig>): LoadedBot | undefined {
    const bot = this.get(id);
    if (!bot) return undefined;
    const next: BotConfig = {
      ...bot,
      ...patch,
      id: bot.id,
      name: String(patch.name ?? bot.name).trim() || bot.name,
    };
    return this.save(next, undefined, bot.origin);
  }

  setLastSessionId(id: string, sessionId: string | undefined): void {
    const bot = this.get(id);
    if (!bot) return;
    const sid = String(sessionId || '').trim();
    if ((bot.lastSessionId || '') === sid) return;
    this.save({ ...bot, lastSessionId: sid || undefined }, undefined, bot.origin);
  }

  /** Remove the effective bot dir (workspace copy wins over a same-id global). */
  remove(id: string): boolean {
    const bot = this.get(id);
    if (!bot) return false;
    try {
      fs.rmSync(bot.dir, { recursive: true, force: true });
    } catch {
      return false;
    }
    this.reload();
    return true;
  }

  /** Directories worth fs-watching for hot reload. */
  watchDirs(): string[] {
    return [this.globalBotsDir, this.workspaceBotsDir].filter(Boolean);
  }
}
