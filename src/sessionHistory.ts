/**
 * Tree-aware Pi `.jsonl` v3 transcript loader for Auggie CLI 1.2.3.
 * Walks the active leaf via parentId so the sidebar matches the TUI branch.
 */
import * as fs from 'fs';
import type { StepSummary } from './stepSummary';
import { sanitizeStepSummary } from './stepSummary';
import { findSessionJsonlPath } from './sessionTelemetry';
import type { ThreadMessage } from './threadStore';
import type { StepStatus } from './types';

export type JsonlFileStat = {
  path: string;
  mtimeMs: number;
  size: number;
};

export type JsonlEntry = {
  type: string;
  id?: string;
  parentId?: string | null;
  timestamp?: string;
  raw: Record<string, unknown>;
};

export type ParsedSessionTranscript = {
  sessionId?: string;
  leafId?: string;
  entries: JsonlEntry[];
  /** Active branch root→leaf (includes non-message nodes). */
  branch: JsonlEntry[];
  messages: ThreadMessage[];
  jsonlPath: string;
  stat: JsonlFileStat;
};

export function parseJsonlEntries(jsonlText: string): JsonlEntry[] {
  const out: JsonlEntry[] = [];
  for (const line of jsonlText.split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const raw = JSON.parse(line) as Record<string, unknown>;
      const type = String(raw.type ?? raw.event ?? '').toLowerCase();
      const id = raw.id != null ? String(raw.id) : undefined;
      const parentId =
        raw.parentId === null
          ? null
          : raw.parentId != null
            ? String(raw.parentId)
            : raw.parent_id != null
              ? String(raw.parent_id)
              : undefined;
      out.push({
        type,
        id,
        parentId,
        timestamp: raw.timestamp != null ? String(raw.timestamp) : undefined,
        raw,
      });
    } catch {
      // skip corrupt lines
    }
  }
  return out;
}

/**
 * Build id→entry map and walk from the latest valid entry (active leaf)
 * backward via parentId to the root, then reverse → active branch.
 */
export function selectActiveBranch(entries: JsonlEntry[]): {
  leafId?: string;
  branch: JsonlEntry[];
} {
  const byId = new Map<string, JsonlEntry>();
  for (const entry of entries) {
    if (entry.id) byId.set(entry.id, entry);
  }

  // Latest file entry with an id is the active leaf (CLI appends to the tip).
  let leaf: JsonlEntry | undefined;
  for (let i = entries.length - 1; i >= 0; i--) {
    const e = entries[i]!;
    if (e.id) {
      leaf = e;
      break;
    }
  }
  if (!leaf?.id) {
    return { branch: entries.filter((e) => e.type === 'message' || e.type === 'compaction') };
  }

  const chain: JsonlEntry[] = [];
  const seen = new Set<string>();
  let cur: JsonlEntry | undefined = leaf;
  while (cur) {
    if (cur.id) {
      if (seen.has(cur.id)) break;
      seen.add(cur.id);
    }
    chain.push(cur);
    const pid = cur.parentId;
    if (pid == null || pid === '') break;
    cur = byId.get(String(pid));
  }
  chain.reverse();
  return { leafId: leaf.id, branch: chain };
}

function contentBlocks(message: Record<string, unknown>): Array<Record<string, unknown>> {
  const content = message.content;
  if (typeof content === 'string') {
    return [{ type: 'text', text: content }];
  }
  if (Array.isArray(content)) {
    return content.filter((b): b is Record<string, unknown> => Boolean(b) && typeof b === 'object');
  }
  return [];
}

function textFromBlocks(blocks: Array<Record<string, unknown>>): string {
  return blocks
    .filter((b) => String(b.type || '').toLowerCase() === 'text')
    .map((b) => String(b.text ?? b.content ?? ''))
    .filter(Boolean)
    .join('\n\n')
    .trim();
}

function isToolCallBlock(b: Record<string, unknown>): boolean {
  return /^(toolcall|tool_call|tooluse|tool_use)$/.test(String(b.type || '').toLowerCase());
}

/**
 * Split an assistant entry's content blocks into intermediate narration notes
 * (text emitted before/between tool calls) and the final answer segment
 * (text after the last tool call). Mirrors the live ACP segmentation so a
 * rehydrated transcript renders the same collapsed activity block.
 */
export function splitNarrationAroundTools(
  blocks: Array<Record<string, unknown>>,
): { notes: Array<{ text: string; beforeCallId?: string }>; finalText: string } {
  const notes: Array<{ text: string; beforeCallId?: string }> = [];
  const pending: string[] = [];
  const toolCallIdOf = (b: Record<string, unknown>): string | undefined => {
    const id = String(b.id ?? b.toolCallId ?? b.tool_call_id ?? b.callId ?? '').trim();
    return id || undefined;
  };
  for (const b of blocks) {
    if (isToolCallBlock(b)) {
      // Narration buffered so far precedes THIS tool call.
      const text = pending.join('\n\n').trim();
      pending.length = 0;
      if (text) {
        const beforeCallId = toolCallIdOf(b);
        notes.push({ text, ...(beforeCallId ? { beforeCallId } : {}) });
      }
      continue;
    }
    if (String(b.type || '').toLowerCase() === 'text') {
      const text = String(b.text ?? b.content ?? '');
      if (text) pending.push(text);
    }
  }
  const finalText = pending.join('\n\n').trim();
  return { notes, finalText };
}

function toolCallsFromBlocks(blocks: Array<Record<string, unknown>>): Array<{
  id: string;
  name: string;
  label: string;
  path?: string;
  command?: string;
}> {
  const out: Array<{ id: string; name: string; label: string; path?: string; command?: string }> =
    [];
  for (const b of blocks) {
    const type = String(b.type || '').toLowerCase();
    if (!/^(toolcall|tool_call|tooluse|tool_use)$/.test(type)) continue;
    const id = String(b.id ?? b.toolCallId ?? b.tool_call_id ?? b.callId ?? '').trim();
    const name = String(b.name ?? b.toolName ?? b.tool_name ?? 'tool').trim() || 'tool';
    const input =
      b.input && typeof b.input === 'object'
        ? (b.input as Record<string, unknown>)
        : b.arguments && typeof b.arguments === 'object'
          ? (b.arguments as Record<string, unknown>)
          : undefined;
    const pathVal =
      input && (input.path != null || input.filePath != null || input.file != null)
        ? String(input.path ?? input.filePath ?? input.file)
        : undefined;
    const command =
      input && (input.command != null || input.cmd != null)
        ? String(input.command ?? input.cmd)
        : undefined;
    out.push({
      id: id || `tool-${out.length}`,
      name,
      label: pathVal || command || name,
      path: pathVal,
      command,
    });
  }
  return out;
}

function messageRole(entry: JsonlEntry): string {
  const msg =
    entry.raw.message && typeof entry.raw.message === 'object'
      ? (entry.raw.message as Record<string, unknown>)
      : entry.raw;
  return String(msg.role ?? entry.raw.role ?? '').toLowerCase();
}

function messagePayload(entry: JsonlEntry): Record<string, unknown> {
  return entry.raw.message && typeof entry.raw.message === 'object'
    ? (entry.raw.message as Record<string, unknown>)
    : entry.raw;
}

/**
 * Convert the active branch into UI ThreadMessage[] (user/assistant only).
 * Tool-result nodes are folded into the preceding assistant's steps.
 */
export function branchToThreadMessages(branch: JsonlEntry[]): ThreadMessage[] {
  const messages: ThreadMessage[] = [];
  /** toolCallId → assistant message index */
  const toolOwner = new Map<string, number>();

  for (const entry of branch) {
    if (entry.type === 'compaction' || entry.type === 'compact') {
      messages.push({
        role: 'assistant',
        text: '— Context compacted —',
        turnId: `compaction-${entry.id || messages.length}`,
        at: entry.timestamp || new Date().toISOString(),
      });
      continue;
    }
    if (entry.type !== 'message') continue;

    const role = messageRole(entry);
    const payload = messagePayload(entry);
    const blocks = contentBlocks(payload);
    const at = entry.timestamp || new Date().toISOString();
    const turnId = entry.id || `msg-${messages.length}`;

    if (role === 'toolresult' || role === 'tool_result' || role === 'tool') {
      // Fold into prior assistant steps as completed.
      const toolId = String(
        payload.toolCallId ??
          payload.tool_call_id ??
          payload.callId ??
          (blocks[0] as { id?: unknown } | undefined)?.id ??
          '',
      ).trim();
      const ownerIdx = toolId ? toolOwner.get(toolId) : undefined;
      if (ownerIdx != null) {
        const owner = messages[ownerIdx];
        if (owner?.steps) {
          const done: StepStatus = 'done';
          owner.steps = owner.steps.map((s) =>
            s.callId === toolId ? { ...s, status: done } : s,
          );
        }
      }
      continue;
    }

    if (role === 'user') {
      const text = textFromBlocks(blocks);
      if (!text) continue;
      messages.push({ role: 'user', text, turnId, at });
      continue;
    }

    if (role === 'assistant') {
      const tools = toolCallsFromBlocks(blocks);
      let text = textFromBlocks(blocks);
      let activityNotes: import('./turnActivity').ActivityNoteEntry[] | undefined;
      if (tools.length) {
        const split = splitNarrationAroundTools(blocks);
        text = split.finalText || (split.notes.length ? '' : text);
        if (split.notes.length) activityNotes = split.notes;
      }
      const done: StepStatus = 'done';
      const steps: StepSummary[] = tools.map((t) =>
        sanitizeStepSummary({
          callId: t.id,
          status: done,
          label: t.label,
          command: t.command,
          path: t.path,
          kind: t.command ? 'command' : t.path ? 'read' : 'other',
        }),
      );
      const model = payload.model != null ? String(payload.model) : undefined;
      const msg: ThreadMessage = {
        role: 'assistant',
        text,
        turnId,
        at,
        model,
        steps: steps.length ? steps : undefined,
        ...(activityNotes ? { activityNotes } : {}),
      };
      const idx = messages.length;
      messages.push(msg);
      for (const t of tools) {
        toolOwner.set(t.id, idx);
      }
    }
  }

  return messages;
}

export function readJsonlStat(jsonlPath: string): JsonlFileStat | undefined {
  try {
    const st = fs.statSync(jsonlPath);
    return { path: jsonlPath, mtimeMs: st.mtimeMs, size: st.size };
  } catch {
    return undefined;
  }
}

export async function readJsonlStatAsync(jsonlPath: string): Promise<JsonlFileStat | undefined> {
  try {
    const st = await fs.promises.stat(jsonlPath);
    return { path: jsonlPath, mtimeMs: st.mtimeMs, size: st.size };
  } catch {
    return undefined;
  }
}

/** True when disk mtime/size differs from the last synced snapshot. */
export function jsonlStatDrifted(
  previous: { mtimeMs: number; size: number } | undefined,
  current: { mtimeMs: number; size: number } | undefined,
): boolean {
  if (!current) return false;
  if (!previous) return true;
  return previous.mtimeMs !== current.mtimeMs || previous.size !== current.size;
}

/**
 * Load the active-branch transcript for a session id from sessions-v2 / sessions.
 */
export function loadSessionTranscript(
  sessionId: string | undefined,
  options?: {
    homeDir?: string;
    readFile?: (p: string) => string;
    findJsonl?: typeof findSessionJsonlPath;
    statFile?: (p: string) => JsonlFileStat | undefined;
  },
): ParsedSessionTranscript | undefined {
  const id = sessionId?.trim();
  if (!id) return undefined;
  const find = options?.findJsonl ?? findSessionJsonlPath;
  const jsonlPath = find(id, { homeDir: options?.homeDir });
  if (!jsonlPath || !fs.existsSync(jsonlPath)) return undefined;

  const read = options?.readFile ?? ((p: string) => fs.readFileSync(p, 'utf8'));
  const statFn = options?.statFile ?? readJsonlStat;
  const stat = statFn(jsonlPath);
  if (!stat) return undefined;

  const entries = parseJsonlEntries(read(jsonlPath));
  const { leafId, branch } = selectActiveBranch(entries);
  const messages = branchToThreadMessages(branch);

  let headerSessionId: string | undefined;
  for (const e of entries) {
    if (e.type === 'session' && e.id) {
      headerSessionId = e.id;
      break;
    }
  }

  return {
    sessionId: headerSessionId || id,
    leafId,
    entries,
    branch,
    messages,
    jsonlPath,
    stat,
  };
}
