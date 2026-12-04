import * as fs from 'fs';

/**
 * Native Auggie session id helpers.
 * Resume/fork use ACP UUIDs from `auggie session list` / session/new.
 * Non-empty session *file* paths are still accepted for older threads that stored them.
 * Empty `.jsonl` pin files are never valid resume targets (they caused workspace history bleed).
 */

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

/** Native Auggie session ids are UUIDs (full or truncated hex). */
export function isSessionUuid(value: string | undefined): boolean {
  if (!value?.trim()) {
    return false;
  }
  const v = value.trim();
  if (isSessionFilePath(v) || v.startsWith('ui-')) {
    return false;
  }
  return (
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v) ||
    /^[0-9a-f]{8,}$/i.test(v)
  );
}

export function sessionFileHasContent(filePath: string | undefined): boolean {
  if (!filePath) {
    return false;
  }
  try {
    if (!fs.existsSync(filePath)) {
      return false;
    }
    return fs.statSync(filePath).size > 0;
  } catch {
    return false;
  }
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
