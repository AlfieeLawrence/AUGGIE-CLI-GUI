/**
 * Per-tab MCP config change tracking and Autopilot auto-restart circuit breaker.
 */

import * as crypto from 'crypto';

function sortJson(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortJson);
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      out[key] = sortJson((value as Record<string, unknown>)[key]);
    }
    return out;
  }
  return value;
}

function collectMcpServers(value: unknown, found: unknown[]): void {
  if (Array.isArray(value)) {
    value.forEach((item) => collectMcpServers(item, found));
    return;
  }
  if (!value || typeof value !== 'object') return;
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    if (key === 'mcpServers' || key === 'mcp_servers') found.push(sortJson(child));
    else collectMcpServers(child, found);
  }
}

function normalizeToml(text: string): string {
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/).map((line) => line.trim());
  const sections: Array<{ header: string; lines: string[] }> = [{ header: '', lines: [] }];
  for (const line of lines) {
    if (!line || line.startsWith('#')) continue;
    const header = /^\[\[?([^\]]+)\]\]?$/.exec(line);
    if (header) sections.push({ header: header[1].trim().toLowerCase(), lines: [line] });
    else sections[sections.length - 1].lines.push(line.replace(/\s*=\s*/, '='));
  }
  const mcp = sections.filter((section) => /mcp/.test(section.header));
  const chosen = mcp.length ? mcp : sections;
  return chosen.map((section) => section.lines.join('\n')).join('\n').trim();
}

export interface McpHashSource {
  path: string;
  content: string;
  kind: 'json' | 'toml';
}

/** SHA-256 of the MCP server sections, independent of formatting and unrelated settings. */
export function computeMcpConfigHash(
  sources: McpHashSource[],
  parseJson: (text: string) => unknown = (text) => JSON.parse(text),
): string {
  const parts = sources
    .map((source) => {
      const key = source.path.replace(/\\/g, '/').toLowerCase();
      let value = '';
      if (source.kind === 'toml') {
        value = normalizeToml(source.content);
      } else {
        try {
          const found: unknown[] = [];
          collectMcpServers(parseJson(source.content.replace(/^\uFEFF/, '')), found);
          value = JSON.stringify(found);
        } catch {
          value = `invalid:${source.content.trim()}`;
        }
      }
      return `${key}\n${value}`;
    })
    .sort();
  return crypto.createHash('sha256').update(parts.join('\n---\n')).digest('hex');
}

export function mcpHashChanged(baseline: string | undefined, current: string): boolean {
  return baseline !== undefined && baseline !== current;
}

export interface McpRestartState {
  mcpConfigDirty: boolean;
  consecutiveAutoRestarts: number;
  invalidConfig?: string;
  /** Change came from a tab's own tool call or shell command. */
  mcpChangeFromTab?: boolean;
  /** Change came from a manual or external edit. */
  mcpExternalChange?: boolean;
}

export function createMcpRestartState(): McpRestartState {
  return { mcpConfigDirty: false, consecutiveAutoRestarts: 0 };
}

export function isMcpConfigPath(filePath: string): boolean {
  const normalized = filePath.replace(/\\/g, '/').toLowerCase();
  return (
    /(^|\/)\.augment\/settings\.json$/.test(normalized) ||
    /(^|\/)\.augment\/settings\.local\.json$/.test(normalized) ||
    /(^|\/)\.augment\/.*\.toml$/.test(normalized)
  );
}

export function isMcpCliMutation(command: string): boolean {
  return /\bauggie\s+mcp\s+(add|add-json|remove)\b/i.test(command);
}

export function markMcpConfigDirty(state: McpRestartState): McpRestartState {
  return { ...state, mcpConfigDirty: true };
}

export function validateJsonConfig(text: string): { ok: boolean; error?: string } {
  try {
    JSON.parse(text);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

export type McpRestartDecision =
  | { action: 'none' }
  | { action: 'invalid'; error: string }
  | { action: 'auto-restart' }
  | { action: 'banner' }
  | { action: 'external-banner' }
  | { action: 'circuit-open' }
  | { action: 'wait' };

export function decideMcpRestart(input: {
  state: McpRestartState;
  turnEnded: boolean;
  shellChildrenRunning: boolean;
  permissionMode: string;
  autoRestartEnabled: boolean;
  jsonValid?: boolean;
  jsonError?: string;
}): McpRestartDecision {
  if (!input.state.mcpConfigDirty) return { action: 'none' };
  if (input.state.mcpExternalChange && !input.state.mcpChangeFromTab) {
    return { action: 'external-banner' };
  }
  if (!input.turnEnded || input.shellChildrenRunning) return { action: 'wait' };
  if (input.jsonValid === false) {
    return { action: 'invalid', error: input.jsonError || 'MCP config JSON is invalid.' };
  }
  if (input.permissionMode === 'autopilot' && input.autoRestartEnabled) {
    if (input.state.consecutiveAutoRestarts >= 1) return { action: 'circuit-open' };
    return { action: 'auto-restart' };
  }
  if (input.permissionMode === 'interactive_plus' || input.permissionMode === 'assisted') {
    return { action: 'banner' };
  }
  return { action: 'banner' };
}

export function noteAutoRestart(state: McpRestartState): McpRestartState {
  return {
    ...state,
    mcpConfigDirty: false,
    consecutiveAutoRestarts: state.consecutiveAutoRestarts + 1,
  };
}

/** Circuit breaker resets only when the user sends a manual prompt. */
export function noteManualUserPrompt(state: McpRestartState): McpRestartState {
  return { ...state, consecutiveAutoRestarts: 0 };
}

export function clearMcpDirty(state: McpRestartState): McpRestartState {
  return { ...state, mcpConfigDirty: false, invalidConfig: undefined };
}
