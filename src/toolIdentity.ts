import { parseToolNameFromApprovalTitle } from './approvalDisplay';
import { isBashOrShellTool, isMcpTool } from './permissions';

/**
 * Normalize ACP permission tool identity to a canonical Auggie tool name
 * (`bash`, `edit`, `write`, `{tool}_{server}`, …) for session/workspace allow lists.
 * Never use the raw title or full command string as the allow key.
 */
export function canonicalToolName(input: {
  kind?: string;
  toolName?: string;
  title?: string;
  command?: string;
}): string {
  const kind = (input.kind ?? '').trim();
  const name = (input.toolName ?? '').trim();
  const title = (input.title ?? '').trim();
  const command = (input.command ?? '').trim();

  // Auggie 1.2.x often embeds the only tool id inside the approval title.
  const fromTitle = parseToolNameFromApprovalTitle(title);
  if (fromTitle) {
    return fromTitle;
  }

  if (name && !/^tool\s*request$/i.test(name) && name !== title) {
    // Prefer structured tool name when it isn't just echoing the title.
    if (!/\s/.test(name) && name.length < 120) {
      return name;
    }
  }

  if (command || isBashOrShellTool(kind, name, title)) {
    return 'bash';
  }

  if (isMcpTool(kind, name, title)) {
    if (name && !/\s/.test(name)) {
      return name;
    }
    // Best-effort: last identifier-looking token from title.
    const m = title.match(/\b([a-z][a-z0-9]+(?:_[a-z0-9]+)+)\b/i);
    if (m?.[1]) {
      return m[1];
    }
  }

  const k = kind.toLowerCase();
  if (k === 'edit' || k === 'write' || k === 'read' || k === 'delete' || k === 'ls' || k === 'find' || k === 'grep') {
    return k;
  }
  if (name && !/\s/.test(name) && name.length < 120) {
    return name;
  }
  if (/^(edit|write|read|bash|ls|find|grep)$/i.test(title.split(/\s+/)[0] ?? '')) {
    return title.split(/\s+/)[0]!.toLowerCase();
  }
  return name || 'unknown';
}

/** Allowed tool names from workspace `.augment/settings.local.json` (type: allow only). */
export function workspaceAllowedToolSet(
  rules: Array<{ toolName: string; permission: { type: string } }>,
): Set<string> {
  const out = new Set<string>();
  for (const rule of rules) {
    if (rule.permission?.type === 'allow' && rule.toolName.trim()) {
      out.add(rule.toolName.trim());
    }
  }
  return out;
}
