/**
 * Browser-safe slash parsing. No Node builtins — the webview bundle imports this.
 */

import type { LocalSlashAction } from './types';

/** Local GUI actions — never forwarded to ACP `session/prompt` (0 credits). */
export const LOCAL_SLASH_ACTIONS = new Set([
  'new',
  'clear',
  'fork',
  'terminal',
  'export',
  'restart-mcp',
  'restart-auggie',
  'mcp',
  'models',
  'stats',
  'diagnostics',
  'open-config',
  'refresh-models',
  'update-models',
  'worktree',
  'ro',
  'bot',
]);

/** Map a typed slash name onto a GUI action. `/restart-auggie` aliases `/restart-mcp`. */
export function routeLocalSlash(name: string | undefined): LocalSlashAction | undefined {
  const n = String(name || '')
    .trim()
    .replace(/^\//, '')
    .toLowerCase();
  if (n === 'restart-auggie' || n === 'restart-mcp') return 'restart-mcp';
  if (n === 'mcp') return 'mcp';
  if (n === 'update-models') return 'refresh-models';
  if (
    n === 'new' ||
    n === 'clear' ||
    n === 'fork' ||
    n === 'terminal' ||
    n === 'export' ||
    n === 'models' ||
    n === 'stats' ||
    n === 'diagnostics' ||
    n === 'open-config' ||
    n === 'refresh-models' ||
    n === 'worktree' ||
    n === 'ro' ||
    n === 'bot'
  ) {
    return n;
  }
  return undefined;
}

export function isLocalSlashAction(name: string | undefined): boolean {
  const n = String(name || '')
    .trim()
    .replace(/^\//, '')
    .toLowerCase();
  return LOCAL_SLASH_ACTIONS.has(n);
}

/** Parse a composer draft that is exactly `/cmd` or `/cmd …`. */
export function parseLeadingSlashCommand(text: string): {
  name: string;
  rest: string;
} | undefined {
  const m = text.trim().match(/^\/([A-Za-z0-9_.:-]+)(?:\s+([\s\S]*))?$/);
  if (!m) return undefined;
  return { name: m[1]!, rest: (m[2] || '').trim() };
}
