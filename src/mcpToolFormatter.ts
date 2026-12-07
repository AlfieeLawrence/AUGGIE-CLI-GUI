/**
 * Pure MCP / execute-tool identity + display helpers (no vscode).
 * Parses nested ACP rawInput so Approval cards and step rail show real tools.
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
   */
  sessionKey: string;
  /** Best single target arg for the step-rail pill. */
  primaryArg?: McpParam;
  /** Clean key/value preview rows (secrets already filtered by caller). */
  params: McpParam[];
};

const PRIMARY_KEYS = [
  'url',
  'uri',
  'href',
  'path',
  'file',
  'filename',
  'selector',
  'query',
  'q',
  'text',
  'prompt',
  'name',
  'id',
  'channel',
  'repo',
] as const;

function asRecord(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  return value as Record<string, unknown>;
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
  if (depth > 4 || raw == null) return {};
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
    asRecord(rec.parameters);
  const base = { ...rec };
  delete base.arguments;
  delete base.args;
  delete base.input;
  delete base.params;
  delete base.parameters;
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

function collectParams(args: Record<string, unknown>): McpParam[] {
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
    if (out.length >= 8) break;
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

/**
 * Extract MCP identity from execute-tool / MCP rawInput payloads.
 * Handles nested tool_name / toolName / name / server / arguments / input.
 */
export function extractMcpToolIdentity(
  rawInput: unknown,
  fallbacks?: { toolName?: string; title?: string; kind?: string },
): McpToolIdentity | undefined {
  const root = asRecord(rawInput) || {};
  const args = flattenArgs(rawInput);
  const tool =
    pickString(root, ['tool_name', 'toolName', 'tool', 'name']) ||
    pickString(args, ['tool_name', 'toolName', 'tool', 'name']) ||
    '';
  const server =
    pickString(root, ['server', 'serverName', 'server_name', 'mcp_server', 'mcpServer']) ||
    pickString(args, ['server', 'serverName', 'server_name', 'mcp_server', 'mcpServer']);

  const fallbackName = String(fallbacks?.toolName || '').trim();
  // `{tool}_{server}` style ids.
  let parsedTool = tool;
  let parsedServer = server;
  if (!parsedTool && fallbackName && !/^(execute-tool|execute_tool)$/i.test(fallbackName)) {
    const idx = fallbackName.lastIndexOf('_');
    if (idx > 0) {
      parsedTool = fallbackName.slice(0, idx);
      parsedServer = parsedServer || fallbackName.slice(idx + 1);
    } else {
      parsedTool = fallbackName;
    }
  }

  const title = String(fallbacks?.title || '');
  if (!parsedTool) {
    const m =
      title.match(/\b([a-z][a-z0-9_-]*)\s*[·/|]\s*([a-z][a-z0-9_-]*)\b/i) ||
      title.match(/\b(browser_[a-z0-9_]+|[a-z]+_[a-z0-9_]+)\b/i);
    if (m?.[2] && m[1]) {
      parsedServer = parsedServer || m[1];
      parsedTool = m[2];
    } else if (m?.[1]) {
      parsedTool = m[1];
    }
  }

  const isExecuteMeta =
    /execute[-_ ]?tool/i.test(fallbackName) ||
    /execute[-_ ]?tool/i.test(String(fallbacks?.kind || '')) ||
    /execute[-_ ]?tool/i.test(title);

  if (!parsedTool && !isExecuteMeta && !parsedServer) {
    return undefined;
  }
  if (!parsedTool) parsedTool = 'tool';

  const params = collectParams(args);
  const primaryArg = pickPrimary(params);
  const ruleName = parsedServer
    ? `${parsedTool}_${parsedServer}`
    : `execute-tool:${parsedTool}`;
  const sessionKey = parsedServer ? `${parsedServer}:*` : `execute-tool:${parsedTool}`;

  return {
    server: parsedServer,
    tool: parsedTool,
    ruleName,
    sessionKey,
    primaryArg,
    params,
  };
}

export function formatMcpApprovalHeadline(id: McpToolIdentity): string {
  if (id.server) {
    return `Run MCP tool: ${id.server} · ${id.tool}`;
  }
  return `Run MCP tool: ${id.tool}`;
}

export function formatMcpApprovalBody(id: McpToolIdentity): string {
  if (!id.params.length) {
    return id.server ? `server: ${id.server}` : '(no tool arguments)';
  }
  return id.params.map((p) => `${p.key}: ${p.value}`).join('\n');
}

export function formatMcpStepPrimary(id: McpToolIdentity): string {
  return id.server ? `${id.server} / ${id.tool}` : id.tool;
}

export function formatMcpStepPill(id: McpToolIdentity): string | undefined {
  return id.primaryArg?.value;
}

/** True when a session allowlist entry covers this MCP identity. */
export function matchesMcpSessionAllow(
  allowed: ReadonlySet<string>,
  id: McpToolIdentity,
): boolean {
  if (allowed.has(id.sessionKey) || allowed.has(id.ruleName) || allowed.has(id.tool)) {
    return true;
  }
  if (id.server) {
    if (allowed.has(`${id.server}:*`) || allowed.has(`${id.server}:${id.tool}`)) {
      return true;
    }
    if (allowed.has(`${id.tool}_${id.server}`)) return true;
  }
  if (allowed.has(`execute-tool:${id.tool}`)) return true;
  return false;
}
