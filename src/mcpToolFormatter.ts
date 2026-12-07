/**
 * Pure MCP / execute-tool identity + display helpers (no vscode).
 * Parses nested ACP rawInput / content / titles so Approval cards and step
 * rail show the real server, tool, and arguments — never bare "MCP · tool".
 */

export type McpParam = { key: string; value: string };

export type McpToolIdentity = {
  /** MCP server id when known (e.g. playwright). */
  server?: string;
  /** Concrete tool name (e.g. browser_navigate). */
  tool: string;
  /**
   * Stable Auggie toolPermissions rule name.
   * Prefer `{tool}_{server}` when both exist; else `execute-tool:<tool>`.
   */
  ruleName: string;
  /**
   * Session allowlist key for "Allow similar".
   * `playwright:*` when server known; else `execute-tool:<tool>`.
   * Never keyed by the generic name `"tool"`.
   */
  sessionKey: string;
  /** Best single target arg for the step-rail pill. */
  primaryArg?: McpParam;
  /** Clean key/value preview rows (secrets already filtered by caller). */
  params: McpParam[];
};

/** Cached / permission toolCall fields we can correlate. */
export type ToolCallSnapshot = {
  toolCallId?: string;
  title?: string;
  name?: string;
  kind?: string;
  rawInput?: unknown;
  input?: unknown;
  arguments?: unknown;
  params?: unknown;
  content?: unknown;
  _meta?: unknown;
};

export type FormatMcpToolCallOptions = {
  /** Configured `mcpServers` keys from ~/.augment/settings.json (and merges). */
  mcpServers?: readonly string[];
  toolName?: string;
  title?: string;
  kind?: string;
};

const PRIMARY_KEYS = [
  'url',
  'uri',
  'href',
  'path',
  'file',
  'filename',
  'selector',
  'element',
  'ref',
  'query',
  'q',
  'text',
  'prompt',
  'name',
  'id',
  'channel',
  'repo',
  'sql',
] as const;

const META_TOOL_NAMES = new Set([
  'tool',
  'execute-tool',
  'execute_tool',
  'executetool',
  'mcp',
  'mcp-tool',
  'mcp_tool',
]);

function asRecord(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  return value as Record<string, unknown>;
}

function isGenericToolName(name: string | undefined): boolean {
  if (!name) return true;
  const n = name.trim().toLowerCase();
  if (!n) return true;
  if (META_TOOL_NAMES.has(n)) return true;
  if (/^execute[-_ ]?tool$/i.test(n)) return true;
  return false;
}

function isUsefulToolName(name: string | undefined): name is string {
  return Boolean(name && !isGenericToolName(name));
}

function pickString(rec: Record<string, unknown> | undefined, keys: string[]): string | undefined {
  if (!rec) return undefined;
  for (const key of keys) {
    const v = rec[key];
    if (typeof v === 'string' && v.trim()) return v.trim();
  }
  return undefined;
}

function flattenArgs(raw: unknown, depth = 0): Record<string, unknown> {
  if (depth > 5 || raw == null) return {};
  if (typeof raw === 'string') {
    try {
      return flattenArgs(JSON.parse(raw), depth + 1);
    } catch {
      return { value: raw };
    }
  }
  const rec = asRecord(raw);
  if (!rec) return {};
  const nested =
    asRecord(rec.arguments) ||
    asRecord(rec.args) ||
    asRecord(rec.input) ||
    asRecord(rec.params) ||
    asRecord(rec.parameters) ||
    asRecord(rec.rawInput) ||
    asRecord(rec.toolCall) ||
    asRecord(rec.tool_call) ||
    asRecord(rec.tool);
  const base = { ...rec };
  for (const k of [
    'arguments',
    'args',
    'input',
    'params',
    'parameters',
    'rawInput',
    'toolCall',
    'tool_call',
  ]) {
    delete base[k];
  }
  // Nested `tool` may be a string name — keep it on base via pick later.
  if (nested && typeof rec.tool === 'object') {
    delete base.tool;
  }
  return nested ? { ...base, ...flattenArgs(nested, depth + 1) } : base;
}

function stringifyParam(value: unknown): string | undefined {
  if (value == null) return undefined;
  if (typeof value === 'string') {
    const t = value.trim();
    return t ? (t.length > 120 ? `${t.slice(0, 119)}…` : t) : undefined;
  }
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  try {
    const s = JSON.stringify(value);
    if (!s || s === '{}' || s === '[]') return undefined;
    return s.length > 120 ? `${s.slice(0, 119)}…` : s;
  } catch {
    return undefined;
  }
}

function collectParams(args: Record<string, unknown>, max = 8): McpParam[] {
  const skip = new Set([
    'tool_name',
    'toolName',
    'tool',
    'name',
    'server',
    'serverName',
    'server_name',
    'mcp_server',
    'mcpServer',
    'mcp_tool',
    'mcpTool',
    'kind',
    'title',
    'type',
  ]);
  const out: McpParam[] = [];
  for (const [key, value] of Object.entries(args)) {
    if (skip.has(key)) continue;
    if (/token|password|secret|authorization|api[_-]?key|cookie|credential/i.test(key)) {
      continue;
    }
    const text = stringifyParam(value);
    if (!text) continue;
    out.push({ key, value: text });
    if (out.length >= max) break;
  }
  return out;
}

function pickPrimary(params: McpParam[]): McpParam | undefined {
  for (const want of PRIMARY_KEYS) {
    const hit = params.find((p) => p.key.toLowerCase() === want);
    if (hit) return hit;
  }
  return params[0];
}

/** Parse `server/tool`, `server:tool`, `server · tool`, or `mcp__server__tool`. */
export function parseMcpQualifiedName(raw: string | undefined): {
  server?: string;
  tool?: string;
} {
  const text = String(raw || '').trim();
  if (!text || isGenericToolName(text)) return {};

  const mcpDunder = text.match(/^mcp__([a-zA-Z0-9._-]+)__([a-zA-Z0-9._-]+)$/);
  if (mcpDunder) {
    return { server: mcpDunder[1], tool: mcpDunder[2] };
  }

  const pair =
    text.match(/^([a-zA-Z][a-zA-Z0-9._-]*)\s*[·/:|]\s*([a-zA-Z][a-zA-Z0-9._-]*)$/) ||
    text.match(/\b([a-zA-Z][a-zA-Z0-9._-]*)\s*[·/|]\s*([a-zA-Z][a-zA-Z0-9._-]*)\b/);
  if (pair && !isGenericToolName(pair[2])) {
    return { server: pair[1], tool: pair[2] };
  }

  const colon = text.match(/^([a-zA-Z][a-zA-Z0-9._-]*):([a-zA-Z][a-zA-Z0-9._-]+)$/);
  if (colon && !isGenericToolName(colon[2])) {
    return { server: colon[1], tool: colon[2] };
  }

  return {};
}

function parseTitleIdentity(title: string | undefined): { server?: string; tool?: string } {
  const t = String(title || '').trim();
  if (!t) return {};

  // "Run MCP tool: playwright · browser_navigate"
  const runMcp = t.match(
    /Run MCP tool:\s*([a-zA-Z][a-zA-Z0-9._-]*)\s*[·/:|]\s*([a-zA-Z][a-zA-Z0-9._-]*)/i,
  );
  if (runMcp && !isGenericToolName(runMcp[2])) {
    return { server: runMcp[1], tool: runMcp[2] };
  }

  const qualified = parseMcpQualifiedName(
    t.replace(/^Run MCP tool:\s*/i, '').replace(/^Tool\s+"[^"]+"\s+requires approval:\s*/i, ''),
  );
  if (qualified.tool) return qualified;

  // Bare concrete tool token (browser_navigate, list_tables, …)
  const bare = t.match(/\b(browser_[a-z0-9_]+|[a-z][a-z0-9]*(?:_[a-z0-9]+)+)\b/i);
  if (bare && !isGenericToolName(bare[1]) && !/^execute/i.test(bare[1])) {
    return { tool: bare[1] };
  }
  return {};
}

function collectContentText(content: unknown): string {
  if (content == null) return '';
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) {
    const rec = asRecord(content);
    if (!rec) return '';
    if (typeof rec.text === 'string') return rec.text;
    if (typeof rec.content === 'string') return rec.content;
    try {
      return JSON.stringify(rec);
    } catch {
      return '';
    }
  }
  const parts: string[] = [];
  for (const block of content) {
    if (typeof block === 'string') {
      parts.push(block);
      continue;
    }
    const rec = asRecord(block);
    if (!rec) continue;
    if (typeof rec.text === 'string') parts.push(rec.text);
    else if (typeof rec.content === 'string') parts.push(rec.content);
    else if (rec.type === 'text' && typeof rec.text === 'string') parts.push(rec.text);
  }
  return parts.join('\n');
}

function tryParseJsonBlob(text: string): Record<string, unknown> | undefined {
  const trimmed = text.trim();
  if (!trimmed) return undefined;
  // Whole JSON object
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      const parsed = JSON.parse(trimmed);
      return asRecord(parsed) || (Array.isArray(parsed) ? asRecord(parsed[0]) : undefined);
    } catch {
      // fall through
    }
  }
  // Embedded JSON object
  const start = trimmed.indexOf('{');
  const end = trimmed.lastIndexOf('}');
  if (start >= 0 && end > start) {
    try {
      return asRecord(JSON.parse(trimmed.slice(start, end + 1)));
    } catch {
      return undefined;
    }
  }
  return undefined;
}

function pickToolCandidate(
  ...candidates: Array<string | undefined>
): string | undefined {
  for (const c of candidates) {
    if (isUsefulToolName(c)) return c!.trim();
  }
  return undefined;
}

function pickServerCandidate(
  ...candidates: Array<string | undefined>
): string | undefined {
  for (const c of candidates) {
    const s = String(c || '').trim();
    if (s && !isGenericToolName(s) && !/^execute/i.test(s)) return s;
  }
  return undefined;
}

function buildIdentity(
  parsedTool: string,
  parsedServer: string | undefined,
  params: McpParam[],
): McpToolIdentity {
  // Prefer concrete tool name; if we only inferred server, show server as the label.
  // Never display bare "tool" when a real server is known.
  const finalTool = isUsefulToolName(parsedTool)
    ? parsedTool
    : parsedServer
      ? parsedServer
      : 'tool';

  const ruleName = parsedServer
    ? `${isUsefulToolName(parsedTool) ? parsedTool : 'tool'}_${parsedServer}`
    : isUsefulToolName(parsedTool)
      ? `execute-tool:${parsedTool}`
      : 'execute-tool';

  // Session allowlist: always `<server>:*` when server known — never `"tool"`.
  const sessionKey = parsedServer
    ? `${parsedServer}:*`
    : isUsefulToolName(parsedTool)
      ? `execute-tool:${parsedTool}`
      : 'execute-tool';

  return {
    server: parsedServer,
    tool: finalTool,
    ruleName,
    sessionKey,
    primaryArg: pickPrimary(params),
    params,
  };
}

/**
 * Extract MCP identity from execute-tool / MCP rawInput payloads.
 * Handles nested tool_name / toolName / name / server / arguments / input.
 */
export function extractMcpToolIdentity(
  rawInput: unknown,
  fallbacks?: FormatMcpToolCallOptions,
): McpToolIdentity | undefined {
  return formatMcpToolCall(
    { rawInput, title: fallbacks?.title, name: fallbacks?.toolName, kind: fallbacks?.kind },
    fallbacks,
  );
}

/**
 * Correlate a (possibly sparse) permission toolCall with cached tool_call state
 * and configured mcpServers, then extract a human-readable MCP identity.
 */
export function formatMcpToolCall(
  snapshot: ToolCallSnapshot | undefined,
  options?: FormatMcpToolCallOptions,
): McpToolIdentity | undefined {
  const snap = snapshot || {};
  const title = String(options?.title || snap.title || '').trim();
  const kind = String(options?.kind || snap.kind || '').trim();
  const fallbackName = String(options?.toolName || snap.name || '').trim();

  const bags: unknown[] = [
    snap.rawInput,
    snap.input,
    snap.arguments,
    snap.params,
    snap._meta,
  ];

  // Content text blocks often carry the real MCP payload when permission rawInput is empty.
  const contentText = collectContentText(snap.content);
  const contentJson = tryParseJsonBlob(contentText);
  if (contentJson) bags.push(contentJson);

  let parsedTool: string | undefined;
  let parsedServer: string | undefined;
  let args: Record<string, unknown> = {};

  for (const bag of bags) {
    if (bag == null) continue;
    const root = asRecord(bag) || {};
    const flat = flattenArgs(bag);
    args = { ...args, ...flat };

    const fromRootTool = pickToolCandidate(
      pickString(root, ['tool_name', 'toolName', 'mcp_tool', 'mcpTool']),
      typeof root.tool === 'string' ? root.tool : undefined,
      // `name` only if not generic — avoid "execute-tool"
      isUsefulToolName(pickString(root, ['name'])) ? pickString(root, ['name']) : undefined,
    );
    const fromFlatTool = pickToolCandidate(
      pickString(flat, ['tool_name', 'toolName', 'mcp_tool', 'mcpTool']),
      typeof flat.tool === 'string' ? flat.tool : undefined,
      isUsefulToolName(pickString(flat, ['name'])) ? pickString(flat, ['name']) : undefined,
    );
    const fromRootServer = pickServerCandidate(
      pickString(root, ['server', 'serverName', 'server_name', 'mcp_server', 'mcpServer']),
    );
    const fromFlatServer = pickServerCandidate(
      pickString(flat, ['server', 'serverName', 'server_name', 'mcp_server', 'mcpServer']),
    );

    // Qualified names inside any string field
    for (const candidate of [
      fromRootTool,
      fromFlatTool,
      pickString(root, ['name', 'tool', 'toolName', 'tool_name']),
      pickString(flat, ['name', 'tool', 'toolName', 'tool_name']),
    ]) {
      const q = parseMcpQualifiedName(candidate);
      if (q.tool) {
        parsedTool = parsedTool || q.tool;
        parsedServer = parsedServer || q.server;
      }
    }

    parsedTool = pickToolCandidate(parsedTool, fromRootTool, fromFlatTool) || parsedTool;
    parsedServer =
      pickServerCandidate(parsedServer, fromRootServer, fromFlatServer) || parsedServer;
  }

  // Fallbacks: title / toolName / `{tool}_{server}` ids / content text
  const titleId = parseTitleIdentity(title);
  parsedServer = pickServerCandidate(parsedServer, titleId.server) || parsedServer;
  parsedTool = pickToolCandidate(parsedTool, titleId.tool) || parsedTool;

  if (isUsefulToolName(fallbackName)) {
    const q = parseMcpQualifiedName(fallbackName);
    if (q.tool) {
      parsedTool = parsedTool || q.tool;
      parsedServer = parsedServer || q.server;
    } else {
      // `{tool}_{server}` style ids (browser_navigate_playwright)
      const idx = fallbackName.lastIndexOf('_');
      if (idx > 0) {
        const left = fallbackName.slice(0, idx);
        const right = fallbackName.slice(idx + 1);
        if (isUsefulToolName(left)) {
          parsedTool = parsedTool || left;
          parsedServer = parsedServer || right;
        } else {
          parsedTool = parsedTool || fallbackName;
        }
      } else {
        parsedTool = parsedTool || fallbackName;
      }
    }
  }

  if (!parsedTool && contentText) {
    const fromContent = parseTitleIdentity(contentText);
    parsedTool = pickToolCandidate(parsedTool, fromContent.tool) || parsedTool;
    parsedServer = pickServerCandidate(parsedServer, fromContent.server) || parsedServer;
  }

  const mcpServers = (options?.mcpServers || []).map((s) => String(s).trim()).filter(Boolean);
  if (!parsedServer && mcpServers.length === 1) {
    parsedServer = mcpServers[0];
  }
  // If tool still generic but a configured server name appears in title/content, use it.
  if (!parsedServer && mcpServers.length) {
    const hay = `${title}\n${contentText}\n${fallbackName}`.toLowerCase();
    const hit = mcpServers.find((s) => hay.includes(s.toLowerCase()));
    if (hit) parsedServer = hit;
  }

  const looksLikeMcp =
    isGenericToolName(fallbackName) ||
    isGenericToolName(kind) ||
    /execute[-_ ]?tool/i.test(title) ||
    /execute[-_ ]?tool/i.test(kind) ||
    /\bmcp\b/i.test(kind) ||
    /\bmcp\b/i.test(title) ||
    /Run MCP tool/i.test(title) ||
    Boolean(parsedServer) ||
    // Concrete tool discovered inside an execute-tool / MCP bag
    (Boolean(parsedTool) &&
      (isGenericToolName(fallbackName) ||
        isGenericToolName(kind) ||
        /execute[-_ ]?tool|\bmcp\b/i.test(`${kind} ${title} ${fallbackName}`)));

  if (!looksLikeMcp) {
    return undefined;
  }

  // Permission for execute-tool with nothing useful — still emit identity so UI
  // can show MCP chrome + optional single-server inference, never crash.
  if (!parsedTool && !parsedServer) {
    if (mcpServers.length === 1) {
      parsedServer = mcpServers[0];
    } else {
      return buildIdentity('tool', undefined, []);
    }
  }

  if (!parsedTool) parsedTool = 'tool';

  const params = collectParams(args, 8);
  return buildIdentity(parsedTool, parsedServer, params);
}

/** Merge cached tool_call with sparse permission toolCall (permission wins only when richer). */
export function mergeToolCallSnapshots(
  cached: ToolCallSnapshot | undefined,
  permission: ToolCallSnapshot | undefined,
): ToolCallSnapshot {
  const a = cached || {};
  const b = permission || {};
  const preferSpecific = (x?: string, y?: string): string | undefined => {
    const xs = String(x || '').trim();
    const ys = String(y || '').trim();
    if (isUsefulToolName(ys) && !isUsefulToolName(xs)) return ys;
    if (isUsefulToolName(xs) && isGenericToolName(ys)) return xs;
    if (ys && !xs) return ys;
    if (xs && !ys) return xs;
    // Prefer longer/more specific non-generic titles
    if (ys && xs && !isGenericToolName(ys) && ys.length > xs.length) return ys;
    return xs || ys || undefined;
  };
  const pickRaw = (x: unknown, y: unknown): unknown => {
    const empty = (v: unknown) =>
      v == null ||
      (typeof v === 'string' && !v.trim()) ||
      (typeof v === 'object' && !Array.isArray(v) && Object.keys(v as object).length === 0) ||
      (Array.isArray(v) && v.length === 0);
    if (!empty(y) && empty(x)) return y;
    if (!empty(x)) return x;
    return y ?? x;
  };
  return {
    toolCallId: b.toolCallId || a.toolCallId,
    title: preferSpecific(a.title, b.title),
    name: preferSpecific(a.name, b.name),
    kind: preferSpecific(a.kind, b.kind) || a.kind || b.kind,
    rawInput: pickRaw(a.rawInput, b.rawInput),
    input: pickRaw(a.input, b.input),
    arguments: pickRaw(a.arguments, b.arguments),
    params: pickRaw(a.params, b.params),
    content: pickRaw(a.content, b.content),
    _meta: pickRaw(a._meta, b._meta),
  };
}

export function formatMcpApprovalHeadline(id: McpToolIdentity): string {
  if (id.server && isUsefulToolName(id.tool) && id.tool !== id.server) {
    return `Run MCP tool: ${id.server} · ${id.tool}`;
  }
  if (id.server) {
    return `Run MCP tool: ${id.server}`;
  }
  return `Run MCP tool: ${id.tool}`;
}

export function formatMcpApprovalBody(id: McpToolIdentity): string {
  const rows = id.params.slice(0, 3);
  if (!rows.length) {
    // Zero-arg tools (browser_snapshot {}) — do not invent filler.
    return '(no tool arguments)';
  }
  return rows.map((p) => `${p.key}: ${p.value}`).join('\n');
}

export function formatMcpStepPrimary(id: McpToolIdentity): string {
  if (id.server && isUsefulToolName(id.tool) && id.tool !== id.server) {
    return `${id.server} / ${id.tool}`;
  }
  if (id.server) return id.server;
  return id.tool;
}

export function formatMcpStepPill(id: McpToolIdentity): string | undefined {
  return id.primaryArg?.value;
}

export function formatMcpStepLabel(id: McpToolIdentity): string {
  return `MCP · ${formatMcpStepPrimary(id)}`;
}

/** True when a session allowlist entry covers this MCP identity. */
export function matchesMcpSessionAllow(
  allowed: ReadonlySet<string>,
  id: McpToolIdentity,
): boolean {
  if (allowed.has(id.sessionKey) || allowed.has(id.ruleName)) {
    return true;
  }
  if (isUsefulToolName(id.tool) && allowed.has(id.tool)) {
    return true;
  }
  if (id.server) {
    if (allowed.has(`${id.server}:*`) || allowed.has(`${id.server}:${id.tool}`)) {
      return true;
    }
    if (isUsefulToolName(id.tool) && allowed.has(`${id.tool}_${id.server}`)) return true;
  }
  if (isUsefulToolName(id.tool) && allowed.has(`execute-tool:${id.tool}`)) return true;
  return false;
}
