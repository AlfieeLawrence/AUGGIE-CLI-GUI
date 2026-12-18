/**
 * Per-tab live task tracking: ordered running commands/tools, a capped
 * ANSI-stripped ring buffer, and flush gating for the expanded drawer.
 */
import * as path from 'path';
import type { ActiveTaskKind } from './liveTaskView';

export {
  acceptLiveTaskForTab,
  reduceLiveTaskChunk,
  reduceLiveTaskState,
  type ActiveTaskKind,
  type LiveTaskView,
} from './liveTaskView';

export const LIVE_TASK_MAX_LINES = 250;
export const LIVE_TASK_MAX_BYTES = 32 * 1024;
export const LIVE_TASK_FLUSH_MS = 100;

export interface ActiveTask {
  id: string;
  kind: ActiveTaskKind;
  fullCommand: string;
  displayLabel: string;
  cwd?: string;
  startedAt: number;
  output: string;
  needsInteractiveTerminal?: boolean;
}

const ANSI_RE =
  /[\u001B\u009B][[\]()#;?]*(?:(?:(?:(?:;[-a-zA-Z\d/#&.:=?%@~_]+)*|[a-zA-Z\d]+(?:;[-a-zA-Z\d/#&.:=?%@~_]*)*)?\u0007)|(?:(?:\d{1,4}(?:;\d{0,4})*)?[\dA-PR-TZcf-ntq-uy=><~]))/g;

export function stripAnsi(text: string): string {
  return String(text || '').replace(ANSI_RE, '');
}

function trimToBytes(text: string, max: number): string {
  const buf = Buffer.from(text);
  if (buf.length <= max) return text;
  let start = buf.length - max;
  while (start < buf.length && (buf[start]! & 0xc0) === 0x80) start += 1;
  return buf.subarray(start).toString('utf8');
}

/**
 * Merge output into the ring.
 * `snapshot` replaces the buffer (ACP sends the full content each tick).
 * `append` adds terminal stdout/stderr, keeping only the new suffix when the
 * chunk already starts with what we stored.
 */
export function mergeTaskOutput(
  existing: string,
  incoming: string,
  mode: 'append' | 'snapshot',
): { output: string; delta: string } {
  const stripped = stripAnsi(incoming);
  if (!stripped) return { output: existing, delta: '' };
  if (mode === 'snapshot') {
    const output = appendRing('', stripped);
    return { output, delta: output === existing ? '' : output };
  }
  if (existing && stripped.startsWith(existing)) {
    const delta = stripped.slice(existing.length);
    if (!delta) return { output: existing, delta: '' };
    return { output: appendRing(existing, delta), delta };
  }
  return { output: appendRing(existing, stripped), delta: stripped };
}

/** Append ANSI-stripped text and cap at 250 lines / 32 KB. */
export function appendRing(existing: string, chunk: string): string {
  const stripped = stripAnsi(chunk);
  if (!stripped) return existing;
  let next = trimToBytes(`${existing}${stripped}`, LIVE_TASK_MAX_BYTES);
  const lines = next.split('\n');
  if (lines.length > LIVE_TASK_MAX_LINES) {
    next = lines.slice(lines.length - LIVE_TASK_MAX_LINES).join('\n');
  }
  if (Buffer.byteLength(next) > LIVE_TASK_MAX_BYTES) {
    next = trimToBytes(next, LIVE_TASK_MAX_BYTES);
  }
  return next;
}

/**
 * Collapsed bar label: drop a redundant `cd <workspaceRoot> &&` prefix.
 * The full command stays intact for the expanded drawer.
 */
export function collapsedTaskLabel(fullCommand: string, workspaceRoot?: string): string {
  let cmd = String(fullCommand || '').trim();
  if (!cmd || !workspaceRoot) return cmd;
  const root = normalizeRoot(workspaceRoot);
  for (;;) {
    const match = cmd.match(/^cd\s+(?:"([^"]+)"|'([^']+)'|(\S+))\s*&&\s*/);
    if (!match) break;
    const target = match[1] || match[2] || match[3] || '';
    if (normalizeRoot(target) !== root) break;
    cmd = cmd.slice(match[0].length).trim();
  }
  return cmd || String(fullCommand || '').trim();
}

function normalizeRoot(p: string): string {
  return path.resolve(p).replace(/[\\/]+$/, '');
}

export function noteActiveTask(
  tasks: Map<string, ActiveTask>,
  input: {
    id: string;
    kind: ActiveTaskKind;
    fullCommand: string;
    cwd?: string;
    startedAt?: number;
    workspaceRoot?: string;
  },
): ActiveTask {
  const existing = tasks.get(input.id);
  const fullCommand = input.fullCommand?.trim() || existing?.fullCommand || input.id;
  if (existing) {
    if (input.fullCommand?.trim()) {
      existing.fullCommand = fullCommand;
      existing.displayLabel = collapsedTaskLabel(fullCommand, input.workspaceRoot);
    }
    if (input.cwd) existing.cwd = input.cwd;
    existing.kind = input.kind;
    return existing;
  }
  const task: ActiveTask = {
    id: input.id,
    kind: input.kind,
    fullCommand,
    displayLabel: collapsedTaskLabel(fullCommand, input.workspaceRoot),
    cwd: input.cwd,
    startedAt: input.startedAt ?? Date.now(),
    output: '',
  };
  tasks.set(input.id, task);
  return task;
}

export function finishActiveTask(
  tasks: Map<string, ActiveTask>,
  id: string,
): ActiveTask | undefined {
  const task = tasks.get(id);
  if (!task) return undefined;
  tasks.delete(id);
  return task;
}

/** Most recently started task still running. `extra` is the `+N` badge count. */
export function selectLiveTask(
  tasks: ReadonlyMap<string, ActiveTask>,
): { task: ActiveTask; extra: number } | undefined {
  let best: ActiveTask | undefined;
  for (const task of tasks.values()) {
    if (!best || task.startedAt >= best.startedAt) best = task;
  }
  if (!best) return undefined;
  return { task: best, extra: Math.max(0, tasks.size - 1) };
}

export function liveFlushEnabled(input: { tabActive: boolean; expanded: boolean }): boolean {
  return input.tabActive && input.expanded;
}

/**
 * 100ms throttle. Disabled (collapsed or background tab) drops pending deltas;
 * the next expand sends a ring-buffer snapshot instead.
 */
export class LiveOutputGate {
  private readonly pending = new Map<string, string>();
  private readonly last = new Map<string, number>();

  push(
    key: string,
    text: string,
    opts: { enabled: boolean; now: number },
  ): { text: string } | undefined {
    if (!text) return undefined;
    if (!opts.enabled) {
      this.pending.delete(key);
      return undefined;
    }
    const last = this.last.get(key) ?? Number.NEGATIVE_INFINITY;
    const buffered = (this.pending.get(key) ?? '') + text;
    if (opts.now - last >= LIVE_TASK_FLUSH_MS) {
      this.pending.delete(key);
      this.last.set(key, opts.now);
      return { text: buffered };
    }
    this.pending.set(key, buffered);
    return undefined;
  }
}
