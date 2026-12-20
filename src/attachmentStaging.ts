import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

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

function nextPasteId(): string {
  pasteCounter = (pasteCounter + 1) % 1_000_000;
  return `paste-${Date.now()}-${pasteCounter}`;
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

/** Unique paste filename under the tab temp dir (e.g. paste-<ts>-<n>.png). */
export function uniquePasteFilename(mimeType: string, filename?: string): string {
  const ext = extForMime(mimeType, filename);
  const id = nextPasteId();
  if (filename?.trim()) {
    const base = path.basename(filename.trim()).replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_');
    const stem = base.replace(/\.[^.]+$/, '') || id;
    return `${Date.now()}-${pasteCounter}-${stem}${ext}`;
  }
  return `${id}${ext}`;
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
  const ext = extForMime(input.mimeType, input.filename);
  const name = uniquePasteFilename(input.mimeType, input.filename).replace(
    /[<>:"/\\|?*\u0000-\u001f]/g,
    '_',
  );
  const id = name.replace(/\.[^.]+$/, '') || nextPasteId();
  const filePath = path.join(dir, name.endsWith(ext) ? name : `${name}${ext}`);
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
  if (diskPath && fs.existsSync(diskPath)) {
    const name = input.name?.trim() || path.basename(diskPath);
    const kind: StagedAttachmentKind = /\.(png|jpe?g|gif|webp|bmp|svg)$/i.test(name)
      ? 'image'
      : 'file';
    return {
      id: `file-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      name,
      filePath: diskPath,
      kind,
      ephemeral: false,
    };
  }

  if (!input.base64) {
    throw new Error('Dropped file has no path on disk and no payload to stage.');
  }
  const mime = input.mimeType || 'application/octet-stream';
  if (String(mime).startsWith('image/')) {
    return stagePastedImage({
      tabId: input.tabId,
      mimeType: mime,
      base64: input.base64,
      filename: input.name,
    });
  }
  // Pathless OS/Finder drop of a non-image file — stage bytes under tmp.
  const dir = tabDir(input.tabId);
  ensureDir(dir);
  const id = nextPasteId();
  const rawName = (input.name?.trim() || id).replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_');
  const safeName = rawName.includes('.') ? rawName : `${rawName}.bin`;
  const uniqueName = uniquePasteFilename(mime, safeName);
  const filePath = path.join(dir, uniqueName);
  fs.writeFileSync(filePath, Buffer.from(input.base64, 'base64'));
  return {
    id,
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
