/**
 * Offline-safe Auto model registry.
 * Precedence: VS Code settings → workspace guide → global guide → heuristics.
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { isLongContextModel } from './routerExclusions';

export type RegistryTier = 'T0' | 'T1' | 'T2' | 'T3' | 'excluded';
export type PreferredFamily = 'auto' | 'claude' | 'gpt' | 'gemini';

export interface GuideModelEntry {
  tier?: RegistryTier;
  rankInTier?: number;
  inputPer1M?: number;
  cachedInputPer1M?: number;
  outputPer1M?: number;
  maxContext?: number;
  surchargeThreshold?: number;
  multimodal?: boolean;
  pricingVerified?: boolean;
  pinned?: boolean;
}

export interface ModelsGuide {
  schemaVersion: 1;
  models: Record<string, GuideModelEntry>;
  updatedAt?: string;
}

export interface GuideParseResult {
  guide?: ModelsGuide;
  warning?: string;
  source?: string;
}

export interface AutoRoutingSettings {
  tierOverrides?: Record<string, RegistryTier>;
  excludeModels?: string[];
  preferredFamily?: PreferredFamily;
  newModelsMode?: 'off' | 'heuristic';
  /** "Include 500k in Auto" toggle. Off unless explicitly true. */
  include500k?: boolean;
}

export interface LiveCatalogModel {
  id: string;
  provider?: string;
  selectableEffortLevels?: string[];
  effortLevels?: string[];
  defaultEffortLevel?: string;
  label?: string;
  is500k?: boolean;
}

export interface RegistryModel {
  id: string;
  /** Exact value advertised by ACP configOptions, when known. */
  acpValue: string;
  normalizedId: string;
  tier: RegistryTier;
  rankInTier?: number;
  version: number[];
  longContext: boolean;
  /** 500k variant while "Include 500k in Auto" is off. */
  longContextDisabled?: boolean;
  quarantined: boolean;
  quarantineReason?: string;
  filtered: boolean;
  orgDisabled: boolean;
  source: 'settings' | 'guide' | 'heuristic';
  selectableEffortLevels: string[];
  defaultEffortLevel?: string;
  inputPer1M?: number;
  cachedInputPer1M?: number;
  outputPer1M?: number;
  maxContext?: number;
  surchargeThreshold?: number;
  multimodal?: boolean;
  pricingVerified?: boolean;
  pinned?: boolean;
  family: PreferredFamily | 'other';
  /** Live model absent from a loaded guide while new models stay off for Auto. */
  unreviewed?: boolean;
}

export interface OrgDisabledRecord {
  modelId: string;
  disabledAt: number;
}

export const ORG_DISABLED_TTL_MS = 24 * 60 * 60 * 1000;
export const GUIDE_STALE_MS = 30 * 24 * 60 * 60 * 1000;
export const LONG_CONTEXT_SESSION_TOKENS = 160_000;

const TIERS = new Set<RegistryTier>(['T0', 'T1', 'T2', 'T3', 'excluded']);

export function normalizeRegistryModelId(modelId: string | undefined): string {
  let id = String(modelId || '').trim().toLowerCase().replace(/^["'`]+|["'`]+$/g, '');
  if (id.startsWith('augment/')) id = id.slice('augment/'.length);
  const slash = id.lastIndexOf('/');
  if (slash >= 0) id = id.slice(slash + 1);
  // Guide keys sometimes use the dotted display form (gemini-3.1-pro-preview).
  return id.replace(/(\d)\.(\d)/g, '$1-$2');
}

export function registryIdsMatch(a: string | undefined, b: string | undefined): boolean {
  const left = normalizeRegistryModelId(a);
  const right = normalizeRegistryModelId(b);
  return Boolean(left) && left === right;
}

/** Return the exact advertised ACP value that matches a catalog or guide id. */
export function advertisedAcpValue(
  modelId: string,
  advertised: readonly string[],
): string | undefined {
  const exact = advertised.find((value) => value === modelId);
  if (exact) return exact;
  const want = normalizeRegistryModelId(modelId);
  return advertised.find((value) => normalizeRegistryModelId(value) === want);
}

function numberOrUndefined(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function boolOrUndefined(value: unknown): boolean | undefined {
  return typeof value === 'boolean' ? value : undefined;
}

export function extractGuideJsonBlock(markdown: string): string | undefined {
  const re = /```(?:json)?\s*auggie[-_ ]auto[-_ ]registry\s*\r?\n([\s\S]*?)```/i;
  const match = re.exec(markdown);
  if (match?.[1]) return match[1].trim();
  // Accept a plain ```json block when it contains the registry fields.
  const plain = /```json\s*\r?\n([\s\S]*?)```/gi;
  let candidate: RegExpExecArray | null;
  while ((candidate = plain.exec(markdown))) {
    if (/"models"\s*:/.test(candidate[1]) && /"schemaVersion"\s*:/.test(candidate[1])) {
      return candidate[1].trim();
    }
  }
  return undefined;
}

const FIELD_ALIASES: Record<string, keyof GuideModelEntry> = {
  tier: 'tier',
  rankintier: 'rankInTier',
  rank: 'rankInTier',
  inputper1m: 'inputPer1M',
  inputprice: 'inputPer1M',
  cachedinputper1m: 'cachedInputPer1M',
  outputper1m: 'outputPer1M',
  outputprice: 'outputPer1M',
  maxcontext: 'maxContext',
  contextwindow: 'maxContext',
  surchargethreshold: 'surchargeThreshold',
  multimodal: 'multimodal',
  pricingverified: 'pricingVerified',
  pinned: 'pinned',
};

function canonicalField(key: string): keyof GuideModelEntry | undefined {
  return FIELD_ALIASES[key.toLowerCase().replace(/[_\-\s]/g, '')];
}

function normalizeTier(value: unknown): RegistryTier | undefined {
  if (typeof value !== 'string') return undefined;
  const tier = value.trim().toUpperCase();
  if (TIERS.has(tier as RegistryTier)) return tier as RegistryTier;
  if (/^TIER[\s_-]*([0-3])$/.test(tier)) return `T${tier.replace(/\D/g, '')}` as RegistryTier;
  if (tier === 'EXCLUDE') return 'excluded';
  return undefined;
}

function readGuideEntry(raw: unknown): GuideModelEntry | undefined {
  if (typeof raw === 'string') {
    const tier = normalizeTier(raw);
    return tier ? { tier } : undefined;
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const entry: GuideModelEntry = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    const field = canonicalField(key);
    if (!field || value === undefined || value === null) continue;
    if (field === 'tier') {
      const tier = normalizeTier(value);
      if (tier) entry.tier = tier;
    } else if (field === 'multimodal' || field === 'pricingVerified' || field === 'pinned') {
      const bool = typeof value === 'string' ? value.toLowerCase() === 'true' : boolOrUndefined(value);
      if (bool !== undefined && (typeof value === 'boolean' || typeof value === 'string')) entry[field] = bool;
    } else {
      const num = typeof value === 'string' && value.trim() !== '' ? Number(value) : numberOrUndefined(value);
      if (num !== undefined && Number.isFinite(num)) entry[field] = num;
    }
  }
  return entry;
}

/** Read guide models from either a map keyed by model id or an array of entries with an id. */
function guideModelEntries(models: unknown): Array<[string, unknown]> | undefined {
  if (Array.isArray(models)) {
    const entries: Array<[string, unknown]> = [];
    for (const item of models) {
      if (!item || typeof item !== 'object') continue;
      const record = item as Record<string, unknown>;
      const idKey = Object.keys(record).find((key) =>
        ['id', 'modelid', 'model', 'value', 'name', 'acpvalue'].includes(key.toLowerCase().replace(/[_\-]/g, '')),
      );
      const id = idKey ? record[idKey] : undefined;
      if (typeof id === 'string' && id.trim()) entries.push([id, item]);
    }
    return entries;
  }
  if (models && typeof models === 'object') {
    return Object.entries(models as Record<string, unknown>);
  }
  return undefined;
}

export function parseModelsGuide(markdown: string, source?: string): GuideParseResult {
  const block = extractGuideJsonBlock(markdown);
  if (block == null) {
    return {
      warning: 'models-guide.md has no ```json auggie-auto-registry block; using heuristics.',
      source,
    };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(block);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return {
      warning: `models-guide.md registry JSON is malformed (${message}); using heuristics.`,
      source,
    };
  }
  if (!parsed || typeof parsed !== 'object') {
    return { warning: 'models-guide.md registry must be a JSON object; using heuristics.', source };
  }
  const obj: Record<string, unknown> = Array.isArray(parsed)
    ? { schemaVersion: 1, models: parsed }
    : (parsed as Record<string, unknown>);
  const versionKey = Object.keys(obj).find((key) => key.toLowerCase() === 'schemaversion');
  const version = versionKey ? obj[versionKey] : undefined;
  if (version !== undefined && Number(version) !== 1) {
    return {
      warning: 'models-guide.md registry schemaVersion must be 1; using heuristics.',
      source,
    };
  }
  const modelsKey = Object.keys(obj).find((key) => key.toLowerCase() === 'models');
  const entries = guideModelEntries(modelsKey ? obj[modelsKey] : undefined);
  if (!entries) {
    return { warning: 'models-guide.md registry models must be an object or an array; using heuristics.', source };
  }
  const models: Record<string, GuideModelEntry> = {};
  for (const [rawId, rawEntry] of entries) {
    const id = normalizeRegistryModelId(rawId);
    const entry = readGuideEntry(rawEntry);
    if (!id || !entry) continue;
    models[id] = { ...(models[id] || {}), ...entry };
  }
  return {
    guide: {
      schemaVersion: 1,
      models,
      updatedAt: typeof obj.updatedAt === 'string' ? obj.updatedAt : undefined,
    },
    source,
  };
}

export function modelsGuidePaths(workspaceRoot?: string, homeDir = os.homedir()): {
  workspace?: string;
  global: string;
} {
  return {
    workspace: workspaceRoot ? path.join(workspaceRoot, '.augment', 'models-guide.md') : undefined,
    global: path.join(homeDir, '.augment', 'models-guide.md'),
  };
}

export function loadModelsGuide(input: {
  workspaceRoot?: string;
  homeDir?: string;
  readFile?: (file: string) => string | undefined;
}): GuideParseResult {
  const paths = modelsGuidePaths(input.workspaceRoot, input.homeDir);
  const read =
    input.readFile ||
    ((file: string) => {
      try {
        return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : undefined;
      } catch {
        return undefined;
      }
    });
  const candidates = [paths.workspace, paths.global].filter((p): p is string => Boolean(p));
  let lastWarning: GuideParseResult | undefined;
  for (const file of candidates) {
    const text = read(file);
    if (text == null) continue;
    const parsed = parseModelsGuide(text, file);
    if (parsed.guide) {
      try {
        const stat = fs.statSync(file);
        parsed.guide.updatedAt = parsed.guide.updatedAt || stat.mtime.toISOString();
      } catch {
        // mtime unavailable for injected readers
      }
      return parsed;
    }
    lastWarning = parsed;
  }
  return lastWarning || { warning: 'No models-guide.md found; using heuristics.' };
}

export function heuristicTier(modelId: string, latestSolId?: string): RegistryTier {
  const id = normalizeRegistryModelId(modelId);
  if (/^butler_/.test(id) || /^prism/.test(id) || /prism/.test(id)) return 'excluded';
  if (/opus/.test(id)) return 'T3';
  if (/grok/.test(id)) {
    if (/mini|fast|lite|flash/.test(id)) return 'T1';
    return 'T2';
  }
  if (/sol/.test(id)) {
    if (latestSolId && normalizeRegistryModelId(latestSolId) === id) return 'T3';
    return 'T2';
  }
  // Pro models are strong models. Check them before fast-tier names because
  // "gemini" itself contains the substring "mini".
  if (/(^|-)pro(-|$)/.test(id)) return 'T2';
  if (/(^|-)(haiku|luna|flash|mini|nano|lite|carbon|neon|helium)(-|$|\d)/.test(id)) return 'T0';
  if (/(^|-)(terra|sonnet)(-|$)/.test(id)) return 'T1';
  return 'excluded';
}

export function parseRegistryVersion(modelId: string): number[] {
  const id = normalizeRegistryModelId(modelId).replace(/-500k\b/g, '');
  const parts: number[] = [];
  for (const run of id.match(/\d+(?:\.\d+)*/g) ?? []) {
    for (const piece of run.split('.')) {
      const n = Number(piece);
      if (Number.isFinite(n)) parts.push(n);
    }
  }
  return parts;
}

function compareVersionDesc(a: number[], b: number[]): number {
  const len = Math.max(a.length, b.length);
  for (let i = 0; i < len; i++) {
    const diff = (b[i] ?? 0) - (a[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

function familyOf(id: string): RegistryModel['family'] {
  const s = normalizeRegistryModelId(id);
  if (s.includes('claude')) return 'claude';
  if (s.includes('gpt')) return 'gpt';
  if (s.includes('gemini')) return 'gemini';
  return 'other';
}

function latestSol(ids: string[]): string | undefined {
  const sols = ids
    .map(normalizeRegistryModelId)
    .filter((id) => /sol/.test(id) && !/-500k\b/.test(id));
  sols.sort((a, b) => compareVersionDesc(parseRegistryVersion(a), parseRegistryVersion(b)));
  return sols[0];
}

export function isOrgDisabled(
  modelId: string,
  records: readonly OrgDisabledRecord[],
  now = Date.now(),
): boolean {
  const want = normalizeRegistryModelId(modelId);
  return records.some(
    (record) =>
      normalizeRegistryModelId(record.modelId) === want &&
      now - record.disabledAt < ORG_DISABLED_TTL_MS,
  );
}

export function pruneOrgDisabled(
  records: readonly OrgDisabledRecord[],
  now = Date.now(),
): OrgDisabledRecord[] {
  return records.filter((record) => now - record.disabledAt < ORG_DISABLED_TTL_MS);
}

export function isModelUnauthorizedError(message: string): boolean {
  return /unauthori[sz]ed|not\s+authori[sz]ed|disabled|not\s+found|unknown\s+model|model\s+unavailable|not\s+available|access\s+denied|forbidden/i.test(
    message,
  );
}

export function lookupGuideEntry(guide: ModelsGuide | undefined, modelId: string): GuideModelEntry | undefined {
  if (!guide) return undefined;
  const want = normalizeRegistryModelId(modelId);
  if (guide.models[want]) return guide.models[want];
  const key = Object.keys(guide.models).find((candidate) => normalizeRegistryModelId(candidate) === want);
  return key ? guide.models[key] : undefined;
}

/** Count live models that have a matching entry in the guide. */
export function guideMatchStats(
  guide: ModelsGuide | undefined,
  models: readonly Pick<RegistryModel, 'normalizedId'>[],
): { matched: number; unmatched: number; guideEntries: number } {
  const ids = [...new Set(models.map((model) => normalizeRegistryModelId(model.normalizedId)).filter(Boolean))];
  const matched = guide ? ids.filter((id) => lookupGuideEntry(guide, id)).length : 0;
  return {
    matched,
    unmatched: ids.length - matched,
    guideEntries: guide ? Object.keys(guide.models).length : 0,
  };
}

/** `newModelsMode: "off"`: with a guide loaded, unlisted and not-overridden models stay out of Auto. */
export function isUnreviewedModel(
  modelId: string,
  guide: ModelsGuide | undefined,
  settings?: AutoRoutingSettings,
): boolean {
  if (!guide || settings?.newModelsMode === 'heuristic') return false;
  const id = normalizeRegistryModelId(modelId);
  if (lookupGuideEntry(guide, id)) return false;
  return !Object.keys(settings?.tierOverrides ?? {}).some((key) => registryIdsMatch(key, id));
}

export function buildModelRegistry(input: {
  liveModels: LiveCatalogModel[];
  acpValues?: string[];
  guide?: ModelsGuide;
  settings?: AutoRoutingSettings;
  orgDisabled?: OrgDisabledRecord[];
  now?: number;
  contextTokens?: number;
}): RegistryModel[] {
  const liveIds = input.liveModels.map((m) => m.id);
  const acp = input.acpValues?.length ? [...input.acpValues] : liveIds;
  const latest = latestSol([...liveIds, ...acp]);
  const overrides = input.settings?.tierOverrides ?? {};
  const excluded = new Set((input.settings?.excludeModels ?? []).map(normalizeRegistryModelId));
  const out: RegistryModel[] = [];
  const seen = new Set<string>();

  const sources = acp.length ? acp : liveIds;
  for (const acpValue of sources) {
    const normalizedId = normalizeRegistryModelId(acpValue);
    if (!normalizedId || seen.has(normalizedId)) continue;
    if (input.acpValues?.length && !input.liveModels.some((m) => registryIdsMatch(m.id, acpValue))) {
      // ACP configOptions remain the availability source when live list is present;
      // if live list lacks the model, still keep ACP-advertised value only if list is empty.
      if (input.liveModels.length > 0) continue;
    }
    seen.add(normalizedId);
    const live = input.liveModels.find((m) => registryIdsMatch(m.id, acpValue));
    const guideEntry = lookupGuideEntry(input.guide, normalizedId);
    const overrideKey = Object.keys(overrides).find((key) => registryIdsMatch(key, normalizedId));
    const override = overrideKey ? overrides[overrideKey] : undefined;

    let tier: RegistryTier;
    let source: RegistryModel['source'];
    if (override && TIERS.has(override)) {
      tier = override;
      source = 'settings';
    } else if (guideEntry?.tier) {
      tier = guideEntry.tier;
      source = 'guide';
    } else {
      tier = heuristicTier(normalizedId, latest);
      source = 'heuristic';
    }

    const unreviewed = isUnreviewedModel(normalizedId, input.guide, input.settings);
    const longContextDisabled =
      !input.settings?.include500k &&
      (Boolean(live?.is500k) || isLongContextModel(normalizedId, live?.label));
    if (unreviewed) {
      tier = 'excluded';
    }

    const quarantinedDefault = heuristicTier(normalizedId, latest) === 'excluded' && source === 'heuristic';
    const orgDisabled = isOrgDisabled(normalizedId, input.orgDisabled ?? [], input.now);
    const filtered = excluded.has(normalizedId) || tier === 'excluded';
    const efforts = live?.selectableEffortLevels?.length
      ? live.selectableEffortLevels
      : live?.effortLevels ?? [];

    out.push({
      id: live?.id || normalizedId,
      acpValue,
      normalizedId,
      tier,
      rankInTier: guideEntry?.rankInTier,
      version: parseRegistryVersion(normalizedId),
      longContext:
        isLongContextModel(normalizedId, live?.label) || (guideEntry?.maxContext ?? 0) >= 500_000,
      longContextDisabled,
      quarantined: quarantinedDefault || tier === 'excluded',
      unreviewed,
      quarantineReason:
        tier === 'excluded'
          ? unreviewed
            ? 'new / unreviewed'
            : /^butler_|prism/.test(normalizedId)
            ? 'server-side meta-router'
            : quarantinedDefault
                ? 'unrecognized codename'
                : 'excluded'
          : undefined,
      filtered,
      orgDisabled,
      source,
      selectableEffortLevels: efforts.map(String),
      defaultEffortLevel: live?.defaultEffortLevel,
      inputPer1M: guideEntry?.inputPer1M,
      cachedInputPer1M: guideEntry?.cachedInputPer1M,
      outputPer1M: guideEntry?.outputPer1M,
      maxContext: guideEntry?.maxContext,
      surchargeThreshold: guideEntry?.surchargeThreshold,
      multimodal: guideEntry?.multimodal,
      pricingVerified: guideEntry?.pricingVerified,
      pinned: guideEntry?.pinned,
      family: familyOf(normalizedId),
    });
    if (unreviewed) out[out.length - 1]!.source = 'heuristic';
  }
  return sortRegistry(out, input.contextTokens ?? 0);
}

export function sortRegistry(models: RegistryModel[], contextTokens = 0): RegistryModel[] {
  const preferLong = contextTokens > LONG_CONTEXT_SESSION_TOKENS;
  return [...models].sort((a, b) => {
    if (a.rankInTier != null || b.rankInTier != null) {
      const ar = a.rankInTier ?? Number.POSITIVE_INFINITY;
      const br = b.rankInTier ?? Number.POSITIVE_INFINITY;
      if (ar !== br) return ar - br;
    }
    if (a.longContext !== b.longContext) {
      if (preferLong) return a.longContext ? -1 : 1;
      return a.longContext ? 1 : -1;
    }
    return compareVersionDesc(a.version, b.version) || a.normalizedId.localeCompare(b.normalizedId);
  });
}

export function isRegistryAutoEligible(model: RegistryModel): boolean {
  return !model.filtered && !model.orgDisabled && !model.quarantined && !model.longContextDisabled;
}

export function fallbackChain(
  models: readonly RegistryModel[],
  tier: RegistryTier,
  preferredFamily: PreferredFamily = 'auto',
): RegistryModel[] {
  return models.filter((model) => {
    if (model.tier !== tier || !isRegistryAutoEligible(model)) return false;
    if (preferredFamily !== 'auto' && model.family !== preferredFamily) return false;
    return true;
  });
}

/** Next candidate after an org-disabled model in the same tier. */
export function nextFallbackAfterDisabled(
  models: readonly RegistryModel[],
  failedModelId: string,
  preferredFamily: PreferredFamily = 'auto',
): RegistryModel | undefined {
  const failed = models.find((m) => registryIdsMatch(m.normalizedId, failedModelId));
  const tier = failed?.tier;
  if (!tier || tier === 'excluded') return undefined;
  const chain = models.filter(
    (model) =>
      model.tier === tier &&
      isRegistryAutoEligible(model) &&
      !registryIdsMatch(model.normalizedId, failedModelId) &&
      (preferredFamily === 'auto' || model.family === preferredFamily),
  );
  return chain[0];
}

export function guideStaleness(input: {
  guide?: ModelsGuide;
  liveIds: string[];
  now?: number;
}): { stale: boolean; reasons: string[] } {
  const reasons: string[] = [];
  if (!input.guide) {
    reasons.push('models-guide.md is missing');
    return { stale: true, reasons };
  }
  const now = input.now ?? Date.now();
  if (input.guide.updatedAt) {
    const at = Date.parse(input.guide.updatedAt);
    if (Number.isFinite(at) && now - at > GUIDE_STALE_MS) {
      reasons.push('models-guide.md is older than 30 days');
    }
  }
  const missing = input.liveIds
    .map(normalizeRegistryModelId)
    .filter((id) => id && !(id in input.guide!.models) && heuristicTier(id) !== 'excluded');
  if (missing.length) {
    reasons.push(`guide is missing live models: ${missing.join(', ')}`);
  }
  return { stale: reasons.length > 0, reasons };
}

export function estimateCostUsd(input: {
  model: Pick<RegistryModel, 'inputPer1M' | 'cachedInputPer1M' | 'outputPer1M' | 'pricingVerified'>;
  inputTokens?: number;
  cachedInputTokens?: number;
  outputTokens?: number;
}): number | undefined {
  if (input.model.pricingVerified !== true) return undefined;
  if (
    input.model.inputPer1M == null ||
    input.model.outputPer1M == null
  ) {
    return undefined;
  }
  const cached = Math.max(0, input.cachedInputTokens ?? 0);
  const uncached = Math.max(0, (input.inputTokens ?? 0) - cached);
  const cachedRate = input.model.cachedInputPer1M ?? input.model.inputPer1M;
  return (
    (uncached * input.model.inputPer1M +
      cached * cachedRate +
      Math.max(0, input.outputTokens ?? 0) * input.model.outputPer1M) /
    1_000_000
  );
}

export function formatEstimatedCost(cost: number | undefined): string | undefined {
  if (cost == null || !Number.isFinite(cost)) return undefined;
  if (cost > 0 && cost < 0.01) return `~$${cost.toFixed(4)}`;
  return `~$${cost.toFixed(2)}`;
}

export function renderRegistryMarkdown(input: {
  models: RegistryModel[];
  preferredFamily?: PreferredFamily;
  staleReasons?: string[];
  guideLoaded?: boolean;
  guidePath?: string;
  guideMatches?: { matched: number; unmatched: number; guideEntries: number };
  guideFileUri?: string;
}): string {
  const guidePath = input.guidePath || '~/.augment/models-guide.md';
  let status: string;
  if (!input.guideLoaded) {
    status = `not loaded: ${guidePath} (using heuristics)`;
  } else if (input.guideMatches && input.guideMatches.matched === 0) {
    status = `warning: ${guidePath} loaded, but 0 live models matched its ${input.guideMatches.guideEntries} entries (${input.guideMatches.unmatched} unmatched); using heuristics`;
  } else if (input.guideMatches) {
    status = `loaded: ${guidePath} (${input.guideMatches.matched} matched, ${input.guideMatches.unmatched} unmatched)`;
  } else {
    status = `loaded: ${guidePath}`;
  }
  const fileLink = input.guideFileUri ? `[${guidePath}](${input.guideFileUri})` : `\`${guidePath}\``;
  const lines = [
    '# Auggie Auto Tiers',
    '',
    `models-guide.md: ${status}`,
    '',
    `Edit the guide at ${fileLink}, or use \`/open-config\` in chat to open configuration files and [/refresh-models](command:auggieChat.refreshModelsGuide) to regenerate it.`,
    '',
  ];
  for (const tier of ['T0', 'T1', 'T2', 'T3'] as RegistryTier[]) {
    const chain = fallbackChain(input.models, tier, input.preferredFamily);
    lines.push(`## ${tier}`, '');
    if (!chain.length) lines.push('_No active models._', '');
    else {
      lines.push('Active tiers and fallback chain:', '');
      chain.forEach((model, index) => {
        lines.push(`${index + 1}. \`${model.acpValue}\` · ${model.source}`);
      });
      lines.push('');
    }
  }
  const unreviewed = input.models.filter((m) => m.unreviewed);
  if (unreviewed.length) {
    lines.push('## New / Unreviewed (Auto Off)', '');
    lines.push('These models are not listed in `models-guide.md`. Run `/refresh-models`, or opt one in with `auggie.autoRouting.tierOverrides`.', '');
    for (const model of unreviewed) {
      lines.push(`- \`${model.acpValue}\``);
    }
    lines.push('');
  }
  const inactive = input.models.filter((m) => !m.unreviewed && (m.filtered || m.orgDisabled || m.quarantined));
  lines.push('## Excluded', '');
  if (!inactive.length) lines.push('_None._', '');
  for (const model of inactive) {
    const flags = [
      model.filtered ? 'filtered' : '',
      model.orgDisabled ? 'org-disabled' : '',
      model.quarantined ? `quarantined${model.quarantineReason ? `: ${model.quarantineReason}` : ''}` : '',
    ].filter(Boolean);
    lines.push(`- \`${model.acpValue}\` — ${flags.join(', ')}`);
  }
  lines.push('', '## Guide staleness', '');
  if (input.staleReasons?.length) {
    for (const reason of input.staleReasons) lines.push(`- ${reason}`);
  } else {
    lines.push('- Guide is current.');
  }
  lines.push('');
  return lines.join('\n');
}

export function stripPromptFrontmatter(text: string): string {
  const normalized = text.replace(/^\uFEFF/, '');
  const match = /^---\r?\n[\s\S]*?\r?\n---\r?\n?/.exec(normalized);
  return (match ? normalized.slice(match[0].length) : normalized).trim();
}

export function expandModelsGuidePrompt(template: string, args?: string): string {
  const body = stripPromptFrontmatter(template);
  const replacement = args?.trim() ? args.trim() : 'None';
  return body.split('$ARGUMENTS').join(replacement);
}

export const MODELS_GUIDE_UPDATE_PROMPT = [
  'Update ~/.augment/models-guide.md so its ```json auggie-auto-registry block matches the models currently returned by `auggie model list --json`.',
  'Use schemaVersion 1 and a models map. Include only tier, rankInTier, inputPer1M, cachedInputPer1M, outputPer1M, maxContext, surchargeThreshold, multimodal, pricingVerified, and pinned.',
  'Do not invent prices. Set pricingVerified to true only when the price comes from a source you verified; otherwise omit the price fields and set pricingVerified to false.',
  'Do not change model availability. Write the result to ~/.augment/models-guide.md.',
].join('\n');
