/**
 * Per-session ACP toolCall merge cache.
 * `session/request_permission` often sends a sparse ToolCallUpdate (toolCallId only);
 * title/kind/rawInput/locations/content arrive earlier via session/update tool_call*.
 */

export interface MergedToolCall {
  toolCallId: string;
  title?: string;
  name?: string;
  kind?: string;
  status?: string;
  rawInput?: unknown;
  locations?: unknown;
  content?: unknown;
  _meta?: unknown;
}

function isEmptyValue(value: unknown): boolean {
  if (value == null) {
    return true;
  }
  if (typeof value === 'string') {
    return !value.trim();
  }
  if (Array.isArray(value)) {
    return value.length === 0;
  }
  if (typeof value === 'object') {
    return Object.keys(value as object).length === 0;
  }
  return false;
}

function pickNonEmptyString(...values: unknown[]): string | undefined {
  for (const v of values) {
    if (typeof v === 'string' && v.trim()) {
      return v.trim();
    }
  }
  return undefined;
}

function isGenericMcpLabel(value: string | undefined): boolean {
  const v = String(value || '').trim().toLowerCase();
  if (!v) return true;
  if (/^(tool|execute-tool|execute_tool|mcp|mcp-tool|mcp_tool)$/i.test(v)) return true;
  if (/^run mcp tool:\s*execute[-_ ]?tool$/i.test(v)) return true;
  if (/execute[-_ ]?tool/i.test(v) && !/[·/:|]/.test(v)) return true;
  return false;
}

/** Keep a specific cached label when the patch is a generic execute-tool echo. */
function preferRicherLabel(
  existing: string | undefined,
  incoming: string | undefined,
): string | undefined {
  const a = existing?.trim();
  const b = incoming?.trim();
  if (!b) return a;
  if (!a) return b;
  if (isGenericMcpLabel(b) && !isGenericMcpLabel(a)) return a;
  if (isGenericMcpLabel(a) && !isGenericMcpLabel(b)) return b;
  return b;
}

/**
 * Merge toolCall fields without letting empty/undefined patches wipe populated values.
 */
export function mergeToolCallFields(
  existing: MergedToolCall | undefined,
  patch: Record<string, unknown> | undefined,
): MergedToolCall {
  const toolCallId =
    pickNonEmptyString(
      patch?.toolCallId,
      patch?.toolCallID,
      existing?.toolCallId,
    ) || '';

  const next: MergedToolCall = {
    toolCallId,
    title: existing?.title,
    name: existing?.name,
    kind: existing?.kind,
    status: existing?.status,
    rawInput: existing?.rawInput,
    locations: existing?.locations,
    content: existing?.content,
    _meta: existing?._meta,
  };

  if (!patch) {
    return next;
  }

  const title = pickNonEmptyString(patch.title);
  if (title) {
    // Don't let sparse permission titles ("Run MCP tool: execute-tool") wipe a richer cached title.
    next.title = preferRicherLabel(next.title, title);
  }
  const name = pickNonEmptyString(patch.name);
  if (name) {
    next.name = preferRicherLabel(next.name, name);
  }
  const kind = pickNonEmptyString(patch.kind);
  if (kind) {
    next.kind = preferRicherLabel(next.kind, kind);
  }
  const status = pickNonEmptyString(patch.status);
  if (status) {
    next.status = status;
  }
  if (!isEmptyValue(patch.rawInput)) {
    next.rawInput = patch.rawInput;
  }
  if (!isEmptyValue(patch.locations)) {
    next.locations = patch.locations;
  }
  if (!isEmptyValue(patch.content)) {
    next.content = patch.content;
  }
  if (!isEmptyValue(patch._meta)) {
    // Shallow-merge meta objects so later updates enrich rather than replace.
    if (
      next._meta &&
      typeof next._meta === 'object' &&
      !Array.isArray(next._meta) &&
      typeof patch._meta === 'object' &&
      !Array.isArray(patch._meta)
    ) {
      next._meta = { ...(next._meta as object), ...(patch._meta as object) };
    } else {
      next._meta = patch._meta;
    }
  }

  return next;
}

export class ToolCallCache {
  private readonly byId = new Map<string, MergedToolCall>();

  upsert(patch: Record<string, unknown>): MergedToolCall | undefined {
    const id = pickNonEmptyString(patch.toolCallId, patch.toolCallID);
    if (!id) {
      return undefined;
    }
    const merged = mergeToolCallFields(this.byId.get(id), { ...patch, toolCallId: id });
    this.byId.set(id, merged);
    return merged;
  }

  get(toolCallId: string | undefined): MergedToolCall | undefined {
    const id = toolCallId?.trim();
    if (!id) {
      return undefined;
    }
    return this.byId.get(id);
  }

  /** Merge a sparse permission toolCall with any cached earlier update. */
  mergeForPermission(toolCall: Record<string, unknown> | undefined): MergedToolCall {
    const id = pickNonEmptyString(toolCall?.toolCallId, toolCall?.toolCallID);
    const cached = id ? this.byId.get(id) : undefined;
    const merged = mergeToolCallFields(cached, toolCall);
    if (merged.toolCallId) {
      this.byId.set(merged.toolCallId, merged);
    }
    return merged;
  }

  clear(): void {
    this.byId.clear();
  }

  get size(): number {
    return this.byId.size;
  }
}
