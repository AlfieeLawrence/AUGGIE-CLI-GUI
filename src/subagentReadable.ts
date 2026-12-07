/**
 * Human-readable normalizer for ACP ToolCallContent / rawOutput payloads.
 * Never emits `[object Object]` — always extracts text, formats diffs, or JSON.
 */
import type { StepStatus } from './types';

export type SubagentSubStep = {
  id: string;
  kind: 'tool' | 'read' | 'edit' | 'command' | 'text' | 'other';
  label: string;
  status: StepStatus;
  at?: string;
};

export type ReadableSubagentExtract = {
  /** Ordered plain-text / markdown chunks suitable for stream display. */
  texts: string[];
  /** Best aggregated Markdown for the Inspector output pane. */
  markdown: string;
  /** Intermediate tool actions as clean single-line steps. */
  steps: SubagentSubStep[];
};

const TEXT_KEYS = [
  'text',
  'message',
  'output',
  'result',
  'summary',
  'content',
  'body',
  'value',
  'prompt',
  'title',
  'label',
  'description',
] as const;

const NEST_KEYS = [
  'content',
  'message',
  'output',
  'result',
  'summary',
  'steps',
  'toolCalls',
  'tool_calls',
  'items',
  'parts',
  'children',
  'data',
] as const;

/** Public entry — normalize any ACP content / rawOutput payload. */
export function extractReadableSubagentText(payload: unknown): ReadableSubagentExtract {
  const texts: string[] = [];
  const steps: SubagentSubStep[] = [];
  const seenStep = new Set<string>();
  walk(payload, texts, steps, seenStep, 0);

  const uniqueTexts = dedupeAdjacent(texts.map((t) => t.trim()).filter(Boolean));
  const markdown = uniqueTexts.join('\n\n').trim();
  return { texts: uniqueTexts, markdown, steps };
}

function walk(
  value: unknown,
  texts: string[],
  steps: SubagentSubStep[],
  seenStep: Set<string>,
  depth: number,
): void {
  if (value == null || depth > 12) return;

  if (typeof value === 'string') {
    pushText(value, texts, steps, seenStep);
    return;
  }
  if (typeof value === 'number' || typeof value === 'boolean') {
    texts.push(String(value));
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) walk(item, texts, steps, seenStep, depth + 1);
    return;
  }
  if (typeof value !== 'object') return;

  const rec = value as Record<string, unknown>;
  const type = typeof rec.type === 'string' ? rec.type.toLowerCase() : '';

  // ACP session metadata — never render.
  if (type === 'session') return;

  // Diff → file-change step only.
  if (type === 'diff') {
    const path = readableString(rec.path) || readableString(rec.file) || 'file';
    const label = `Edited ${basename(path)}`;
    pushStep(steps, seenStep, {
      id: `diff-${hashId(path)}`,
      kind: 'edit',
      label,
      status: 'done',
    });
    return;
  }

  // { type: "text", text } or { type: "content", content: { type: "text", text } }
  if (type === 'text' || type === 'output') {
    const text = readableString(rec.text) ?? readableString(rec.output);
    if (text) pushText(text, texts, steps, seenStep);
    else if (rec.content != null) walk(rec.content, texts, steps, seenStep, depth + 1);
    return;
  }

  if (type === 'content') {
    // Nested content wrapper — prefer .content then .text
    if (rec.content != null) {
      walk(rec.content, texts, steps, seenStep, depth + 1);
      return;
    }
    const text = readableString(rec.text);
    if (text) pushText(text, texts, steps, seenStep);
    return;
  }

  // Prefer known text fields when they are strings.
  let foundText = false;
  for (const key of TEXT_KEYS) {
    const v = rec[key];
    if (typeof v === 'string' && v.trim()) {
      pushText(v, texts, steps, seenStep);
      foundText = true;
      break;
    }
  }

  // Nested structured fields.
  let nested = false;
  for (const key of NEST_KEYS) {
    if (rec[key] != null && typeof rec[key] !== 'string') {
      walk(rec[key], texts, steps, seenStep, depth + 1);
      nested = true;
    }
  }

  // Unknown structured object with no extractable text → pretty JSON (never String(obj)).
  if (!foundText && !nested && Object.keys(rec).length > 0) {
    // Skip empty-ish metadata objects.
    const keys = Object.keys(rec);
    if (keys.every((k) => /^(id|sessionId|session_id|type|status|kind)$/i.test(k))) {
      return;
    }
    try {
      const json = JSON.stringify(rec, null, 2);
      if (json && json !== '{}' && json !== '[]') {
        texts.push('```json\n' + json + '\n```');
      }
    } catch {
      // ignore unstringifiable
    }
  }
}

function pushText(
  text: string,
  texts: string[],
  steps: SubagentSubStep[],
  seenStep: Set<string>,
): void {
  const trimmed = text.trim();
  if (!trimmed) return;
  // Never allow the classic bad cast to leak.
  if (trimmed === '[object Object]') return;
  texts.push(trimmed);
  for (const line of trimmed.split(/\r?\n/)) {
    const step = parseNestedStepLine(line.trim());
    if (step) pushStep(steps, seenStep, step);
  }
}

function pushStep(
  steps: SubagentSubStep[],
  seen: Set<string>,
  step: SubagentSubStep,
): void {
  const key = `${step.kind}:${step.label}`;
  if (seen.has(key)) return;
  seen.add(key);
  steps.push(step);
}

function parseNestedStepLine(t: string): SubagentSubStep | undefined {
  if (!t || t.length < 3) return undefined;
  if (/^(read|reading)\b/i.test(t) || /\bread\s+\S+/i.test(t)) {
    return { id: `s-${hashId(t)}`, kind: 'read', label: truncate(t, 160), status: 'done' };
  }
  if (/^(edit|write|writing|edited)\b/i.test(t)) {
    return { id: `s-${hashId(t)}`, kind: 'edit', label: truncate(t, 160), status: 'done' };
  }
  if (/^(ran|bash|shell|command|exec)\b/i.test(t) || /^\$\s+/.test(t)) {
    return { id: `s-${hashId(t)}`, kind: 'command', label: truncate(t, 160), status: 'done' };
  }
  if (/^(tool|using|calling)\b/i.test(t)) {
    return { id: `s-${hashId(t)}`, kind: 'tool', label: truncate(t, 160), status: 'done' };
  }
  return undefined;
}

/** Safe string from unknown — never String(object). */
export function readableString(value: unknown): string | undefined {
  if (typeof value === 'string') {
    const t = value.trim();
    return t && t !== '[object Object]' ? value : undefined;
  }
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return undefined;
}

function dedupeAdjacent(items: string[]): string[] {
  const out: string[] = [];
  for (const item of items) {
    if (out.length && out[out.length - 1] === item) continue;
    out.push(item);
  }
  return out;
}

function basename(p: string): string {
  const norm = String(p || '').replace(/\\/g, '/');
  const parts = norm.split('/');
  return parts[parts.length - 1] || norm || 'file';
}

function truncate(text: string, max: number): string {
  const t = text.replace(/\s+/g, ' ').trim();
  if (t.length <= max) return t;
  return `${t.slice(0, Math.max(0, max - 1))}…`;
}

function hashId(text: string): string {
  let h = 0;
  for (let i = 0; i < text.length; i++) {
    h = (h * 31 + text.charCodeAt(i)) | 0;
  }
  return Math.abs(h).toString(36);
}
