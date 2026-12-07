import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

/** Auggie tool permission entry (object schema). */
export interface ToolPermissionRule {
  toolName: string;
  permission: { type: 'allow' | 'deny' | string; [key: string]: unknown };
  [key: string]: unknown;
}

export interface AugmentSettingsSnapshot {
  defaultModel?: string;
  defaultThinkingLevel?: string;
  reasoningEffortPreferences?: Record<string, string>;
  compactionEnabled?: boolean;
  toolPermissions: ToolPermissionRule[];
  indexingAllowDirs: string[];
  /** Raw merged top-level keys (for overview / advanced). */
  sources: {
    homePath: string;
    workspacePath?: string;
    localPath?: string;
  };
}

export interface ResolvedNativeDefaults {
  model?: string;
  effort?: string;
}

const HOME_SETTINGS = () => path.join(os.homedir(), '.augment', 'settings.json');

/**
 * Strip JSONC (comments + trailing commas) enough for Auggie settings files.
 * Never throws — returns undefined on empty/invalid input.
 */
export function parseJsonc(text: string): unknown | undefined {
  const trimmed = text.replace(/^\uFEFF/, '').trim();
  if (!trimmed) {
    return undefined;
  }
  try {
    return JSON.parse(trimmed);
  } catch {
    // continue to JSONC cleanup
  }
  let out = '';
  let i = 0;
  let inString = false;
  let quote: '"' | "'" | null = null;
  let escaped = false;
  while (i < trimmed.length) {
    const ch = trimmed[i];
    const next = trimmed[i + 1];
    if (inString) {
      out += ch;
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === quote) {
        inString = false;
        quote = null;
      }
      i++;
      continue;
    }
    if (ch === '"' || ch === "'") {
      inString = true;
      quote = ch as '"' | "'";
      out += ch;
      i++;
      continue;
    }
    if (ch === '/' && next === '/') {
      i += 2;
      while (i < trimmed.length && trimmed[i] !== '\n') i++;
      continue;
    }
    if (ch === '/' && next === '*') {
      i += 2;
      while (i + 1 < trimmed.length && !(trimmed[i] === '*' && trimmed[i + 1] === '/')) i++;
      i += 2;
      continue;
    }
    out += ch;
    i++;
  }
  // Trailing commas before } or ]
  const noTrailing = out.replace(/,\s*([}\]])/g, '$1');
  try {
    return JSON.parse(noTrailing);
  } catch {
    return undefined;
  }
}

export function readJsoncFile(filePath: string): Record<string, unknown> | undefined {
  try {
    if (!fs.existsSync(filePath)) {
      return undefined;
    }
    const raw = fs.readFileSync(filePath, 'utf8');
    const parsed = parseJsonc(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return undefined;
    }
    return parsed as Record<string, unknown>;
  } catch {
    return undefined;
  }
}

/**
 * Safe key-preserving write: merge `patch` into existing JSON object on disk.
 * Creates parent dirs as needed. Never touches unrelated keys.
 */
export function writeJsoncMerged(
  filePath: string,
  patch: Record<string, unknown>,
  opts?: { removeKeys?: string[] },
): void {
  const existing = readJsoncFile(filePath) ?? {};
  const next: Record<string, unknown> = { ...existing, ...patch };
  for (const key of opts?.removeKeys ?? []) {
    delete next[key];
  }
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, `${JSON.stringify(next, null, 2)}\n`, 'utf8');
}

export function augmentSettingsPaths(workspaceRoot?: string): {
  homePath: string;
  workspacePath?: string;
  localPath?: string;
} {
  const homePath = HOME_SETTINGS();
  if (!workspaceRoot) {
    return { homePath };
  }
  return {
    homePath,
    workspacePath: path.join(workspaceRoot, '.augment', 'settings.json'),
    localPath: path.join(workspaceRoot, '.augment', 'settings.local.json'),
  };
}

function asString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.filter((v): v is string => typeof v === 'string' && v.trim().length > 0);
}

/** Normalize toolPermissions from array-of-objects or legacy map forms. */
export function normalizeToolPermissions(value: unknown): ToolPermissionRule[] {
  if (!value) {
    return [];
  }
  if (Array.isArray(value)) {
    const out: ToolPermissionRule[] = [];
    for (const row of value) {
      if (!row || typeof row !== 'object') continue;
      const obj = row as Record<string, unknown>;
      const toolName = asString(obj.toolName) ?? asString(obj.name) ?? asString(obj.tool);
      if (!toolName) continue;
      const permission =
        obj.permission && typeof obj.permission === 'object'
          ? (obj.permission as ToolPermissionRule['permission'])
          : { type: String(obj.type ?? obj.permission ?? 'allow') };
      out.push({ toolName, permission, ...obj });
    }
    return out;
  }
  if (typeof value === 'object') {
    // Map form: { "bash": { "type": "allow" }, ... }
    const out: ToolPermissionRule[] = [];
    for (const [toolName, perm] of Object.entries(value as Record<string, unknown>)) {
      if (!toolName.trim()) continue;
      if (perm && typeof perm === 'object') {
        out.push({
          toolName,
          permission: perm as ToolPermissionRule['permission'],
        });
      } else if (typeof perm === 'string') {
        out.push({ toolName, permission: { type: perm } });
      }
    }
    return out;
  }
  return [];
}

function mergeSettings(
  layers: Array<Record<string, unknown> | undefined>,
): Record<string, unknown> {
  const merged: Record<string, unknown> = {};
  const toolPerms: ToolPermissionRule[] = [];
  const effortPrefs: Record<string, string> = {};
  const indexDirs: string[] = [];

  for (const layer of layers) {
    if (!layer) continue;
    for (const [key, value] of Object.entries(layer)) {
      if (key === 'toolPermissions') {
        toolPerms.push(...normalizeToolPermissions(value));
        continue;
      }
      if (key === 'reasoningEffortPreferences' && value && typeof value === 'object') {
        for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
          if (typeof v === 'string') effortPrefs[k] = v;
        }
        continue;
      }
      if (key === 'indexingAllowDirs') {
        indexDirs.push(...asStringArray(value));
        continue;
      }
      merged[key] = value;
    }
  }

  // Deduplicate tool permissions by toolName (later wins).
  const byTool = new Map<string, ToolPermissionRule>();
  for (const rule of toolPerms) {
    byTool.set(rule.toolName, rule);
  }
  merged.toolPermissions = [...byTool.values()];
  if (Object.keys(effortPrefs).length) {
    merged.reasoningEffortPreferences = effortPrefs;
  }
  if (indexDirs.length) {
    merged.indexingAllowDirs = [...new Set(indexDirs)];
  }
  return merged;
}

/** Test/helper entry: merge explicit layer paths (home → workspace → local). */
export function loadAugmentSettingsFromPaths(paths: {
  homePath?: string;
  workspacePath?: string;
  localPath?: string;
}): AugmentSettingsSnapshot {
  const home = paths.homePath ? readJsoncFile(paths.homePath) : undefined;
  const workspace = paths.workspacePath ? readJsoncFile(paths.workspacePath) : undefined;
  const local = paths.localPath ? readJsoncFile(paths.localPath) : undefined;
  const merged = mergeSettings([home, workspace, local]);
  return snapshotFromMerged(merged, {
    homePath: paths.homePath || HOME_SETTINGS(),
    workspacePath: paths.workspacePath,
    localPath: paths.localPath,
  });
}

/**
 * Read Auggie settings in precedence order:
 * ~/.augment/settings.json → <ws>/.augment/settings.json → <ws>/.augment/settings.local.json
 */
export function loadAugmentSettings(workspaceRoot?: string): AugmentSettingsSnapshot {
  const paths = augmentSettingsPaths(workspaceRoot);
  return loadAugmentSettingsFromPaths(paths);
}

function snapshotFromMerged(
  merged: Record<string, unknown>,
  sources: AugmentSettingsSnapshot['sources'],
): AugmentSettingsSnapshot {

  const compaction = merged.compaction;
  let compactionEnabled: boolean | undefined;
  if (typeof compaction === 'boolean') {
    compactionEnabled = compaction;
  } else if (compaction && typeof compaction === 'object') {
    const enabled = (compaction as { enabled?: unknown }).enabled;
    if (typeof enabled === 'boolean') compactionEnabled = enabled;
  }

  return {
    defaultModel: asString(merged.defaultModel),
    defaultThinkingLevel: asString(merged.defaultThinkingLevel),
    reasoningEffortPreferences:
      merged.reasoningEffortPreferences && typeof merged.reasoningEffortPreferences === 'object'
        ? (merged.reasoningEffortPreferences as Record<string, string>)
        : undefined,
    compactionEnabled,
    toolPermissions: normalizeToolPermissions(merged.toolPermissions),
    indexingAllowDirs: asStringArray(merged.indexingAllowDirs),
    sources,
  };
}

/**
 * True when a reasoningEffortPreferences key refers to the given model id.
 * Keys may be plain ids or JSON-stringified ["provider","model"] pairs.
 */
export function preferenceKeyMatchesModel(key: string, modelId: string): boolean {
  const id = modelId.trim();
  if (!id || !key) {
    return false;
  }
  if (key === id || key.includes(id)) {
    return true;
  }
  try {
    const parsed = JSON.parse(key);
    return Array.isArray(parsed) && parsed.some((p) => String(p) === id);
  } catch {
    return false;
  }
}

/**
 * Resolve native default model + effort from merged Augment settings.
 * Effort prefers per-model reasoningEffortPreferences, else defaultThinkingLevel.
 */
export function resolveNativeDefaults(
  settings: AugmentSettingsSnapshot,
  modelId?: string,
): ResolvedNativeDefaults {
  const model = settings.defaultModel;
  const id = (modelId || model || '').trim();
  let effort: string | undefined;
  if (id && settings.reasoningEffortPreferences) {
    const prefs = settings.reasoningEffortPreferences;
    effort =
      prefs[id] ||
      Object.entries(prefs).find(
        ([key, value]) => typeof value === 'string' && preferenceKeyMatchesModel(key, id),
      )?.[1];
  }
  if (!effort) {
    effort = settings.defaultThinkingLevel;
  }
  return { model, effort };
}

/** Update keys in ~/.augment/settings.json while preserving unrelated keys. */
export function updateHomeAugmentSettings(patch: Record<string, unknown>): string {
  const homePath = HOME_SETTINGS();
  writeJsoncMerged(homePath, patch);
  return homePath;
}

/**
 * Build the settings patch for a new Default Thinking Level.
 * Updates matching reasoningEffortPreferences entries for `modelId` (or existing
 * defaultModel) so a stale per-model value cannot shadow defaultThinkingLevel.
 */
export function buildDefaultThinkingLevelPatch(
  existing: Record<string, unknown>,
  level: string,
  modelId?: string,
): Record<string, unknown> {
  const effort = (level || 'medium').trim() || 'medium';
  const model = (modelId || asString(existing.defaultModel) || '').trim();

  const prefsRaw = existing.reasoningEffortPreferences;
  const prefs: Record<string, string> =
    prefsRaw && typeof prefsRaw === 'object' && !Array.isArray(prefsRaw)
      ? { ...(prefsRaw as Record<string, string>) }
      : {};

  if (model) {
    const matching = Object.keys(prefs).filter((key) => preferenceKeyMatchesModel(key, model));
    for (const key of matching) {
      prefs[key] = effort;
    }
  }

  const patch: Record<string, unknown> = { defaultThinkingLevel: effort };
  if (Object.keys(prefs).length) {
    patch.reasoningEffortPreferences = prefs;
  }
  return patch;
}

/**
 * Write defaultThinkingLevel and sync matching reasoningEffortPreferences
 * for the current default model so a stale per-model entry cannot shadow the new default.
 */
export function setHomeDefaultThinkingLevel(level: string, modelId?: string): string {
  const homePath = HOME_SETTINGS();
  const existing = readJsoncFile(homePath) ?? {};
  writeJsoncMerged(homePath, buildDefaultThinkingLevelPatch(existing, level, modelId));
  return homePath;
}

export function setHomeCompactionEnabled(enabled: boolean): void {
  const home = readJsoncFile(HOME_SETTINGS()) ?? {};
  const prev =
    home.compaction && typeof home.compaction === 'object'
      ? { ...(home.compaction as Record<string, unknown>) }
      : {};
  writeJsoncMerged(HOME_SETTINGS(), {
    compaction: { ...prev, enabled },
  });
}

/** Append/replace an allow rule in gitignored workspace settings.local.json. */
export function allowToolInWorkspaceLocal(
  workspaceRoot: string,
  toolName: string,
): string {
  const localPath = path.join(workspaceRoot, '.augment', 'settings.local.json');
  const existing = readJsoncFile(localPath) ?? {};
  const rules = normalizeToolPermissions(existing.toolPermissions).filter(
    (r) => r.toolName !== toolName,
  );
  rules.push({
    toolName,
    permission: { type: 'allow' },
  });
  writeJsoncMerged(localPath, { toolPermissions: rules });
  return localPath;
}

/**
 * Append/replace an allow rule in `~/.augment/settings.json` without clobbering
 * unrelated keys (`mcpServers`, `indexingAllowDirs`, …).
 */
export function allowToolInHomeSettings(toolName: string): string {
  const homePath = HOME_SETTINGS();
  const existing = readJsoncFile(homePath) ?? {};
  const rules = normalizeToolPermissions(existing.toolPermissions).filter(
    (r) => r.toolName !== toolName,
  );
  rules.push({
    toolName,
    permission: { type: 'allow' },
  });
  writeJsoncMerged(homePath, { toolPermissions: rules });
  return homePath;
}

/** Allowed tool names from home settings.json (type: allow only). */
export function listHomeToolPermissions(): ToolPermissionRule[] {
  return normalizeToolPermissions(readJsoncFile(HOME_SETTINGS())?.toolPermissions);
}

/** Configured MCP server keys from `~/.augment/settings.json` → `mcpServers`. */
export function listHomeMcpServerNames(): string[] {
  const raw = readJsoncFile(HOME_SETTINGS())?.mcpServers;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return [];
  }
  return Object.keys(raw as Record<string, unknown>)
    .map((k) => k.trim())
    .filter(Boolean)
    .sort((a, b) => a.localeCompare(b));
}

/** Remove a toolPermissions entry from settings.local.json only. */
export function removeLocalToolPermission(
  workspaceRoot: string,
  toolName: string,
): boolean {
  const localPath = path.join(workspaceRoot, '.augment', 'settings.local.json');
  const existing = readJsoncFile(localPath);
  if (!existing) {
    return false;
  }
  const rules = normalizeToolPermissions(existing.toolPermissions);
  const next = rules.filter((r) => r.toolName !== toolName);
  if (next.length === rules.length) {
    return false;
  }
  writeJsoncMerged(localPath, { toolPermissions: next });
  return true;
}

/** List tool permission rules that exist only in settings.local.json. */
export function listLocalToolPermissions(workspaceRoot: string): ToolPermissionRule[] {
  const localPath = path.join(workspaceRoot, '.augment', 'settings.local.json');
  return normalizeToolPermissions(readJsoncFile(localPath)?.toolPermissions);
}
