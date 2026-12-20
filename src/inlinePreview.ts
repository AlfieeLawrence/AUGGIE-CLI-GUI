export interface InlineDiffLine {
  kind: 'add' | 'del' | 'ctx';
  text: string;
}

export interface InlineDiffPreview {
  path: string;
  lines: InlineDiffLine[];
  truncated: boolean;
  totalLines: number;
}

export const INLINE_DIFF_MAX_LINES = 40;

function splitLines(text: string | null | undefined): string[] {
  if (text == null || text === '') return [];
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  if (lines.length > 1 && lines[lines.length - 1] === '') lines.pop();
  return lines;
}

/** Build a compact line diff from ACP diff content, capped at 40 lines. */
export function buildInlineDiff(
  path: string,
  oldText: string | null | undefined,
  newText: string | null | undefined,
  maxLines = INLINE_DIFF_MAX_LINES,
): InlineDiffPreview {
  const before = splitLines(oldText);
  const after = splitLines(newText);
  const beforeSet = new Map<string, number>();
  for (const line of before) beforeSet.set(line, (beforeSet.get(line) ?? 0) + 1);
  const afterSet = new Map<string, number>();
  for (const line of after) afterSet.set(line, (afterSet.get(line) ?? 0) + 1);

  const lines: InlineDiffLine[] = [];
  const remainingBefore = new Map(beforeSet);
  // Keep unchanged lines in their new-file order when they also existed before.
  const removed = before.filter((line) => {
    const count = afterSet.get(line) ?? 0;
    if (count > 0) {
      afterSet.set(line, count - 1);
      return false;
    }
    return true;
  });
  for (const line of removed) lines.push({ kind: 'del', text: line });
  for (const line of after) {
    const count = remainingBefore.get(line) ?? 0;
    if (count > 0) {
      remainingBefore.set(line, count - 1);
      lines.push({ kind: 'ctx', text: line });
    } else {
      lines.push({ kind: 'add', text: line });
    }
  }
  const changed = lines.filter((line) => line.kind !== 'ctx');
  const chosen = changed.length ? changed : lines;
  const limit = Math.max(1, maxLines);
  return {
    path,
    lines: chosen.slice(0, limit).map((line) => ({
      kind: line.kind,
      text: line.text.length > 400 ? `${line.text.slice(0, 399)}…` : line.text,
    })),
    truncated: chosen.length > limit,
    totalLines: chosen.length,
  };
}

const IMAGE_EXT = /\.(png|jpe?g|gif|webp|bmp)$/i;

export interface ToolImageSource {
  /** Base64 image data returned by the tool. */
  data?: string;
  mimeType?: string;
  /** Local file path mentioned by the tool output. */
  filePath?: string;
}

export function findToolImages(content: unknown, output?: string): ToolImageSource[] {
  const found: ToolImageSource[] = [];
  const visit = (value: unknown, depth: number): void => {
    if (depth > 6 || value == null) return;
    if (Array.isArray(value)) {
      for (const item of value) visit(item, depth + 1);
      return;
    }
    if (typeof value !== 'object') return;
    const record = value as Record<string, unknown>;
    const type = String(record.type ?? '');
    const mime = typeof record.mimeType === 'string' ? record.mimeType : '';
    if ((type === 'image' || mime.startsWith('image/')) && typeof record.data === 'string' && record.data) {
      found.push({ data: record.data, mimeType: mime || 'image/png' });
    }
    if (record.content !== undefined) visit(record.content, depth + 1);
  };
  visit(content, 0);
  if (output) {
    const matches = output.match(/(?:[A-Za-z]:[\\/]|\/|\.{1,2}[\\/])?[^\s"'`<>|]+\.(?:png|jpe?g|gif|webp|bmp)\b/gi) ?? [];
    for (const match of matches) {
      if (IMAGE_EXT.test(match) && !found.some((item) => item.filePath === match)) {
        found.push({ filePath: match });
      }
    }
  }
  return found.slice(0, 4);
}

export function imageExtension(mimeType: string | undefined, filePath?: string): string {
  if (filePath) {
    const ext = filePath.match(/\.(png|jpe?g|gif|webp|bmp)$/i)?.[1];
    if (ext) return `.${ext.toLowerCase()}`;
  }
  const mime = String(mimeType || '').toLowerCase();
  if (mime.includes('jpeg') || mime.includes('jpg')) return '.jpg';
  if (mime.includes('gif')) return '.gif';
  if (mime.includes('webp')) return '.webp';
  if (mime.includes('bmp')) return '.bmp';
  return '.png';
}
