/**
 * Pure parsers for VS Code Explorer / OS drag-and-drop payloads.
 */

export interface DropPathItem {
  filePath?: string;
  name?: string;
  mimeType?: string;
  /** Base64 payload for pathless Finder/OS files. */
  base64?: string;
}

const MAX_BYTES = 20 * 1024 * 1024;

export function maxDropFileBytes(): number {
  return MAX_BYTES;
}

/** Parse VS Code ResourceURLs JSON array of URI strings. */
export function parseResourceUrlsJson(raw: string): string[] {
  const text = String(raw || '').trim();
  if (!text) return [];
  try {
    const parsed = JSON.parse(text) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.map((u) => String(u || '').trim()).filter(Boolean);
  } catch {
    return [];
  }
}

/** Parse text/uri-list (and application/vnd.code.uri-list) lines. */
export function parseUriList(raw: string): string[] {
  return String(raw || '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'));
}

/** file:// URI → fs path (Node-style; VS Code Uri.parse preferred in host). */
export function fileUriToPath(uri: string): string | undefined {
  const u = String(uri || '').trim();
  if (!u) return undefined;
  if (!/^file:/i.test(u)) {
    // Already a path
    if (/^[A-Za-z]:[\\/]/.test(u) || u.startsWith('/')) return u;
    return undefined;
  }
  try {
    const decoded = decodeURIComponent(u.replace(/^file:\/\//i, ''));
    // Windows: /C:/... → C:/...
    if (/^\/[A-Za-z]:/.test(decoded)) return decoded.slice(1).replace(/\//g, '\\');
    // Keep forward slashes for POSIX; host can normalize. Avoid process.platform
    // so this module stays safe for webview bundling.
    return decoded;
  } catch {
    return undefined;
  }
}

export function collectDropUris(data: {
  resourceUrlsJson?: string;
  codeUriList?: string;
  uriList?: string;
}): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const push = (u: string) => {
    const t = u.trim();
    if (!t || seen.has(t)) return;
    seen.add(t);
    out.push(t);
  };
  for (const u of parseResourceUrlsJson(data.resourceUrlsJson || '')) push(u);
  for (const u of parseUriList(data.codeUriList || '')) push(u);
  for (const u of parseUriList(data.uriList || '')) push(u);
  return out;
}

export function urisToDropItems(uris: string[]): DropPathItem[] {
  const items: DropPathItem[] = [];
  const seen = new Set<string>();
  for (const uri of uris) {
    const filePath = fileUriToPath(uri) || (/^file:/i.test(uri) ? undefined : uri);
    if (!filePath) continue;
    const norm = filePath.replace(/\\/g, '/').toLowerCase();
    if (seen.has(norm)) continue;
    seen.add(norm);
    const name = filePath.split(/[/\\]/).pop() || filePath;
    items.push({ filePath, name });
  }
  return items;
}
