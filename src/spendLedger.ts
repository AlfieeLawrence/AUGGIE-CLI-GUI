/**
 * Persistent session-cost + monthly spend ledger.
 * Stored at <globalStorageUri>/spend-ledger.json — never inside the user's repo.
 * Writes are atomic (temp file + rename) so concurrent VS Code windows cannot
 * leave a torn file behind.
 */

import * as fs from 'fs';
import * as path from 'path';

export const SPEND_LEDGER_SCHEMA_VERSION = 1;

export interface SpendSessionEntry {
  estimatedUsd: number;
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  turns: number;
  workspaceKey: string;
  updatedAt: string;
}

export interface SpendWorkspaceMonth {
  estimatedUsd: number;
  turns: number;
}

export interface SpendMonthEntry {
  totalUsd: number;
  turns: number;
  byWorkspace: Record<string, SpendWorkspaceMonth>;
}

export interface SpendLedgerData {
  schemaVersion: number;
  sessions: Record<string, SpendSessionEntry>;
  months: Record<string, SpendMonthEntry>;
}

/** View payload sent to the webview Settings spend card. */
export interface SpendView {
  monthKey: string;
  monthLabel: string;
  totalUsd: number;
  workspaceUsd?: number;
  resetsLabel: string;
  lastMonthKey?: string;
  lastMonthLabel?: string;
  lastMonthTotalUsd?: number;
}

export function emptySpendLedger(): SpendLedgerData {
  return { schemaVersion: SPEND_LEDGER_SCHEMA_VERSION, sessions: {}, months: {} };
}

/** Local-calendar `YYYY-MM` — rolls over automatically on the 1st at 00:00 local. */
export function monthKeyFor(date: Date = new Date()): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  return `${y}-${m}`;
}

export function monthLabelFor(key: string): string {
  const [y, m] = key.split('-').map(Number);
  if (!y || !m) return key;
  return new Date(y, m - 1, 1).toLocaleString(undefined, { month: 'long', year: 'numeric' });
}

/** `Resets 1st Mar` style subtitle for the current month bucket. */
export function resetsLabelFor(now: Date = new Date()): string {
  const next = new Date(now.getFullYear(), now.getMonth() + 1, 1);
  const name = next.toLocaleString(undefined, { month: 'short' });
  return `Resets 1st ${name}`;
}

/** Normalize a workspace root for ledger bucketing (stable across separators/case on win). */
export function workspaceKeyFor(root: string | undefined): string {
  const r = String(root || '').trim();
  if (!r) return '';
  const resolved = path.resolve(r).replace(/\\/g, '/');
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

export function parseSpendLedger(raw: unknown): SpendLedgerData {
  const out = emptySpendLedger();
  if (!raw || typeof raw !== 'object') return out;
  const data = raw as Partial<SpendLedgerData>;
  if (data.sessions && typeof data.sessions === 'object') {
    for (const [id, entry] of Object.entries(data.sessions)) {
      if (!entry || typeof entry !== 'object') continue;
      const e = entry as Partial<SpendSessionEntry>;
      out.sessions[id] = {
        estimatedUsd: Number(e.estimatedUsd) || 0,
        inputTokens: Number(e.inputTokens) || 0,
        cachedInputTokens: Number(e.cachedInputTokens) || 0,
        outputTokens: Number(e.outputTokens) || 0,
        turns: Number(e.turns) || 0,
        workspaceKey: String(e.workspaceKey || ''),
        updatedAt: String(e.updatedAt || ''),
      };
    }
  }
  if (data.months && typeof data.months === 'object') {
    for (const [key, entry] of Object.entries(data.months)) {
      if (!entry || typeof entry !== 'object') continue;
      const e = entry as Partial<SpendMonthEntry>;
      const byWorkspace: Record<string, SpendWorkspaceMonth> = {};
      if (e.byWorkspace && typeof e.byWorkspace === 'object') {
        for (const [ws, w] of Object.entries(e.byWorkspace)) {
          if (!w || typeof w !== 'object') continue;
          byWorkspace[ws] = {
            estimatedUsd: Number((w as SpendWorkspaceMonth).estimatedUsd) || 0,
            turns: Number((w as SpendWorkspaceMonth).turns) || 0,
          };
        }
      }
      out.months[key] = {
        totalUsd: Number(e.totalUsd) || 0,
        turns: Number(e.turns) || 0,
        byWorkspace,
      };
    }
  }
  return out;
}

export interface TurnSpendInput {
  sessionId: string;
  workspaceKey: string;
  estimatedUsd: number;
  inputTokens?: number;
  cachedInputTokens?: number;
  outputTokens?: number;
  at?: Date;
}

/**
 * Record one completed turn. Mutates and returns `ledger`.
 * Session totals accumulate per sessionId; month buckets accumulate globally
 * and per workspace. Forked sessions simply have no prior entry → start at $0.
 */
export function recordTurnSpend(ledger: SpendLedgerData, input: TurnSpendInput): SpendLedgerData {
  const sessionId = String(input.sessionId || '').trim();
  if (!sessionId || !Number.isFinite(input.estimatedUsd) || input.estimatedUsd < 0) {
    return ledger;
  }
  const at = input.at ?? new Date();
  const monthKey = monthKeyFor(at);
  const usd = input.estimatedUsd;
  const inputTokens = Math.max(0, Math.round(input.inputTokens ?? 0));
  const cached = Math.max(0, Math.round(input.cachedInputTokens ?? 0));
  const outputTokens = Math.max(0, Math.round(input.outputTokens ?? 0));
  const ws = input.workspaceKey || '';

  const session = ledger.sessions[sessionId] ?? {
    estimatedUsd: 0,
    inputTokens: 0,
    cachedInputTokens: 0,
    outputTokens: 0,
    turns: 0,
    workspaceKey: ws,
    updatedAt: at.toISOString(),
  };
  session.estimatedUsd += usd;
  session.inputTokens += inputTokens;
  session.cachedInputTokens += cached;
  session.outputTokens += outputTokens;
  session.turns += 1;
  session.workspaceKey = session.workspaceKey || ws;
  session.updatedAt = at.toISOString();
  ledger.sessions[sessionId] = session;

  const month = ledger.months[monthKey] ?? { totalUsd: 0, turns: 0, byWorkspace: {} };
  month.totalUsd += usd;
  month.turns += 1;
  if (ws) {
    const w = month.byWorkspace[ws] ?? { estimatedUsd: 0, turns: 0 };
    w.estimatedUsd += usd;
    w.turns += 1;
    month.byWorkspace[ws] = w;
  }
  ledger.months[monthKey] = month;
  return ledger;
}

/** Cumulative estimated spend for one native session (0 when unknown). */
export function sessionSpendUsd(ledger: SpendLedgerData, sessionId: string | undefined): number | undefined {
  const id = String(sessionId || '').trim();
  if (!id) return undefined;
  const entry = ledger.sessions[id];
  return entry ? entry.estimatedUsd : undefined;
}

/** Ensure a session row exists (e.g. fork → $0.00, legacy seed → cumulative). */
export function ensureSessionEntry(
  ledger: SpendLedgerData,
  sessionId: string,
  init: Partial<SpendSessionEntry> & { estimatedUsd: number },
  at: Date = new Date(),
): SpendLedgerData {
  const id = String(sessionId || '').trim();
  if (!id || ledger.sessions[id]) return ledger;
  ledger.sessions[id] = {
    estimatedUsd: Math.max(0, init.estimatedUsd || 0),
    inputTokens: Math.max(0, init.inputTokens ?? 0),
    cachedInputTokens: Math.max(0, init.cachedInputTokens ?? 0),
    outputTokens: Math.max(0, init.outputTokens ?? 0),
    turns: Math.max(0, init.turns ?? 0),
    workspaceKey: init.workspaceKey || '',
    updatedAt: at.toISOString(),
  };
  return ledger;
}

export function formatSpendUsd(usd: number | undefined): string {
  if (usd == null || !Number.isFinite(usd)) return '—';
  return `$${usd.toFixed(2)}`;
}

/** Build the Settings spend card payload for `now` (local month bucket). */
export function buildSpendView(
  ledger: SpendLedgerData,
  opts?: { workspaceKey?: string; now?: Date },
): SpendView {
  const now = opts?.now ?? new Date();
  const monthKey = monthKeyFor(now);
  const month = ledger.months[monthKey];
  const ws = opts?.workspaceKey || '';
  const wsMonth = ws ? month?.byWorkspace[ws] : undefined;

  // Previous calendar month for the muted "last month" line.
  const prev = new Date(now.getFullYear(), now.getMonth() - 1, 1);
  const lastKey = monthKeyFor(prev);
  const last = ledger.months[lastKey];

  return {
    monthKey,
    monthLabel: monthLabelFor(monthKey),
    totalUsd: month?.totalUsd ?? 0,
    workspaceUsd: ws ? (wsMonth?.estimatedUsd ?? 0) : undefined,
    resetsLabel: resetsLabelFor(now),
    lastMonthKey: last ? lastKey : undefined,
    lastMonthLabel: last ? monthLabelFor(lastKey) : undefined,
    lastMonthTotalUsd: last?.totalUsd,
  };
}

/** Minimal fs surface so tests can inject a fake. */
export interface SpendLedgerFs {
  existsSync(p: string): boolean;
  readFileSync(p: string, enc: string): string;
  writeFileSync(p: string, data: string): void;
  renameSync(from: string, to: string): void;
  mkdirSync(p: string, opts: { recursive: boolean }): void;
}

const nodeFs: SpendLedgerFs = {
  existsSync: (p) => fs.existsSync(p),
  readFileSync: (p, enc) => fs.readFileSync(p, enc as BufferEncoding),
  writeFileSync: (p, data) => fs.writeFileSync(p, data),
  renameSync: (from, to) => fs.renameSync(from, to),
  mkdirSync: (p, opts) => fs.mkdirSync(p, opts),
};

/**
 * Read-modify-write ledger on disk. Every mutation reloads from disk first so
 * two windows recording turns merge instead of clobbering each other.
 */
export class SpendLedgerStore {
  private cache: SpendLedgerData | undefined;

  constructor(
    private readonly filePath: string,
    private readonly fsImpl: SpendLedgerFs = nodeFs,
  ) {}

  load(): SpendLedgerData {
    if (this.cache) return this.cache;
    try {
      if (this.fsImpl.existsSync(this.filePath)) {
        this.cache = parseSpendLedger(JSON.parse(this.fsImpl.readFileSync(this.filePath, 'utf8')));
        return this.cache;
      }
    } catch {
      // Corrupt/missing → start clean rather than crash the extension host.
    }
    this.cache = emptySpendLedger();
    return this.cache;
  }

  /** Persist `data` atomically: temp file in same dir + rename. */
  private flush(data: SpendLedgerData): void {
    const dir = path.dirname(this.filePath);
    this.fsImpl.mkdirSync(dir, { recursive: true });
    const tmp = `${this.filePath}.tmp-${process.pid}-${Date.now().toString(36)}`;
    this.fsImpl.writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`);
    this.fsImpl.renameSync(tmp, this.filePath);
    this.cache = data;
  }

  /** Reload from disk, apply `mutate`, write back. Returns the new ledger. */
  private mutate(mutate: (ledger: SpendLedgerData) => void): SpendLedgerData {
    let data: SpendLedgerData;
    try {
      data = this.fsImpl.existsSync(this.filePath)
        ? parseSpendLedger(JSON.parse(this.fsImpl.readFileSync(this.filePath, 'utf8')))
        : emptySpendLedger();
    } catch {
      data = this.cache ?? emptySpendLedger();
    }
    mutate(data);
    this.flush(data);
    return data;
  }

  recordTurn(input: TurnSpendInput): SpendLedgerData {
    return this.mutate((ledger) => {
      recordTurnSpend(ledger, input);
    });
  }

  ensureSession(
    sessionId: string,
    init: Partial<SpendSessionEntry> & { estimatedUsd: number },
  ): SpendLedgerData {
    return this.mutate((ledger) => {
      ensureSessionEntry(ledger, sessionId, init);
    });
  }

  /** Seed a legacy session's cumulative estimate without touching month buckets. */
  seedSessionCumulative(input: {
    sessionId: string;
    estimatedUsd: number;
    inputTokens?: number;
    cachedInputTokens?: number;
    outputTokens?: number;
    turns?: number;
    workspaceKey?: string;
  }): SpendLedgerData {
    return this.mutate((ledger) => {
      ensureSessionEntry(
        ledger,
        input.sessionId,
        {
          estimatedUsd: input.estimatedUsd,
          inputTokens: input.inputTokens,
          cachedInputTokens: input.cachedInputTokens,
          outputTokens: input.outputTokens,
          turns: input.turns,
          workspaceKey: input.workspaceKey,
        },
        new Date(),
      );
    });
  }

  /** Wipe month buckets only — session rows stay so footers keep their totals. */
  resetMonths(): SpendLedgerData {
    return this.mutate((ledger) => {
      ledger.months = {};
    });
  }

  view(opts?: { workspaceKey?: string; now?: Date }): SpendView {
    return buildSpendView(this.load(), opts);
  }
}
