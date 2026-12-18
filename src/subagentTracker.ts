/**
 * Pure subagent run tracker — captures ACP `agent` tool_call streams and
 * reconstructs historical runs from Pi `.jsonl` (no custom harness).
 */
import {
  isBoilerplateAgentLine,
  parseBackgroundAgentLaunch,
} from './backgroundAgent';
import {
  extractReadableSubagentText,
  readableString,
  type SubagentSubStep,
} from './subagentReadable';

export type { SubagentSubStep } from './subagentReadable';
export { extractReadableSubagentText } from './subagentReadable';

export type SubagentRunStatus = 'running' | 'completed' | 'failed';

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
  /**
   * When Assisted (ask-user) blocks write/shell inside a subagent that cannot
   * prompt over ACP — shown in Inspector + step subtitle.
   */
  permissionHint?: string;
  /** Spawn returned immediately; the child keeps running against `outputFile`. */
  background?: {
    agentId: string;
    description: string;
    outputFile?: string;
  };
  /** Set once a result or output file records a terminal state. */
  backgroundSealed?: boolean;
};

/** Concise banner when subagent write/shell is denied under Assisted. */
export const SUBAGENT_ASSISTED_TOOL_HINT =
  'Write/shell tools require Autopilot or allow rules for subagents';

/** Detect Assisted / ask-user denial of edit|write|bash inside subagent output. */
export function detectSubagentAssistedDenial(text: string): boolean {
  const hay = String(text || '').toLowerCase();
  if (!hay) return false;
  const toolHit = /\b(edit|write|bash|shell|terminal)\b/.test(hay);
  if (!toolHit) return false;
  return (
    /ask[- ]?user/.test(hay) ||
    /assisted/.test(hay) ||
    /permission\s*(denied|required|needed)/.test(hay) ||
    /requires?\s+approval/.test(hay) ||
    /cannot\s+prompt/.test(hay) ||
    /user\s+approval/.test(hay) ||
    /tool\s+denied/.test(hay)
  );
}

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
    readableString(raw.subagent_type) ||
    readableString(raw.subagentType) ||
    readableString(raw.agent_type) ||
    readableString(raw.agentType) ||
    readableString(raw.agent) ||
    readableString(raw.name) ||
    'general-purpose';
  const delegatedPrompt =
    readableString(raw.prompt) ||
    readableString(raw.task) ||
    readableString(raw.instruction) ||
    readableString(raw.description) ||
    '';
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
    rawInput?: unknown;
    now?: number;
  },
): SubagentRun {
  const next: SubagentRun = {
    ...run,
    streamLines: run.streamLines.slice(),
    subSteps: run.subSteps.slice(),
  };

  // ACP `tool_call_update.content` replaces the content array on each tick —
  // rebuild from the latest snapshot instead of appending duplicates.
  if (update.content != null) {
    const extracted = extractReadableSubagentText(update.content);
    next.streamLines = extracted.texts.slice(-400);
    next.subSteps = extracted.steps.slice(-200);
    next.outputMarkdown = extracted.markdown.slice(-200_000);
    if (extracted.texts.length) {
      const last = extracted.texts[extracted.texts.length - 1]!;
      next.latestLine = truncate(
        last.split(/\r?\n/).filter(Boolean).pop() || next.latestLine || '',
        100,
      );
    }
  }

  // Final rawOutput often carries the report; merge without re-appending content.
  if (update.rawOutput != null) {
    const extracted = extractReadableSubagentText(update.rawOutput);
    if (extracted.markdown) {
      // Prefer rawOutput as the authoritative final markdown when present.
      next.outputMarkdown = extracted.markdown.slice(-200_000);
    }
    for (const step of extracted.steps) {
      if (!next.subSteps.some((s) => s.kind === step.kind && s.label === step.label)) {
        next.subSteps.push(step);
      }
    }
    if (extracted.texts.length) {
      const last = extracted.texts[extracted.texts.length - 1]!;
      next.latestLine = truncate(
        last.split(/\r?\n/).filter(Boolean).pop() || next.latestLine || '',
        100,
      );
      // Keep a compact stream trail of final output lines (deduped).
      for (const t of extracted.texts) {
        if (!next.streamLines.includes(t)) next.streamLines.push(t);
      }
      if (next.streamLines.length > 400) {
        next.streamLines = next.streamLines.slice(-400);
      }
    }
  }

  const statusRaw = String(update.status || '').toLowerCase();
  if (/fail|error|cancel/.test(statusRaw)) {
    next.status = 'failed';
    next.completedAt = update.now ?? Date.now();
  } else if (/complete|done|success/.test(statusRaw)) {
    next.status = 'completed';
    next.completedAt = update.now ?? Date.now();
  }

  const probe = [
    next.outputMarkdown,
    next.latestLine,
    ...next.streamLines.slice(-20),
    ...next.subSteps.map((s) => s.label),
  ].join('\n');
  if (detectSubagentAssistedDenial(probe)) {
    next.permissionHint = SUBAGENT_ASSISTED_TOOL_HINT;
    if (next.status === 'failed' || /fail|error|denied/.test(probe.toLowerCase())) {
      next.latestLine = SUBAGENT_ASSISTED_TOOL_HINT;
    }
  }

  const launchText = [next.outputMarkdown, ...next.streamLines].join('\n');
  const launch = parseBackgroundAgentLaunch(launchText, update.rawInput);
  if (launch) {
    next.background = {
      agentId: launch.agentId || run.background?.agentId || '',
      description: launch.description || run.background?.description || run.delegatedPrompt,
      outputFile: launch.outputFile || run.background?.outputFile,
    };
  } else if (run.background) {
    next.background = run.background;
  }

  if (run.backgroundSealed) {
    next.backgroundSealed = true;
    next.background = run.background ?? next.background;
    next.status = run.status;
    next.completedAt = run.completedAt;
    return next;
  }

  const backgroundLaunch =
    Boolean(next.background?.agentId || next.background?.outputFile) ||
    /agent started in background/i.test(launchText);
  if (backgroundLaunch) {
    next.status = 'running';
    next.completedAt = undefined;
    const label = next.background?.description || next.delegatedPrompt;
    if (label && !isBoilerplateAgentLine(label)) {
      next.latestLine = truncate(label, 100);
    }
  } else if (next.latestLine && isBoilerplateAgentLine(next.latestLine)) {
    const better = next.delegatedPrompt;
    if (better && !isBoilerplateAgentLine(better)) next.latestLine = truncate(better, 100);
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
  const summary = run.permissionHint
    ? truncate(run.permissionHint, 64)
    : stepCount > 0
      ? `${stepCount} step${stepCount === 1 ? '' : 's'}`
      : run.status === 'failed'
        ? 'failed'
        : 'done';
  return {
    text: `Agent (${run.agentType}) · ${summary} · ${elapsed}`,
    tooltip: run.permissionHint || 'Click to inspect subagent history',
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
      rawInput: input.rawInput,
      now: input.now,
    });
    this.runs.set(input.toolCallId, run);
    return run;
  }

  completeByBackgroundAgentId(
    agentId: string,
    status: 'completed' | 'failed',
    now = Date.now(),
  ): SubagentRun | undefined {
    for (const [id, run] of this.runs) {
      if (run.background?.agentId !== agentId) continue;
      if (run.backgroundSealed && run.status !== 'running') return run;
      const next: SubagentRun = {
        ...run,
        status,
        completedAt: run.completedAt ?? now,
        backgroundSealed: true,
        latestLine: run.background?.description || run.latestLine,
      };
      this.runs.set(id, next);
      return next;
    }
    return undefined;
  }

  replaceAll(runs: SubagentRun[]): void {
    this.runs.clear();
    for (const r of runs) {
      this.runs.set(r.subagentId, r);
    }
  }
}

function countProgressSteps(run: SubagentRun): number {
  return run.streamLines.length;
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
