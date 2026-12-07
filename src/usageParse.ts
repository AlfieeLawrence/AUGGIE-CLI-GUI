/**
 * Parse native ACP usage payloads into Context % / Cost display values.
 * Never estimates tokens locally — only maps fields Auggie already reported.
 */

export type ParsedUsage = {
  contextPct?: number;
  cost?: string;
  used?: number;
  size?: number;
};

function firstNumber(...values: unknown[]): number | undefined {
  for (const v of values) {
    const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v) : NaN;
    if (Number.isFinite(n) && n >= 0) {
      return n;
    }
  }
  return undefined;
}

function formatCost(costRaw: unknown): string | undefined {
  if (typeof costRaw === 'number' && Number.isFinite(costRaw)) {
    return `$${costRaw.toFixed(4)}`;
  }
  if (typeof costRaw === 'string' && costRaw.trim()) {
    return costRaw.trim();
  }
  return undefined;
}

/**
 * Map standard ACP `usage_update` (`used`, `size`, `cost`) and common aliases
 * from `session/prompt` result / `_meta` into UI-ready Context % + Cost.
 */
export function parseAcpUsageFields(update: Record<string, unknown>): ParsedUsage {
  const meta =
    update._meta && typeof update._meta === 'object'
      ? (update._meta as Record<string, unknown>)
      : undefined;
  const usage =
    (update.usage && typeof update.usage === 'object'
      ? (update.usage as Record<string, unknown>)
      : undefined) ||
    (update.tokenUsage && typeof update.tokenUsage === 'object'
      ? (update.tokenUsage as Record<string, unknown>)
      : undefined);
  const contextUsage =
    (update.contextUsage && typeof update.contextUsage === 'object'
      ? (update.contextUsage as Record<string, unknown>)
      : undefined) ||
    (meta?.contextUsage && typeof meta.contextUsage === 'object'
      ? (meta.contextUsage as Record<string, unknown>)
      : undefined);

  const used = firstNumber(
    update.used,
    update.tokens,
    update.contextUsed,
    usage?.used,
    usage?.tokens,
    usage?.inputTokens,
    usage?.promptTokens,
    usage?.totalTokens,
    contextUsage?.tokens,
    contextUsage?.used,
    contextUsage?.contextUsed,
    meta?.used,
    meta?.tokens,
    meta?.contextUsed,
  );
  const size = firstNumber(
    update.size,
    update.contextWindow,
    update.contextSize,
    usage?.size,
    usage?.contextWindow,
    usage?.contextSize,
    contextUsage?.contextWindow,
    contextUsage?.size,
    contextUsage?.contextSize,
    meta?.contextWindow,
    meta?.size,
    meta?.contextSize,
  );
  const pctDirect = firstNumber(
    update.contextPct,
    update.contextPercent,
    usage?.contextPct,
    usage?.contextPercent,
    contextUsage?.contextPct,
    contextUsage?.percent,
    meta?.contextPct,
    meta?.contextPercent,
  );
  const cost = formatCost(
    update.cost ??
      usage?.cost ??
      meta?.cost ??
      meta?.totalCost ??
      (update as { costUsd?: unknown }).costUsd ??
      (usage as { costUsd?: unknown } | undefined)?.costUsd,
  );

  const out: ParsedUsage = {};
  if (used != null) out.used = used;
  if (size != null) out.size = size;
  if (used != null && size != null && size > 0) {
    out.contextPct = Math.round((used / size) * 1000) / 10;
  } else if (pctDirect != null) {
    out.contextPct = Math.round(pctDirect * 10) / 10;
  }
  if (cost) out.cost = cost;
  return out;
}

/**
 * Read-only probe of a native session JSON blob for recorded usage fields.
 * Returns undefined when the file has no usable context/cost numbers.
 */
export function parseSessionFileUsage(raw: unknown): ParsedUsage | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const root = raw as Record<string, unknown>;
  const candidates: Record<string, unknown>[] = [root];
  for (const key of ['usage', 'stats', 'contextUsage', 'tokenUsage', 'meta', '_meta']) {
    const nested = root[key];
    if (nested && typeof nested === 'object') {
      candidates.push(nested as Record<string, unknown>);
    }
  }
  // Some session files nest the last turn under `turns` / `messages`.
  const turns = root.turns ?? root.messages;
  if (Array.isArray(turns) && turns.length) {
    const last = turns[turns.length - 1];
    if (last && typeof last === 'object') {
      candidates.push(last as Record<string, unknown>);
      const lastUsage = (last as { usage?: unknown }).usage;
      if (lastUsage && typeof lastUsage === 'object') {
        candidates.push(lastUsage as Record<string, unknown>);
      }
    }
  }

  let best: ParsedUsage | undefined;
  for (const c of candidates) {
    const parsed = parseAcpUsageFields(c);
    if (!parsed.cost) {
      // Credits-only is still a native cost signal (never estimated).
      const credits = firstNumber(c.creditsUsed, c.credits);
      if (credits != null) {
        parsed.cost = `${credits} cr`;
      }
    }
    if (parsed.contextPct != null || parsed.cost) {
      best = {
        ...best,
        ...parsed,
        contextPct: parsed.contextPct ?? best?.contextPct,
        cost: parsed.cost ?? best?.cost,
      };
    }
  }
  return best?.contextPct != null || best?.cost ? best : undefined;
}
