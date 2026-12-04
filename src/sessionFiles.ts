import * as fs from 'fs';
import * as path from 'path';
import type * as vscode from 'vscode';

/**
 * Optional durable `--session <file>` path per UI thread under extension storage.
 * Prefer native Auggie session UUIDs for resume/fork. Never reinject transcript text.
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

/** Ensure parent dir exists. Does NOT create an empty session file (empty pins confuse Auggie). */
export function ensureSessionDir(filePath: string): string {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  return filePath;
}

/**
 * @deprecated Prefer ensureSessionDir + native UUIDs. Kept for tests/compat.
 * Creating empty session files made Auggie fall back to the workspace's last session.
 */
export function ensureSessionFile(filePath: string): string {
  ensureSessionDir(filePath);
  if (!fs.existsSync(filePath)) {
    fs.writeFileSync(filePath, '', 'utf8');
  }
  return filePath;
}

/** Remove a pin file so the next `--session` path starts truly empty if used. */
export function clearSessionFile(filePath: string): void {
  try {
    if (fs.existsSync(filePath)) {
      fs.unlinkSync(filePath);
    }
  } catch {
    // best-effort
  }
}

export function sessionFileHasContent(filePath: string | undefined): boolean {
  if (!filePath || !fs.existsSync(filePath)) {
    return false;
  }
  try {
    return fs.statSync(filePath).size > 0;
  } catch {
    return false;
  }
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

/** Native Auggie session ids from `auggie session list` are UUIDs (optionally truncated). */
export function isSessionUuid(value: string | undefined): boolean {
  if (!value?.trim()) {
    return false;
  }
  const v = value.trim();
  if (isSessionFilePath(v) || v.startsWith('ui-')) {
    return false;
  }
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v)
    || /^[0-9a-f]{8,}$/i.test(v);
}

/**
 * Best native resume/fork target for a UI thread.
 * Prefer UUID; only use a session file if it actually has content.
 */
export function resumeTargetForThread(nativeSessionId: string | undefined): string | undefined {
  const id = nativeSessionId?.trim();
  if (!id) {
    return undefined;
  }
  if (isSessionUuid(id)) {
    return id;
  }
  if (isSessionFilePath(id) && sessionFileHasContent(id)) {
    return id;
  }
  return undefined;
}
