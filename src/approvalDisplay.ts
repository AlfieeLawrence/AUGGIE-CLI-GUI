import * as path from 'path';
import { redactSecrets } from './mcpGuardrails';
import { isBashOrShellTool, isMcpTool } from './permissions';
import {
  formatMcpApprovalBody,
  formatMcpApprovalHeadline,
  formatMcpToolCall,
} from './mcpToolFormatter';

export interface ApprovalDisplayInput {
  kind?: string;
  toolName?: string;
  title?: string;
  label?: string;
  command?: string;
  path?: string;
  argsPreview?: string;
  detail?: string;
  workspaceRoot?: string;
  /** ACP locations array / object from merged toolCall. */
  locations?: unknown;
  /** ACP content blocks (text/diff) from merged toolCall. */
  content?: unknown;
  /** ACP _meta bag from merged toolCall. */
  meta?: unknown;
  /** ACP rawInput — preferred source for MCP tool/server/args. */
  rawInput?: unknown;
  /** Permission options (never rendered in the card body). */
  options?: unknown;
  /** Configured MCP server keys (single-server inference). */
  mcpServers?: readonly string[];
}

export interface ApprovalDisplay {
  /** Plain-English headline — never duplicates the synthetic "requires approval" echo. */
  headline: string;
  /** Exact raw command or JSON args for the monospace block. */
  body: string;
}

/** Pipes, semicolons, redirects, subshells — always force "Run terminal command". */
const SHELL_META = /[|;<>`]|\$\(/;

/** Auggie 1.2.x embeds the tool id in the permission title when kind/name are omitted. */
export const AUGGIE_APPROVAL_TITLE_RE = /Tool\s+"([^"]+)"\s+requires\s+approval\s*:?/i;

/** Extract canonical tool name from `⚠️ Tool "read" requires approval:…`. */
export function parseToolNameFromApprovalTitle(title: string | undefined): string | undefined {
  if (!title?.trim()) {
    return undefined;
  }
  const m = title.match(AUGGIE_APPROVAL_TITLE_RE);
  const name = m?.[1]?.trim();
  return name || undefined;
}

/**
 * Text between `requires approval:` and trailing `Allow?` — often the only
 * command/path/args Auggie 1.2.x includes when rawInput/locations are omitted.
 */
export function extractDetailFromApprovalTitle(title: string | undefined): string | undefined {
  if (!title?.trim()) {
    return undefined;
  }
  const parts = title.split(/requires\s+approval\s*:?/i);
  if (parts.length < 2) {
    return undefined;
  }
  let detail = parts.slice(1).join(':').replace(/\bAllow\?\s*$/i, '').trim();
  detail = detail.replace(/^⚠️\s*/g, '').trim();
  if (!detail || /^allow\?$/i.test(detail)) {
    return undefined;
  }
  return detail;
}

/** Human-readable headline for canonical Auggie 1.x tool names. */
export function auggieToolHeadline(toolName: string, command?: string): string | undefined {
  switch (toolName.trim().toLowerCase()) {
    case 'read':
    case 'read_file':
    case 'view':
      return 'Read file';
    case 'edit':
    case 'str_replace':
    case 'apply_patch':
      return 'Edit file';
    case 'write':
    case 'write_file':
      return 'Write file';
    case 'ls':
    case 'list_dir':
    case 'list-dir':
      return 'List directory';
    case 'find':
      return 'Find files';
    case 'grep':
      return 'Search files';
    case 'bash':
      return command?.trim() ? formatBashHeadline(command) : 'Run terminal command';
    default:
      return undefined;
  }
}

/** Strip synthetic ACP approval-echo wrappers from titles/labels. */
export function stripApprovalEcho(text: string | undefined): string {
  if (!text?.trim()) {
    return '';
  }
  return text
    .replace(/⚠️\s*/g, '')
    .replace(/Tool\s+"[^"]+"\s+requires\s+approval\s*:?\s*/gi, '')
    .replace(/requires\s+approval\s*:?\s*/gi, '')
    .replace(/\bAllow\?\s*$/i, '')
    .trim();
}

/**
 * True when the command contains pipes, semicolons, redirects, or subshells.
 * `&&` chains are allowed only when every segment is display-safe.
 */
export function hasUnsafeShellMeta(command: string): boolean {
  return SHELL_META.test(command);
}

/** Friendlier headline for a single known-safe read-only-ish segment, else undefined. */
export function friendlyBashSegmentHeadline(segment: string): string | undefined {
  const s = segment.trim().replace(/\s+/g, ' ');
  if (!s) {
    return undefined;
  }
  const lower = s.toLowerCase();

  // ls / pwd / dir listing
  if (
    /^(ls|dir|pwd)(\s|$)/.test(lower) ||
    /^ls\s+(-[a-zA-Z0-9]+(\s+)?)*$/.test(lower) ||
    /^pwd(\s+(-[a-zA-Z0-9]+)?)*$/.test(lower)
  ) {
    return 'Check current folder & list files';
  }

  // git status / diff / log (read-only subset)
  if (
    /^git\s+status(\s|$)/.test(lower) ||
    /^git\s+diff(\s|$)/.test(lower) ||
    /^git\s+log(\s|$)/.test(lower)
  ) {
    return 'Check git status/diff';
  }

  // common test runners
  if (
    /^(pytest|npm\s+test|npm\s+run\s+test|yarn\s+test|pnpm\s+test|uv\s+run\s+pytest)(\s|$)/.test(
      lower,
    )
  ) {
    return 'Run tests';
  }

  return undefined;
}

/**
 * Bash headline: default `Run terminal command`. Friendlier labels only when
 * there are no shell metacharacters and every `&&` segment maps to the same
 * known-safe display category.
 */
export function formatBashHeadline(command: string): string {
  const cmd = command.trim();
  if (!cmd) {
    return 'Run terminal command';
  }
  if (hasUnsafeShellMeta(cmd)) {
    return 'Run terminal command';
  }
  const segments = cmd.split(/\s*&&\s*/).map((s) => s.trim()).filter(Boolean);
  if (!segments.length) {
    return 'Run terminal command';
  }
  const headlines = segments.map((seg) => friendlyBashSegmentHeadline(seg));
  if (headlines.some((h) => !h)) {
    return 'Run terminal command';
  }
  const unique = new Set(headlines);
  if (unique.size !== 1) {
    return 'Run terminal command';
  }
  return headlines[0]!;
}

function normalizeRelPath(filePath: string, workspaceRoot?: string): string {
  const raw = filePath.trim().replace(/^file:\/\//i, '');
  if (!workspaceRoot?.trim()) {
    return raw.replace(/\\/g, '/');
  }
  try {
    const root = path.resolve(workspaceRoot.trim());
    const target = path.isAbsolute(raw) ? path.resolve(raw) : path.resolve(root, raw);
    const rel = path.relative(root, target).replace(/\\/g, '/');
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
      return target.replace(/\\/g, '/');
    }
    return rel;
  } catch {
    return raw.replace(/\\/g, '/');
  }
}

function isAugmentPath(relOrAbs: string): boolean {
  const n = relOrAbs.replace(/\\/g, '/');
  return n === '.augment' || n.startsWith('.augment/') || n.includes('/.augment/');
}

function isOutsideWorkspace(filePath: string, workspaceRoot?: string): boolean {
  if (!workspaceRoot?.trim() || !filePath.trim()) {
    return false;
  }
  try {
    const root = path.resolve(workspaceRoot.trim());
    const raw = filePath.trim().replace(/^file:\/\//i, '');
    const target = path.isAbsolute(raw) ? path.resolve(raw) : path.resolve(root, raw);
    const rel = path.relative(root, target);
    return !rel || rel.startsWith('..') || path.isAbsolute(rel);
  } catch {
    return false;
  }
}

function fileOpVerb(kind: string, toolName: string, title: string): 'read' | 'list' | 'edit' | 'other' {
  const blob = `${kind} ${toolName} ${title}`.toLowerCase();
  if (/\b(list|ls|list_dir|list-dir|glob|find)\b/.test(blob) || /^(ls|find|list)$/i.test(kind)) {
    return 'list';
  }
  if (
    /^(edit|write|delete|create|move|rename)$/i.test(kind) ||
    /\b(edit|write|str_replace|apply_patch|write_file|delete_file)\b/.test(blob)
  ) {
    return 'edit';
  }
  if (
    /^(read|view|search|grep)$/i.test(kind) ||
    /\b(read|read_file|view|grep|cat|inspect)\b/.test(blob)
  ) {
    return 'read';
  }
  return 'other';
}

/** Parse `tool_server` style MCP ids into { tool, server }. */
export function parseMcpToolId(toolName: string): { tool: string; server?: string } {
  const name = toolName.trim();
  if (!name) {
    return { tool: 'tool' };
  }
  if (/^(execute-tool|execute_tool)$/i.test(name)) {
    return { tool: 'execute-tool' };
  }
  const idx = name.lastIndexOf('_');
  if (idx > 0 && idx < name.length - 1) {
    return { tool: name.slice(0, idx), server: name.slice(idx + 1) };
  }
  return { tool: name };
}

function formatFileHeadline(
  verb: 'read' | 'list' | 'edit' | 'other',
  filePath: string | undefined,
  workspaceRoot?: string,
): string {
  const displayPath = filePath ? normalizeRelPath(filePath, workspaceRoot) : '';
  const augment = displayPath ? isAugmentPath(displayPath) : false;
  const outside = filePath ? isOutsideWorkspace(filePath, workspaceRoot) : false;

  if (verb === 'list') {
    if (augment) {
      return displayPath
        ? `List Augment config (${displayPath})`
        : 'List Augment config';
    }
    if (outside && displayPath) {
      return `List files outside workspace (${displayPath})`;
    }
    return displayPath ? `List workspace files (${displayPath})` : 'List workspace files';
  }

  if (verb === 'edit') {
    if (augment && displayPath) {
      return `Edit Augment config (${displayPath})`;
    }
    if (outside && displayPath) {
      return `Edit file outside workspace (${displayPath})`;
    }
    return displayPath ? `Edit file (${displayPath})` : 'Edit file';
  }

  if (verb === 'read') {
    if (augment && displayPath) {
      return `Read Augment config (${displayPath})`;
    }
    if (outside && displayPath) {
      return `Read file outside workspace (${displayPath})`;
    }
    return displayPath ? `Read workspace file (${displayPath})` : 'Read workspace file';
  }

  return displayPath ? `Tool request (${displayPath})` : 'Tool request';
}

/** Extract readable text / diff snippets from ACP content blocks. */
export function extractApprovalContentPreview(content: unknown, maxChars = 1200): string | undefined {
  if (content == null) {
    return undefined;
  }
  if (typeof content === 'string' && content.trim()) {
    const t = content.trim();
    return t.length > maxChars ? `${t.slice(0, maxChars - 1)}…` : t;
  }
  const chunks: string[] = [];
  const walk = (node: unknown, depth: number): void => {
    if (depth > 6 || node == null) {
      return;
    }
    if (typeof node === 'string') {
      if (node.trim()) {
        chunks.push(node.trim());
      }
      return;
    }
    if (Array.isArray(node)) {
      for (const item of node) {
        walk(item, depth + 1);
      }
      return;
    }
    if (typeof node !== 'object') {
      return;
    }
    const obj = node as Record<string, unknown>;
    if (typeof obj.text === 'string' && obj.text.trim()) {
      chunks.push(obj.text.trim());
    }
    if (typeof obj.diff === 'string' && obj.diff.trim()) {
      chunks.push(obj.diff.trim());
    }
    if (obj.type === 'diff' || obj.type === 'text' || obj.type === 'content') {
      if (typeof obj.path === 'string') {
        chunks.push(`path: ${obj.path}`);
      }
      if (typeof obj.oldText === 'string' || typeof obj.newText === 'string') {
        const oldT = typeof obj.oldText === 'string' ? obj.oldText : '';
        const newT = typeof obj.newText === 'string' ? obj.newText : '';
        chunks.push(`@@\n-${oldT.slice(0, 200)}\n+${newT.slice(0, 200)}`);
      }
    }
    if (obj.content !== undefined) {
      walk(obj.content, depth + 1);
    }
  };
  walk(content, 0);
  const text = chunks.filter(Boolean).join('\n').trim();
  if (!text) {
    return undefined;
  }
  return text.length > maxChars ? `${text.slice(0, maxChars - 1)}…` : text;
}

/** Compact redacted locations summary for fallback body. */
export function formatLocationsPreview(locations: unknown, maxChars = 400): string | undefined {
  if (locations == null) {
    return undefined;
  }
  try {
    const redacted = redactSecrets(locations);
    if (Array.isArray(redacted)) {
      const paths = redacted
        .map((loc) => {
          if (loc && typeof loc === 'object' && typeof (loc as { path?: unknown }).path === 'string') {
            return (loc as { path: string }).path;
          }
          return JSON.stringify(loc);
        })
        .filter(Boolean);
      if (paths.length) {
        const text = paths.join('\n');
        return text.length > maxChars ? `${text.slice(0, maxChars - 1)}…` : text;
      }
    }
    const text = typeof redacted === 'string' ? redacted : JSON.stringify(redacted, null, 2);
    if (!text?.trim()) {
      return undefined;
    }
    return text.length > maxChars ? `${text.slice(0, maxChars - 1)}…` : text;
  } catch {
    return undefined;
  }
}

/**
 * Never-blank fallback: compact redacted dump of whatever non-empty ACP fields we have.
 */
export function formatFallbackApprovalBody(input: ApprovalDisplayInput): string {
  const parts: string[] = [];
  if (input.kind?.trim()) {
    parts.push(`kind: ${input.kind.trim()}`);
  }
  if (input.toolName?.trim()) {
    parts.push(`tool: ${input.toolName.trim()}`);
  }
  const title = stripApprovalEcho(input.title) || stripApprovalEcho(input.label);
  if (title) {
    parts.push(`title: ${title}`);
  }
  if (input.path?.trim()) {
    parts.push(`path: ${normalizeRelPath(input.path, input.workspaceRoot)}`);
  }
  const locs = formatLocationsPreview(input.locations);
  if (locs) {
    parts.push(`locations:\n${locs}`);
  }
  if (input.argsPreview?.trim()) {
    parts.push(input.argsPreview.trim());
  } else if (input.command?.trim()) {
    parts.push(input.command.trim());
  }
  const content = extractApprovalContentPreview(input.content);
  if (content) {
    parts.push(content);
  }
  if (input.meta != null) {
    try {
      const metaText = JSON.stringify(redactSecrets(input.meta), null, 2);
      if (metaText && metaText !== '{}' && metaText !== 'null') {
        parts.push(`_meta:\n${metaText.length > 600 ? `${metaText.slice(0, 599)}…` : metaText}`);
      }
    } catch {
      // ignore
    }
  }
  // Never dump raw ACP option JSON into the Approval card body.
  const detail = stripApprovalEcho(input.detail);
  if (!parts.length && detail) {
    parts.push(detail);
  }
  return parts.join('\n\n').trim() || '(no tool details captured)';
}

function pickBody(input: ApprovalDisplayInput): string {
  if (input.command?.trim()) {
    return input.command.trim();
  }
  if (input.argsPreview?.trim()) {
    return input.argsPreview.trim();
  }
  const content = extractApprovalContentPreview(input.content);
  if (content) {
    return content;
  }
  if (input.path?.trim()) {
    return normalizeRelPath(input.path, input.workspaceRoot);
  }
  const locs = formatLocationsPreview(input.locations);
  if (locs) {
    return locs;
  }
  const cleaned =
    stripApprovalEcho(input.detail) ||
    stripApprovalEcho(input.title) ||
    stripApprovalEcho(input.label);
  return cleaned;
}

/**
 * Pure display formatter for ACP permission prompts.
 * Never used to bypass or relax permission enforcement.
 */
export function formatApprovalDisplay(input: ApprovalDisplayInput): ApprovalDisplay {
  const rawTitle = input.title || input.label || input.detail || '';
  const parsedName = parseToolNameFromApprovalTitle(rawTitle);
  const titleDetail = extractDetailFromApprovalTitle(rawTitle);
  const kind = (input.kind ?? '').trim() || parsedName || '';
  const toolName = (input.toolName ?? '').trim() || parsedName || '';
  const title = stripApprovalEcho(input.title) || stripApprovalEcho(input.label) || '';
  const command =
    input.command?.trim() ||
    (toolName === 'bash' || isBashOrShellTool(kind, toolName, rawTitle)
      ? titleDetail
      : undefined) ||
    '';
  const pathHint =
    input.path?.trim() ||
    firstLocationPath(input.locations) ||
    (toolName !== 'bash' && titleDetail && !hasUnsafeShellMeta(titleDetail) && !/\s/.test(titleDetail.split('\n')[0] ?? '')
      ? titleDetail.split('\n')[0]!.trim()
      : undefined);

  const looksLikeShell =
    Boolean(command) ||
    toolName === 'bash' ||
    hasUnsafeShellMeta(title) ||
    hasUnsafeShellMeta(titleDetail || '') ||
    hasUnsafeShellMeta(stripApprovalEcho(input.detail)) ||
    isBashOrShellTool(kind, toolName, rawTitle);

  if (looksLikeShell) {
    const raw =
      command ||
      titleDetail ||
      stripApprovalEcho(input.detail) ||
      (hasUnsafeShellMeta(title) || /&&/.test(title) ? title : '') ||
      '';
    const body =
      raw ||
      pickBody(input) ||
      (toolName
        ? `Auggie requested permission for tool "${toolName}" (no target path included by CLI)`
        : formatFallbackApprovalBody(input));
    return {
      headline: auggieToolHeadline('bash', raw) || formatBashHeadline(raw),
      body,
    };
  }

  if (isMcpTool(kind, toolName, title || rawTitle) || /execute[-_ ]?tool/i.test(toolName)) {
    const mcp = formatMcpToolCall(
      {
        title: title || rawTitle,
        name: toolName,
        kind,
        rawInput: input.rawInput,
        content: input.content,
        _meta: input.meta,
      },
      {
        toolName,
        title: title || rawTitle,
        kind,
        mcpServers: input.mcpServers,
      },
    );
    if (mcp) {
      const structured = formatMcpApprovalBody(mcp);
      const body =
        (mcp.params.length ? structured : '') ||
        pickBody(input) ||
        titleDetail ||
        structured ||
        formatFallbackApprovalBody({ ...input, toolName, kind });
      return {
        headline: formatMcpApprovalHeadline(mcp),
        body,
      };
    }
    const { tool, server } = parseMcpToolId(toolName || title);
    const headline = server
      ? `Run MCP tool: ${server} · ${tool}`
      : `Run MCP tool: ${tool}`;
    const body =
      pickBody(input) ||
      titleDetail ||
      formatFallbackApprovalBody({ ...input, toolName, kind });
    return {
      headline,
      body,
    };
  }

  const canonicalHeadline = auggieToolHeadline(toolName || kind, command);
  const verb = fileOpVerb(kind || toolName, toolName, title || rawTitle);
  const enriched: ApprovalDisplayInput = {
    ...input,
    kind,
    toolName,
    path: pathHint || input.path,
    detail: titleDetail || input.detail,
  };
  const structuredBody = pickBody(enriched) || titleDetail;
  const isPathlessEditOrWrite =
    !pathHint?.trim() &&
    (verb === 'edit' ||
      /^(edit|write)$/i.test(kind) ||
      /^(edit|write|str_replace|write_file|apply_patch)$/i.test(toolName));
  const body =
    structuredBody ||
    (isPathlessEditOrWrite
      ? 'Auggie CLI 1.2.3 did not include the target file path in this permission request'
      : toolName || parsedName
        ? `Auggie requested permission for tool "${toolName || parsedName}" (no target path included by CLI)`
        : formatFallbackApprovalBody(enriched));

  if (canonicalHeadline) {
    return {
      headline: pathHint
        ? formatFileHeadline(verb !== 'other' ? verb : mapToolToVerb(toolName || kind), pathHint, input.workspaceRoot)
        : canonicalHeadline,
      body,
    };
  }

  const headline =
    verb !== 'other' || pathHint
      ? formatFileHeadline(verb, pathHint, input.workspaceRoot)
      : toolName || title
        ? `Tool request (${toolName || title})`
        : 'Tool request';

  return {
    headline:
      headline === 'Tool request' && (kind || toolName || pathHint)
        ? formatFileHeadline(verb !== 'other' ? verb : 'other', pathHint, input.workspaceRoot)
        : headline,
    body,
  };
}

function mapToolToVerb(toolName: string): 'read' | 'list' | 'edit' | 'other' {
  const n = toolName.toLowerCase();
  if (n === 'ls' || n === 'find' || n === 'list_dir' || n === 'list-dir') {
    return 'list';
  }
  if (n === 'edit' || n === 'write' || n === 'str_replace' || n === 'write_file') {
    return 'edit';
  }
  if (n === 'read' || n === 'grep' || n === 'read_file' || n === 'view') {
    return 'read';
  }
  return 'other';
}

function firstLocationPath(locations: unknown): string | undefined {
  if (!Array.isArray(locations)) {
    return undefined;
  }
  for (const loc of locations) {
    if (loc && typeof loc === 'object') {
      const p = (loc as { path?: unknown }).path;
      if (typeof p === 'string' && p.trim()) {
        return p.trim();
      }
    }
  }
  return undefined;
}
