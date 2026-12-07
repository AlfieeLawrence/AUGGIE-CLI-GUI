/**
 * Pure subagent run tracker — captures ACP `agent` tool_call streams and
 * reconstructs historical runs from Pi `.jsonl` (no custom harness).
 */
import type { StepStatus } from './types';

export type SubagentRunStatus = 'running' | 'completed' | 'failed';

export type SubagentSubStep = {
  id: string;
  kind: 'tool' | 'read' | 'edit' | 'command' | 'text' | 'other';
  label: string;
  status: StepStatus;
  at?: string;
};

export type SubagentRun = {
  subagentId: string;
  agentType: string;
  delegatedPrompt: string;
  status: SubagentRunStatus;
  startedAt: number;
  completedAt?: number;
  /** Incremental progress / content stream (newest last). */
  streamLines: string[];
  /** Parsed nested tool/step lines. */
  subSteps: SubagentSubStep[];
  /** Aggregated Markdown / report text. */
  outputMarkdown: string;
  /** Linked child session jsonl path when known. */
  childJsonlPath?: string;
  latestLine?: string;
};

export type SubagentOutlineLabel = {
  text: string;
  tooltip?: string;
  running: boolean;
  agentType: string;
  elapsedMs: number;
  stepCount: number;
};

const AGENT_NAME_RE = /^(agent|Task|task|subagent)$/i;

export function isSubagentToolCall(input: {
  name?: string;
  title?: string;
  rawInput?: unknown;
}): boolean {
  const name = String(input.name || '').trim();
  const title = String(input.title || '').trim();
  if (AGENT_NAME_RE.test(name)) return true;
  if (/^agent\b/i.test(title) || /^task\b/i.test(title)) return true;
  const raw = asRecord(input.rawInput);
  if (!raw) return false;
  return Boolean(
    raw.subagent_type ||
      raw.subagentType ||
      raw.agent ||
      raw.agent_type ||
      raw.agentType ||
      (typeof raw.prompt === 'string' && name.toLowerCase() === 'task') ||
      (typeof raw.task === 'string' && /agent|task/i.test(name || title || 'x')),
  );
}

export function extractSubagentMeta(rawInput: unknown): {
  agentType: string;
  delegatedPrompt: string;
} {
  const raw = asRecord(rawInput) || {};
  const agentType =
    String(
      raw.subagent_type ??
        raw.subagentType ??
        raw.agent_type ??
        raw.agentType ??
        raw.agent ??
        raw.name ??
        '',
    ).trim() || 'general-purpose';
  const delegatedPrompt = String(
    raw.prompt ?? raw.task ?? raw.instruction ?? raw.description ?? '',
  ).trim();
  return { agentType, delegatedPrompt };
}

export function createSubagentRun(input: {
  subagentId: string;
  rawInput?: unknown;
  name?: string;
  title?: string;
  now?: number;
}): SubagentRun {
  const meta = extractSubagentMeta(input.rawInput);
  return {
    subagentId: input.subagentId,
    agentType: meta.agentType,
    delegatedPrompt: meta.delegatedPrompt,
    status: 'running',
    startedAt: input.now ?? Date.now(),
    streamLines: [],
    subSteps: [],
    outputMarkdown: '',
    latestLine: meta.delegatedPrompt
      ? truncate(meta.delegatedPrompt, 80)
      : 'Starting…',
  };
}

export function applySubagentToolUpdate(
  run: SubagentRun,
  update: {
    status?: string;
    content?: unknown;
    rawOutput?: unknown;
    now?: number;
  },
): SubagentRun {
  const next: SubagentRun = {
    ...run,
    streamLines: run.streamLines.slice(),
    subSteps: run.subSteps.slice(),
  };

  const chunks = collectTextChunks(update.content, update.rawOutput);
  for (const chunk of chunks) {
    appendStreamChunk(next, chunk);
  }

  const statusRaw = String(update.status || '').toLowerCase();
  if (/fail|error|cancel/.test(statusRaw)) {
    next.status = 'failed';
    next.completedAt = update.now ?? Date.now();
  } else if (/complete|done|success/.test(statusRaw)) {
    next.status = 'completed';
    next.completedAt = update.now ?? Date.now();
  } else if (next.status === 'running') {
    // keep running
  }

  if (chunks.length) {
    next.latestLine = truncate(chunks[chunks.length - 1]!.split(/\r?\n/).filter(Boolean).pop() || next.latestLine || '', 100);
  }
  return next;
}

export function formatSubagentOutlineLabel(
  run: SubagentRun,
  now = Date.now(),
): SubagentOutlineLabel {
  const end = run.completedAt ?? now;
  const elapsedMs = Math.max(0, end - run.startedAt);
  const stepCount = run.subSteps.length || countProgressSteps(run);
  const elapsed = formatDuration(elapsedMs);
  if (run.status === 'running') {
    const line = truncate(run.latestLine || 'working…', 72);
    return {
      text: `Agent (${run.agentType}) · ${line} · ${elapsed}`,
      running: true,
      agentType: run.agentType,
      elapsedMs,
      stepCount,
    };
  }
  const summary =
    stepCount > 0
      ? `${stepCount} step${stepCount === 1 ? '' : 's'}`
      : run.status === 'failed'
        ? 'failed'
        : 'done';
  return {
    text: `Agent (${run.agentType}) · ${summary} · ${elapsed}`,
    tooltip: 'Click to inspect subagent history',
    running: false,
    agentType: run.agentType,
    elapsedMs,
    stepCount,
  };
}

/**
 * Reconstruct SubagentRun records from a Pi `.jsonl` active-branch (or full file).
 * Matches `agent` toolCall blocks with subsequent toolResult messages.
 */
export function reconstructSubagentRunsFromJsonl(
  jsonlText: string,
  options?: { now?: number },
): SubagentRun[] {
  const runs = new Map<string, SubagentRun>();
  const lines = jsonlText.split(/\r?\n/).filter((l) => l.trim());
  for (const line of lines) {
    let raw: Record<string, unknown>;
    try {
      raw = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue;
    }
    if (String(raw.type || '').toLowerCase() !== 'message') continue;
    const message =
      raw.message && typeof raw.message === 'object'
        ? (raw.message as Record<string, unknown>)
        : raw;
    const role = String(message.role || '').toLowerCase();
    const ts = raw.timestamp ? Date.parse(String(raw.timestamp)) : undefined;
    const at = Number.isFinite(ts) ? (ts as number) : options?.now ?? Date.now();

    if (role === 'assistant') {
      const blocks = Array.isArray(message.content)
        ? (message.content as Array<Record<string, unknown>>)
        : [];
      for (const b of blocks) {
        const type = String(b.type || '').toLowerCase();
        if (!/^(toolcall|tool_call|tooluse|tool_use)$/.test(type)) continue;
        const name = String(b.name ?? b.toolName ?? '');
        const title = String(b.title ?? '');
        const input = b.input ?? b.arguments ?? b.rawInput;
        if (!isSubagentToolCall({ name, title, rawInput: input })) continue;
        const id = String(b.id ?? b.toolCallId ?? b.tool_call_id ?? '').trim();
        if (!id) continue;
        const run = createSubagentRun({
          subagentId: id,
          rawInput: input,
          name,
          title,
          now: at,
        });
        runs.set(id, run);
      }
      continue;
    }

    if (role === 'toolresult' || role === 'tool_result' || role === 'tool') {
      const toolId = String(
        message.toolCallId ?? message.tool_call_id ?? message.callId ?? '',
      ).trim();
      if (!toolId || !runs.has(toolId)) continue;
      const content = message.content ?? message.output ?? message.result;
      const prev = runs.get(toolId)!;
      const updated = applySubagentToolUpdate(prev, {
        status: 'completed',
        content,
        rawOutput: message.rawOutput,
        now: at,
      });
      // Prefer richer markdown from tool result text blocks.
      const text = collectTextChunks(content).join('\n\n').trim();
      if (text) {
        updated.outputMarkdown = text;
      }
      runs.set(toolId, updated);
    }
  }
  return [...runs.values()];
}

/** In-memory store for live tab/turn subagent runs (host-side). */
export class SubagentTracker {
  private readonly runs = new Map<string, SubagentRun>();

  clear(): void {
    this.runs.clear();
  }

  get(id: string): SubagentRun | undefined {
    return this.runs.get(id);
  }

  list(): SubagentRun[] {
    return [...this.runs.values()];
  }

  upsertFromToolCall(input: {
    toolCallId: string;
    name?: string;
    title?: string;
    rawInput?: unknown;
    status?: string;
    content?: unknown;
    rawOutput?: unknown;
    now?: number;
  }): SubagentRun | undefined {
    if (
      !isSubagentToolCall({
        name: input.name,
        title: input.title,
        rawInput: input.rawInput,
      }) &&
      !this.runs.has(input.toolCallId)
    ) {
      return undefined;
    }
    let run = this.runs.get(input.toolCallId);
    if (!run) {
      run = createSubagentRun({
        subagentId: input.toolCallId,
        rawInput: input.rawInput,
        name: input.name,
        title: input.title,
        now: input.now,
      });
    } else if (input.rawInput && !run.delegatedPrompt) {
      const meta = extractSubagentMeta(input.rawInput);
      run = {
        ...run,
        agentType: meta.agentType || run.agentType,
        delegatedPrompt: meta.delegatedPrompt || run.delegatedPrompt,
      };
    }
    run = applySubagentToolUpdate(run, {
      status: input.status,
      content: input.content,
      rawOutput: input.rawOutput,
      now: input.now,
    });
    this.runs.set(input.toolCallId, run);
    return run;
  }

  replaceAll(runs: SubagentRun[]): void {
    this.runs.clear();
    for (const r of runs) {
      this.runs.set(r.subagentId, r);
    }
  }
}

function appendStreamChunk(run: SubagentRun, chunk: string): void {
  const trimmed = chunk.trim();
  if (!trimmed) return;
  run.streamLines.push(trimmed);
  // Keep stream bounded.
  if (run.streamLines.length > 400) {
    run.streamLines = run.streamLines.slice(-400);
  }
  // Nested step lines: "- Read foo", "Ran bash", tool-looking prefixes
  for (const line of trimmed.split(/\r?\n/)) {
    const step = parseNestedStepLine(line);
    if (step) {
      run.subSteps.push(step);
      if (run.subSteps.length > 200) {
        run.subSteps = run.subSteps.slice(-200);
      }
    }
  }
  // Accumulate markdown-ish output (skip pure progress ticks).
  if (!/^\s*(\.|…|\.\.\.)\s*$/.test(trimmed) && trimmed.length > 2) {
    run.outputMarkdown = run.outputMarkdown
      ? `${run.outputMarkdown}\n\n${trimmed}`
      : trimmed;
    if (run.outputMarkdown.length > 200_000) {
      run.outputMarkdown = run.outputMarkdown.slice(-200_000);
    }
  }
}

function parseNestedStepLine(line: string): SubagentSubStep | undefined {
  const t = line.trim();
  if (!t || t.length < 3) return undefined;
  if (/^(read|reading)\b/i.test(t) || /\bread\s+\S+/i.test(t)) {
    return {
      id: `s-${hashId(t)}`,
      kind: 'read',
      label: truncate(t, 160),
      status: 'done',
    };
  }
  if (/^(edit|write|writing|edited)\b/i.test(t)) {
    return {
      id: `s-${hashId(t)}`,
      kind: 'edit',
      label: truncate(t, 160),
      status: 'done',
    };
  }
  if (/^(ran|bash|shell|command|exec)\b/i.test(t) || /^\$\s+/.test(t)) {
    return {
      id: `s-${hashId(t)}`,
      kind: 'command',
      label: truncate(t, 160),
      status: 'done',
    };
  }
  if (/^(tool|using|calling)\b/i.test(t)) {
    return {
      id: `s-${hashId(t)}`,
      kind: 'tool',
      label: truncate(t, 160),
      status: 'done',
    };
  }
  return undefined;
}

function countProgressSteps(run: SubagentRun): number {
  return run.streamLines.length;
}

function collectTextChunks(...parts: unknown[]): string[] {
  const out: string[] = [];
  for (const part of parts) {
    if (part == null) continue;
    if (typeof part === 'string') {
      if (part.trim()) out.push(part);
      continue;
    }
    if (Array.isArray(part)) {
      for (const item of part) {
        out.push(...collectTextChunks(item));
      }
      continue;
    }
    if (typeof part === 'object') {
      const rec = part as Record<string, unknown>;
      const type = String(rec.type || '').toLowerCase();
      if (type === 'text' || type === 'output' || type === 'content') {
        const text = String(rec.text ?? rec.content ?? rec.output ?? '');
        if (text.trim()) out.push(text);
      } else if (rec.text != null) {
        const text = String(rec.text);
        if (text.trim()) out.push(text);
      } else if (rec.content != null) {
        out.push(...collectTextChunks(rec.content));
      }
    }
  }
  return out;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  return value as Record<string, unknown>;
}

function truncate(text: string, max: number): string {
  const t = text.replace(/\s+/g, ' ').trim();
  if (t.length <= max) return t;
  return `${t.slice(0, Math.max(0, max - 1))}…`;
}

function formatDuration(ms: number): string {
  const sec = Math.max(0, Math.round(ms / 1000));
  if (sec < 60) return `${sec}s`;
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return s ? `${m}m ${s}s` : `${m}m`;
}

function hashId(text: string): string {
  let h = 0;
  for (let i = 0; i < text.length; i++) {
    h = (h * 31 + text.charCodeAt(i)) | 0;
  }
  return Math.abs(h).toString(36);
}
