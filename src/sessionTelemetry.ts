import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { runAuggie } from './cli';
import { parseAcpUsageFields, type ParsedUsage } from './usageParse';

export type SessionTelemetry = {
  contextPct?: number;
  contextUsed?: number;
  contextSize?: number;
  cost?: string;
  source: 'acp' | 'jsonl' | 'session-stats' | 'none';
  modelId?: string;
};

export type JsonlUsageTurn = {
  totalTokens?: number;
  input?: number;
  output?: number;
  cacheRead?: number;
  cacheWrite?: number;
  costTotal?: number;
};

const MODEL_WINDOW_TTL_MS = 12 * 60 * 60 * 1000;
const STATS_DEBOUNCE_MS = 400;

let modelWindows = new Map<string, number>();
let modelWindowsAt = 0;
const jsonlPathCache = new Map<string, string>();
let lastStatsAt = 0;
let lastStatsKey = '';
let lastStatsResult: { cost?: string } | undefined;

export function clearSessionTelemetryCaches(): void {
  modelWindows = new Map();
  modelWindowsAt = 0;
  jsonlPathCache.clear();
  lastStatsAt = 0;
  lastStatsKey = '';
  lastStatsResult = undefined;
}

export function normalizeModelId(id: string | undefined): string {
  return String(id || '')
    .trim()
    .toLowerCase()
    .replace(/^augment\//, '')
    .replace(/^models\//, '');
}

export function formatTokenCount(n: number): string {
  if (!Number.isFinite(n) || n < 0) return '—';
  if (n >= 1_000_000) {
    const m = n / 1_000_000;
    return `${Number.isInteger(m) ? m.toFixed(0) : m.toFixed(1).replace(/\.0$/, '')}M`;
  }
  if (n >= 1_000) {
    const k = n / 1_000;
    return `${Number.isInteger(k) ? k.toFixed(0) : k.toFixed(1).replace(/\.0$/, '')}k`;
  }
  return String(Math.round(n));
}

export function formatContextLabel(used?: number, size?: number, pct?: number): string {
  if (used != null && size != null && size > 0) {
    const p = pct != null ? pct : Math.round((used / size) * 1000) / 10;
    return `${formatTokenCount(used)} / ${formatTokenCount(size)} (${p}%)`;
  }
  if (pct != null) return `${pct}%`;
  return '—';
}

export function getCachedContextWindow(modelId: string | undefined): number | undefined {
  const key = normalizeModelId(modelId);
  if (!key) return undefined;
  return modelWindows.get(key);
}

export function seedModelContextWindows(
  entries: Array<{ id: string; contextWindow?: number }>,
): void {
  for (const row of entries) {
    const id = normalizeModelId(row.id);
    const win = Number(row.contextWindow);
    if (id && Number.isFinite(win) && win > 0) {
      modelWindows.set(id, win);
    }
  }
  modelWindowsAt = Date.now();
}

/** Non-blocking hydrate of official model context windows from `auggie model list --json`. */
export async function refreshModelContextWindows(options?: {
  auggiePath?: string;
  cwd?: string;
  force?: boolean;
  now?: number;
  run?: typeof runAuggie;
}): Promise<Map<string, number>> {
  const now = options?.now ?? Date.now();
  if (!options?.force && modelWindows.size && now - modelWindowsAt < MODEL_WINDOW_TTL_MS) {
    return new Map(modelWindows);
  }
  const run = options?.run ?? runAuggie;
  try {
    const result = await run(['model', 'list', '--json'], {
      auggiePath: options?.auggiePath,
      cwd: options?.cwd,
      timeoutMs: 5_000,
    });
    if (result.code !== 0) {
      return new Map(modelWindows);
    }
    const parsed = JSON.parse(stripBom(result.stdout).trim()) as {
      models?: Array<Record<string, unknown>>;
    };
    const next = new Map<string, number>();
    for (const row of parsed.models ?? []) {
      const id = normalizeModelId(String(row.id ?? ''));
      const win = firstFinite(
        row.contextWindow,
        row.context_window,
        row.maxContextTokens,
        row.max_context_tokens,
        row.contextSize,
        (row.limits as { contextWindow?: unknown } | undefined)?.contextWindow,
      );
      if (id && win != null) {
        next.set(id, win);
      }
    }
    if (next.size) {
      modelWindows = next;
      modelWindowsAt = now;
    }
  } catch {
    // fail-silent
  }
  return new Map(modelWindows);
}

export function augmentCacheDir(homeDir = os.homedir()): string {
  const env = process.env.AUGMENT_CACHE_DIR?.trim();
  if (env) return path.resolve(env);
  return path.join(homeDir, '.augment');
}

export function sessionsRoot(homeDir = os.homedir()): string {
  return path.join(augmentCacheDir(homeDir), 'sessions');
}

/** Locate nested Pi `*<sessionId>*.jsonl` under ~/.augment/sessions (cached). */
export function findSessionJsonlPath(
  sessionId: string | undefined,
  options?: { homeDir?: string; cache?: Map<string, string>; maxFiles?: number },
): string | undefined {
  const id = sessionId?.trim();
  if (!id) return undefined;
  const cache = options?.cache ?? jsonlPathCache;
  const hit = cache.get(id);
  if (hit && fs.existsSync(hit)) return hit;

  const root = sessionsRoot(options?.homeDir);
  if (!fs.existsSync(root)) return undefined;

  const needle = id.toLowerCase();
  const maxFiles = options?.maxFiles ?? 8_000;
  let scanned = 0;
  let best: { path: string; mtime: number } | undefined;

  const walk = (dir: string): void => {
    if (scanned >= maxFiles) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (scanned >= maxFiles) return;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
        continue;
      }
      scanned += 1;
      if (!entry.isFile() || !entry.name.toLowerCase().endsWith('.jsonl')) continue;
      if (!entry.name.toLowerCase().includes(needle) && !full.toLowerCase().includes(needle)) {
        continue;
      }
      try {
        const st = fs.statSync(full);
        if (!best || st.mtimeMs > best.mtime) {
          best = { path: full, mtime: st.mtimeMs };
        }
      } catch {
        // ignore
      }
    }
  };
  walk(root);
  if (best) {
    cache.set(id, best.path);
    return best.path;
  }
  return undefined;
}

export function tokensFromUsage(usage: Record<string, unknown> | undefined): number | undefined {
  if (!usage) return undefined;
  const total = firstFinite(usage.totalTokens, usage.total_tokens, usage.tokens);
  if (total != null) return total;
  const parts = [
    firstFinite(usage.input, usage.inputTokens, usage.promptTokens),
    firstFinite(usage.output, usage.outputTokens, usage.completionTokens),
    firstFinite(usage.cacheRead, usage.cache_read, usage.cacheReadTokens),
    firstFinite(usage.cacheWrite, usage.cache_write, usage.cacheWriteTokens),
  ].filter((n): n is number => n != null);
  if (!parts.length) return undefined;
  return parts.reduce((a, b) => a + b, 0);
}

export function costFromUsage(usage: Record<string, unknown> | undefined): number | undefined {
  if (!usage) return undefined;
  const cost = usage.cost;
  if (typeof cost === 'number' && Number.isFinite(cost)) return cost;
  if (cost && typeof cost === 'object') {
    return firstFinite(
      (cost as { total?: unknown }).total,
      (cost as { totalUsd?: unknown }).totalUsd,
      (cost as { usd?: unknown }).usd,
    );
  }
  return firstFinite(usage.costTotal, usage.totalCost);
}

/**
 * Walk `.jsonl` lines. After the last `type:"compaction"`, take the most recent
 * assistant message with finite `message.usage` for context occupancy.
 * Sum finite `message.usage.cost.total` across assistant turns for secondary cost.
 */
export function parseJsonlSessionUsage(
  jsonlText: string,
  options?: { contextWindow?: number },
): ParsedUsage & { costSum?: number; modelId?: string } {
  const lines = jsonlText.split(/\r?\n/).filter((l) => l.trim());
  let lastCompactionIdx = -1;
  const records: Array<{ idx: number; type: string; raw: Record<string, unknown> }> = [];

  for (let i = 0; i < lines.length; i++) {
    try {
      const raw = JSON.parse(lines[i]!) as Record<string, unknown>;
      const type = String(raw.type ?? raw.event ?? '').toLowerCase();
      records.push({ idx: i, type, raw });
      if (type === 'compaction' || type === 'compact') {
        lastCompactionIdx = i;
      }
    } catch {
      // skip bad lines
    }
  }

  let lastAssistantUsage: Record<string, unknown> | undefined;
  let lastModelId: string | undefined;
  let costSum = 0;
  let sawCost = false;

  for (const rec of records) {
    if (rec.idx < lastCompactionIdx) continue;
    const role = String(
      rec.raw.role ??
        (rec.raw.message as { role?: unknown } | undefined)?.role ??
        '',
    ).toLowerCase();
    const isAssistant =
      role === 'assistant' ||
      rec.type === 'assistant' ||
      rec.type === 'message' && role === 'assistant';
    if (!isAssistant && rec.type !== 'assistant') continue;

    const message =
      rec.raw.message && typeof rec.raw.message === 'object'
        ? (rec.raw.message as Record<string, unknown>)
        : rec.raw;
    const usage =
      message.usage && typeof message.usage === 'object'
        ? (message.usage as Record<string, unknown>)
        : rec.raw.usage && typeof rec.raw.usage === 'object'
          ? (rec.raw.usage as Record<string, unknown>)
          : undefined;
    if (!usage) continue;

    const tokens = tokensFromUsage(usage);
    if (tokens != null) {
      lastAssistantUsage = usage;
      lastModelId =
        String(
          message.model ??
            rec.raw.model ??
            (message.modelId as string | undefined) ??
            '',
        ).trim() || lastModelId;
    }
    const c = costFromUsage(usage);
    if (c != null) {
      costSum += c;
      sawCost = true;
    }
  }

  const used = tokensFromUsage(lastAssistantUsage);
  const size =
    options?.contextWindow ??
    firstFinite(lastAssistantUsage?.contextWindow, lastAssistantUsage?.contextSize);
  const out: ParsedUsage & { costSum?: number; modelId?: string } = {};
  if (used != null) out.used = used;
  if (size != null) out.size = size;
  if (used != null && size != null && size > 0) {
    out.contextPct = Math.round((used / size) * 1000) / 10;
  }
  if (sawCost) {
    out.costSum = costSum;
    out.cost = `$${costSum.toFixed(4)}`;
  }
  if (lastModelId) out.modelId = lastModelId;
  return out;
}

export async function fetchSessionStatsCost(options: {
  sessionId: string;
  auggiePath?: string;
  cwd?: string;
  run?: typeof runAuggie;
  now?: number;
}): Promise<string | undefined> {
  const id = options.sessionId.trim();
  if (!id) return undefined;
  const now = options.now ?? Date.now();
  if (lastStatsKey === id && now - lastStatsAt < STATS_DEBOUNCE_MS && lastStatsResult) {
    return lastStatsResult.cost;
  }
  const run = options.run ?? runAuggie;
  let cost: string | undefined;

  // Prefer --json
  try {
    const json = await run(['session', 'stats', id, '--json'], {
      auggiePath: options.auggiePath,
      cwd: options.cwd,
      timeoutMs: 5_000,
    });
    if (json.code === 0 && json.stdout.trim()) {
      const raw = JSON.parse(stripBom(json.stdout).trim()) as Record<string, unknown>;
      cost = formatNativeCost(raw);
    }
  } catch {
    // fall through to text
  }

  if (!cost) {
    try {
      const text = await run(['session', 'stats', id], {
        auggiePath: options.auggiePath,
        cwd: options.cwd,
        timeoutMs: 5_000,
      });
      if (text.code === 0) {
        cost = parseSessionStatsText(text.stdout + '\n' + text.stderr);
      }
    } catch {
      // ignore
    }
  }

  lastStatsKey = id;
  lastStatsAt = now;
  lastStatsResult = { cost };
  return cost;
}

export function parseSessionStatsText(text: string): string | undefined {
  const dollar = text.match(/\$\s*([0-9]+(?:\.[0-9]+)?)/);
  if (dollar) return `$${Number(dollar[1]).toFixed(4)}`;
  const credits = text.match(/([0-9]+(?:\.[0-9]+)?)\s*cr(?:edits?)?/i);
  if (credits) return `${credits[1]} cr`;
  return undefined;
}

function formatNativeCost(raw: Record<string, unknown>): string | undefined {
  const dollars = firstFinite(raw.cost, raw.totalCost, raw.costUsd);
  if (dollars != null) return `$${dollars.toFixed(4)}`;
  if (typeof raw.cost === 'string' && raw.cost.trim()) return raw.cost.trim();
  const credits = firstFinite(raw.creditsUsed, raw.credits);
  if (credits != null) return `${credits} cr`;
  return undefined;
}

/**
 * Resolve telemetry with priority:
 * ACP usage → local jsonl + session stats → none.
 */
export async function resolveSessionTelemetry(options: {
  acp?: ParsedUsage | undefined;
  sessionId?: string;
  modelId?: string;
  auggiePath?: string;
  cwd?: string;
  homeDir?: string;
  readFile?: (p: string) => string;
  findJsonl?: typeof findSessionJsonlPath;
  fetchStats?: typeof fetchSessionStatsCost;
}): Promise<SessionTelemetry> {
  if (options.acp && (options.acp.contextPct != null || options.acp.cost)) {
    return {
      contextPct: options.acp.contextPct,
      contextUsed: options.acp.used,
      contextSize: options.acp.size,
      cost: options.acp.cost,
      source: 'acp',
      modelId: options.modelId,
    };
  }

  const sessionId = options.sessionId?.trim();
  const find = options.findJsonl ?? findSessionJsonlPath;
  const jsonlPath = find(sessionId, { homeDir: options.homeDir });
  let jsonlParsed: (ParsedUsage & { costSum?: number; modelId?: string }) | undefined;
  if (jsonlPath) {
    try {
      const read = options.readFile ?? ((p: string) => fs.readFileSync(p, 'utf8'));
      const modelId = options.modelId || undefined;
      const window =
        getCachedContextWindow(modelId) ??
        getCachedContextWindow(undefined);
      jsonlParsed = parseJsonlSessionUsage(read(jsonlPath), {
        contextWindow: window ?? getCachedContextWindow(modelId),
      });
      // If window missing on first pass, try model from jsonl.
      if (jsonlParsed.contextPct == null && jsonlParsed.used != null) {
        const mid = jsonlParsed.modelId || modelId;
        const w = getCachedContextWindow(mid);
        if (w) {
          jsonlParsed = parseJsonlSessionUsage(read(jsonlPath), { contextWindow: w });
        }
      }
    } catch {
      jsonlParsed = undefined;
    }
  }

  let cost: string | undefined;
  if (sessionId) {
    const fetchStats = options.fetchStats ?? fetchSessionStatsCost;
    cost = await fetchStats({
      sessionId,
      auggiePath: options.auggiePath,
      cwd: options.cwd,
    });
  }
  if (!cost && jsonlParsed?.cost) {
    cost = jsonlParsed.cost;
  }

  if (jsonlParsed?.contextPct != null || cost) {
    const size =
      jsonlParsed?.size ??
      getCachedContextWindow(jsonlParsed?.modelId || options.modelId);
    const used = jsonlParsed?.used;
    const pct =
      jsonlParsed?.contextPct ??
      (used != null && size != null && size > 0
        ? Math.round((used / size) * 1000) / 10
        : undefined);
    return {
      contextPct: pct,
      contextUsed: used,
      contextSize: size,
      cost,
      source: cost && !jsonlParsed?.contextPct ? 'session-stats' : 'jsonl',
      modelId: jsonlParsed?.modelId || options.modelId,
    };
  }

  return { source: 'none', modelId: options.modelId };
}

function firstFinite(...values: unknown[]): number | undefined {
  for (const v of values) {
    const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v) : NaN;
    if (Number.isFinite(n) && n >= 0) return n;
  }
  return undefined;
}

function stripBom(text: string): string {
  return text.replace(/^\uFEFF/, '');
}
