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
  if (profile === 'auto:efficient') return heavy ? 'T1' : 'T0';
  if (profile === 'auto:max') return heavy ? 'T3' : 'T2';
  return heavy ? 'T2' : 'T1';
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
