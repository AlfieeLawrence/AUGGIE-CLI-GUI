/**
 * Normalize + compare Auto / composer router exclusion lists (pure — no vscode).
 */

export const ROUTER_VENDOR_IDS = ['anthropic', 'openai', 'google', 'xai', 'prism'] as const;
export type RouterVendorId = (typeof ROUTER_VENDOR_IDS)[number];

export const ROUTER_VENDOR_PILLS: ReadonlyArray<{ id: RouterVendorId; label: string }> = [
  { id: 'anthropic', label: 'Anthropic' },
  { id: 'openai', label: 'OpenAI' },
  { id: 'google', label: 'Google' },
  { id: 'xai', label: 'xAI' },
  { id: 'prism', label: 'Prism' },
];

/** Lowercased short id — strips any leading `augment/` (or other vendor) prefix. */
export function normalizeModelId(id: string): string {
  const raw = String(id || '').trim().toLowerCase();
  if (!raw) return '';
  const slash = raw.lastIndexOf('/');
  return slash >= 0 ? raw.slice(slash + 1) : raw;
}

/** @deprecated alias — prefer normalizeModelId */
export function shortModelKey(modelId: string): string {
  return normalizeModelId(modelId);
}

export function isPrismModel(id: string, label?: string): boolean {
  const hay = `${id} ${label || ''}`.toLowerCase();
  return /butler_[a-z0-9_]*|\bprism\b/.test(hay);
}

export type PrismKind = 'claude' | 'gpt' | 'other';

/** Map Prism / butler entries onto Claude vs GPT flavors. */
export function detectPrismKind(id: string, label?: string): PrismKind | undefined {
  if (!isPrismModel(id, label)) return undefined;
  const hay = `${id} ${label || ''}`.toLowerCase();
  if (
    /\bbutler_a\b/.test(hay) ||
    /prism\s*\(\s*claude\s*\)/.test(hay) ||
    /prism[^a-z0-9]*claude|claude[^a-z0-9]*prism/.test(hay)
  ) {
    return 'claude';
  }
  if (
    /\bbutler_b\b/.test(hay) ||
    /prism\s*\(\s*gpt\s*\)/.test(hay) ||
    /prism[^a-z0-9]*gpt|gpt[^a-z0-9]*prism/.test(hay)
  ) {
    return 'gpt';
  }
  return 'other';
}

/**
 * Underlying routing vendor for exclusion purposes.
 * Prism (Claude)/butler_a → anthropic; Prism (GPT)/butler_b → openai.
 */
export function underlyingVendorId(
  id: string,
  label?: string,
): RouterVendorId | 'other' {
  const prism = detectPrismKind(id, label);
  if (prism === 'claude') return 'anthropic';
  if (prism === 'gpt') return 'openai';
  if (prism === 'other') return 'other';

  const s = `${id} ${label || ''}`.toLowerCase();
  if (/claude|anthropic|haiku|sonnet|opus/.test(s)) return 'anthropic';
  if (/gpt|openai|\bluna\b|\bterra\b|\bsol\b|o[1-9]/.test(s)) return 'openai';
  if (/gemini|google|\bflash\b|\bargon\b|\bneon\b|\bcarbon\b/.test(s)) return 'google';
  if (/grok|xai|x-ai/.test(s)) return 'xai';
  return 'other';
}

/** Canonical vendor ids, lowercase, sorted, unique (includes prism). */
export function normalizeExcludedVendors(raw: unknown): string[] {
  const allowed = new Set<string>(ROUTER_VENDOR_IDS);
  const list = Array.isArray(raw)
    ? raw
    : typeof raw === 'string'
      ? raw.split(',')
      : [];
  const out = new Set<string>();
  for (const item of list) {
    const v = String(item || '')
      .trim()
      .toLowerCase();
    if (!v) continue;
    if (v === 'augment prism' || v === 'augment-prism') {
      out.add('prism');
      continue;
    }
    if (allowed.has(v)) {
      out.add(v);
    }
  }
  return [...out].sort();
}

/**
 * Canonical model exclusion keys: short ids lowercase (no `augment/` prefix),
 * sorted unique. Matching accepts both short and full forms.
 */
export function normalizeExcludedModels(raw: unknown): string[] {
  const list = Array.isArray(raw)
    ? raw
    : typeof raw === 'string'
      ? raw.split(',')
      : [];
  const out = new Set<string>();
  for (const item of list) {
    const key = normalizeModelId(String(item || ''));
    if (key) out.add(key);
  }
  return [...out].sort();
}

/** Sorted-value equality for string arrays (order-independent). */
export function sortedStringArraysEqual(a: unknown, b: unknown): boolean {
  const aa = Array.isArray(a) ? a.map(String) : [];
  const bb = Array.isArray(b) ? b.map(String) : [];
  if (aa.length !== bb.length) return false;
  const sa = [...aa].map((s) => s.trim()).filter(Boolean).sort();
  const sb = [...bb].map((s) => s.trim()).filter(Boolean).sort();
  return sa.length === sb.length && sa.every((v, i) => v === sb[i]);
}

/** Case-insensitive match of a catalog model against excluded short/full ids / labels. */
export function modelMatchesExclusion(
  modelId: string,
  excludedModels: string[] | undefined,
  label?: string,
): boolean {
  if (!excludedModels?.length) return false;
  const id = String(modelId || '').trim().toLowerCase();
  const short = normalizeModelId(modelId);
  const labelNorm = String(label || '').trim().toLowerCase();
  for (const raw of excludedModels) {
    const ex = String(raw || '').trim().toLowerCase();
    if (!ex) continue;
    const exShort = normalizeModelId(ex);
    if (
      id === ex ||
      short === ex ||
      short === exShort ||
      id.endsWith(`/${exShort}`) ||
      (labelNorm && (labelNorm === ex || labelNorm === exShort))
    ) {
      return true;
    }
  }
  return false;
}

export interface ExclusionLists {
  excludedVendors?: string[];
  excludedModels?: string[];
  includeLongContext?: boolean;
  includeInternal?: boolean;
}

export interface ExclusionModelRef {
  id: string;
  label?: string;
  /** Precomputed underlying vendor when available. */
  vendor?: string;
  isInternal?: boolean;
  isLongContext?: boolean;
  isPrism?: boolean;
}

/**
 * Whether a model may be used given live exclusions.
 * - Auto: Prism / butler / *prism* are ALWAYS filtered out (includeInternal is ignored).
 * - Vendor `prism` blocks all Prism entries in the composer picker.
 * - Vendor `anthropic` / `openai` also block matching Prism (Claude)/(GPT) entries.
 */
export function isModelAllowed(
  model: ExclusionModelRef,
  exclusions?: ExclusionLists,
  opts?: { forAuto?: boolean },
): boolean {
  const forAuto = Boolean(opts?.forAuto);
  const prism = model.isPrism ?? isPrismModel(model.id, model.label);
  const internal = model.isInternal ?? prism;

  if (forAuto) {
    // Never Auto-route to Prism / butler_* / *prism*, even if Prism vendor is enabled.
    if (internal || prism) {
      return false;
    }
    if (!exclusions?.includeLongContext && model.isLongContext) {
      return false;
    }
  }

  const vendors = new Set(normalizeExcludedVendors(exclusions?.excludedVendors));
  if (vendors.has('prism') && prism) {
    return false;
  }

  const underlying =
    (model.vendor as RouterVendorId | 'other' | undefined) ||
    underlyingVendorId(model.id, model.label);
  if (underlying !== 'other' && vendors.has(underlying)) {
    return false;
  }

  // Anthropic / OpenAI vendor toggles also drop matching Prism flavors.
  if (prism) {
    const kind = detectPrismKind(model.id, model.label);
    if (kind === 'claude' && vendors.has('anthropic')) return false;
    if (kind === 'gpt' && vendors.has('openai')) return false;
  }

  if (modelMatchesExclusion(model.id, exclusions?.excludedModels, model.label)) {
    return false;
  }
  return true;
}

/** Filter catalog for Auto routing (Prism/internal out unless includeInternal). */
export function filterModelsForAuto<T extends ExclusionModelRef>(
  models: T[],
  exclusions?: ExclusionLists,
): T[] {
  return models.filter((m) => isModelAllowed(m, exclusions, { forAuto: true }));
}

/**
 * Filter selectable composer / Settings default-model lists.
 * Prism stays available unless excluded via Prism / Anthropic / OpenAI / model id.
 */
export function filterModelsForComposer<T extends ExclusionModelRef>(
  models: T[],
  exclusions?: ExclusionLists,
): T[] {
  return models.filter((m) => isModelAllowed(m, exclusions, { forAuto: false }));
}

/** True when catalog contains any Prism / butler entry (for showing the Prism pill). */
export function catalogHasPrism(
  models: Array<{ id: string; label?: string }>,
): boolean {
  return models.some((m) => isPrismModel(m.id, m.label));
}

/**
 * Webview helper: preserve exclusion dropdown open/scroll + pending optimistic lists
 * across settings:sync snapshots so rapid checkbox clicks don't collapse or revert.
 */
export interface ModelExclusionUiState {
  dropdownOpen: boolean;
  scrollTop: number;
  pendingModels: string[] | null;
  pendingVendors: string[] | null;
}

export function createModelExclusionUiState(): ModelExclusionUiState {
  return {
    dropdownOpen: false,
    scrollTop: 0,
    pendingModels: null,
    pendingVendors: null,
  };
}

export function applySettingsSyncExclusions(
  ui: ModelExclusionUiState,
  incoming: { routerExcludedModels?: string[]; routerExcludedVendors?: string[] },
): {
  routerExcludedModels: string[];
  routerExcludedVendors: string[];
  dropdownOpen: boolean;
  scrollTop: number;
} {
  const hostModels = normalizeExcludedModels(incoming.routerExcludedModels);
  const hostVendors = normalizeExcludedVendors(incoming.routerExcludedVendors);

  let models = hostModels;
  if (ui.pendingModels) {
    const pending = normalizeExcludedModels(ui.pendingModels);
    if (sortedStringArraysEqual(pending, hostModels)) {
      ui.pendingModels = null;
      models = hostModels;
    } else {
      models = pending;
    }
  }

  let vendors = hostVendors;
  if (ui.pendingVendors) {
    const pending = normalizeExcludedVendors(ui.pendingVendors);
    if (sortedStringArraysEqual(pending, hostVendors)) {
      ui.pendingVendors = null;
      vendors = hostVendors;
    } else {
      vendors = pending;
    }
  }

  return {
    routerExcludedModels: models,
    routerExcludedVendors: vendors,
    dropdownOpen: ui.dropdownOpen,
    scrollTop: ui.scrollTop,
  };
}
