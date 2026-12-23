/**
 * Normalize + compare Auto / composer router exclusion lists (pure — no vscode).
 */

export const ROUTER_VENDOR_IDS = ['anthropic', 'openai', 'google', 'xai', 'deepseek', 'zhipu', 'prism'] as const;
export type RouterVendorId = (typeof ROUTER_VENDOR_IDS)[number];

export const ROUTER_VENDOR_PILLS: ReadonlyArray<{ id: RouterVendorId; label: string }> = [
  { id: 'anthropic', label: 'Anthropic' },
  { id: 'openai', label: 'OpenAI' },
  { id: 'google', label: 'Google' },
  { id: 'xai', label: 'xAI' },
  { id: 'deepseek', label: 'DeepSeek' },
  { id: 'zhipu', label: 'Zhipu' },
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
  // Explicit vendor names win over tier words such as "flash".
  if (/(^|[^a-z])deepseek/.test(s)) return 'deepseek';
  if (/(^|[^a-z])glm|zhipu/.test(s)) return 'zhipu';
  if (/claude|anthropic/.test(s)) return 'anthropic';
  if (/gpt|openai|(^|[^a-z0-9])o[134]([^a-z0-9]|$)/.test(s)) return 'openai';
  if (/gemini|google/.test(s)) return 'google';
  if (/grok|xai|x-ai/.test(s)) return 'xai';
  if (/haiku|sonnet|opus/.test(s)) return 'anthropic';
  if (/\bluna\b|\bterra\b|\bsol\b/.test(s)) return 'openai';
  if (/\bflash\b|\bargon\b|\bneon\b|\bcarbon\b/.test(s)) return 'google';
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
  /** Catalog ids known to be 500k variants (name/metadata), blocked while the toggle is off. */
  longContextModelIds?: string[];
  /** New / unreviewed catalog ids (`newModelsMode: "off"`), never Auto-routed. */
  unreviewedModels?: string[];
}

export interface ExclusionModelRef {
  id: string;
  label?: string;
  /** Precomputed underlying vendor when available. */
  vendor?: string;
  isInternal?: boolean;
  isLongContext?: boolean;
  is500k?: boolean;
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
    if (
      !exclusions?.includeLongContext &&
      (is500kVariant(model) ||
        modelMatchesExclusion(model.id, exclusions?.longContextModelIds))
    ) {
      return false;
    }
    if (modelMatchesExclusion(model.id, exclusions?.unreviewedModels)) {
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

export function vendorLabel(vendorId: string): string {
  return ROUTER_VENDOR_PILLS.find((v) => v.id === vendorId)?.label || vendorId;
}

/** Parent exclusion vendor for a catalog row (prism stays its own bucket). */
export function exclusionVendorForModel(
  model: ExclusionModelRef,
): RouterVendorId | 'other' {
  if (model.isPrism ?? isPrismModel(model.id, model.label)) {
    return 'prism';
  }
  const detected = underlyingVendorId(model.id, model.label);
  if (detected === 'deepseek' || detected === 'zhipu') return detected;
  const underlying =
    (model.vendor as RouterVendorId | 'other' | undefined) ||
    detected;
  return underlying;
}

export function modelsForExclusionVendor<T extends ExclusionModelRef>(
  catalog: T[],
  vendorId: string,
): T[] {
  const v = String(vendorId || '')
    .trim()
    .toLowerCase();
  if (!v) return [];
  return catalog.filter((m) => exclusionVendorForModel(m) === v);
}

export function isLongContextModel(id: string, label?: string): boolean {
  return /(^|[^a-z0-9])500k(?![a-z0-9])/i.test(`${id} ${label || ''}`);
}

/** 500k variant by id, display name, or catalog metadata. */
export function is500kVariant(model: ExclusionModelRef): boolean {
  return Boolean(model.isLongContext || model.is500k) || isLongContextModel(model.id, model.label);
}

/** Shared vendor bucket used by UI rendering + normalization (never `'other'`). */
export function getExclusionGroup(
  model: ExclusionModelRef,
): RouterVendorId | undefined {
  const v = exclusionVendorForModel(model);
  return v === 'other' ? undefined : v;
}

export interface ExclusionState {
  excludedVendors: string[];
  excludedModels: string[];
}

function vendorModelKeys(catalog: ExclusionModelRef[], vendorId: string): string[] {
  return modelsForExclusionVendor(catalog, vendorId)
    .map((m) => normalizeModelId(m.id))
    .filter(Boolean);
}

/**
 * Canonical vendor toggle.
 * - exclude=true: add vendor; strip that vendor's model ids from excludedModels.
 * - exclude=false: remove vendor; unconditionally clear ALL that vendor's model ids.
 */
export function toggleVendorExclusion(
  vendorId: string,
  exclude: boolean,
  excludedVendors: unknown,
  excludedModels: unknown,
  catalog: ExclusionModelRef[],
): ExclusionState {
  const id = String(vendorId || '')
    .trim()
    .toLowerCase();
  const vendors = new Set(normalizeExcludedVendors(excludedVendors));
  const models = new Set(normalizeExcludedModels(excludedModels));
  const keys = vendorModelKeys(catalog, id);

  if (exclude) {
    if (id) vendors.add(id);
    for (const k of keys) models.delete(k);
  } else {
    vendors.delete(id);
    for (const k of keys) models.delete(k);
  }

  return {
    excludedVendors: [...vendors].sort(),
    excludedModels: [...models].sort(),
  };
}

/**
 * Canonical model toggle with vendor roll-up / expand.
 * - exclude=false + vendor excluded → unlock vendor, exclude sibling models.
 * - exclude=true + every sibling now excluded → roll up to vendor exclusion.
 */
export function toggleModelExclusion(
  modelId: string,
  exclude: boolean,
  excludedVendors: unknown,
  excludedModels: unknown,
  catalog: ExclusionModelRef[],
): ExclusionState {
  const key = normalizeModelId(modelId);
  const row =
    catalog.find((m) => normalizeModelId(m.id) === key) ||
    ({ id: modelId } as ExclusionModelRef);
  const vendor = getExclusionGroup(row);

  let vendors = new Set(normalizeExcludedVendors(excludedVendors));
  const models = new Set(normalizeExcludedModels(excludedModels));

  if (!exclude) {
    models.delete(key);
    if (vendor && vendors.has(vendor)) {
      vendors.delete(vendor);
      for (const k of vendorModelKeys(catalog, vendor)) {
        if (k !== key) models.add(k);
      }
    }
  } else {
    if (key) models.add(key);
    if (vendor) {
      const keys = vendorModelKeys(catalog, vendor);
      if (keys.length > 0 && keys.every((k) => models.has(k))) {
        vendors.add(vendor);
        for (const k of keys) models.delete(k);
      }
    }
  }

  return {
    excludedVendors: [...vendors].sort(),
    excludedModels: [...models].sort(),
  };
}

/**
 * Self-heal stale configs:
 * - Drop model ids that belong to an already-excluded vendor.
 * - Roll up vendors when every catalog model of that vendor is listed.
 * - Drop unknown vendor ids / empty keys.
 */
export function normalizeExclusions(
  excludedVendors: unknown,
  excludedModels: unknown,
  catalog: ExclusionModelRef[],
): ExclusionState {
  let vendors = new Set(normalizeExcludedVendors(excludedVendors));
  let models = new Set(normalizeExcludedModels(excludedModels));

  // Roll up any vendor whose every catalog model is individually excluded.
  for (const vendor of ROUTER_VENDOR_IDS) {
    const keys = vendorModelKeys(catalog, vendor);
    if (keys.length > 0 && keys.every((k) => models.has(k))) {
      vendors.add(vendor);
      for (const k of keys) models.delete(k);
    }
  }

  // Models under an excluded vendor are redundant — drop them.
  for (const vendor of vendors) {
    for (const k of vendorModelKeys(catalog, vendor)) {
      models.delete(k);
    }
  }

  // Drop model keys that are no longer in the live catalog (keep unknowns that
  // aren't mapped to a known vendor group — they may return later).
  const catalogKeys = new Set(
    catalog.map((m) => normalizeModelId(m.id)).filter(Boolean),
  );
  if (catalogKeys.size > 0) {
    for (const k of [...models]) {
      if (!catalogKeys.has(k)) models.delete(k);
    }
  }

  return {
    excludedVendors: [...vendors].sort(),
    excludedModels: [...models].sort(),
  };
}

/** Partial selection helper for vendor pills: `{ excluded, total }` of catalog models. */
export function vendorExclusionProgress(
  vendorId: string,
  excludedVendors: unknown,
  excludedModels: unknown,
  catalog: ExclusionModelRef[],
): { total: number; excludedCount: number; vendorExcluded: boolean; partial: boolean } {
  const vendors = new Set(normalizeExcludedVendors(excludedVendors));
  const models = new Set(normalizeExcludedModels(excludedModels));
  const id = String(vendorId || '')
    .trim()
    .toLowerCase();
  const keys = vendorModelKeys(catalog, id);
  const vendorExcluded = vendors.has(id);
  const excludedCount = vendorExcluded
    ? keys.length
    : keys.filter((k) => models.has(k)).length;
  return {
    total: keys.length,
    excludedCount,
    vendorExcluded,
    partial: !vendorExcluded && excludedCount > 0 && excludedCount < keys.length,
  };
}

/** @deprecated use toggleVendorExclusion(vendor, false, ...) */
export function applyEnableVendor(
  vendorId: string,
  excludedVendors: unknown,
  excludedModels: unknown,
  catalog: ExclusionModelRef[],
): ExclusionState {
  return toggleVendorExclusion(vendorId, false, excludedVendors, excludedModels, catalog);
}

/** @deprecated use toggleVendorExclusion(vendor, true, ...) */
export function applyDisableVendor(
  vendorId: string,
  excludedVendors: unknown,
  excludedModels: unknown,
  catalog: ExclusionModelRef[] = [],
): ExclusionState {
  return toggleVendorExclusion(vendorId, true, excludedVendors, excludedModels, catalog);
}

/** @deprecated use toggleModelExclusion(modelId, false, ...) */
export function applyEnableModel(
  modelId: string,
  excludedVendors: unknown,
  excludedModels: unknown,
  catalog: ExclusionModelRef[],
): ExclusionState {
  return toggleModelExclusion(modelId, false, excludedVendors, excludedModels, catalog);
}

/** @deprecated use toggleModelExclusion(modelId, true, ...) */
export function applyDisableModel(
  modelId: string,
  excludedVendors: unknown,
  excludedModels: unknown,
  catalog: ExclusionModelRef[] = [],
): ExclusionState {
  return toggleModelExclusion(modelId, true, excludedVendors, excludedModels, catalog);
}

export const PRISM_ONLY_AUTO_ERROR =
  'Auto routing cannot use Augment Prism. Enable at least one direct model (Anthropic, OpenAI, Google, or xAI) or select Prism manually.';

export const ONLY_500K_AUTO_ERROR =
  'Only 500k models are enabled, but "Include 500k variants in Auto" is off in Settings.';

export const ONLY_UNREVIEWED_AUTO_ERROR =
  'Only new / unreviewed models are enabled. Run /refresh-models, or set auggie.autoRouting.newModelsMode to "heuristic".';

export const ALL_MODELS_EXCLUDED_ERROR =
  'All models are excluded in Model Router Settings. Enable at least one vendor or model.';

export const ALL_AVAILABLE_EXCLUDED_ERROR =
  'All available models are excluded in Settings. Enable at least one vendor or model to continue.';

/**
 * Why Auto has zero candidates. Call only when filterModelsForAuto is empty
 * and catalog.length > 0.
 */
export function diagnoseEmptyAutoCandidates(
  catalog: ExclusionModelRef[],
  exclusions?: ExclusionLists,
): string {
  // Models still "on" for the picker (vendor/model exclusions only; Prism allowed).
  const pickerSurvivors = catalog.filter((m) =>
    isModelAllowed(m, { ...exclusions, includeLongContext: true }, { forAuto: false }),
  );
  const nonPrismSurvivors = pickerSurvivors.filter(
    (m) => !(m.isPrism ?? isPrismModel(m.id, m.label)),
  );

  if (nonPrismSurvivors.length === 0) {
    // Prism-only when Prism entries are the *only* models still enabled in the picker,
    // or the user left Prism on while excluding every direct vendor (Anthropic/OpenAI
    // coupling also hides butler_* — still surface the Prism-specific guidance).
    const anyPrismOn = pickerSurvivors.some(
      (m) => m.isPrism ?? isPrismModel(m.id, m.label),
    );
    const vendors = new Set(normalizeExcludedVendors(exclusions?.excludedVendors));
    const directVendorsExcluded = (['anthropic', 'openai', 'google', 'xai'] as const).every(
      (v) => vendors.has(v),
    );
    const prismVendorEnabled = !vendors.has('prism');
    if (
      anyPrismOn ||
      (directVendorsExcluded &&
        prismVendorEnabled &&
        catalog.some((m) => isPrismModel(m.id, m.label)))
    ) {
      return PRISM_ONLY_AUTO_ERROR;
    }
    return ALL_MODELS_EXCLUDED_ERROR;
  }

  // Non-Prism models survive vendor/model filters but all are 500k while toggle is off.
  let remaining = nonPrismSurvivors;
  if (!exclusions?.includeLongContext) {
    remaining = remaining.filter(
      (m) =>
        !is500kVariant(m) && !modelMatchesExclusion(m.id, exclusions?.longContextModelIds),
    );
    if (remaining.length === 0) {
      return ONLY_500K_AUTO_ERROR;
    }
  }
  if (remaining.every((m) => modelMatchesExclusion(m.id, exclusions?.unreviewedModels))) {
    return ONLY_UNREVIEWED_AUTO_ERROR;
  }

  return ALL_MODELS_EXCLUDED_ERROR;
}

export function countAllowedAutoCandidates(
  catalog: ExclusionModelRef[],
  exclusions?: ExclusionLists,
): { count: number; reason?: string } {
  const allowed = filterModelsForAuto(catalog, exclusions);
  if (allowed.length > 0) {
    return { count: allowed.length };
  }
  if (!catalog.length) {
    return { count: 0 };
  }
  return {
    count: 0,
    reason: diagnoseEmptyAutoCandidates(catalog, exclusions),
  };
}

/**
 * Webview helper: preserve exclusion dropdown open/scroll + pending optimistic lists
 * across settings:sync snapshots so rapid checkbox clicks don't collapse or revert.
 */
export interface ModelExclusionUiState {
  dropdownOpen: boolean;
  /** Per-model exclusion list scrollTop. */
  scrollTop: number;
  /** Outer Settings form scrollTop. */
  panelScrollTop: number;
  pendingModels: string[] | null;
  pendingVendors: string[] | null;
}

export function createModelExclusionUiState(): ModelExclusionUiState {
  return {
    dropdownOpen: false,
    scrollTop: 0,
    panelScrollTop: 0,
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
  panelScrollTop: number;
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
    panelScrollTop: ui.panelScrollTop,
  };
}
