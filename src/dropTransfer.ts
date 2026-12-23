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

/** 32 KB slices — never spread a multi-megabyte screenshot into String.fromCharCode. */
export const BASE64_CHUNK_BYTES = 32 * 1024;

const EXT_MIME: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.bmp': 'image/bmp',
};

export interface BrowserDropFile {
  name?: string;
  type?: string;
  size?: number;
  /** OS path when the browser exposes one. Used only to dedupe against URI lists. */
  path?: string;
}

export interface DropHarvestItem {
  /** Stable workspace/Explorer path. Omitted when the file must be byte-staged. */
  filePath?: string;
  name: string;
  mimeType?: string;
  /** Index into `[...files, ...itemFiles]` for a File that must be read and staged. */
  byteIndex?: number;
}

export interface ClipboardItemLike<T> {
  kind: string;
  type?: string;
  file: T | null;
}

function pathKey(filePath: string): string {
  return filePath.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
}

/** macOS screenshot drops land on short-lived NSIRD / screencapture temp paths. */
export function isEphemeralOsDropPath(filePath: string | undefined): boolean {
  if (!filePath?.trim()) return false;
  return /NSIRD_screencaptureui|screencaptureui|com\.apple\.screencapture/i.test(filePath);
}

/** Use the browser MIME when it is set; otherwise infer from the filename extension. */
export function inferDroppedMime(type: string | undefined, filename?: string): string {
  const declared = String(type || '').trim().toLowerCase();
  if (declared && declared !== 'application/octet-stream') return declared;
  const name = String(filename || '');
  const dot = name.lastIndexOf('.');
  const ext = dot >= 0 ? name.slice(dot).toLowerCase() : '';
  return EXT_MIME[ext] || declared || 'application/octet-stream';
}

export function dragTypesIncludeFiles(types: ArrayLike<string> | undefined | null): boolean {
  if (!types) return false;
  for (let i = 0; i < types.length; i++) {
    if (types[i] === 'Files') return true;
  }
  return false;
}

/**
 * Base64-encode bytes in bounded slices.
 * `String.fromCharCode(...largeUint8Array)` throws RangeError on multi-megabyte screenshots.
 */
export function encodeBase64Chunked(
  data: Uint8Array,
  chunkBytes: number = BASE64_CHUNK_BYTES,
): string {
  const size = Math.max(1, chunkBytes);
  let binary = '';
  for (let offset = 0; offset < data.length; offset += size) {
    const end = Math.min(offset + size, data.length);
    const codes = new Array<number>(end - offset);
    for (let i = offset; i < end; i++) codes[i - offset] = data[i]!;
    try {
      binary += String.fromCharCode.apply(null, codes);
    } catch {
      for (let i = 0; i < codes.length; i++) binary += String.fromCharCode(codes[i]!);
    }
  }
  if (typeof globalThis.btoa !== 'function') {
    throw new Error('Base64 encoder is unavailable');
  }
  return globalThis.btoa(binary);
}

/**
 * Every clipboard file from items and from files.
 * Does not stop after the first image. The same File object is kept once;
 * distinct objects that share a name are all kept.
 */
export function collectClipboardFiles<T>(input: {
  items?: readonly ClipboardItemLike<T>[];
  files?: readonly T[];
}): T[] {
  const out: T[] = [];
  const seen = new Set<T>();
  const push = (file: T | null | undefined) => {
    if (file == null || seen.has(file)) return;
    seen.add(file);
    out.push(file);
  };
  for (const item of input.items || []) {
    const isFile = item.kind === 'file' || String(item.type || '').startsWith('image/');
    if (!isFile) continue;
    push(item.file);
  }
  for (const file of input.files || []) push(file);
  return out;
}

/**
 * Merge Explorer URI lists with OS File drops.
 * URI paths are referenced in place (identical paths once).
 * Every pathless or ephemeral File is scheduled for byte staging — `file.path`
 * is never adopted as the staged location (NSIRD screenshot temps disappear).
 * A stable File path that duplicates a harvested URI is not added again.
 */
export function harvestDropItems(input: {
  resourceUrlsJson?: string;
  codeUriList?: string;
  uriList?: string;
  files?: readonly BrowserDropFile[];
  itemFiles?: readonly BrowserDropFile[];
}): DropHarvestItem[] {
  const out: DropHarvestItem[] = [];
  const seenPaths = new Set<string>();
  for (const item of urisToDropItems(
    collectDropUris({
      resourceUrlsJson: input.resourceUrlsJson,
      codeUriList: input.codeUriList,
      uriList: input.uriList,
    }),
  )) {
    if (!item.filePath || isEphemeralOsDropPath(item.filePath)) continue;
    const key = pathKey(item.filePath);
    if (seenPaths.has(key)) continue;
    seenPaths.add(key);
    out.push({ filePath: item.filePath, name: item.name || item.filePath });
  }

  const byteSources = [...(input.files || []), ...(input.itemFiles || [])];
  const seenStableFiles = new Set<string>();
  byteSources.forEach((file, index) => {
    const disk = file.path?.trim();
    const stable = Boolean(disk) && !isEphemeralOsDropPath(disk);
    if (stable) {
      const key = pathKey(disk!);
      if (seenPaths.has(key) || seenStableFiles.has(key)) return;
      seenStableFiles.add(key);
    }
    out.push({
      name: file.name?.trim() || 'file',
      mimeType: inferDroppedMime(file.type, file.name),
      byteIndex: index,
    });
  });
  return out;
}

/** Native multi-select picker used by Attach Files / Screenshots…. */
export function attachFilesDialogOptions(): {
  canSelectMany: true;
  canSelectFiles: true;
  canSelectFolders: false;
} {
  return {
    canSelectMany: true,
    canSelectFiles: true,
    canSelectFolders: false,
  };
}
