import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { inferDroppedMime, isEphemeralOsDropPath } from './dropTransfer';

export type StagedAttachmentKind = 'image' | 'file';

export interface StagedAttachment {
  id: string;
  name: string;
  filePath: string;
  kind: StagedAttachmentKind;
  /** True when written under os.tmpdir()/auggie-attachments (safe to unlink). */
  ephemeral: boolean;
}

const MIME_EXT: Record<string, string> = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/jpg': '.jpg',
  'image/gif': '.gif',
  'image/webp': '.webp',
  'image/bmp': '.bmp',
};

/** Monotonic counter so rapid multi-paste never collides on the same timestamp. */
let pasteCounter = 0;

const INVALID_NAME = /[<>:"/\\|?*\u0000-\u001f]/g;

function sanitizeOriginalName(filename: string | undefined, fallback: string): string {
  const base =
    String(filename || '')
      .trim()
      .replace(/\\/g, '/')
      .split('/')
      .pop() || '';
  const cleaned = base.replace(INVALID_NAME, '_').replace(/^\.+/, '').slice(0, 80);
  return cleaned || fallback;
}

function tabDir(tabId: string): string {
  const safe = String(tabId || 'tab')
    .replace(/[^a-zA-Z0-9._-]+/g, '_')
    .slice(0, 80);
  return path.join(os.tmpdir(), 'auggie-attachments', safe || 'tab');
}

function ensureDir(dir: string): void {
  fs.mkdirSync(dir, { recursive: true });
}

export function extForMime(mimeType: string, filename?: string): string {
  const fromName = filename ? path.extname(filename) : '';
  if (fromName) return fromName;
  return MIME_EXT[String(mimeType || '').toLowerCase()] || '.png';
}

/**
 * `<timestamp>-<monotonicCounter>-<sanitizedOriginalName>`.
 * Repeated `image.png` pastes never share a filename.
 */
export function uniqueStagedFilename(originalName: string | undefined, mimeType?: string): string {
  pasteCounter = (pasteCounter + 1) % 1_000_000;
  const ext = extForMime(mimeType || '', originalName);
  const dotted = ext.startsWith('.') ? ext : `.${ext}`;
  let sanitized = sanitizeOriginalName(originalName, `file${dotted}`);
  if (!/\.[A-Za-z0-9]{1,8}$/.test(sanitized)) sanitized = `${sanitized}${dotted}`;
  return `${Date.now()}-${pasteCounter}-${sanitized}`;
}

/** Unique paste filename under the tab temp dir. */
export function uniquePasteFilename(mimeType: string, filename?: string): string {
  return uniqueStagedFilename(filename, mimeType);
}

function imageKind(name: string, mimeType?: string): StagedAttachmentKind {
  if (String(mimeType || '').toLowerCase().startsWith('image/')) return 'image';
  return /\.(png|jpe?g|gif|webp|bmp|svg)$/i.test(name) ? 'image' : 'file';
}

/** Write a pasted clipboard image into a per-tab temp directory. Never log base64. */
export function stagePastedImage(input: {
  tabId: string;
  mimeType: string;
  base64: string;
  filename?: string;
}): StagedAttachment {
  const dir = tabDir(input.tabId);
  ensureDir(dir);
  const name = uniqueStagedFilename(input.filename, input.mimeType);
  const id = name.replace(/\.[^.]+$/, '') || name;
  const filePath = path.join(dir, name);
  const buf = Buffer.from(input.base64, 'base64');
  fs.writeFileSync(filePath, buf);
  return {
    id,
    name: path.basename(filePath),
    filePath,
    kind: 'image',
    ephemeral: true,
  };
}

/**
 * Stage a dropped file.
 * - Real disk paths (Explorer / Finder with fsPath) are referenced in place.
 * - Only buffer-only images (no fsPath) are copied into the tab temp dir.
 */
export function stageDroppedPath(input: {
  tabId: string;
  filePath?: string;
  name?: string;
  mimeType?: string;
  base64?: string;
}): StagedAttachment {
  const diskPath = input.filePath?.trim();
  const ephemeralOs = isEphemeralOsDropPath(diskPath);
  // Real workspace files stay in place. Ephemeral screenshot temps are never referenced.
  if (diskPath && !ephemeralOs && fs.existsSync(diskPath)) {
    const name = input.name?.trim() || path.basename(diskPath);
    return {
      id: `file-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      name,
      filePath: diskPath,
      kind: imageKind(name, input.mimeType),
      ephemeral: false,
    };
  }

  if (!input.base64) {
    if (diskPath && fs.existsSync(diskPath)) {
      const name = input.name?.trim() || path.basename(diskPath);
      return {
        id: `file-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
        name,
        filePath: diskPath,
        kind: imageKind(name, input.mimeType),
        ephemeral: ephemeralOs,
      };
    }
    throw new Error('Dropped file has no path on disk and no payload to stage.');
  }

  const mime = inferDroppedMime(input.mimeType, input.name);
  if (mime.startsWith('image/') || imageKind(input.name || '', mime) === 'image') {
    return stagePastedImage({
      tabId: input.tabId,
      mimeType: mime,
      base64: input.base64,
      filename: input.name,
    });
  }
  // Pathless OS/Finder drop of a non-image file — unique name so `notes.txt` never collides.
  const dir = tabDir(input.tabId);
  ensureDir(dir);
  const name = uniqueStagedFilename(input.name, mime);
  const filePath = path.join(dir, name);
  fs.writeFileSync(filePath, Buffer.from(input.base64, 'base64'));
  return {
    id: name.replace(/\.[^.]+$/, '') || name,
    name: path.basename(filePath),
    filePath,
    kind: 'file',
    ephemeral: true,
  };
}

/** Remove a single ephemeral attachment file (ignore missing). */
export function unlinkEphemeralAttachment(att: StagedAttachment | undefined): void {
  if (!att?.ephemeral || !att.filePath) return;
  try {
    if (fs.existsSync(att.filePath)) fs.unlinkSync(att.filePath);
  } catch {
    // ignore
  }
}

/** Delete the tab's auggie-attachments subdirectory (panel dispose). */
export function cleanupTabAttachments(tabId: string): void {
  const dir = tabDir(tabId);
  try {
    if (!fs.existsSync(dir)) return;
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {
    // ignore
  }
}

/** Best-effort wipe of the whole auggie-attachments temp root. */
export function cleanupAllAttachmentTemp(): void {
  const root = path.join(os.tmpdir(), 'auggie-attachments');
  try {
    if (!fs.existsSync(root)) return;
    fs.rmSync(root, { recursive: true, force: true });
  } catch {
    // ignore
  }
}

export interface AttachmentEventRow {
  id: string;
  name: string;
  path: string;
  kind: string;
  mimeType?: string;
}

function safeAttachmentMeta(value: string): string {
  const text = String(value || '');
  // Events carry names and paths only. A base64 blob must never land in the CSV.
  if (text.length > 256 && /^[A-Za-z0-9+/=\s]+$/.test(text)) return '[omitted]';
  return text;
}

function csvCell(value: string): string {
  const clean = safeAttachmentMeta(value).replace(/\r|\n/g, ' ');
  if (/[",]/.test(clean)) return `"${clean.replace(/"/g, '""')}"`;
  return clean;
}

export function formatAttachmentEventLine(row: AttachmentEventRow, at = new Date().toISOString()): string {
  return [at, row.kind, row.id, row.name, row.path, row.mimeType || ''].map(csvCell).join(',');
}

/** Append path/metadata rows to the tab events.csv. Never writes base64 payloads. */
export function appendAttachmentEvents(
  eventsCsv: string,
  rows: readonly AttachmentEventRow[],
  at: Date = new Date(),
): void {
  if (!rows.length) return;
  fs.mkdirSync(path.dirname(eventsCsv), { recursive: true });
  const headerNeeded = !fs.existsSync(eventsCsv) || fs.statSync(eventsCsv).size === 0;
  const stamp = at.toISOString();
  const lines = rows.map((row) => formatAttachmentEventLine(row, stamp));
  const body = `${headerNeeded ? 'at,kind,id,name,path,mimeType\n' : ''}${lines.join('\n')}\n`;
  if (/data:image\/|;base64,/i.test(body)) {
    throw new Error('Refusing to write base64 into events.csv');
  }
  fs.appendFileSync(eventsCsv, body, 'utf8');
}
