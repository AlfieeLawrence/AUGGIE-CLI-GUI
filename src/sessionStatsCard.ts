export const EMPTY_SESSION_STATS_MESSAGE =
  'No messages in this tab yet — send a prompt to start tracking session stats.';

export interface SessionStatsRow {
  label: string;
  value: string;
}

function pick(raw: Record<string, unknown>, keys: string[]): unknown {
  for (const key of keys) {
    if (raw[key] !== undefined && raw[key] !== null && raw[key] !== '') return raw[key];
  }
  for (const value of Object.values(raw)) {
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      const nested = pick(value as Record<string, unknown>, keys);
      if (nested !== undefined) return nested;
    }
  }
  return undefined;
}

function display(value: unknown): string | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : undefined;
  if (typeof value === 'string') {
    const date = /^\d{4}-\d{2}-\d{2}T/.test(value) ? new Date(value) : undefined;
    if (date && !Number.isNaN(date.getTime())) return date.toLocaleString();
    return value;
  }
  return undefined;
}

/** Compact rows for the `/stats` card. */
export function formatSessionStatsRows(sessionId: string, value: unknown): SessionStatsRow[] {
  const raw = value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
  const rows: SessionStatsRow[] = [{ label: 'Session ID', value: sessionId.slice(0, 8) }];
  const add = (label: string, keys: string[], prefix = '') => {
    const text = display(pick(raw, keys));
    if (text !== undefined) rows.push({ label, value: `${prefix}${text}` });
  };
  add('Messages', ['messageCount', 'messages', 'numMessages']);
  add('Tool calls', ['toolCount', 'toolCalls', 'toolCallCount']);
  add('Credits', ['credits', 'creditsUsed', 'creditUsage']);
  add('Est. Cost', ['estimatedCost', 'cost', 'costUsd', 'estimatedCostUsd'], '');
  const cost = rows.find((row) => row.label === 'Est. Cost');
  if (cost && /^\d+(\.\d+)?$/.test(cost.value)) cost.value = `$${cost.value}`;
  add('Created', ['createdAt', 'created', 'createdTime']);
  add('Modified', ['modifiedAt', 'updatedAt', 'modified', 'lastModified']);
  return rows;
}
