/**
 * Pure helpers for the full-screen Agents Panel rail:
 * state grouping, filtering, row metadata, recent sessions, and sub-agent click targets.
 */

export type AgentRailStatus = 'Streaming' | 'Needs Approval' | 'Sub-Agent Running' | 'Hibernated' | 'Idle';

export interface RailAgent {
  id: string;
  title: string;
  status: AgentRailStatus;
  badge: string;
  worktree?: string;
  active: boolean;
  pinned?: boolean;
  elicitation?: boolean;
  model?: string;
  cost?: string;
  changedFiles?: number;
  additions?: number;
  deletions?: number;
  lastActivityAt?: number;
  startedAt?: number;
  snippet?: string;
  sessionId?: string;
  subagents: Array<{ id: string; title: string; status: string }>;
}

export interface RecentSession {
  id: string;
  title: string;
  updatedAt: string;
}

export type RailGroupId = 'pinned' | 'attention' | 'running' | 'idle' | 'recent';

export const RAIL_GROUP_LABELS: Record<RailGroupId, string> = {
  pinned: 'Pinned',
  attention: 'Needs attention',
  running: 'Running',
  idle: 'Idle',
  recent: 'Recent',
};

export type RailFilter = 'all' | 'attention' | 'running';

export function railGroupFor(agent: Pick<RailAgent, 'status' | 'pinned' | 'elicitation'>): RailGroupId {
  if (agent.pinned) return 'pinned';
  if (agent.status === 'Needs Approval' || agent.elicitation) return 'attention';
  if (agent.status === 'Streaming' || agent.status === 'Sub-Agent Running') return 'running';
  return 'idle';
}

export interface RailGroup {
  id: RailGroupId;
  label: string;
  agents: RailAgent[];
  recent: RecentSession[];
}

export function groupRailAgents(
  agents: readonly RailAgent[],
  recent: readonly RecentSession[] = [],
): RailGroup[] {
  const order: RailGroupId[] = ['pinned', 'attention', 'running', 'idle'];
  const groups: RailGroup[] = order.map((id) => ({
    id,
    label: RAIL_GROUP_LABELS[id],
    agents: agents.filter((agent) => railGroupFor(agent) === id),
    recent: [],
  }));
  groups.push({ id: 'recent', label: RAIL_GROUP_LABELS.recent, agents: [], recent: [...recent] });
  return groups.filter((group) => group.agents.length > 0 || group.recent.length > 0);
}

function matchesQuery(fields: Array<string | undefined>, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  return fields.some((field) => (field || '').toLowerCase().includes(q));
}

export function filterRailAgents(
  agents: readonly RailAgent[],
  query: string,
  filter: RailFilter = 'all',
): RailAgent[] {
  return agents.filter((agent) => {
    if (!matchesQuery([agent.title, agent.worktree, agent.model], query)) return false;
    const group = railGroupFor({ ...agent, pinned: false });
    if (filter === 'attention') return group === 'attention';
    if (filter === 'running') return group === 'running' || group === 'attention';
    return true;
  });
}

export function filterRecentSessions(
  sessions: readonly RecentSession[],
  query: string,
  filter: RailFilter = 'all',
): RecentSession[] {
  if (filter !== 'all') return [];
  return sessions.filter((session) => matchesQuery([session.title], query));
}

/** Recent workspace sessions that are not already open, newest first, capped at 10. */
export function selectRecentSessions(
  sessions: readonly RecentSession[],
  openSessionIds: Iterable<string>,
  limit = 10,
): RecentSession[] {
  const open = new Set([...openSessionIds].filter(Boolean));
  const seen = new Set<string>();
  return [...sessions]
    .filter((session) => {
      if (!session.id || open.has(session.id) || seen.has(session.id)) return false;
      seen.add(session.id);
      return true;
    })
    .sort((a, b) => (Date.parse(b.updatedAt) || 0) - (Date.parse(a.updatedAt) || 0))
    .slice(0, limit);
}

export function formatChangedFilesSummary(count: number, additions: number, deletions: number): string {
  if (count <= 0) return '';
  return `${count} ${count === 1 ? 'file' : 'files'} · +${additions}/-${deletions}`;
}

export function formatRelativeTime(then: number, now: number): string {
  if (!Number.isFinite(then) || then <= 0) return '';
  const sec = Math.max(0, Math.floor((now - then) / 1000));
  if (sec < 60) return sec < 10 ? 'just now' : `${sec}s ago`;
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m ago`;
  const hours = Math.floor(min / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

export function formatLiveElapsed(startedAt: number, now: number): string {
  const sec = Math.max(0, Math.floor((now - startedAt) / 1000));
  if (sec < 60) return `${sec}s`;
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m ${sec % 60}s`;
  return `${Math.floor(min / 60)}h ${min % 60}m`;
}

export function shortModelName(model: string | undefined): string {
  const value = (model || '').trim();
  if (!value) return '';
  return value.replace(/^augment\//, '').replace(/^(anthropic|openai|google)\//, '');
}

export function railRowMeta(agent: RailAgent, now: number): string[] {
  const parts: string[] = [];
  if (agent.worktree) parts.push(agent.worktree);
  const model = shortModelName(agent.model);
  if (model && agent.cost) parts.push(`${model} ${agent.cost}`);
  else if (model) parts.push(model);
  else if (agent.cost) parts.push(agent.cost);
  const changes = formatChangedFilesSummary(agent.changedFiles ?? 0, agent.additions ?? 0, agent.deletions ?? 0);
  if (changes) parts.push(changes);
  const running = agent.status === 'Streaming' || agent.status === 'Sub-Agent Running';
  if (running && agent.startedAt) parts.push(formatLiveElapsed(agent.startedAt, now));
  else if (agent.lastActivityAt) {
    const relative = formatRelativeTime(agent.lastActivityAt, now);
    if (relative) parts.push(relative);
  }
  return parts;
}

export function snippetPreview(text: string | undefined, max = 120): string {
  const flat = (text || '').replace(/\s+/g, ' ').trim();
  if (flat.length <= max) return flat;
  return `${flat.slice(0, max - 1)}…`;
}

/** Resolve which sub-agent run a nested rail row should open. */
export function subagentOpenTarget(
  agentId: string,
  runs: ReadonlyArray<{ subagentId: string; background?: { agentId: string } }>,
): string | undefined {
  const byBackground = runs.find((run) => run.background?.agentId === agentId);
  if (byBackground) return byBackground.subagentId;
  const direct = runs.find((run) => run.subagentId === agentId);
  return direct?.subagentId ?? agentId;
}

export function moveRailFocus(current: number, delta: number, count: number): number {
  if (count <= 0) return -1;
  if (current < 0) return delta > 0 ? 0 : count - 1;
  return Math.max(0, Math.min(count - 1, current + delta));
}
