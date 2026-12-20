/**
 * Per-tab live shell-task ledger.
 * One shell command maps to a single ActiveTask even when ACP emits both
 * `tool_call` (toolCallId) and `terminal/create` (terminalId).
 */

import { isChildProcessLive, type LiveProcessLike } from './processLifecycle';

export type ActiveTaskStatus = 'running' | 'exited';

export interface ActiveTask {
  id: string;
  tabId: string;
  toolCallId?: string;
  terminalId?: string;
  command: string;
  status: ActiveTaskStatus;
  output: string;
  startedAt: number;
  needsInteractiveTerminal?: boolean;
  proc?: LiveProcessLike | null;
}

export interface BackgroundAgent {
  id: string;
  tabId: string;
  label: string;
  startedAt: number;
}

export interface LiveTaskLedger {
  activeTasks: Map<string, ActiveTask>;
  terminalToTaskId: Map<string, string>;
  toolCallToTaskId: Map<string, string>;
  backgroundAgents: Map<string, BackgroundAgent>;
}

export interface LiveTaskView {
  id: string;
  tabId: string;
  toolCallId?: string;
  terminalId?: string;
  command: string;
  status: ActiveTaskStatus;
  output: string;
  startedAt: number;
  needsInteractiveTerminal?: boolean;
}

export interface LiveTaskStateView {
  tabId: string;
  tasks: LiveTaskView[];
  backgroundAgents: BackgroundAgent[];
  visible: boolean;
  keepExpanded: boolean;
}

const BACKGROUND_AGENT_RE = /agent started in background/i;
const OUTPUT_CAP = 16_384;

export function createLiveTaskLedger(): LiveTaskLedger {
  return {
    activeTasks: new Map(),
    terminalToTaskId: new Map(),
    toolCallToTaskId: new Map(),
    backgroundAgents: new Map(),
  };
}

export function normalizeCommand(command: string | undefined): string {
  return String(command || '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function isBackgroundAgentLaunch(input: {
  kind?: string;
  label?: string;
  title?: string;
  output?: string;
  toolName?: string;
}): boolean {
  const blob = [input.label, input.title, input.output, input.toolName, input.kind]
    .filter(Boolean)
    .join('\n');
  return BACKGROUND_AGENT_RE.test(blob);
}

function capOutput(text: string): string {
  if (text.length <= OUTPUT_CAP) return text;
  return text.slice(text.length - OUTPUT_CAP);
}

function aliasTask(ledger: LiveTaskLedger, task: ActiveTask): void {
  ledger.activeTasks.set(task.id, task);
  if (task.toolCallId) ledger.toolCallToTaskId.set(task.toolCallId, task.id);
  if (task.terminalId) ledger.terminalToTaskId.set(task.terminalId, task.id);
}

export function resolveTaskId(ledger: LiveTaskLedger, anyId: string | undefined): string | undefined {
  const id = String(anyId || '').trim();
  if (!id) return undefined;
  if (ledger.activeTasks.has(id)) return id;
  return ledger.terminalToTaskId.get(id) || ledger.toolCallToTaskId.get(id);
}

export function getActiveTask(ledger: LiveTaskLedger, anyId: string | undefined): ActiveTask | undefined {
  const id = resolveTaskId(ledger, anyId);
  return id ? ledger.activeTasks.get(id) : undefined;
}

function findOpenShellTask(
  ledger: LiveTaskLedger,
  tabId: string,
  command: string,
): ActiveTask | undefined {
  const want = normalizeCommand(command);
  if (!want) return undefined;
  for (const task of ledger.activeTasks.values()) {
    if (task.tabId !== tabId || task.status !== 'running') continue;
    const have = normalizeCommand(task.command);
    if (have && have === want) {
      return task;
    }
  }
  return undefined;
}

export function noteBackgroundAgent(
  ledger: LiveTaskLedger,
  input: { id: string; tabId: string; label?: string },
): BackgroundAgent {
  const id = input.id.trim();
  const existing = ledger.backgroundAgents.get(id);
  if (existing) {
    if (input.label) existing.label = input.label;
    return existing;
  }
  const agent: BackgroundAgent = {
    id,
    tabId: input.tabId,
    label: (input.label || 'Background agent').trim() || 'Background agent',
    startedAt: Date.now(),
  };
  ledger.backgroundAgents.set(id, agent);
  const stray = resolveTaskId(ledger, id);
  if (stray) removeActiveTask(ledger, stray);
  return agent;
}

export function noteShellToolCall(
  ledger: LiveTaskLedger,
  input: {
    tabId: string;
    toolCallId: string;
    command: string;
    output?: string;
    kind?: string;
    label?: string;
    title?: string;
    toolName?: string;
  },
): ActiveTask | undefined {
  const toolCallId = input.toolCallId.trim();
  if (!toolCallId) return undefined;
  if (
    isBackgroundAgentLaunch({
      kind: input.kind,
      label: input.label,
      title: input.title,
      output: input.output,
      toolName: input.toolName,
    }) ||
    input.kind === 'agent'
  ) {
    noteBackgroundAgent(ledger, {
      id: toolCallId,
      tabId: input.tabId,
      label: input.label || input.title || 'Background agent',
    });
    return undefined;
  }

  const existingId = ledger.toolCallToTaskId.get(toolCallId);
  let task = existingId ? ledger.activeTasks.get(existingId) : undefined;
  if (!task) {
    task = findOpenShellTask(ledger, input.tabId, input.command);
    if (task && task.toolCallId && task.toolCallId !== toolCallId) {
      task = undefined;
    }
  }
  if (!task) {
    task = {
      id: toolCallId,
      tabId: input.tabId,
      toolCallId,
      command: input.command.trim(),
      status: 'running',
      output: '',
      startedAt: Date.now(),
    };
  } else {
    task.toolCallId = toolCallId;
    if (input.command.trim()) task.command = input.command.trim();
  }
  if (input.output) task.output = capOutput(task.output + input.output);
  aliasTask(ledger, task);
  return task;
}

export function noteTerminalCreate(
  ledger: LiveTaskLedger,
  input: {
    tabId: string;
    terminalId: string;
    command: string;
    proc?: LiveProcessLike | null;
  },
): ActiveTask {
  const terminalId = input.terminalId.trim();
  const existingId = ledger.terminalToTaskId.get(terminalId);
  let task = existingId ? ledger.activeTasks.get(existingId) : undefined;
  if (!task) {
    task = findOpenShellTask(ledger, input.tabId, input.command);
  }
  if (!task) {
    task = {
      id: terminalId,
      tabId: input.tabId,
      terminalId,
      command: input.command.trim(),
      status: 'running',
      output: '',
      startedAt: Date.now(),
      proc: input.proc ?? null,
    };
  } else {
    task.terminalId = terminalId;
    if (input.command.trim()) task.command = input.command.trim();
    task.proc = input.proc ?? task.proc ?? null;
    task.status = 'running';
  }
  aliasTask(ledger, task);
  return task;
}

export function linkTerminalId(
  ledger: LiveTaskLedger,
  toolCallId: string,
  terminalId: string,
): ActiveTask | undefined {
  const callId = toolCallId.trim();
  const termId = terminalId.trim();
  if (!callId || !termId) return undefined;
  const byCall = getActiveTask(ledger, callId);
  const byTerm = getActiveTask(ledger, termId);
  const task = byCall || byTerm;
  if (!task) return undefined;
  if (byCall && byTerm && byCall.id !== byTerm.id) {
    byCall.output = capOutput(byCall.output + byTerm.output);
    byCall.proc = byCall.proc || byTerm.proc;
    byCall.needsInteractiveTerminal =
      Boolean(byCall.needsInteractiveTerminal) || Boolean(byTerm.needsInteractiveTerminal);
    if (byTerm.command && !byCall.command) byCall.command = byTerm.command;
    removeActiveTask(ledger, byTerm.id);
  }
  task.toolCallId = task.toolCallId || callId;
  task.terminalId = termId;
  aliasTask(ledger, task);
  return task;
}

export function appendTaskOutput(
  ledger: LiveTaskLedger,
  anyId: string,
  chunk: string,
): ActiveTask | undefined {
  const task = getActiveTask(ledger, anyId);
  if (!task || !chunk) return task;
  task.output = capOutput(task.output + chunk);
  return task;
}

export function markTaskInteractive(
  ledger: LiveTaskLedger,
  anyId: string,
  needsInteractiveTerminal: boolean,
): ActiveTask | undefined {
  const task = getActiveTask(ledger, anyId);
  if (!task) return undefined;
  if (needsInteractiveTerminal) task.needsInteractiveTerminal = true;
  return task;
}

export function removeActiveTask(ledger: LiveTaskLedger, anyId: string): ActiveTask | undefined {
  const id = resolveTaskId(ledger, anyId);
  if (!id) return undefined;
  const task = ledger.activeTasks.get(id);
  if (!task) return undefined;
  ledger.activeTasks.delete(id);
  if (task.toolCallId) ledger.toolCallToTaskId.delete(task.toolCallId);
  if (task.terminalId) ledger.terminalToTaskId.delete(task.terminalId);
  ledger.toolCallToTaskId.delete(id);
  ledger.terminalToTaskId.delete(id);
  return task;
}

export function completeActiveTask(
  ledger: LiveTaskLedger,
  anyId: string,
  opts?: { needsInteractiveTerminal?: boolean },
): ActiveTask | undefined {
  const task = getActiveTask(ledger, anyId);
  if (!task) return undefined;
  task.status = 'exited';
  task.proc = null;
  if (opts?.needsInteractiveTerminal || task.needsInteractiveTerminal) {
    task.needsInteractiveTerminal = true;
    return task;
  }
  return removeActiveTask(ledger, task.id);
}

function taskIsGenuinelyLive(task: ActiveTask): boolean {
  return isChildProcessLive(task.proc ?? null);
}

/**
 * Drop finished / orphaned tasks. Keep a task only when its ChildProcess is
 * still running, or when it ended with `needsInteractiveTerminal`.
 */
export function sweepDeadTasks(
  ledger: LiveTaskLedger,
  isLive?: (task: ActiveTask) => boolean,
): ActiveTask[] {
  const liveCheck = isLive || taskIsGenuinelyLive;
  const removed: ActiveTask[] = [];
  for (const task of [...ledger.activeTasks.values()]) {
    if (liveCheck(task)) continue;
    if (task.needsInteractiveTerminal) {
      task.status = 'exited';
      task.proc = null;
      continue;
    }
    const gone = removeActiveTask(ledger, task.id);
    if (gone) removed.push(gone);
  }
  return removed;
}

export function snapshotLiveTasks(ledger: LiveTaskLedger, tabId: string): LiveTaskStateView {
  const tasks: LiveTaskView[] = [...ledger.activeTasks.values()]
    .filter((t) => t.tabId === tabId)
    .map((t) => ({
      id: t.id,
      tabId: t.tabId,
      toolCallId: t.toolCallId,
      terminalId: t.terminalId,
      command: t.command,
      status: t.status,
      output: t.output,
      startedAt: t.startedAt,
      needsInteractiveTerminal: t.needsInteractiveTerminal,
    }));
  const backgroundAgents = [...ledger.backgroundAgents.values()].filter((a) => a.tabId === tabId);
  const keepExpanded = tasks.some((t) => t.needsInteractiveTerminal);
  return {
    tabId,
    tasks,
    backgroundAgents,
    visible: tasks.length > 0,
    keepExpanded,
  };
}

export function hydrateLiveTasksForTab(
  activeTabId: string | undefined,
  snapshot: LiveTaskStateView | undefined,
): LiveTaskStateView {
  const tabId = String(activeTabId || '');
  if (!tabId || !snapshot || snapshot.tabId !== tabId) {
    return {
      tabId,
      tasks: [],
      backgroundAgents: [],
      visible: false,
      keepExpanded: false,
    };
  }
  return snapshot;
}

export function extractLinkedTerminalId(update: unknown): string | undefined {
  if (!update || typeof update !== 'object') return undefined;
  const obj = update as Record<string, unknown>;
  const direct = [obj.terminalId, obj.terminal_id, obj.terminalID];
  for (const value of direct) {
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  const rawOutput = obj.rawOutput;
  if (rawOutput && typeof rawOutput === 'object') {
    const nested = extractLinkedTerminalId(rawOutput);
    if (nested) return nested;
  }
  const meta = obj._meta;
  if (meta && typeof meta === 'object') {
    const nested = extractLinkedTerminalId(meta);
    if (nested) return nested;
  }
  return undefined;
}
