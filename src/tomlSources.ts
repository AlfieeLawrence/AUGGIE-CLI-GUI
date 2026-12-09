/**
 * Parse active `[[sources]]` ids from --config TOML files referenced by
 * ~/.augment/settings.json (e.g. ~/.augment/pgdbhost). Never reads secrets.
 */
export function extractActiveTomlSourceIds(tomlContent: string): string[] {
  const ids: string[] = [];
  let inSourceBlock = false;
  for (const rawLine of String(tomlContent || '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    if (line.startsWith('[[')) {
      inSourceBlock = line === '[[sources]]';
      continue;
    }
    if (inSourceBlock) {
      const m = line.match(/^id\s*=\s*["']([^"']+)["']/);
      if (m?.[1]) ids.push(m[1]);
    }
  }
  return ids;
}

/** Build a compact MCP status label for the bottom bar. */
export function formatMcpStatusLabel(input: {
  serverNames: string[];
  sourceIds?: string[];
}): string {
  const servers = input.serverNames.map((s) => s.trim()).filter(Boolean);
  if (!servers.length) return 'MCP: none';
  const sources = new Set((input.sourceIds || []).map((s) => s.toLowerCase()));
  const parts = servers.map((name) => {
    const lower = name.toLowerCase();
    const local =
      sources.has(lower) ||
      sources.has(`${lower}-local`) ||
      [...sources].some((id) => id.includes(lower));
    return local ? `${name}(local)` : name;
  });
  return `MCP: ${parts.join(', ')}`;
}
