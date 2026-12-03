import * as fs from 'fs';
import * as path from 'path';
import type * as vscode from 'vscode';

/**
 * Pin a durable Auggie `--session <file>` path per UI thread under extension storage.
 * Never reinjects transcript text into prompts — Auggie owns file contents.
 */
export function sessionFileForThread(
  context: Pick<vscode.ExtensionContext, 'storageUri' | 'globalStorageUri'>,
  threadId: string,
): string {
  const root =
    context.storageUri?.fsPath ||
    context.globalStorageUri.fsPath;
  const dir = path.join(root, 'sessions');
  fs.mkdirSync(dir, { recursive: true });
  return path.join(dir, `${sanitizeThreadId(threadId)}.jsonl`);
}

export function ensureSessionFile(filePath: string): string {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  if (!fs.existsSync(filePath)) {
    fs.writeFileSync(filePath, '', 'utf8');
  }
  return filePath;
}

export function sanitizeThreadId(threadId: string): string {
  const cleaned = threadId.replace(/[^a-zA-Z0-9._-]+/g, '_').replace(/^_+|_+$/g, '');
  return cleaned.slice(0, 120) || 'thread';
}

/** True when value looks like a filesystem session path (not a ui- thread id). */
export function isSessionFilePath(value: string | undefined): boolean {
  if (!value?.trim()) {
    return false;
  }
  const v = value.trim();
  if (v.startsWith('ui-')) {
    return false;
  }
  return /[\\/]/.test(v) || /\.jsonl?$/i.test(v);
}
