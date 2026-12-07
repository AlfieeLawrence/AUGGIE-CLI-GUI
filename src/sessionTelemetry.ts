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
  /** Diagnostic fields for Auggie ACP output channel. */
  jsonlPathFound?: string;
  failureReason?: string;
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
  const exact = modelWindows.get(key);
  if (exact != null) return exact;
  // Flexible match: id contained in stored key or vice versa (alias / display name).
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
    // fail-silent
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
 * 1) Filename / path substring match
 * 2) First-line header `id` / `sessionId` match on recently modified .jsonl files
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
    cache.set(id, bestName.path);
    return bestName.path;
  }

  // Newest-first header scan (cap to keep this cheap).
  headerCandidates.sort((a, b) => b.mtime - a.mtime);
  for (const cand of headerCandidates.slice(0, 400)) {
    const ids = readJsonlHeaderIds(cand.path);
    if (ids.some((h) => h === needle || h.includes(needle) || needle.includes(h))) {
      cache.set(id, cand.path);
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
    firstFinite(
      lastAssistantUsage?.contextWindow,
      lastAssistantUsage?.context_window,
      lastAssistantUsage?.contextSize,
      lastAssistantUsage?.context_size,
      lastAssistantUsage?.maxContextTokens,
      lastAssistantUsage?.max_context_tokens,
    );
  const out: ParsedUsage & { costSum?: number; modelId?: string } = {};
  if (used != null) out.used = used;
  if (size != null) out.size = size;
  if (used != null && size != null && size > 0) {
    out.contextPct = Math.round((used / size) * 1000) / 10;
  }
  if (sawCost) {
    out.costSum = costSum;
    out.cost = `$${costSum.toFixed(2)}`;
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
  if (!sessionId) {
    return {
      source: 'none',
      modelId: options.modelId,
      failureReason: 'no_session_id',
    };
  }

  const find = options.findJsonl ?? findSessionJsonlPath;
  const jsonlPath = find(sessionId, { homeDir: options.homeDir });
  let jsonlParsed: (ParsedUsage & { costSum?: number; modelId?: string }) | undefined;
  let parseError: string | undefined;
  if (jsonlPath) {
    try {
      const read = options.readFile ?? ((p: string) => fs.readFileSync(p, 'utf8'));
      const modelId = options.modelId || undefined;
      const window = getCachedContextWindow(modelId);
      jsonlParsed = parseJsonlSessionUsage(read(jsonlPath), {
        contextWindow: window,
      });
      // If window missing on first pass, try model from jsonl (+ flexible normalize).
      if (jsonlParsed.contextPct == null && jsonlParsed.used != null) {
        const mid = jsonlParsed.modelId || modelId;
        const w = getCachedContextWindow(mid) ?? jsonlParsed.size;
        if (w) {
          jsonlParsed = parseJsonlSessionUsage(read(jsonlPath), { contextWindow: w });
        }
      }
      if (jsonlParsed.used == null) {
        parseError = 'jsonl_no_assistant_usage';
      } else if (jsonlParsed.contextPct == null) {
        parseError = 'jsonl_missing_context_window';
      }
    } catch (err) {
      jsonlParsed = undefined;
      parseError = err instanceof Error ? err.message : 'jsonl_read_failed';
    }
  }

  let cost: string | undefined;
  const fetchStats = options.fetchStats ?? fetchSessionStatsCost;
  cost = await fetchStats({
    sessionId,
    auggiePath: options.auggiePath,
    cwd: options.cwd,
  });
  if (!cost && jsonlParsed?.cost) {
    cost = jsonlParsed.cost;
  }

  if (jsonlParsed?.contextPct != null || jsonlParsed?.used != null || cost) {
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
      source: cost && pct == null ? 'session-stats' : 'jsonl',
      modelId: jsonlParsed?.modelId || options.modelId,
      jsonlPathFound: jsonlPath,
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
  };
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
