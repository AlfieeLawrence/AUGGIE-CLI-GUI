import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { parseCliJson, runAuggie } from './cli';
import { parseAcpUsageFields, type ParsedUsage } from './usageParse';

export type ContextBreakdown = {
  systemPromptTokens?: number;
  toolDefinitionsTokens?: number;
  chatHistoryTokens?: number;
  toolResultTokens?: number;
  assistantResponseTokens?: number;
  currentMessageTokens?: number;
};

export type SessionTokenTotals = {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
};

export type SessionTelemetry = {
  contextPct?: number;
  contextUsed?: number;
  contextSize?: number;
  /** Formatted cost/credits when Auggie reports a real value; omitted/undefined when N/A. */
  cost?: string;
  source: 'acp' | 'jsonl' | 'session-stats' | 'none';
  modelId?: string;
  /** Diagnostic fields for Auggie ACP output channel. */
  jsonlPathFound?: string;
  failureReason?: string;
  breakdown?: ContextBreakdown;
  sessionTotals?: SessionTokenTotals;
  /** cacheRead + cacheWrite from session totals (router Cache-TTL stickiness). */
  cachedTokens?: number;
  /** Latest assistant message timestamp from jsonl when present. */
  lastAssistantTimestampMs?: number;
};

export type JsonlSessionUsage = ParsedUsage & {
  costSum?: number;
  modelId?: string;
  breakdown?: ContextBreakdown;
  sessionTotals?: SessionTokenTotals;
  lastAssistantTimestampMs?: number;
};

const STATS_DEBOUNCE_MS = 400;

const jsonlPathCache = new Map<string, string>();
const JSONL_PATH_CACHE_MAX = 50;

function lruSet(map: Map<string, string>, key: string, value: string, max = JSONL_PATH_CACHE_MAX): void {
  if (map.has(key)) map.delete(key);
  map.set(key, value);
  while (map.size > max) {
    const oldest = map.keys().next().value;
    if (oldest == null) break;
    map.delete(oldest);
  }
}

let lastStatsAt = 0;
let lastStatsKey = '';
let lastStatsResult: { cost?: string } | undefined;

/** Retained for tests/compat — model list is NOT used for contextWindow (Auggie 1.2.3 omits it). */
let modelWindows = new Map<string, number>();
let modelWindowsAt = 0;
const MODEL_WINDOW_TTL_MS = 12 * 60 * 60 * 1000;

/**
 * Learned maxContextTokens by concrete model id from sessions-v2
 * `detailedContextUsage.maxContextTokens` (and optional model-list hydrate).
 */
let learnedMaxContextByModel = new Map<string, number>();

export function clearSessionTelemetryCaches(): void {
  modelWindows = new Map();
  modelWindowsAt = 0;
  learnedMaxContextByModel = new Map();
  jsonlPathCache.clear();
  lastStatsAt = 0;
  lastStatsKey = '';
  lastStatsResult = undefined;
}

/** Snapshot of learned context windows for Auto ratio-based guards. */
export function getLearnedMaxContextByModel(): Map<string, number> {
  return new Map(learnedMaxContextByModel);
}

/** Record / refresh a learned maxContextTokens for a concrete model. */
export function rememberLearnedMaxContext(
  modelId: string | undefined,
  maxContextTokens: number | undefined,
): void {
  const key = normalizeModelId(modelId);
  if (!key || maxContextTokens == null || !Number.isFinite(maxContextTokens) || maxContextTokens <= 0) {
    return;
  }
  learnedMaxContextByModel.set(key, maxContextTokens);
  modelWindows.set(key, maxContextTokens);
  modelWindowsAt = Date.now();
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
    return `${(n / 1_000_000).toFixed(1)}M`;
  }
  if (n >= 1_000) {
    const k = n / 1_000;
    // TUI style: `5.8k` / `3.0k` under 10k; `83k` at ≥10k.
    if (k < 10) return `${k.toFixed(1)}k`;
    return `${Number.isInteger(k) ? k.toFixed(0) : k.toFixed(1).replace(/\.0$/, '')}k`;
  }
  return String(Math.round(n));
}

/** `< 10%` → one decimal (`1.8`); `>= 10%` → rounded integer (`18`). */
export function formatContextPct(pct: number): string {
  if (!Number.isFinite(pct) || pct < 0) return '—';
  if (pct < 10) {
    return (Math.round(pct * 10) / 10).toFixed(1);
  }
  return String(Math.round(pct));
}

function formatPctNumber(pct: number): number {
  if (!Number.isFinite(pct) || pct < 0) return pct;
  if (pct < 10) return Math.round(pct * 10) / 10;
  return Math.round(pct);
}

export function formatContextLabel(used?: number, size?: number, pct?: number): string {
  if (used != null && size != null && size > 0) {
    const p = pct != null ? pct : (used / size) * 100;
    return `${formatTokenCount(used)} / ${formatTokenCount(size)} (${formatContextPct(p)}%)`;
  }
  if (pct != null) return `${formatContextPct(pct)}%`;
  return '—';
}

export function formatSessionTotalsLabel(totals?: SessionTokenTotals): string | undefined {
  if (!totals) return undefined;
  const up = formatTokenCount(totals.input);
  const down = formatTokenCount(totals.output);
  const r = formatTokenCount(totals.cacheRead);
  const w = formatTokenCount(totals.cacheWrite);
  return `↑${up} (R ${r} · W ${w}) ↓${down}`;
}

export function getCachedContextWindow(modelId: string | undefined): number | undefined {
  const key = normalizeModelId(modelId);
  if (!key) return undefined;
  const exact = modelWindows.get(key);
  if (exact != null) return exact;
  for (const [stored, win] of modelWindows) {
    if (stored === key) return win;
    if (stored.includes(key) || key.includes(stored)) return win;
  }
  return undefined;
}

export function seedModelContextWindows(
  entries: Array<{
    id: string;
    contextWindow?: number;
    name?: string;
    label?: string;
    alias?: string;
    displayName?: string;
  }>,
): void {
  for (const row of entries) {
    const win = Number(row.contextWindow);
    if (!Number.isFinite(win) || win <= 0) continue;
    const keys = [row.id, row.name, row.label, row.alias, row.displayName]
      .map((v) => normalizeModelId(v))
      .filter(Boolean);
    for (const id of keys) {
      modelWindows.set(id, win);
    }
  }
  modelWindowsAt = Date.now();
}

/**
 * Optional hydrate — Auggie 1.2.3 `model list --json` does NOT emit contextWindow.
 * Context size comes from `message.detailedContextUsage.maxContextTokens` instead.
 */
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
    const parsedList = parseCliJson(stripBom(result.stdout));
    if (!parsedList.ok) throw new Error(parsedList.error);
    const parsed = parsedList.value as {
      models?: Array<Record<string, unknown>>;
    };
    const next = new Map<string, number>();
    for (const row of parsed.models ?? []) {
      const win = firstFinite(
        row.contextWindow,
        row.context_window,
        row.maxContextTokens,
        row.max_context_tokens,
        row.contextSize,
        (row.limits as { contextWindow?: unknown } | undefined)?.contextWindow,
      );
      if (win == null) continue;
      const keys = [
        row.id,
        row.name,
        row.label,
        row.alias,
        row.displayName,
        row.display_name,
      ]
        .map((v) => normalizeModelId(String(v ?? '')))
        .filter(Boolean);
      for (const id of keys) {
        next.set(id, win);
      }
    }
    if (next.size) {
      modelWindows = next;
      modelWindowsAt = now;
    }
  } catch {
    // fail-silent — expected on 1.2.3 (no contextWindow field)
  }
  return new Map(modelWindows);
}

export function augmentCacheDir(homeDir = os.homedir()): string {
  const cache = process.env.AUGMENT_CACHE_DIR?.trim();
  if (cache) return path.resolve(cache);
  const homeEnv = process.env.AUGMENT_HOME?.trim();
  if (homeEnv) return path.resolve(homeEnv);
  return path.join(homeDir, '.augment');
}

export function sessionsRoot(homeDir = os.homedir()): string {
  return path.join(augmentCacheDir(homeDir), 'sessions');
}

/** Auggie 1.2.3 uses sessions-v2; older builds use sessions. */
export function sessionsV2Root(homeDir = os.homedir()): string {
  return path.join(augmentCacheDir(homeDir), 'sessions-v2');
}

/** Roots to scan for Pi `.jsonl` session files (existence-checked). */
export function sessionSearchRoots(homeDir = os.homedir()): string[] {
  return [sessionsV2Root(homeDir), sessionsRoot(homeDir)];
}

function readJsonlHeaderIds(filePath: string): string[] {
  try {
    const fd = fs.openSync(filePath, 'r');
    try {
      const buf = Buffer.alloc(4_096);
      const n = fs.readSync(fd, buf, 0, buf.length, 0);
      const head = buf.slice(0, n).toString('utf8');
      const firstLine = head.split(/\r?\n/).find((l) => l.trim()) || '';
      if (!firstLine) return [];
      const raw = JSON.parse(firstLine) as Record<string, unknown>;
      const ids = [
        raw.id,
        raw.sessionId,
        raw.session_id,
        (raw.session as { id?: unknown } | undefined)?.id,
      ]
        .map((v) => String(v ?? '').trim().toLowerCase())
        .filter(Boolean);
      return [...new Set(ids)];
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return [];
  }
}

/**
 * Locate nested `*<sessionId>*.jsonl` under sessions-v2 and sessions
 * (`~/.augment/sessions-v2/--workspace--/<uuid>.jsonl` and `~/.augment/sessions/…`).
 */
export function findSessionJsonlPath(
  sessionId: string | undefined,
  options?: { homeDir?: string; cache?: Map<string, string>; maxFiles?: number },
): string | undefined {
  const id = sessionId?.trim();
  if (!id) return undefined;
  if (isLikelyJsonlPath(id) && fs.existsSync(id)) return id;

  const cache = options?.cache ?? jsonlPathCache;
  const hit = cache.get(id);
  if (hit && fs.existsSync(hit)) return hit;

  const roots = sessionSearchRoots(options?.homeDir).filter((r) => fs.existsSync(r));
  if (!roots.length) return undefined;

  const needle = id.toLowerCase();
  const maxFiles = options?.maxFiles ?? 8_000;
  let scanned = 0;
  let bestName: { path: string; mtime: number } | undefined;
  const headerCandidates: Array<{ path: string; mtime: number }> = [];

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
        if (/node_modules|\.git/i.test(entry.name)) continue;
        walk(full);
        continue;
      }
      scanned += 1;
      if (!entry.isFile() || !entry.name.toLowerCase().endsWith('.jsonl')) continue;
      let mtime = 0;
      try {
        mtime = fs.statSync(full).mtimeMs;
      } catch {
        continue;
      }
      const nameHit =
        entry.name.toLowerCase().includes(needle) || full.toLowerCase().includes(needle);
      if (nameHit) {
        if (!bestName || mtime > bestName.mtime) {
          bestName = { path: full, mtime };
        }
        continue;
      }
      headerCandidates.push({ path: full, mtime });
    }
  };
  for (const root of roots) {
    walk(root);
  }

  if (bestName) {
    lruSet(cache, id, bestName.path);
    return bestName.path;
  }

  headerCandidates.sort((a, b) => b.mtime - a.mtime);
  for (const cand of headerCandidates.slice(0, 400)) {
    const ids = readJsonlHeaderIds(cand.path);
    if (ids.some((h) => h === needle || h.includes(needle) || needle.includes(h))) {
      lruSet(cache, id, cand.path);
      return cand.path;
    }
  }
  return undefined;
}

function isLikelyJsonlPath(value: string): boolean {
  return /[\\/]/.test(value) || /\.jsonl?$/i.test(value);
}

/** True when a persisted `.jsonl` for this session id (or path) exists on disk. */
export function sessionJsonlExists(
  sessionId: string | undefined,
  options?: { homeDir?: string },
): boolean {
  const id = sessionId?.trim();
  if (!id) return false;
  if (isLikelyJsonlPath(id) && fs.existsSync(id)) return true;
  const found = findSessionJsonlPath(id, options);
  return Boolean(found && fs.existsSync(found));
}

export function tokensFromUsage(usage: Record<string, unknown> | undefined): number | undefined {
  if (!usage) return undefined;
  const total = firstFinite(usage.totalTokens, usage.total_tokens, usage.tokens);
  if (total != null) return total;
  const parts = [
    firstFinite(
      usage.input,
      usage.inputTokens,
      usage.input_tokens,
      usage.promptTokens,
      usage.prompt_tokens,
    ),
    firstFinite(
      usage.output,
      usage.outputTokens,
      usage.output_tokens,
      usage.completionTokens,
      usage.completion_tokens,
    ),
    firstFinite(
      usage.cacheRead,
      usage.cache_read,
      usage.cacheReadTokens,
      usage.cache_read_input_tokens,
      usage.cacheReadInputTokens,
    ),
    firstFinite(
      usage.cacheWrite,
      usage.cache_write,
      usage.cacheWriteTokens,
      usage.cache_creation_input_tokens,
      usage.cacheCreationInputTokens,
    ),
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

function usagePart(
  usage: Record<string, unknown> | undefined,
  ...keys: string[]
): number {
  if (!usage) return 0;
  for (const key of keys) {
    const n = firstFinite(usage[key]);
    if (n != null) return n;
  }
  return 0;
}

function parseBreakdown(raw: Record<string, unknown> | undefined): ContextBreakdown | undefined {
  if (!raw) return undefined;
  const breakdown: ContextBreakdown = {
    systemPromptTokens: firstFinite(raw.systemPromptTokens, raw.system_prompt_tokens),
    toolDefinitionsTokens: firstFinite(raw.toolDefinitionsTokens, raw.tool_definitions_tokens),
    chatHistoryTokens: firstFinite(raw.chatHistoryTokens, raw.chat_history_tokens),
    toolResultTokens: firstFinite(raw.toolResultTokens, raw.tool_result_tokens),
    assistantResponseTokens: firstFinite(
      raw.assistantResponseTokens,
      raw.assistant_response_tokens,
    ),
    currentMessageTokens: firstFinite(raw.currentMessageTokens, raw.current_message_tokens),
  };
  const hasAny = Object.values(breakdown).some((n) => n != null);
  return hasAny ? breakdown : undefined;
}

/**
 * Walk `.jsonl` lines. After the last `type:"compaction"`, take the most recent
 * assistant message for context occupancy + detailedContextUsage.
 * Session token totals sum usage across ALL assistant messages (TUI match).
 * Cost sums finite `message.usage.cost.total` across assistant turns (only > 0 is displayable).
 */
export function parseJsonlSessionUsage(jsonlText: string): JsonlSessionUsage {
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
  let lastDetailed: Record<string, unknown> | undefined;
  let lastModelId: string | undefined;
  let lastAssistantTimestampMs: number | undefined;
  let costSum = 0;
  let sawPositiveCost = false;
  const sessionTotals: SessionTokenTotals = {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
  };

  for (const rec of records) {
    const role = String(
      rec.raw.role ??
        (rec.raw.message as { role?: unknown } | undefined)?.role ??
        '',
    ).toLowerCase();
    const isAssistant =
      role === 'assistant' ||
      rec.type === 'assistant' ||
      (rec.type === 'message' && role === 'assistant');
    if (!isAssistant) continue;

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

    // Session totals: all assistant turns (pre + post compaction).
    sessionTotals.input += usagePart(
      usage,
      'input',
      'inputTokens',
      'input_tokens',
      'promptTokens',
      'prompt_tokens',
    );
    sessionTotals.output += usagePart(
      usage,
      'output',
      'outputTokens',
      'output_tokens',
      'completionTokens',
      'completion_tokens',
    );
    sessionTotals.cacheRead += usagePart(
      usage,
      'cacheRead',
      'cache_read',
      'cacheReadTokens',
      'cache_read_input_tokens',
      'cacheReadInputTokens',
    );
    sessionTotals.cacheWrite += usagePart(
      usage,
      'cacheWrite',
      'cache_write',
      'cacheWriteTokens',
      'cache_creation_input_tokens',
      'cacheCreationInputTokens',
    );

    const c = costFromUsage(usage);
    if (c != null) {
      costSum += c;
      if (c > 0) sawPositiveCost = true;
    }

    // Context occupancy: only after last compaction.
    if (rec.idx < lastCompactionIdx) continue;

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
      const detailed =
        message.detailedContextUsage && typeof message.detailedContextUsage === 'object'
          ? (message.detailedContextUsage as Record<string, unknown>)
          : undefined;
      lastDetailed = detailed;
      const ts = firstFinite(
        message.timestamp,
        message.timestampMs,
        message.createdAt,
        message.created_at,
        rec.raw.timestamp,
        rec.raw.timestampMs,
        rec.raw.createdAt,
        rec.raw.created_at,
      );
      if (ts != null) {
        // Accept seconds or milliseconds.
        lastAssistantTimestampMs = ts < 1_000_000_000_000 ? ts * 1000 : ts;
      }
    }
  }

  const used = tokensFromUsage(lastAssistantUsage);
  const size = firstFinite(
    lastDetailed?.maxContextTokens,
    lastDetailed?.max_context_tokens,
    lastAssistantUsage?.maxContextTokens,
    lastAssistantUsage?.max_context_tokens,
    lastAssistantUsage?.contextWindow,
    lastAssistantUsage?.context_window,
    lastAssistantUsage?.contextSize,
    lastAssistantUsage?.context_size,
  );
  if (lastModelId && size != null) {
    rememberLearnedMaxContext(lastModelId, size);
  }
  const breakdown = parseBreakdown(lastDetailed);
  const out: JsonlSessionUsage = {
    sessionTotals,
  };
  if (used != null) out.used = used;
  if (size != null) out.size = size;
  if (used != null && size != null && size > 0) {
    out.contextPct = formatPctNumber((used / size) * 100);
  }
  if (sawPositiveCost && costSum > 0) {
    out.costSum = costSum;
    out.cost = formatDollar(costSum);
  }
  if (lastModelId) out.modelId = lastModelId;
  if (breakdown) out.breakdown = breakdown;
  if (lastAssistantTimestampMs != null) out.lastAssistantTimestampMs = lastAssistantTimestampMs;
  return out;
}

export type SessionStatsJson = {
  sessionId?: string;
  messageCount?: number;
  toolCount?: number;
  usageUnit?: string;
  creditsUsed?: number | null;
  parentCreditsUsed?: number | null;
  subAgentCreditsUsed?: number | null;
};

/**
 * Format Auggie 1.2.3 `session stats --json` cost/credits.
 * Returns undefined when `creditsUsed === null` / missing — never invents `cr` from token counts.
 */
export function formatSessionStatsCost(raw: Record<string, unknown>): string | undefined {
  const creditsRaw = raw.creditsUsed;
  if (creditsRaw === null || creditsRaw === undefined) {
    return undefined;
  }
  if (typeof creditsRaw !== 'number' || !Number.isFinite(creditsRaw)) {
    return undefined;
  }
  const unit = String(raw.usageUnit ?? '')
    .trim()
    .toLowerCase();
  if (unit === 'usd' || unit === 'dollars' || unit === 'dollar' || unit === '$') {
    return formatDollar(creditsRaw);
  }
  if (unit === 'credits' || unit === 'credit' || unit === 'cr' || unit === '') {
    return `${creditsRaw} cr`;
  }
  if (unit === 'unknown') {
    // Finite credits with unknown unit — still a real reported value; prefer credits label.
    return `${creditsRaw} cr`;
  }
  // Unknown but non-empty unit: surface the number with the native unit token.
  return `${creditsRaw} ${unit}`;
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

  // Strict JSON only — never regex-scrape plain text (that produced bogus `94023 cr`).
  try {
    const json = await run(['session', 'stats', id, '--json'], {
      auggiePath: options.auggiePath,
      cwd: options.cwd,
      timeoutMs: 5_000,
    });
    if (json.code === 0 && json.stdout.trim()) {
      const parsedStats = parseCliJson(stripBom(json.stdout));
      if (!parsedStats.ok) throw new Error(parsedStats.error);
      const raw = parsedStats.value as Record<string, unknown>;
      cost = formatSessionStatsCost(raw);
    }
  } catch {
    // leave cost undefined
  }

  lastStatsKey = id;
  lastStatsAt = now;
  lastStatsResult = { cost };
  return cost;
}

/**
 * @deprecated Text fallback removed — kept as a no-op stub so old tests can migrate.
 * Prefer `formatSessionStatsCost` on parsed JSON only.
 */
export function parseSessionStatsText(_text: string): string | undefined {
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
  if (!sessionId) {
    return {
      source: 'none',
      modelId: options.modelId,
      failureReason: 'no_session_id',
    };
  }

  const find = options.findJsonl ?? findSessionJsonlPath;
  const jsonlPath = find(sessionId, { homeDir: options.homeDir });
  let jsonlParsed: JsonlSessionUsage | undefined;
  let parseError: string | undefined;
  if (jsonlPath) {
    try {
      const read = options.readFile ?? ((p: string) => fs.readFileSync(p, 'utf8'));
      jsonlParsed = parseJsonlSessionUsage(read(jsonlPath));
      if (jsonlParsed.used == null) {
        parseError = 'jsonl_no_assistant_usage';
      } else if (jsonlParsed.contextPct == null) {
        parseError = 'jsonl_missing_max_context_tokens';
      }
    } catch (err) {
      jsonlParsed = undefined;
      parseError = err instanceof Error ? err.message : 'jsonl_read_failed';
    }
  }

  const fetchStats = options.fetchStats ?? fetchSessionStatsCost;
  let cost = await fetchStats({
    sessionId,
    auggiePath: options.auggiePath,
    cwd: options.cwd,
  });
  // Fallback: positive summed jsonl cost only (never treat 0 / missing as billable).
  if (!cost && jsonlParsed?.costSum != null && jsonlParsed.costSum > 0 && jsonlParsed.cost) {
    cost = jsonlParsed.cost;
  }

  if (jsonlParsed?.contextPct != null || jsonlParsed?.used != null || cost) {
    const size = jsonlParsed?.size;
    const used = jsonlParsed?.used;
    const pct =
      jsonlParsed?.contextPct ??
      (used != null && size != null && size > 0
        ? formatPctNumber((used / size) * 100)
        : undefined);
    const totals = jsonlParsed?.sessionTotals;
    const cachedTokens = totals
      ? (totals.cacheRead || 0) + (totals.cacheWrite || 0)
      : undefined;
    if (jsonlParsed?.modelId && size != null) {
      rememberLearnedMaxContext(jsonlParsed.modelId, size);
    }
    return {
      contextPct: pct,
      contextUsed: used,
      contextSize: size,
      cost,
      source: cost && pct == null ? 'session-stats' : 'jsonl',
      modelId: jsonlParsed?.modelId || options.modelId,
      jsonlPathFound: jsonlPath,
      breakdown: jsonlParsed?.breakdown,
      sessionTotals: totals,
      cachedTokens,
      lastAssistantTimestampMs: jsonlParsed?.lastAssistantTimestampMs,
      failureReason:
        pct == null
          ? parseError || (jsonlPath ? 'context_pct_unavailable' : 'jsonl_not_found')
          : undefined,
    };
  }

  return {
    source: 'none',
    modelId: options.modelId,
    jsonlPathFound: jsonlPath,
    failureReason: !jsonlPath ? 'jsonl_not_found' : parseError || 'no_usage_or_cost',
    breakdown: jsonlParsed?.breakdown,
    sessionTotals: jsonlParsed?.sessionTotals,
    cachedTokens: jsonlParsed?.sessionTotals
      ? (jsonlParsed.sessionTotals.cacheRead || 0) +
        (jsonlParsed.sessionTotals.cacheWrite || 0)
      : undefined,
    lastAssistantTimestampMs: jsonlParsed?.lastAssistantTimestampMs,
  };
}

function formatDollar(n: number): string {
  if (!Number.isFinite(n)) return '$0';
  if (Math.abs(n) >= 1) return `$${n.toFixed(2)}`;
  // trim trailing zeros but keep at least 2 decimals when helpful
  const fixed = n.toFixed(4);
  return `$${fixed.replace(/0+$/, '').replace(/\.$/, '')}`;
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
