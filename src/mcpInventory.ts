/**
 * MCP inventory for /mcp and the status strip.
 * Reads server names, transport kind, and --config TOML [[sources]] ids.
 * Never returns passwords, tokens, headers, or env values.
 */

import { extractActiveTomlSourceIds } from './tomlSources';

export type McpTransportKind = 'stdio' | 'http';

export interface McpServerCard {
  name: string;
  transport: McpTransportKind;
  /** Display labels such as `postgres (local)`. */
  sources: string[];
}

const SECRET_KEY =
  /password|passwd|secret|token|authorization|api[_-]?key|headers|env|cookie|credential|bearer/i;

/** Collect `--config <path>` toml refs without walking secret-bearing objects. */
export function collectConfigTomlRefs(settings: unknown): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const push = (raw: unknown) => {
    if (typeof raw !== 'string') return;
    const t = raw.trim();
    if (!t || seen.has(t)) return;
    seen.add(t);
    out.push(t);
  };
  walk(settings, (key, value) => {
    if (SECRET_KEY.test(key)) return 'skip';
    if (key === 'args' && Array.isArray(value)) {
      for (let i = 0; i < value.length; i++) {
        const item = value[i];
        if (typeof item !== 'string') continue;
        if (item === '--config') push(value[i + 1]);
        else if (item.startsWith('--config=')) push(item.slice('--config='.length));
      }
      return 'skip';
    }
    if ((key === 'config' || key === 'configPath' || key === 'toml') && typeof value === 'string') {
      if (/\.toml$/i.test(value.trim())) push(value);
    }
    return 'cont';
  });
  return out;
}

function walk(
  node: unknown,
  visit: (key: string, value: unknown) => 'skip' | 'cont',
): void {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    for (const item of node) walk(item, visit);
    return;
  }
  for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
    const action = visit(key, value);
    if (action === 'skip') continue;
    if (value && typeof value === 'object') walk(value, visit);
  }
}

export function mcpTransportFromEntry(entry: unknown): McpTransportKind {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return 'stdio';
  const obj = entry as Record<string, unknown>;
  const type = String(obj.type ?? obj.transport ?? '').trim().toLowerCase();
  if (type === 'http' || type === 'sse' || type === 'streamable-http') return 'http';
  if (typeof obj.url === 'string' && obj.url.trim()) return 'http';
  if (typeof obj.httpUrl === 'string' && obj.httpUrl.trim()) return 'http';
  if (typeof obj.serverUrl === 'string' && obj.serverUrl.trim()) return 'http';
  return 'stdio';
}

function serverEntries(settings: unknown): Array<{ name: string; transport: McpTransportKind }> {
  if (!settings || typeof settings !== 'object') return [];
  const raw = (settings as { mcpServers?: unknown }).mcpServers;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return [];
  const out: Array<{ name: string; transport: McpTransportKind }> = [];
  for (const [name, entry] of Object.entries(raw as Record<string, unknown>)) {
    const trimmed = name.trim();
    if (!trimmed) continue;
    out.push({ name: trimmed, transport: mcpTransportFromEntry(entry) });
  }
  return out;
}

function sourceLabel(serverName: string, sourceIds: readonly string[]): string[] {
  const lower = serverName.toLowerCase();
  const labels: string[] = [];
  for (const id of sourceIds) {
    const idLower = id.toLowerCase();
    const local =
      idLower === lower ||
      idLower === `${lower}-local` ||
      idLower.includes(lower);
    labels.push(local ? `${serverName} (local)` : id);
  }
  return [...new Set(labels)];
}

/**
 * Merge settings docs + TOML source ids + optional `auggie mcp list` names.
 * Output contains names, transport, and source labels only.
 */
export function buildMcpInventory(input: {
  settingsDocs?: Array<unknown>;
  tomlByPath?: Record<string, string>;
  cliNames?: readonly string[];
}): McpServerCard[] {
  const byName = new Map<string, McpServerCard>();
  const sourceIds: string[] = [];
  for (const toml of Object.values(input.tomlByPath || {})) {
    for (const id of extractActiveTomlSourceIds(toml)) {
      if (!sourceIds.includes(id)) sourceIds.push(id);
    }
  }
  for (const doc of input.settingsDocs || []) {
    for (const server of serverEntries(doc)) {
      const prev = byName.get(server.name);
      byName.set(server.name, {
        name: server.name,
        transport: server.transport,
        sources: prev?.sources || [],
      });
    }
  }
  for (const name of input.cliNames || []) {
    const trimmed = String(name || '').trim();
    if (!trimmed || byName.has(trimmed)) continue;
    byName.set(trimmed, { name: trimmed, transport: 'stdio', sources: [] });
  }
  for (const card of byName.values()) {
    card.sources = sourceLabel(card.name, sourceIds);
  }
  return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
}

export function formatMcpRestartNotice(servers: readonly { name: string }[]): string {
  const names = servers.map((s) => s.name.trim()).filter(Boolean);
  const list = names.length ? names.join(', ') : 'none';
  return `Restarted Auggie CLI · Loaded MCP servers: ${list}`;
}

export function formatMcpServerLine(server: McpServerCard): string {
  const sources = server.sources.length ? ` · ${server.sources.join(', ')}` : '';
  return `${server.name} · ${server.transport}${sources}`;
}

/** True when a serialized inventory accidentally includes a secret value. */
export function inventoryMentions(servers: readonly McpServerCard[], secret: string): boolean {
  if (!secret) return false;
  const blob = JSON.stringify(servers);
  return blob.includes(secret);
}
