import type { ModelCatalog } from './modelCatalog';
import type { ThinkingEffort } from './defaults';
import {
  ALL_AVAILABLE_EXCLUDED_ERROR,
  ALL_MODELS_EXCLUDED_ERROR,
  detectPrismKind,
  diagnoseEmptyAutoCandidates,
  isLongContextModel,
  isModelAllowed,
  isPrismModel,
  normalizeModelId,
  underlyingVendorId,
} from './routerExclusions';

export {
  normalizeModelId,
  isPrismModel,
  isModelAllowed,
  filterModelsForComposer,
  filterModelsForAuto,
  catalogHasPrism,
  normalizeExcludedModels,
  normalizeExcludedVendors,
  diagnoseEmptyAutoCandidates,
  countAllowedAutoCandidates,
  toggleVendorExclusion,
  toggleModelExclusion,
  normalizeExclusions,
  getExclusionGroup,
  vendorExclusionProgress,
  applyEnableVendor,
  applyDisableVendor,
  applyEnableModel,
  applyDisableModel,
  ALL_MODELS_EXCLUDED_ERROR,
  ALL_AVAILABLE_EXCLUDED_ERROR,
  PRISM_ONLY_AUTO_ERROR,
  ONLY_500K_AUTO_ERROR,
} from './routerExclusions';

/**
 * Cross-vendor deterministic model router (v2.3).
 * Catalog-driven classification + signal scoring — no extra LLM calls,
 * no prompt assembly/mutation, no history reinjection.
 */

// ─── Public types ────────────────────────────────────────────────────────────

export type AutoProfileId = 'auto:efficient' | 'auto:regular' | 'auto:max';

/** Legacy `auto` is treated as Auto Regular. */
export type AutoSelection = AutoProfileId | 'auto';

export type ModelVendor = 'anthropic' | 'openai' | 'google' | 'xai' | 'deepseek' | 'zhipu' | 'other';

export type ModelTier = 1 | 2 | 3 | 4;

export type Complexity = 'simple' | 'standard' | 'complex' | 'heavy';

export type TaskKind =
  | 'qa'
  | 'quick-edit'
  | 'coding'
  | 'debug'
  | 'refactor'
  | 'architecture'
  | 'multimodal';

/** Deterministic Auto fast-lane intent (evaluated before model pick). */
export type IntentLane =
  | 'docs-prose'
  | 'mock-fixtures'
  | 'routine-code'
  | 'deep-debug-architecture';

export type RouterEffort = 'low' | 'medium' | 'high';

export const AUTO_PROFILES: ReadonlyArray<{
  id: AutoProfileId;
  label: string;
  /** Legacy alias accepted as the same profile. */
  aliases?: readonly string[];
}> = [
  { id: 'auto:efficient', label: 'Auto Efficient' },
  { id: 'auto:regular', label: 'Auto Regular', aliases: ['auto'] },
  { id: 'auto:max', label: 'Auto Max' },
];

export const AUTO_PROFILE_IDS: readonly AutoProfileId[] = AUTO_PROFILES.map((p) => p.id);

const VIRTUAL_AUTO = new Set<string>([
  'auto',
  'auto:efficient',
  'auto:regular',
  'auto:max',
]);

export function isVirtualAutoModel(modelId: string | undefined): boolean {
  return Boolean(modelId && VIRTUAL_AUTO.has(modelId.trim()));
}

export function normalizeAutoProfile(modelId: string | undefined): AutoProfileId | undefined {
  const id = (modelId || '').trim();
  if (!id || !VIRTUAL_AUTO.has(id)) {
    return undefined;
  }
  if (id === 'auto' || id === 'auto:regular') {
    return 'auto:regular';
  }
  if (id === 'auto:efficient' || id === 'auto:max') {
    return id;
  }
  return undefined;
}

export function autoProfileLabel(profile: AutoSelection | string | undefined): string {
  const normalized = normalizeAutoProfile(profile) ?? (profile as string | undefined);
  const hit = AUTO_PROFILES.find((p) => p.id === normalized);
  return hit?.label ?? 'Auto';
}

export interface ClassifiedModel {
  id: string;
  shortId: string;
  vendor: ModelVendor;
  tier: ModelTier;
  isLongContext: boolean;
  isInternal: boolean;
  /** Augment Prism / butler_* entry — never Auto-routed unless includeInternal. */
  isPrism: boolean;
  version: number[];
  label?: string;
}

export interface RouterExclusions {
  excludedModels?: string[];
  excludedVendors?: Array<ModelVendor | string>;
  includeLongContext?: boolean;
  longContextModelIds?: string[];
  unreviewedModels?: string[];
  /** Internal butler_* models stay out of Auto unless explicitly enabled. */
  includeInternal?: boolean;
}

/** Active-tab telemetry snapshot for cache-aware / context-window Auto routing. */
export interface RouterTelemetrySnapshot {
  totalTokens?: number;
  /** cacheRead + cacheWrite from latest assistant usage / session totals. */
  cachedTokens?: number;
  lastAssistantTimestampMs?: number;
  /** Learned maxContextTokens by model id from sessions-v2 detailedContextUsage. */
  learnedMaxContextByModel?: Map<string, number> | Record<string, number>;
  estimatedAttachmentTokens?: number;
  /** Soft preference when permission mode is Read-Only / strict. */
  permissionPreset?: string;
  /** Attachment paths for structural / vision / docs-only scoring. */
  attachmentPaths?: string[];
  /** Previous Auto turn's concrete model tier (for correction escalation). */
  previousTier?: ModelTier;
  /** Temporary vendor exclusion for same-turn failover retry. */
  temporaryExcludedVendors?: string[];
}

export interface RouteTurnInput {
  profile: AutoSelection;
  promptText: string;
  attachedFileCount: number;
  hasImages: boolean;
  turnIndex: number;
  previousRoutedModelId?: string;
  /** Profile that produced previousRoutedModelId — stickiness requires a match. */
  previousRoutedProfile?: AutoSelection | string;
  catalog: ClassifiedModel[];
  exclusions?: RouterExclusions;
  fallbackModelId?: string;
  /** Default true — keep previous model on short non-escalating follow-ups. */
  stickinessEnabled?: boolean;
  telemetry?: RouterTelemetrySnapshot;
}

export interface RouteTurnResult {
  resolvedModelId: string;
  resolvedEffort: RouterEffort;
  tier: ModelTier | 0;
  complexity: Complexity;
  taskKind: TaskKind;
  intentLane?: IntentLane;
  reason: string;
  stickyReused: boolean;
  /** Correction-triggered upward escalation. */
  escalated?: boolean;
  /** Safe same-turn cross-vendor failover retry. */
  failover?: boolean;
  /** When true, host must NOT call session/set_config_option or session/prompt. */
  blocked?: boolean;
  error?: string;
}

export interface TurnRouteRequest {
  prompt: string;
  attachedFiles: string[];
  currentModel: string;
  manualModel?: string;
  thinkingEffort?: ThinkingEffort;
  contextPercent: number;
  turnIndex?: number;
  previousRoutedModelId?: string;
  previousRoutedProfile?: string;
  hasImages?: boolean;
  stickinessEnabled?: boolean;
  exclusions?: RouterExclusions;
  fallbackModelId?: string;
  telemetry?: RouterTelemetrySnapshot;
}

export interface TurnRouteDecision {
  model: string;
  thinking?: ThinkingEffort;
  reason?: string;
  /** Prefer live set_config_option; avoid ACP respawn for Auto model switches. */
  liveSwitchOnly?: boolean;
  autoProfile?: AutoProfileId;
  profileLabel?: string;
  tier?: ModelTier | 0;
  complexity?: Complexity;
  taskKind?: TaskKind;
  intentLane?: IntentLane;
  stickyReused?: boolean;
  escalated?: boolean;
  failover?: boolean;
  /** When true, host must abort before ACP prompt. */
  blocked?: boolean;
  error?: string;
}

/** Pure gate used by host send path + unit tests. */
export function shouldAbortTurn(decision: TurnRouteDecision): boolean {
  return Boolean(decision.blocked) || !String(decision.model || '').trim();
}

export function evaluateSendRouteDecision(decision: TurnRouteDecision): {
  abort: boolean;
  error?: string;
  openSettings?: boolean;
  /** True when abort is due to user exclusions (vs empty ACP catalog). */
  allExcluded?: boolean;
} {
  if (decision.blocked) {
    return {
      abort: true,
      error: decision.error || ALL_MODELS_EXCLUDED_ERROR,
      openSettings: true,
      allExcluded: true,
    };
  }
  if (!String(decision.model || '').trim()) {
    return {
      abort: true,
      error: 'No models available from Auggie. Run `auggie login`, then Reload Session.',
      openSettings: false,
    };
  }
  return { abort: false };
}

export interface ModelRouter {
  resolveBeforeTurn(req: TurnRouteRequest): TurnRouteDecision;
}

export interface RouterRuntimeConfig {
  exclusions?: RouterExclusions;
  stickinessEnabled?: boolean;
  fallbackModelId?: string;
}

// ─── Classification ──────────────────────────────────────────────────────────

export function shortModelId(modelId: string): string {
  const id = modelId.trim();
  const slash = id.lastIndexOf('/');
  return slash >= 0 ? id.slice(slash + 1) : id;
}

export function parseModelVendor(modelId: string, label?: string): ModelVendor {
  const underlying = underlyingVendorId(modelId, label);
  if (underlying === 'other') return 'other';
  return underlying as ModelVendor;
}

/** Extract numeric version tuple so newer releases outrank older ones in-family. */
export function parseModelVersion(modelId: string): number[] {
  const short = shortModelId(modelId).toLowerCase();
  const cleaned = short
    .replace(/-500k\b/g, '')
    .replace(/butler_[a-z0-9_]+/g, '');
  const parts: number[] = [];
  // Prefer dotted / dashed numeric runs after a family token (e.g. sonnet-5-5, gpt-6-2).
  const runs = cleaned.match(/\d+(?:\.\d+)*/g) ?? [];
  for (const run of runs) {
    for (const piece of run.split('.')) {
      const n = Number(piece);
      if (Number.isFinite(n)) {
        parts.push(n);
      }
    }
  }
  return parts;
}

/**
 * Exact Auggie 1.2.3 catalog tier map — no untiered fallbacks for known ids.
 * Prism (`butler_*`) stays classified but is never Auto-picked (manual-only).
 */
const EXACT_MODEL_TIERS: Record<string, ModelTier> = {
  // Tier 1 — Ultra-fast
  'gpt-6-luna': 1,
  'gpt-5-6-luna': 1,
  'claude-haiku-5-5': 1,
  // Tier 2 — Fast workhorses
  'gemini-4-flash': 2,
  'gemini-4-neon': 2,
  'gemini-3-8-flash': 2,
  'gemini-3-7-flash': 2,
  'gpt-6-1-sol': 2,
  'gpt-6-sol': 2,
  'gpt-5-6-sol': 2,
  'grok-4-7': 2,
  'grok-4-6': 2,
  'grok-4-5': 2,
  // Tier 3 — Deep reasoning
  'claude-sonnet-5-5': 3,
  'claude-sonnet-5-0': 3,
  'claude-sonnet-5-0-500k': 3,
  'claude-sonnet-4-6': 3,
  'gemini-4-argon': 3,
  'gemini-3-1-pro-preview': 3,
  'gpt-6-2-sol': 3,
  'gpt-6-1-terra': 3,
  'gpt-5-6-terra': 3,
  'gpt-5-5': 3,
  // Tier 4 — Frontier heavy
  'claude-opus-4-8': 4,
  'claude-opus-4-7': 4,
  'claude-opus-4-7-500k': 4,
  'claude-opus-4-6': 4,
  'claude-opus-4-6-500k': 4,
  'gemini-4-carbon': 4,
};

export function classifyModelTier(modelId: string): ModelTier {
  const s = shortModelId(modelId).toLowerCase();
  const exact = EXACT_MODEL_TIERS[s];
  if (exact) return exact;

  // Heuristic fallback for unknown / future catalog entries.
  if (/\bopus\b|opus-|\bcarbon\b|carbon-/.test(s) || /claude-opus|gemini-4-carbon/.test(s)) {
    return 4;
  }
  if (/\bhaiku\b|haiku-|luna/.test(s) || /claude-haiku|gpt-.*luna/.test(s)) {
    return 1;
  }
  if (
    /\bflash\b|flash-|\bneon\b|neon-|grok-|\bgrok\b|gpt-6-1-sol|gpt-6-sol|gpt-5-6-sol/.test(s)
  ) {
    return 2;
  }
  if (
    /sonnet|terra|argon|\bpro\b|pro-|gpt-6-2-sol|gpt-5-5/.test(s)
  ) {
    return 3;
  }
  if (/gpt-6|gpt-5|gemini/.test(s)) {
    return 2;
  }
  return 2;
}

/** Default max context window when telemetry has not yet learned one. */
export function defaultMaxContextTokens(modelId: string): number {
  const s = shortModelId(modelId).toLowerCase();
  if (/-500k\b/.test(s)) return 500_000;
  if (/luna/.test(s)) return 304_800;
  if (/haiku-5-5|gemini-|gpt-6|grok-4/.test(s)) return 1_000_000;
  if (/sonnet|opus/.test(s)) return 200_000;
  return 200_000;
}

export function resolveMaxContextTokens(
  modelId: string,
  learned?: Map<string, number> | Record<string, number>,
): number {
  const key = normalizeModelId(modelId);
  if (learned instanceof Map) {
    for (const [k, v] of learned) {
      if (normalizeModelId(k) === key && Number.isFinite(v) && v > 0) return v;
    }
  } else if (learned) {
    for (const [k, v] of Object.entries(learned)) {
      if (normalizeModelId(k) === key && Number.isFinite(v) && v > 0) return v;
    }
  }
  return defaultMaxContextTokens(modelId);
}

export function classifyOneModel(modelId: string, label?: string): ClassifiedModel {
  const id = modelId.trim();
  const shortId = shortModelId(id);
  const display = label || shortId;
  const prism = isPrismModel(id, display);
  const prismKind = detectPrismKind(id, display);
  // Prefer label-aware Prism mapping; fall back to id heuristics.
  let vendor = parseModelVendor(id, display);
  if (prism && vendor === 'other') {
    if (prismKind === 'claude') vendor = 'anthropic';
    else if (prismKind === 'gpt') vendor = 'openai';
  }
  return {
    id,
    shortId,
    vendor,
    tier: classifyModelTier(id),
    isLongContext: isLongContextModel(id),
    isInternal: prism || /^butler_/i.test(shortId) || /\/butler_/i.test(id),
    isPrism: prism,
    version: parseModelVersion(id),
    label: display,
  };
}

export function classifyModelCatalog(
  modelValues: string[],
  labels?: Record<string, string>,
): ClassifiedModel[] {
  const out: ClassifiedModel[] = [];
  const seen = new Set<string>();
  for (const raw of modelValues) {
    const id = String(raw || '').trim();
    if (!id || seen.has(id)) {
      continue;
    }
    seen.add(id);
    out.push(classifyOneModel(id, labels?.[id]));
  }
  return out;
}

/** Compare version tuples: positive if a is newer. */
export function compareVersions(a: number[], b: number[]): number {
  const len = Math.max(a.length, b.length);
  for (let i = 0; i < len; i++) {
    const av = a[i] ?? 0;
    const bv = b[i] ?? 0;
    if (av !== bv) {
      return av - bv;
    }
  }
  return 0;
}

export function filterCatalogForAuto(
  catalog: ClassifiedModel[],
  exclusions?: RouterExclusions,
): ClassifiedModel[] {
  return catalog.filter((m) =>
    isModelAllowed(
      {
        id: m.id,
        label: m.label,
        vendor: m.vendor,
        isInternal: m.isInternal,
        isLongContext: m.isLongContext,
        isPrism: m.isPrism,
      },
      exclusions,
      { forAuto: true },
    ),
  );
}

// ─── Task scoring ────────────────────────────────────────────────────────────

const ESCALATION_KEYWORDS =
  /\b(architect(?:ure|ing)?|migrat(?:e|ion)|concurren(?:cy|t)|deadlock|race\s*condition|security|vulnerabilit(?:y|ies)|root[- ]?cause|multi[- ]?file|refactor(?:ing)?|redesign|overhaul|investigate|debug(?:ging)?|production\s+outage)\b/i;

const SIMPLE_KEYWORDS =
  /\b(typo|rename|readme|explain|what\s+is|one[- ]?liner|format|comment|docstring|changelog)\b/i;

const ARCH_KEYWORDS =
  /\b(architect(?:ure|ing)?|system\s+design|design\s+doc|migration|scalability|multi[- ]?service)\b/i;

const REFACTOR_KEYWORDS = /\b(refactor(?:ing)?|restructure|cleanup|dedupe|extract\s+module)\b/i;

const DEBUG_KEYWORDS =
  /\b(debug(?:ging)?|stack\s*trace|traceback|exception|segfault|root[- ]?cause|why\s+is|not\s+working|broken|regression)\b/i;

const CODING_KEYWORDS =
  /\b(implement|fix|add|write|create|build|code|function|class|component|test|patch|edit|script|endpoint|parse|unit\s*tests?|pytest|jest)\b/i;

/** Strong code-generation cues — floor complexity at standard even when prompt is short. */
const CODE_WRITE_KEYWORDS =
  /\b(write|implement|create|build|add)\b.{0,40}\b(function|class|script|module|endpoint|component|parser|test|unit\s*test)\b|\b(unit\s*test|pytest|jest|parse\s+iso|python\s+function|typescript\s+function)\b/i;

const QUICK_EDIT_KEYWORDS =
  /\b(typo|rename|tweak|adjust|change\s+line|update\s+text|fix\s+string)\b/i;

const DOCS_PROSE_KEYWORDS =
  /\b(readme|proposal|documentation|docs?|changelog|docstring|comments?|summarize|rewrite|reword|format)\b/i;

const DOCS_FILE_EXT = /\.(md|txt|rst)\b/i;

const MOCK_FIXTURE_KEYWORDS =
  /\b(mock\s+data|test\s+data|dummy|fixtures?|sample|messy\s+document|seed|faker|scaffolding|generate\s+(?:a\s+)?(?:csv|json|sql|md|markdown|yaml|xml))\b/i;

const ROUTINE_CODE_KEYWORDS =
  /\b(sql|query|unit\s*tests?|refactor|implement|endpoint|function|component|patch|fix)\b/i;

const DEEP_DEBUG_KEYWORDS =
  /\b(root\s+cause|architect(?:ure|ing)?|trade-?offs?|security\s+audit|migration\s+plan|distributed|multi[- ]?service|concurrency|race\s+condition|stack\s*trace|traceback|segfault)\b/i;

const LANE_BLURB: Record<IntentLane, string> = {
  'docs-prose': 'Documentation / prose',
  'mock-fixtures': 'High-throughput generation',
  'routine-code': 'Balanced implementation',
  'deep-debug-architecture': 'Deep analysis',
};

const CODE_BLOCK_RE = /```[\s\S]*?```|\b(?:function|class|const|let|var|import|export|def |async )\b/;

/**
 * Deterministic intent lane for Auto fast-path routing.
 * Priority: deep-debug → mock-fixtures → docs-prose → routine-code.
 */
export function classifyIntentLane(input: {
  promptText: string;
  attachedFileCount: number;
}): IntentLane {
  const prompt = input.promptText || '';
  const files = Math.max(0, input.attachedFileCount | 0);
  const len = prompt.trim().length;
  const hasStack =
    /Traceback \(most recent call last\)/i.test(prompt) ||
    /^\s*File ".*", line \d+/m.test(prompt) ||
    /\bat\s+\S+\s*\([^)]+\.(?:ts|js|tsx|jsx|py|go|rs):\d+/i.test(prompt) ||
    /Error:\s+/i.test(prompt);

  if (
    hasStack ||
    files >= 3 ||
    DEEP_DEBUG_KEYWORDS.test(prompt) ||
    (ARCH_KEYWORDS.test(prompt) && len > 200) ||
    ESCALATION_KEYWORDS.test(prompt)
  ) {
    return 'deep-debug-architecture';
  }

  if (MOCK_FIXTURE_KEYWORDS.test(prompt) && !DEBUG_KEYWORDS.test(prompt)) {
    return 'mock-fixtures';
  }

  if (DOCS_FILE_EXT.test(prompt) || DOCS_PROSE_KEYWORDS.test(prompt)) {
    // Prefer docs lane when writing/editing docs; skip if clearly heavy code debug.
    if (!hasStack && files < 3) {
      return 'docs-prose';
    }
  }

  if (
    files < 3 &&
    len < 600 &&
    !hasStack &&
    !ARCH_KEYWORDS.test(prompt) &&
    (ROUTINE_CODE_KEYWORDS.test(prompt) ||
      CODING_KEYWORDS.test(prompt) ||
      CODE_WRITE_KEYWORDS.test(prompt) ||
      files > 0)
  ) {
    return 'routine-code';
  }

  // Soft defaults: prose-ish → docs; else routine code for remaining coding; else docs for QA.
  if (DOCS_PROSE_KEYWORDS.test(prompt) || (!CODING_KEYWORDS.test(prompt) && len < 400)) {
    return 'docs-prose';
  }
  return 'routine-code';
}

/** Preferred short-id patterns (ordered) + target tiers per lane × Auto profile. */
export function laneRoutingPrefs(
  lane: IntentLane,
  profile: AutoProfileId,
): { tiers: ModelTier[]; prefer: RegExp[]; complexity: Complexity; effort: RouterEffort } {
  const tables: Record<
    IntentLane,
    Record<
      AutoProfileId,
      { tiers: ModelTier[]; prefer: RegExp[]; complexity: Complexity; effort: RouterEffort }
    >
  > = {
    'docs-prose': {
      'auto:efficient': {
        // Dirt-cheap default only — never Grok on Efficient.
        tiers: [1],
        prefer: [/gpt-6-luna/i, /claude-haiku-5-5/i, /haiku/i, /luna/i],
        complexity: 'simple',
        effort: 'low',
      },
      'auto:regular': {
        tiers: [2, 1],
        prefer: [/grok-4-7/i, /claude-haiku-5-5/i, /gemini-4-flash/i, /haiku/i],
        complexity: 'simple',
        effort: 'low',
      },
      'auto:max': {
        tiers: [3],
        prefer: [/claude-sonnet-5-5/i, /sonnet-5/i],
        complexity: 'standard',
        effort: 'medium',
      },
    },
    'mock-fixtures': {
      'auto:efficient': {
        tiers: [1],
        prefer: [/gpt-6-luna/i, /claude-haiku-5-5/i, /haiku/i, /luna/i],
        complexity: 'simple',
        effort: 'low',
      },
      'auto:regular': {
        tiers: [2, 1, 3],
        prefer: [/gemini-4-flash/i, /gpt-6-1-sol/i, /gpt-6-sol/i, /flash/i],
        complexity: 'standard',
        effort: 'medium',
      },
      'auto:max': {
        tiers: [3],
        prefer: [/gpt-6-2-sol/i, /claude-sonnet-5-5/i, /sonnet-5/i],
        complexity: 'complex',
        effort: 'medium',
      },
    },
    'routine-code': {
      'auto:efficient': {
        // Default cheap Luna/Haiku; Sol only if tier-1 missing or escalated below.
        tiers: [1],
        prefer: [/gpt-6-luna/i, /claude-haiku-5-5/i, /haiku/i, /luna/i],
        complexity: 'simple',
        effort: 'low',
      },
      'auto:regular': {
        // Prefer Sol prompt-cache pricing for coding; keep Grok off this lane.
        tiers: [2, 3],
        prefer: [/gpt-6-1-sol/i, /gpt-6-sol/i, /gemini-4-flash/i, /flash/i],
        complexity: 'standard',
        effort: 'medium',
      },
      'auto:max': {
        tiers: [3],
        prefer: [/claude-sonnet-5-5/i, /gpt-6-2-sol/i, /sonnet-5/i],
        complexity: 'complex',
        effort: 'medium',
      },
    },
    'deep-debug-architecture': {
      'auto:efficient': {
        // Only heavy multi-file / debug escalates Efficient above dirt-cheap default.
        tiers: [1, 2],
        prefer: [/claude-haiku-5-5/i, /gpt-6-luna/i, /gpt-6-1-sol/i, /haiku/i, /luna/i],
        complexity: 'standard',
        effort: 'medium',
      },
      'auto:regular': {
        tiers: [3],
        prefer: [/claude-sonnet-5-5/i, /claude-sonnet-4-6/i, /gpt-6-2-sol/i, /sonnet/i],
        complexity: 'complex',
        effort: 'medium',
      },
      'auto:max': {
        tiers: [4, 3],
        prefer: [/claude-opus-4-8/i, /claude-opus-4-7/i, /gpt-6-2-sol/i, /opus/i],
        complexity: 'heavy',
        effort: 'high',
      },
    },
  };
  return tables[lane][profile];
}

function pickPreferredModel(
  eligible: ClassifiedModel[],
  prefer: RegExp[],
  tiers: ModelTier[],
): ClassifiedModel | undefined {
  if (!eligible.length) return undefined;
  const tierSet = new Set(tiers);
  const inTier = eligible.filter((m) => tierSet.has(m.tier));
  const pools = [inTier, eligible];
  for (const pool of pools) {
    for (const re of prefer) {
      const hit = pool.find((m) => re.test(m.shortId) || re.test(m.id) || re.test(m.label || ''));
      if (hit) return hit;
    }
  }
  // Fall back to first preferred tier pool.
  for (const t of tiers) {
    const pool = eligible.filter((m) => m.tier === t);
    if (pool.length) {
      return [...pool].sort((a, b) => compareVersions(b.version, a.version) || a.id.localeCompare(b.id))[0];
    }
  }
  return undefined;
}

function countCodeSignals(prompt: string): number {
  let n = 0;
  if (/```/.test(prompt)) n += 2;
  if (CODE_BLOCK_RE.test(prompt)) n += 1;
  if (
    /\bat\s+\S+\s*\([^)]+\.(?:ts|js|tsx|jsx|py|go|rs):\d+/i.test(prompt) ||
    /Traceback \(most recent call last\)/i.test(prompt)
  ) {
    n += 3;
  }
  if (/^\s*File ".*", line \d+/m.test(prompt)) n += 2;
  return n;
}

export function scoreTaskSignals(input: {
  promptText: string;
  attachedFileCount: number;
  hasImages: boolean;
}): { complexity: Complexity; taskKind: TaskKind; score: number } {
  const prompt = input.promptText || '';
  const len = prompt.trim().length;
  const files = Math.max(0, input.attachedFileCount | 0);
  const codeSignals = countCodeSignals(prompt);
  const isCodeWrite = CODE_WRITE_KEYWORDS.test(prompt);

  let score = 0;
  if (len > 1200) score += 3;
  else if (len > 400) score += 2;
  else if (len > 120) score += 1;

  score += Math.min(3, files);
  score += codeSignals;
  if (input.hasImages) score += 2;
  if (ESCALATION_KEYWORDS.test(prompt)) score += 3;
  if (ARCH_KEYWORDS.test(prompt)) score += 2;
  if (DEBUG_KEYWORDS.test(prompt)) score += 2;
  if (REFACTOR_KEYWORDS.test(prompt)) score += 2;
  if (isCodeWrite) score += 2;
  // Never let "small"/typo cues drag real code-generation prompts into simple QA.
  if (
    !isCodeWrite &&
    SIMPLE_KEYWORDS.test(prompt) &&
    len < 200 &&
    files <= 1 &&
    !CODING_KEYWORDS.test(prompt)
  ) {
    score -= 2;
  }

  let complexity: Complexity;
  if (score <= 1) complexity = 'simple';
  else if (score <= 4) complexity = 'standard';
  else if (score <= 8) complexity = 'complex';
  else complexity = 'heavy';

  let taskKind: TaskKind = 'qa';
  if (input.hasImages) {
    taskKind = 'multimodal';
  } else if (ARCH_KEYWORDS.test(prompt)) {
    taskKind = 'architecture';
  } else if (REFACTOR_KEYWORDS.test(prompt)) {
    taskKind = 'refactor';
  } else if (DEBUG_KEYWORDS.test(prompt) || codeSignals >= 3) {
    taskKind = 'debug';
  } else if (isCodeWrite || CODING_KEYWORDS.test(prompt) || files > 0 || codeSignals > 0) {
    taskKind = 'coding';
  } else if (QUICK_EDIT_KEYWORDS.test(prompt) && len < 180) {
    taskKind = 'quick-edit';
  } else {
    taskKind = 'qa';
  }

  // Code-writing / unit-test prompts are at least standard coding.
  if (
    (taskKind === 'coding' || isCodeWrite) &&
    (complexity === 'simple' || isCodeWrite)
  ) {
    if (complexity === 'simple') {
      complexity = 'standard';
    }
    taskKind = 'coding';
  }

  return { complexity, taskKind, score };
}

function targetForProfile(
  profile: AutoProfileId,
  complexity: Complexity,
): { tier: ModelTier; effort: RouterEffort } {
  const tables: Record<
    AutoProfileId,
    Record<Complexity, { tier: ModelTier; effort: RouterEffort }>
  > = {
    // Efficient: Luna for routine work; escalate to Sol only on complex multi-file.
    // Regular: mid-tier Sol for standard coding; Luna only for trivial read-only.
    'auto:efficient': {
      simple: { tier: 1, effort: 'low' },
      standard: { tier: 1, effort: 'low' },
      complex: { tier: 2, effort: 'medium' },
      heavy: { tier: 2, effort: 'medium' },
    },
    'auto:regular': {
      simple: { tier: 2, effort: 'low' },
      standard: { tier: 2, effort: 'medium' },
      complex: { tier: 3, effort: 'medium' },
      heavy: { tier: 3, effort: 'high' },
    },
    'auto:max': {
      simple: { tier: 2, effort: 'medium' },
      standard: { tier: 3, effort: 'medium' },
      complex: { tier: 3, effort: 'high' },
      heavy: { tier: 4, effort: 'high' },
    },
  };
  return tables[profile][complexity];
}

function vendorAffinityScore(model: ClassifiedModel, taskKind: TaskKind, hasImages: boolean): number {
  let score = 0;
  if (hasImages || taskKind === 'multimodal') {
    if (model.vendor === 'google' || model.vendor === 'anthropic') score += 3;
    if (model.vendor === 'openai') score += 1;
  }
  if (
    taskKind === 'coding' ||
    taskKind === 'refactor' ||
    taskKind === 'architecture' ||
    taskKind === 'debug'
  ) {
    if (model.vendor === 'anthropic') score += 2;
    if (model.vendor === 'openai' && /\bsol\b/i.test(model.shortId)) score += 3;
    if (model.vendor === 'openai') score += 1;
    if (model.vendor === 'xai') score += 1;
  }
  if (taskKind === 'qa' || taskKind === 'quick-edit') {
    if (model.tier === 1) score += 2;
    if (model.vendor === 'openai' && /luna/i.test(model.shortId)) score += 1;
    if (model.vendor === 'anthropic' && /haiku/i.test(model.shortId)) score += 1;
    if (model.vendor === 'google' && /flash/i.test(model.shortId)) score += 1;
  }
  return score;
}

function pickBestInTier(
  candidates: ClassifiedModel[],
  taskKind: TaskKind,
  hasImages: boolean,
): ClassifiedModel | undefined {
  if (!candidates.length) {
    return undefined;
  }
  return [...candidates].sort((a, b) => {
    const aff = vendorAffinityScore(b, taskKind, hasImages) - vendorAffinityScore(a, taskKind, hasImages);
    if (aff !== 0) return aff;
    const ver = compareVersions(b.version, a.version);
    if (ver !== 0) return ver;
    // Prefer shorter (non-500k already filtered) stable ids.
    return a.id.localeCompare(b.id);
  })[0];
}

function walkTiers(
  profile: AutoProfileId,
  targetTier: ModelTier,
  byTier: Map<ModelTier, ClassifiedModel[]>,
): ModelTier | undefined {
  const present = ([1, 2, 3, 4] as ModelTier[]).filter((t) => (byTier.get(t)?.length ?? 0) > 0);
  if (!present.length) {
    return undefined;
  }
  if ((byTier.get(targetTier)?.length ?? 0) > 0) {
    return targetTier;
  }

  const order: ModelTier[] = [];
  if (profile === 'auto:efficient') {
    for (let t = targetTier - 1; t >= 1; t--) order.push(t as ModelTier);
    for (let t = targetTier + 1; t <= 4; t++) order.push(t as ModelTier);
  } else if (profile === 'auto:max') {
    for (let t = targetTier + 1; t <= 4; t++) order.push(t as ModelTier);
    for (let t = targetTier - 1; t >= 1; t--) order.push(t as ModelTier);
  } else {
    // Closest first; on ties prefer downward (cheaper).
    const dists = ([1, 2, 3, 4] as ModelTier[])
      .map((t) => ({ t, d: Math.abs(t - targetTier), down: t <= targetTier ? 0 : 1 }))
      .sort((a, b) => a.d - b.d || a.down - b.down || a.t - b.t);
    for (const { t } of dists) {
      if (t !== targetTier) order.push(t);
    }
  }

  for (const t of order) {
    if ((byTier.get(t)?.length ?? 0) > 0) {
      return t;
    }
  }
  return present[0];
}

const CORRECTION_KEYWORDS =
  /\b(no,?|wrong|still\s+failing|didn'?t\s+work|doesn'?t\s+work|broke|try\s+again|not\s+right|incorrect)\b/i;

const CACHE_TTL_MS = 5 * 60_000;
const CACHE_TTL_MIN_CACHED = 15_000;
const CACHE_TTL_MAX_PROMPT_CHARS = 350;
const HAIKU_CLIFF_TOKENS = 95_000;
const CONTEXT_RATIO_LIMIT = 0.85;

type LatencyStat = { latencyEmaMs: number; recentErrors: number; samples: number };
const latencyByModel = new Map<string, LatencyStat>();

/** Record turn latency / error for the rolling tie-breaker (in-memory only). */
export function recordModelLatency(
  modelId: string,
  input: { latencyMs: number; error?: boolean },
): void {
  const key = normalizeModelId(modelId);
  if (!key || !Number.isFinite(input.latencyMs) || input.latencyMs < 0) return;
  const prev = latencyByModel.get(key) ?? { latencyEmaMs: input.latencyMs, recentErrors: 0, samples: 0 };
  const alpha = 0.35;
  const next: LatencyStat = {
    latencyEmaMs:
      prev.samples === 0
        ? input.latencyMs
        : prev.latencyEmaMs * (1 - alpha) + input.latencyMs * alpha,
    recentErrors: Math.max(0, (prev.recentErrors || 0) * 0.7 + (input.error ? 1 : 0)),
    samples: prev.samples + 1,
  };
  latencyByModel.set(key, next);
}

export function clearModelLatencyStats(): void {
  latencyByModel.clear();
}

export function getModelLatencyStat(modelId: string): LatencyStat | undefined {
  return latencyByModel.get(normalizeModelId(modelId));
}

export function isCorrectionEscalationPrompt(promptText: string): boolean {
  const prompt = promptText || '';
  if (CORRECTION_KEYWORDS.test(prompt)) return true;
  if (/Traceback \(most recent call last\)/i.test(prompt)) return true;
  if (/^\s*File ".*", line \d+/m.test(prompt)) return true;
  if (/\bSQLSTATE\b|\bERROR:\s+/i.test(prompt)) return true;
  return false;
}

export function isTransientProviderError(message: string): boolean {
  const m = String(message || '');
  return (
    /\b429\b/.test(m) ||
    /rate[\s_-]?limit/i.test(m) ||
    /timeout|timed\s+out/i.test(m) ||
    /temporar(?:y|ily)|unavailable|ECONNRESET|ETIMEDOUT|503|502|504/i.test(m) ||
    /upstream|provider\s+error/i.test(m)
  );
}

function isStickyEligible(input: {
  promptText: string;
  turnIndex: number;
  stickinessEnabled: boolean;
  previous?: ClassifiedModel;
  targetTier: ModelTier;
  complexity: Complexity;
  profile: AutoProfileId;
  previousRoutedProfile?: string;
  telemetry?: RouterTelemetrySnapshot;
  minTier?: ModelTier;
  forceReleaseSticky?: boolean;
}): boolean {
  if (input.forceReleaseSticky) return false;
  if (!input.stickinessEnabled || input.turnIndex <= 0 || !input.previous) {
    return false;
  }
  if (input.minTier && input.previous.tier < input.minTier) {
    return false;
  }
  // Profile change mid-chat always re-routes fresh (never reuse another Auto profile's model).
  const priorProfile = normalizeAutoProfile(input.previousRoutedProfile);
  if (!priorProfile || priorProfile !== input.profile) {
    return false;
  }
  const prompt = (input.promptText || '').trim();
  const telem = input.telemetry;
  const cached = telem?.cachedTokens ?? 0;
  const lastAt = telem?.lastAssistantTimestampMs;
  const withinCacheTtl =
    cached >= CACHE_TTL_MIN_CACHED &&
    typeof lastAt === 'number' &&
    Number.isFinite(lastAt) &&
    Date.now() - lastAt < CACHE_TTL_MS;

  // Cache expired (>= 5 min) → never sticky even with large cache.
  if (
    typeof lastAt === 'number' &&
    Number.isFinite(lastAt) &&
    Date.now() - lastAt >= CACHE_TTL_MS
  ) {
    return false;
  }

  const maxChars = withinCacheTtl ? CACHE_TTL_MAX_PROMPT_CHARS : 120;
  if (prompt.length >= maxChars) {
    return false;
  }
  if (ESCALATION_KEYWORDS.test(prompt) || isCorrectionEscalationPrompt(prompt)) {
    return false;
  }
  // Escalate immediately when complexity jumps to complex/heavy above current model tier.
  if (
    (input.complexity === 'complex' || input.complexity === 'heavy') &&
    input.previous.tier < input.targetTier
  ) {
    return false;
  }
  // Never sticky-reuse Grok under Auto Efficient (Grok is excluded from that profile).
  if (input.profile === 'auto:efficient' && /grok-4-7/i.test(input.previous.shortId)) {
    return false;
  }
  // Warm prompt-cache hysteresis: >50k context prefers staying put on trivial follow-ups.
  const usedTokens = input.telemetry?.totalTokens ?? 0;
  if (usedTokens > 50_000 && input.complexity !== 'complex' && input.complexity !== 'heavy') {
    return true;
  }
  const delta = Math.abs(input.previous.tier - input.targetTier);
  return delta <= 1;
}

function attachmentsAreDocsOnly(paths: string[] | undefined): boolean {
  if (!paths?.length) return false;
  return paths.every((p) => /\.(md|txt|csv|json|ya?ml|rst)$/i.test(p));
}

function isVisionCapableModel(model: ClassifiedModel): boolean {
  const s = model.shortId.toLowerCase();
  return /claude-|gpt-6|gemini-/.test(s) || model.vendor === 'anthropic' || model.vendor === 'google' || (model.vendor === 'openai' && /gpt-6/.test(s));
}

function filterByContextWindow(
  candidates: ClassifiedModel[],
  telem?: RouterTelemetrySnapshot,
): ClassifiedModel[] {
  const used = (telem?.totalTokens ?? 0) + (telem?.estimatedAttachmentTokens ?? 0);
  if (used <= 0 || !candidates.length) return candidates;
  const withWindows = candidates.map((m) => ({
    m,
    max: resolveMaxContextTokens(m.id, telem?.learnedMaxContextByModel),
  }));
  const ok = withWindows.filter((x) => used < x.max * CONTEXT_RATIO_LIMIT).map((x) => x.m);
  if (ok.length) return ok;
  // All exceed 85% — keep the largest available windows.
  const maxWin = Math.max(...withWindows.map((x) => x.max));
  return withWindows.filter((x) => x.max === maxWin).map((x) => x.m);
}

function pickByLatencyTieBreak(candidates: ClassifiedModel[]): ClassifiedModel | undefined {
  if (!candidates.length) return undefined;
  return [...candidates].sort((a, b) => {
    const la = getModelLatencyStat(a.id);
    const lb = getModelLatencyStat(b.id);
    const errA = la?.recentErrors ?? 0;
    const errB = lb?.recentErrors ?? 0;
    if (errA !== errB) return errA - errB;
    const latA = la?.latencyEmaMs ?? Number.POSITIVE_INFINITY;
    const latB = lb?.latencyEmaMs ?? Number.POSITIVE_INFINITY;
    if (latA !== latB) return latA - latB;
    return compareVersions(b.version, a.version) || a.id.localeCompare(b.id);
  })[0];
}

function blockedResult(input: {
  effort: RouterEffort;
  complexity: Complexity;
  taskKind: TaskKind;
  error: string;
}): RouteTurnResult {
  return {
    resolvedModelId: '',
    resolvedEffort: input.effort,
    tier: 0,
    complexity: input.complexity,
    taskKind: input.taskKind,
    reason: input.error,
    stickyReused: false,
    blocked: true,
    error: input.error,
  };
}

function fallbackAllowedForAuto(
  fallbackId: string,
  exclusions?: RouterExclusions,
): boolean {
  const id = fallbackId.trim();
  if (!id) return false;
  const m = classifyOneModel(id);
  return isModelAllowed(
    {
      id: m.id,
      label: m.label,
      vendor: m.vendor,
      isInternal: m.isInternal,
      isLongContext: m.isLongContext,
      isPrism: m.isPrism,
    },
    exclusions,
    { forAuto: true },
  );
}

/**
 * Deterministic Auto routing for one turn (`selectAutoModel` alias).
 * Never throws. Distinguishes empty ACP catalog from "all models excluded".
 */
export function routeTurn(input: RouteTurnInput): RouteTurnResult {
  const profile = normalizeAutoProfile(input.profile) ?? 'auto:regular';
  const telem = input.telemetry;
  const attachmentPaths = telem?.attachmentPaths;
  const hasImages =
    input.hasImages || Boolean(attachmentPaths?.some((p) => /\.(png|jpe?g|gif|webp|bmp|svg)$/i.test(p)));

  let scored = scoreTaskSignals({
    promptText: input.promptText,
    attachedFileCount: input.attachedFileCount,
    hasImages,
  });
  // Structural complexity boosts.
  const prompt = input.promptText || '';
  let structuralBoost = 0;
  if (/Traceback|SQLSTATE|\bERROR:\s+/i.test(prompt) || /@@\s*-\d/.test(prompt)) {
    structuralBoost += 2;
  }
  if (/(?:^\s*\d+[\.\)]\s+.+$)/m.test(prompt)) {
    structuralBoost += 1;
  }
  const codeInfraAttaches = (attachmentPaths || []).filter((p) =>
    /\.(py|sql|tf|ts|tsx|js|jsx|go|rs)$/i.test(p),
  ).length;
  if (codeInfraAttaches >= 3 || input.attachedFileCount >= 3) {
    structuralBoost += 2;
  }
  if (structuralBoost > 0) {
    const nextScore = scored.score + structuralBoost;
    let complexity: Complexity = scored.complexity;
    if (nextScore <= 1) complexity = 'simple';
    else if (nextScore <= 4) complexity = 'standard';
    else if (nextScore <= 8) complexity = 'complex';
    else complexity = 'heavy';
    scored = { ...scored, score: nextScore, complexity };
  }

  let intentLane = classifyIntentLane({
    promptText: input.promptText,
    attachedFileCount: input.attachedFileCount,
  });
  // Doc/data-only attachments keep prose/fixture lanes even for long prompts.
  if (attachmentsAreDocsOnly(attachmentPaths) && !/Traceback|SQLSTATE|@@\s*-/i.test(prompt)) {
    if (intentLane !== 'mock-fixtures') intentLane = 'docs-prose';
  }

  const lanePrefs = laneRoutingPrefs(intentLane, profile);
  let complexity = lanePrefs.complexity;
  if (scored.complexity === 'heavy' || scored.complexity === 'complex') {
    // Structural signals can escalate lane complexity one step.
    if (complexity === 'simple') complexity = 'standard';
    else if (complexity === 'standard' && scored.complexity === 'heavy') complexity = 'complex';
  }
  const taskKind = hasImages ? 'multimodal' : scored.taskKind;
  const effort = lanePrefs.effort;
  let targetTier = lanePrefs.tiers[0] ?? targetForProfile(profile, complexity).tier;

  // Correction escalation: previous Tier 1/2 + correction cues → minTier = previous+1.
  let escalated = false;
  let minTier: ModelTier | undefined;
  const prevTier = telem?.previousTier;
  if (
    prevTier != null &&
    prevTier <= 2 &&
    isCorrectionEscalationPrompt(prompt)
  ) {
    escalated = true;
    minTier = Math.min(4, (prevTier + 1) as ModelTier) as ModelTier;
    if (targetTier < minTier) targetTier = minTier;
  }

  // Merge temporary failover vendor exclusions.
  const exclusions: RouterExclusions = {
    ...input.exclusions,
    excludedVendors: [
      ...(input.exclusions?.excludedVendors ?? []),
      ...(telem?.temporaryExcludedVendors ?? []),
    ],
  };

  let eligible = filterCatalogForAuto(input.catalog, exclusions);
  const fallback = (input.fallbackModelId || '').trim();

  // Auto Efficient never routes to Grok 4.7 (keep it for Regular/Max prose lanes only).
  if (profile === 'auto:efficient') {
    eligible = eligible.filter((m) => !/grok-4-7/i.test(m.shortId));
  }

  // Vision-only filter when images are attached.
  if (hasImages) {
    const vision = eligible.filter(isVisionCapableModel);
    if (vision.length) eligible = vision;
  }

  // Haiku 100k cliff.
  if ((telem?.totalTokens ?? 0) >= HAIKU_CLIFF_TOKENS) {
    eligible = eligible.filter((m) => !/claude-haiku-5-5/i.test(m.shortId));
  }

  // Ratio-based context-window guard.
  eligible = filterByContextWindow(eligible, telem);

  // Soft Read-Only / strict preference toward high-context fast analysis models.
  const readOnly =
    /read-?only|strict/i.test(String(telem?.permissionPreset || ''));

  if (!eligible.length) {
    if (input.catalog.length > 0) {
      return blockedResult({
        effort,
        complexity,
        taskKind,
        error: diagnoseEmptyAutoCandidates(input.catalog, exclusions),
      });
    }
    if (fallback && fallbackAllowedForAuto(fallback, exclusions)) {
      return {
        resolvedModelId: fallback,
        resolvedEffort: effort,
        tier: 0,
        complexity,
        taskKind,
        intentLane,
        reason: `empty catalog · fallback ${shortModelId(fallback)}`,
        stickyReused: false,
        escalated,
      };
    }
    return blockedResult({
      effort,
      complexity,
      taskKind,
      error: ALL_AVAILABLE_EXCLUDED_ERROR,
    });
  }

  const byTier = new Map<ModelTier, ClassifiedModel[]>();
  for (const m of eligible) {
    if (minTier && m.tier < minTier) continue;
    const list = byTier.get(m.tier) ?? [];
    list.push(m);
    byTier.set(m.tier, list);
  }
  const tierFiltered = minTier
    ? eligible.filter((m) => m.tier >= minTier)
    : eligible;
  const poolBase = tierFiltered.length ? tierFiltered : eligible;

  const prevId = (input.previousRoutedModelId || '').trim();
  const previousRaw = prevId
    ? input.catalog.find(
        (m) =>
          m.id === prevId ||
          m.shortId === shortModelId(prevId) ||
          normalizeModelId(m.id) === normalizeModelId(prevId),
      )
    : undefined;
  const previous =
    previousRaw &&
    poolBase.some((m) => m.id === previousRaw.id) &&
    isModelAllowed(
      {
        id: previousRaw.id,
        label: previousRaw.label,
        vendor: previousRaw.vendor,
        isInternal: previousRaw.isInternal,
        isLongContext: previousRaw.isLongContext,
        isPrism: previousRaw.isPrism,
      },
      exclusions,
      { forAuto: true },
    )
      ? previousRaw
      : undefined;

  const stickinessEnabled = input.stickinessEnabled !== false;
  if (
    isStickyEligible({
      promptText: input.promptText,
      turnIndex: input.turnIndex,
      stickinessEnabled,
      previous,
      targetTier,
      complexity,
      profile,
      previousRoutedProfile: input.previousRoutedProfile,
      telemetry: telem,
      minTier,
      forceReleaseSticky: escalated,
    }) &&
    previous
  ) {
    return {
      resolvedModelId: previous.id,
      resolvedEffort: effort,
      tier: previous.tier,
      complexity,
      taskKind,
      intentLane,
      reason: `sticky follow-up · kept ${previous.label || previous.shortId} (tier ${previous.tier})`,
      stickyReused: true,
      escalated,
    };
  }

  // Prefer cliff-safe flat-rate models when past Haiku cliff.
  let prefer = lanePrefs.prefer.slice();
  let preferTiers = lanePrefs.tiers.slice();
  if ((telem?.totalTokens ?? 0) >= HAIKU_CLIFF_TOKENS) {
    prefer = [/gemini-4-flash/i, /gpt-6-1-sol/i, /gpt-6-sol/i, ...prefer];
    // Flash / sol are Tier 2 — open the prefer pool so cliff prefs can win.
    preferTiers = [...new Set<ModelTier>([2, ...preferTiers])];
  }
  if (readOnly) {
    prefer = [/gemini-4-flash/i, /claude-sonnet-5-5/i, ...prefer];
    preferTiers = [...new Set<ModelTier>([2, 3, ...preferTiers])];
  }
  if (minTier) {
    preferTiers = preferTiers.filter((t) => t >= minTier);
    if (!preferTiers.length) preferTiers = [minTier, 3, 4].filter((t) => t >= minTier) as ModelTier[];
  }

  let picked = pickPreferredModel(poolBase, prefer, preferTiers);
  // Latency EMA tie-break only when we have observed samples (never override prefer by version).
  if (picked) {
    const peers = poolBase.filter((m) => m.tier === picked!.tier);
    const anyStats = peers.some((m) => (getModelLatencyStat(m.id)?.samples ?? 0) > 0);
    if (anyStats) {
      picked = pickByLatencyTieBreak(peers) || picked;
    }
  }

  let chosenTier: ModelTier | undefined = picked?.tier;
  if (!picked) {
    chosenTier = walkTiers(profile, targetTier, byTier) ?? targetTier;
    const pool = byTier.get(chosenTier) ?? poolBase;
    picked =
      pickByLatencyTieBreak(pool) ||
      pickBestInTier(pool, taskKind, hasImages) ||
      pickBestInTier(poolBase, taskKind, hasImages);
  }

  if (!picked) {
    if (fallback && fallbackAllowedForAuto(fallback, exclusions)) {
      return {
        resolvedModelId: fallback,
        resolvedEffort: effort,
        tier: 0,
        complexity,
        taskKind,
        intentLane,
        reason: 'no eligible pick · fallback',
        stickyReused: false,
        escalated,
      };
    }
    return blockedResult({
      effort,
      complexity,
      taskKind,
      error: ALL_MODELS_EXCLUDED_ERROR,
    });
  }

  const tierNote =
    chosenTier === targetTier || preferTiers.includes(picked.tier)
      ? `tier ${picked.tier}`
      : `tier ${picked.tier} (target ${targetTier} empty)`;
  const tags = [
    escalated ? '(escalated)' : '',
    telem?.temporaryExcludedVendors?.length ? '(failover)' : '',
  ]
    .filter(Boolean)
    .join(' ');

  return {
    resolvedModelId: picked.id,
    resolvedEffort: effort,
    tier: picked.tier,
    complexity,
    taskKind,
    intentLane,
    reason: `Fast lane (${intentLane}) · ${LANE_BLURB[intentLane]} · ${autoProfileLabel(profile)} · ${tierNote} · ${picked.label || picked.shortId}${tags ? ` ${tags}` : ''}`,
    stickyReused: false,
    escalated,
    failover: Boolean(telem?.temporaryExcludedVendors?.length),
  };
}

/** Alias used by host failover / docs. */
export const selectAutoModel = routeTurn;

/** Map router effort onto a ThinkingEffort the catalog understands. */
export function routerEffortToThinking(effort: RouterEffort): ThinkingEffort {
  return effort;
}

// ─── Router implementations ──────────────────────────────────────────────────

export class PassthroughModelRouter implements ModelRouter {
  constructor(private readonly catalog: ModelCatalog) {}

  resolveBeforeTurn(req: TurnRouteRequest): TurnRouteDecision {
    const preferred = (req.manualModel ?? req.currentModel).trim();
    const withoutVirtual = isVirtualAutoModel(preferred) ? undefined : preferred;
    const model = this.catalog.resolveOrDefault(withoutVirtual);

    if (!model) {
      return {
        model: '',
        thinking: req.thinkingEffort,
        reason: 'No live models available',
      };
    }

    const validated = this.catalog.validate(model) ?? model;
    return {
      model: validated,
      thinking: req.thinkingEffort,
      liveSwitchOnly: false,
      reason: this.catalog.validate(withoutVirtual) ? undefined : `Fell back to ${validated}`,
    };
  }
}

/**
 * Catalog-driven Auto router. Non-Auto selections pass through unchanged.
 * Auto selections resolve a concrete ACP model id without mutating the tab's Auto profile.
 */
export class CrossVendorModelRouter implements ModelRouter {
  constructor(
    private readonly catalog: ModelCatalog,
    private readonly getConfig: () => RouterRuntimeConfig = () => ({}),
  ) {}

  resolveBeforeTurn(req: TurnRouteRequest): TurnRouteDecision {
    const selection = (req.manualModel ?? req.currentModel).trim();
    const profile = normalizeAutoProfile(selection);

    const cfg = this.getConfig();
    const exclusions: RouterExclusions = {
      ...cfg.exclusions,
      ...req.exclusions,
      excludedModels: req.exclusions?.excludedModels ?? cfg.exclusions?.excludedModels,
      excludedVendors: req.exclusions?.excludedVendors ?? cfg.exclusions?.excludedVendors,
      includeLongContext:
        req.exclusions?.includeLongContext ?? cfg.exclusions?.includeLongContext,
      includeInternal: req.exclusions?.includeInternal ?? cfg.exclusions?.includeInternal,
    };

    if (!profile) {
      // Manual mode: never silently send an excluded pinned model.
      const preferred = selection;
      if (preferred && !isVirtualAutoModel(preferred)) {
        const info = this.catalog.models.find((m) => m.id === preferred);
        const allowed = isModelAllowed(
          { id: preferred, label: info?.label },
          exclusions,
          { forAuto: false },
        );
        if (!allowed) {
          const error =
            'Selected model is excluded in Model Router Settings. Choose an allowed model or open Settings.';
          return {
            model: '',
            thinking: req.thinkingEffort,
            reason: error,
            blocked: true,
            error,
          };
        }
      }
      return new PassthroughModelRouter(this.catalog).resolveBeforeTurn(req);
    }

    const classified = classifyModelCatalog(
      this.catalog.models.map((m) => m.id),
      Object.fromEntries(this.catalog.models.map((m) => [m.id, m.label])),
    );

    const hasImages =
      req.hasImages ??
      req.attachedFiles.some((f) => /\.(png|jpe?g|gif|webp|bmp|svg)$/i.test(f));

    // Never seed fallback with catalog[0] / butler_a — empty catalog may use a
    // non-Prism default only when that default itself is Auto-allowed.
    const safeFallback =
      [req.fallbackModelId, cfg.fallbackModelId, this.catalog.defaultModelId]
        .map((id) => String(id || '').trim())
        .find((id) => id && fallbackAllowedForAuto(id, exclusions)) ||
      classified.find((m) => fallbackAllowedForAuto(m.id, exclusions))?.id ||
      '';

    const routed = routeTurn({
      profile,
      promptText: req.prompt,
      attachedFileCount: req.attachedFiles.length,
      hasImages,
      turnIndex: req.turnIndex ?? 0,
      previousRoutedModelId: req.previousRoutedModelId,
      previousRoutedProfile: req.previousRoutedProfile,
      catalog: classified,
      exclusions,
      fallbackModelId: safeFallback || undefined,
      stickinessEnabled: req.stickinessEnabled ?? cfg.stickinessEnabled ?? true,
      telemetry: {
        ...req.telemetry,
        attachmentPaths: req.telemetry?.attachmentPaths ?? req.attachedFiles,
      },
    });

    if (routed.blocked || !routed.resolvedModelId.trim()) {
      const error = routed.error || ALL_MODELS_EXCLUDED_ERROR;
      return {
        model: '',
        thinking: req.thinkingEffort,
        reason: error,
        liveSwitchOnly: true,
        autoProfile: profile,
        profileLabel: autoProfileLabel(profile),
        tier: routed.tier,
        complexity: routed.complexity,
        taskKind: routed.taskKind,
        intentLane: routed.intentLane,
        stickyReused: false,
        escalated: routed.escalated,
        failover: routed.failover,
        blocked: true,
        error,
      };
    }

    // Validate only — never resolveOrDefault to catalog[0]/Prism after a concrete pick.
    const model =
      this.catalog.validate(routed.resolvedModelId) || routed.resolvedModelId;

    // Auto owns effort unless the tab already has a manual effort override (non-empty).
    const manualEffort = (req.thinkingEffort ?? '').trim() as ThinkingEffort;
    const thinking: ThinkingEffort = manualEffort
      ? manualEffort
      : routerEffortToThinking(routed.resolvedEffort);

    return {
      model: model || '',
      thinking,
      reason: routed.reason,
      liveSwitchOnly: true,
      autoProfile: profile,
      profileLabel: autoProfileLabel(profile),
      tier: routed.tier,
      complexity: routed.complexity,
      taskKind: routed.taskKind,
      intentLane: routed.intentLane,
      stickyReused: routed.stickyReused,
      escalated: routed.escalated,
      failover: routed.failover,
    };
  }
}

/** Detect image attachments from @-paths / file names. */
export function detectHasImages(attachedFiles: string[], promptText = ''): boolean {
  if (attachedFiles.some((f) => /\.(png|jpe?g|gif|webp|bmp|svg)$/i.test(f))) {
    return true;
  }
  return /\b(screenshot|image|photo|png|jpe?g|webp)\b/i.test(promptText);
}
