/**
 * Background sub-agent launch parsing and readable output formatting.
 * The spawn tool call returns immediately; the agent itself stays `running`
 * until a later result or the output file records a terminal state.
 */

export interface BackgroundLaunchMeta {
  agentId: string;
  description: string;
  outputFile?: string;
}

export interface BackgroundAgentRecord {
  id: string;
  description: string;
  outputFile?: string;
  startedAt: number;
  finishedAt?: number;
  status: 'running' | 'completed' | 'failed';
}

const BOILERPLATE_RE = /do not duplicate this agent'?s work/i;

export function isBoilerplateAgentLine(line: string): boolean {
  const text = String(line || '').replace(/\s+/g, ' ').trim();
  if (!text) return false;
  if (BOILERPLATE_RE.test(text)) return true;
  if (/^agent started in background\.?$/i.test(text)) return true;
  return false;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  return value as Record<string, unknown>;
}

function stringField(raw: Record<string, unknown> | undefined, keys: string[]): string {
  if (!raw) return '';
  for (const key of keys) {
    const value = raw[key];
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return '';
}

function matchField(text: string, re: RegExp): string {
  const match = text.match(re);
  return match?.[1]?.trim() || '';
}

export function parseBackgroundAgentLaunch(
  text: string,
  rawInput?: unknown,
): BackgroundLaunchMeta | undefined {
  const hay = String(text || '');
  const raw = asRecord(rawInput);
  const started = /agent started in background/i.test(hay);
  const agentId =
    matchField(hay, /agent\s*id\s*:\s*([^\s]+)/i) ||
    stringField(raw, ['agentId', 'agent_id', 'subagentId', 'subagent_id']);
  const description = firstUsefulLine(
    matchField(hay, /description\s*:\s*(.+)$/im) ||
      stringField(raw, ['description', 'prompt', 'task']),
  );
  const outputFile =
    matchField(hay, /output\s*file\s*:\s*(\S+)/i) ||
    stringField(raw, ['outputFile', 'output_file', 'outputPath', 'output_path']);
  if (!started && !(agentId && outputFile)) return undefined;
  if (!agentId && !description && !outputFile) return undefined;
  return {
    agentId,
    description,
    outputFile: outputFile || undefined,
  };
}

function firstUsefulLine(text: string): string {
  for (const line of String(text || '').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || isBoilerplateAgentLine(trimmed)) continue;
    if (/^(agent\s*id|output\s*file)\s*:/i.test(trimmed)) continue;
    return trimmed;
  }
  return '';
}

/** Inline Agent row label — description, never the boilerplate footer. */
export function agentInlineLabel(step: {
  label?: string;
  subagent?: { latestLine?: string; description?: string };
}): string {
  const candidates = [step.subagent?.description, step.subagent?.latestLine, step.label];
  for (const candidate of candidates) {
    const line = firstUsefulLine(String(candidate || ''));
    if (!line || isBoilerplateAgentLine(line)) continue;
    return line.length > 96 ? `${line.slice(0, 95)}…` : line;
  }
  return 'Agent';
}

export function parseSubagentResultCall(input: {
  name?: string;
  title?: string;
  rawInput?: unknown;
  rawOutput?: unknown;
  status?: string;
}): { agentId: string; status: 'completed' | 'failed' } | undefined {
  const name = `${input.name || ''} ${input.title || ''}`;
  if (!/get[-_\s]?subagent[-_\s]?result/i.test(name)) return undefined;
  const raw = asRecord(input.rawInput);
  const outputText =
    typeof input.rawOutput === 'string'
      ? input.rawOutput
      : input.rawOutput != null
        ? JSON.stringify(input.rawOutput)
        : '';
  const agentId =
    stringField(raw, ['agentId', 'agent_id', 'id', 'subagentId', 'subagent_id']) ||
    matchField(outputText, /agent\s*id\s*:\s*([^\s"]+)/i);
  if (!agentId) return undefined;
  const explicit = detectExplicitTerminalState(outputText);
  if (explicit) return { agentId, status: explicit };
  const status = String(input.status || '').toLowerCase();
  if (/fail|error|cancel/.test(status)) return { agentId, status: 'failed' };
  return { agentId, status: 'completed' };
}

/** Explicit terminal state only — a log line that mentions "error" is not enough. */
export function detectExplicitTerminalState(
  text: string,
): 'completed' | 'failed' | undefined {
  const trimmed = String(text || '').trim();
  if (!trimmed) return undefined;
  if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
    try {
      const obj = JSON.parse(trimmed) as Record<string, unknown>;
      const raw = String(obj.status ?? obj.state ?? '').trim().toLowerCase();
      if (/^(completed|complete|done|success|succeeded)$/.test(raw)) return 'completed';
      if (/^(failed|error|errored|cancelled|canceled)$/.test(raw)) return 'failed';
      return undefined;
    } catch {
      return undefined;
    }
  }
  if (/^\s*(?:status|state)\s*[:=]\s*(completed|complete|done|success|succeeded)\s*$/i.test(trimmed)) {
    return 'completed';
  }
  if (/^\s*(?:status|state)\s*[:=]\s*(failed|error|errored|cancelled|canceled)\s*$/i.test(trimmed)) {
    return 'failed';
  }
  return undefined;
}

export function detectOutputTerminalState(fileText: string): 'completed' | 'failed' | undefined {
  const lines = String(fileText || '').split(/\r?\n/).slice(-30);
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const hit = detectExplicitTerminalState(lines[i] || '');
    if (hit) return hit;
  }
  return undefined;
}

export function formatMaybeJsonlLine(line: string): string {
  const trimmed = line.trim();
  if (!trimmed.startsWith('{') || !trimmed.endsWith('}')) return line;
  try {
    const obj = JSON.parse(trimmed) as Record<string, unknown>;
    const text =
      typeof obj.text === 'string'
        ? obj.text
        : typeof obj.message === 'string'
          ? obj.message
          : typeof obj.content === 'string'
            ? obj.content
            : '';
    const name =
      typeof obj.name === 'string'
        ? obj.name
        : typeof obj.tool === 'string'
          ? obj.tool
          : '';
    const type =
      typeof obj.type === 'string' ? obj.type : typeof obj.kind === 'string' ? obj.kind : '';
    if (text.trim()) return name ? `${name}: ${text.trim()}` : text.trim();
    if (name && type) return `${type} · ${name}`;
    if (name) return name;
    if (type) return type;
    return line;
  } catch {
    return line;
  }
}

/** Format JSONL progress lines; leave plain text untouched. */
export function formatAgentOutput(text: string): string {
  const lines = String(text || '').split('\n');
  return lines
    .map((line, index) => {
      const isLast = index === lines.length - 1;
      if (isLast && line.trim().startsWith('{') && !line.trim().endsWith('}')) return line;
      return formatMaybeJsonlLine(line);
    })
    .join('\n');
}
