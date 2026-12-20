export type PlanEntryStatus = 'pending' | 'in_progress' | 'completed' | 'failed';

export interface PlanEntry {
  id: string;
  content: string;
  status: PlanEntryStatus;
  priority?: string;
}

function normalizeStatus(value: unknown): PlanEntryStatus {
  const status = String(value ?? '').toLowerCase().replace(/[\s-]+/g, '_');
  if (status === 'completed' || status === 'done' || status === 'complete') return 'completed';
  if (status === 'in_progress' || status === 'running' || status === 'active') return 'in_progress';
  if (status === 'failed' || status === 'error' || status === 'cancelled' || status === 'canceled') return 'failed';
  return 'pending';
}

/** Parse an ACP `plan` session update. Returns undefined for unrelated updates. */
export function parsePlanUpdate(update: unknown): PlanEntry[] | undefined {
  if (!update || typeof update !== 'object') return undefined;
  const record = update as Record<string, unknown>;
  const kind = String(record.sessionUpdate ?? '');
  if (kind !== 'plan' && kind !== 'plan_update' && kind !== 'todo_update') return undefined;
  const raw = Array.isArray(record.entries)
    ? record.entries
    : Array.isArray(record.todos)
      ? record.todos
      : Array.isArray(record.plan)
        ? record.plan
        : [];
  const entries: PlanEntry[] = [];
  raw.forEach((item, index) => {
    if (!item || typeof item !== 'object') {
      if (typeof item === 'string' && item.trim()) {
        entries.push({ id: `plan-${index}`, content: item.trim(), status: 'pending' });
      }
      return;
    }
    const entry = item as Record<string, unknown>;
    const content = String(entry.content ?? entry.title ?? entry.text ?? '').trim();
    if (!content) return;
    const id = String(entry.id ?? `plan-${index}`);
    const priority = typeof entry.priority === 'string' && entry.priority.trim() ? entry.priority.trim() : undefined;
    entries.push({
      id,
      content: content.slice(0, 500),
      status: normalizeStatus(entry.status),
      ...(priority ? { priority } : {}),
    });
  });
  return entries;
}

export function planSummary(entries: readonly PlanEntry[]): { completed: number; total: number; current?: string; label: string } {
  const completed = entries.filter((entry) => entry.status === 'completed').length;
  const current = entries.find((entry) => entry.status === 'in_progress')?.content
    ?? entries.find((entry) => entry.status === 'pending')?.content;
  return {
    completed,
    total: entries.length,
    current,
    label: `Plan · ${completed} / ${entries.length} completed`,
  };
}

/** Per-tab plan storage so one tab's checklist never appears on another tab. */
export class PlanEntryStore {
  private readonly byTab = new Map<string, PlanEntry[]>();

  set(tabId: string, entries: PlanEntry[]): void {
    if (!entries.length) this.byTab.delete(tabId);
    else this.byTab.set(tabId, entries.map((entry) => ({ ...entry })));
  }

  get(tabId: string): PlanEntry[] {
    return (this.byTab.get(tabId) ?? []).map((entry) => ({ ...entry }));
  }

  clear(tabId: string): void {
    this.byTab.delete(tabId);
  }
}
