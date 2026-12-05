import * as path from 'path';
import { isBashOrShellTool, isMcpTool } from './permissions';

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
}

export interface ApprovalDisplay {
  /** Plain-English headline — never duplicates the synthetic "requires approval" echo. */
  headline: string;
  /** Exact raw command or JSON args for the monospace block. */
  body: string;
}

/** Pipes, semicolons, redirects, subshells — always force "Run terminal command". */
const SHELL_META = /[|;<>`]|\$\(/;

/** Strip synthetic ACP approval-echo wrappers from titles/labels. */
export function stripApprovalEcho(text: string | undefined): string {
  if (!text?.trim()) {
    return '';
  }
  return text
    .replace(/⚠️\s*/g, '')
    .replace(/Tool\s+"[^"]+"\s+requires\s+approval\s*:?\s*/gi, '')
    .replace(/requires\s+approval\s*:?\s*/gi, '')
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

function pickBody(input: ApprovalDisplayInput): string {
  if (input.command?.trim()) {
    return input.command.trim();
  }
  if (input.argsPreview?.trim()) {
    return input.argsPreview.trim();
  }
  if (input.path?.trim()) {
    return normalizeRelPath(input.path, input.workspaceRoot);
  }
  const cleaned = stripApprovalEcho(input.detail) || stripApprovalEcho(input.title) || stripApprovalEcho(input.label);
  return cleaned;
}

/**
 * Pure display formatter for ACP permission prompts.
 * Never used to bypass or relax permission enforcement.
 */
export function formatApprovalDisplay(input: ApprovalDisplayInput): ApprovalDisplay {
  const kind = input.kind ?? '';
  const toolName = input.toolName ?? '';
  const title = stripApprovalEcho(input.title) || stripApprovalEcho(input.label) || '';
  const command = input.command?.trim() || '';
  const looksLikeShell =
    Boolean(command) ||
    hasUnsafeShellMeta(title) ||
    hasUnsafeShellMeta(stripApprovalEcho(input.detail)) ||
    isBashOrShellTool(kind, toolName, title);

  if (looksLikeShell) {
    const raw =
      command ||
      stripApprovalEcho(input.detail) ||
      (hasUnsafeShellMeta(title) || /&&/.test(title) ? title : '') ||
      title;
    const body = raw || pickBody(input) || '(no command captured)';
    return {
      headline: formatBashHeadline(raw || body),
      body,
    };
  }

  if (isMcpTool(kind, toolName, title) || /execute[-_ ]?tool/i.test(toolName)) {
    const { tool, server } = parseMcpToolId(toolName || title);
    const headline = server
      ? `Run MCP tool: ${tool} (${server})`
      : `Run MCP tool: ${tool}`;
    const body = pickBody(input) || toolName || title || '(no arguments)';
    return {
      headline,
      body,
    };
  }

  const verb = fileOpVerb(kind, toolName, title);
  const body = pickBody(input) || input.path || toolName || title || '(no path)';
  return {
    headline: formatFileHeadline(verb, input.path, input.workspaceRoot),
    body,
  };
}
