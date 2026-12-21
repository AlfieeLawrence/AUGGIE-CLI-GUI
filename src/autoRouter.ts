/**
 * Adaptive Auto routing helpers: effort clamping, cache hysteresis, nudges,
 * context fit, and tier promotion for Retry stronger.
 */

import {
  fallbackChain,
  normalizeRegistryModelId,
  registryIdsMatch,
  type PreferredFamily,
  type RegistryModel,
  type RegistryTier,
} from './modelRegistry';

export type EffortIntent = 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';
export type RoutingNudge = 'fast' | 'deep' | 'max';

const EFFORT_ORDER: EffortIntent[] = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
export const WARM_CACHE_WINDOW_MS = 4.5 * 60 * 1000;

export function stripRoutingNudge(prompt: string): { text: string; nudge?: RoutingNudge } {
  const match = /^\s*!(fast|deep|max)(?=\s|$)\s*/i.exec(prompt);
  if (!match) return { text: prompt };
  return {
    text: prompt.slice(match[0].length),
    nudge: match[1]!.toLowerCase() as RoutingNudge,
  };
}

function intentRank(intent: string): number {
  const value = intent.trim().toLowerCase();
  if (value === 'none') return 0;
  const index = EFFORT_ORDER.indexOf(value as EffortIntent);
  return index < 0 ? EFFORT_ORDER.indexOf('medium') : index;
}

/**
 * Map effort intent onto the model's exact selectable levels.
 * Ignores defaultEffortLevel. `dynamic` is used only when it is the sole option.
 */
export function clampEffortToSelectable(
  intent: EffortIntent | string,
  selectable: readonly string[] | undefined,
): string | undefined {
  const levels = (selectable ?? []).map((level) => String(level).trim()).filter(Boolean);
  if (!levels.length) return undefined;
  const wanted = intentRank(String(intent));
  const concrete = levels.filter((level) => level.toLowerCase() !== 'dynamic');
  const pool = concrete.length ? concrete : levels;
  if (pool.length === 1 && pool[0]!.toLowerCase() === 'dynamic') return pool[0];

  const exact = pool.find((level) => level.toLowerCase() === String(intent).trim().toLowerCase());
  if (exact) return exact;

  if (String(intent).toLowerCase() === 'minimal') {
    const none = pool.find((level) => level.toLowerCase() === 'none');
    if (none) return none;
  }

  let best: string | undefined;
  let bestDistance = Number.POSITIVE_INFINITY;
  let bestRank = -1;
  for (const level of pool) {
    const rank = intentRank(level);
    const distance = Math.abs(rank - wanted);
    if (distance < bestDistance || (distance === bestDistance && rank < bestRank)) {
      best = level;
      bestDistance = distance;
      bestRank = rank;
    }
  }
  return best;
}

export interface TabRoutingMemory {
  lastModelId?: string;
  lastTurnAt?: number;
  lastEffort?: string;
  recentFailures?: number;
  wasInterrupted?: boolean;
  lastComplexity?: number;
}

export function shouldHoldWarmModel(input: {
  memory: TabRoutingMemory;
  now?: number;
  promptText: string;
  complexity: number;
  nudge?: RoutingNudge;
}): boolean {
  const memory = input.memory;
  if (!memory.lastModelId || memory.lastTurnAt == null) return false;
  if ((memory.recentFailures ?? 0) > 0 || memory.wasInterrupted) return false;
  if (input.nudge) return false;
  const now = input.now ?? Date.now();
  if (now - memory.lastTurnAt > WARM_CACHE_WINDOW_MS) return false;
  if (input.promptText.trim().length > 400) return false;
  if (memory.lastComplexity != null && input.complexity - memory.lastComplexity >= 2) return false;
  if (/\b(architect|root cause|migrat|refactor the whole|redesign)\b/i.test(input.promptText)) {
    return false;
  }
  return true;
}

export function warmEffort(selectable: readonly string[] | undefined): string | undefined {
  const levels = (selectable ?? []).map((l) => l.toLowerCase());
  if (levels.includes('none')) return selectable!.find((l) => l.toLowerCase() === 'none');
  return clampEffortToSelectable('low', selectable);
}

const TIER_ORDER: RegistryTier[] = ['T0', 'T1', 'T2', 'T3'];

export function tierForProfile(
  profile: string,
  complexity: 'simple' | 'standard' | 'complex' | 'heavy',
  nudge?: RoutingNudge,
): RegistryTier {
  if (nudge === 'fast') return 'T0';
  if (nudge === 'deep') return 'T2';
  if (nudge === 'max') return 'T3';
  const heavy = complexity === 'complex' || complexity === 'heavy';
  if (complexity === 'simple') return 'T0';
  if (profile === 'auto:efficient') {
    if (complexity === 'heavy') return 'T2';
    return complexity === 'complex' ? 'T1' : 'T0';
  }
  if (profile === 'auto:max') return heavy ? 'T3' : 'T2';
  return heavy ? 'T2' : 'T1';
}

const TRIVIAL_PROMPT =
  /^(hi|hello|hey|yo|hiya|howdy|thanks|thank you|thx|ok|okay|cool|great|nice|yes|no|sure|good morning|good afternoon|good evening|bye|goodbye)[\s!.,?]*$/i;

const CODE_OR_TOOL_INTENT =
  /```|`[^`]+`|\b(fix|edit|change|update|implement|write|create|add|remove|delete|refactor|run|execute|test|tests|debug|install|build|commit|search|find|read|open|review|deploy|migrate|optimi[sz]e|benchmark)\b|\.(ts|tsx|js|jsx|py|go|rs|java|json|css|html|md|sql)\b|@[\w./\\-]+/i;

const ERROR_CONTEXT =
  /traceback|stack trace|exception|\berror\b|\bfailed\b|\bfailure\b|\bcrash(ed)?\b|SQLSTATE|^\s*at\s+\S+\s*\(/im;

const HEAVY_TASK =
  /\b(multi[- ]file|multiple files|across (the )?(files|codebase|project)|architecture|architect|benchmark(ing)?|database|test suites?|large test|entire codebase|whole (project|codebase)|redesign|migrat(e|ion)|root cause)\b/i;

export type PromptComplexity = 'simple' | 'standard' | 'complex' | 'heavy';

/** Classify a prompt for adaptive Auto tiers from its own text and attachments. */
export function classifyPromptComplexity(input: {
  promptText: string;
  attachedFileCount?: number;
  hasImages?: boolean;
}): PromptComplexity {
  const text = stripRoutingNudge(input.promptText || '').text.trim();
  const files = Math.max(0, input.attachedFileCount ?? 0);
  const mentions = (text.match(/(?:^|\s)@[\w./\\-]+\.\w+/g) || []).length;
  const fileNames = new Set(
    (text.match(/\b[\w./\\-]+\.(?:ts|tsx|js|jsx|py|go|rs|java|json|css|html|sql)\b/g) || []).map((name) =>
      name.toLowerCase(),
    ),
  );
  if (
    text.length > 1200 ||
    files >= 3 ||
    mentions >= 3 ||
    fileNames.size >= 3 ||
    HEAVY_TASK.test(text) ||
    ERROR_CONTEXT.test(text) ||
    /\b(multi[- ]file|refactor)\b/i.test(text)
  ) {
    return text.length > 3000 ? 'heavy' : 'complex';
  }
  if (
    text.length <= 160 &&
    !text.includes('\n') &&
    files === 0 &&
    !input.hasImages &&
    !CODE_OR_TOOL_INTENT.test(text) &&
    (TRIVIAL_PROMPT.test(text) || text.split(/\s+/).length <= 12)
  ) {
    return 'simple';
  }
  return 'standard';
}

/** Display form of a model id without the provider prefix. Wire values keep the prefix. */
export function displayModelName(id: string | undefined): string {
  return String(id || '').replace(/^augment\//i, '');
}

export function oneTierHigher(tier: RegistryTier): RegistryTier {
  const index = TIER_ORDER.indexOf(tier);
  if (index < 0) return 'T1';
  return TIER_ORDER[Math.min(TIER_ORDER.length - 1, index + 1)]!;
}

export function pickRegistryModel(input: {
  models: readonly RegistryModel[];
  tier: RegistryTier;
  preferredFamily?: PreferredFamily;
  hasImages?: boolean;
  contextTokens?: number;
  avoidModelIds?: string[];
}): RegistryModel | undefined {
  let tier = input.tier;
  for (let attempt = 0; attempt < TIER_ORDER.length; attempt++) {
    let chain = fallbackChain(input.models, tier, input.preferredFamily);
    if (input.hasImages) {
      chain = chain.filter((model) => model.multimodal !== false);
    }
    if (input.contextTokens && input.contextTokens > 0) {
      const fits = chain.filter((model) => {
        const limit = model.surchargeThreshold ?? model.maxContext;
        if (model.longContext) return true;
        if (limit == null) return true;
        return input.contextTokens! <= limit;
      });
      if (fits.length) chain = fits;
      const needsLong = input.contextTokens > 160_000;
      if (needsLong) {
        const long = chain.filter((model) => model.longContext);
        if (long.length) chain = long;
      }
    }
    const avoid = new Set((input.avoidModelIds ?? []).map(normalizeRegistryModelId));
    chain = chain.filter((model) => !avoid.has(model.normalizedId));
    if (chain.length) return chain[0];
    const index = TIER_ORDER.indexOf(tier);
    const next = TIER_ORDER[index + 1];
    if (!next) break;
    tier = next;
  }
  return undefined;
}

export function explainRoute(input: {
  tier: RegistryTier;
  sticky: boolean;
  effort?: string;
  source?: RegistryModel['source'];
  nudge?: RoutingNudge;
}): string {
  const bits: string[] = [input.tier];
  if (input.sticky) bits.push('warm cache');
  if (input.nudge) bits.push(`nudge=!${input.nudge}`);
  if (input.effort) bits.push(`effort=${input.effort}`);
  if (input.source === 'guide') bits.push('guide pricing');
  else if (input.source) bits.push(input.source);
  return bits.join(' · ');
}

export function modelMatches(a: string | undefined, b: string | undefined): boolean {
  return registryIdsMatch(a, b);
}
