/**
 * Composer / tab pending attachments.
 * Newly staged binaries always append. Only an identical non-ephemeral
 * workspace path is treated as a duplicate.
 */

export type AttachmentKind = 'image' | 'file';

export interface PendingAttachment {
  id: string;
  name: string;
  filePath: string;
  kind: AttachmentKind;
  /** True when the bytes live under os.tmpdir()/auggie-attachments. */
  ephemeral: boolean;
  mimeType?: string;
}

export interface OutboundAttachment {
  id: string;
  name: string;
  filePath: string;
  kind: AttachmentKind;
  ephemeral?: boolean;
  mimeType?: string;
}

/** User-message chip persisted with the thread (paths + metadata, never base64). */
export interface SentAttachmentRecord {
  id: string;
  path: string;
  name: string;
  kind: AttachmentKind;
  mimeType?: string;
}

export function attachmentPathKey(filePath: string): string {
  return String(filePath || '')
    .trim()
    .replace(/\\/g, '/')
    .replace(/\/+$/, '')
    .toLowerCase();
}

export function appendPendingAttachment(
  pending: readonly PendingAttachment[],
  att: PendingAttachment,
): { pending: PendingAttachment[]; added: boolean } {
  const filePath = String(att.filePath || '').trim();
  if (!filePath || !att.id) return { pending: pending.slice(), added: false };
  if (pending.some((existing) => existing.id === att.id)) {
    return { pending: pending.slice(), added: false };
  }
  if (!att.ephemeral) {
    const key = attachmentPathKey(filePath);
    if (pending.some((existing) => !existing.ephemeral && attachmentPathKey(existing.filePath) === key)) {
      return { pending: pending.slice(), added: false };
    }
  }
  return {
    pending: [...pending, { ...att, filePath }],
    added: true,
  };
}

export function removePendingAttachment(
  pending: readonly PendingAttachment[],
  id?: string,
  filePath?: string,
): PendingAttachment[] {
  const path = filePath?.trim();
  return pending.filter((att) => {
    if (id && att.id === id) return false;
    if (path && att.ephemeral && att.filePath === path) return false;
    return true;
  });
}

/** Append one staged file and register its path on the tab allowlist. */
export function recordStagedAttachment(
  state: {
    pendingAttachments: PendingAttachment[];
    explicitlyAllowedPaths: Set<string>;
  },
  att: PendingAttachment,
): boolean {
  const result = appendPendingAttachment(state.pendingAttachments, att);
  if (!result.added) return false;
  state.pendingAttachments = result.pending;
  const stored = result.pending[result.pending.length - 1];
  if (stored?.filePath) state.explicitlyAllowedPaths.add(stored.filePath);
  return true;
}

export function mergeRouterAttachedFiles(
  attachedFiles: readonly string[],
  attachments?: readonly { filePath?: string }[],
): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const push = (raw: string | undefined) => {
    const value = String(raw || '').trim();
    if (!value || seen.has(value)) return;
    seen.add(value);
    out.push(value);
  };
  for (const file of attachedFiles) push(file);
  for (const att of attachments || []) push(att.filePath);
  return out;
}

/**
 * Every chip the user sent, plus @-paths that were not already a chip.
 * Identical resolved paths collapse once. Distinct staged files stay distinct.
 */
export function resolveSentAttachments(input: {
  attachments?: readonly OutboundAttachment[];
  attachedPaths?: readonly string[];
  resolvePath?: (filePath: string) => string;
}): SentAttachmentRecord[] {
  const resolvePath = input.resolvePath ?? ((filePath: string) => filePath);
  const out: SentAttachmentRecord[] = [];
  const seen = new Set<string>();
  const push = (rec: SentAttachmentRecord) => {
    const resolved = String(rec.path || '').trim();
    if (!resolved) return;
    const key = attachmentPathKey(resolved);
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ ...rec, path: resolved });
  };
  for (const att of input.attachments || []) {
    const raw = String(att.filePath || '').trim();
    if (!raw) continue;
    const name = att.name?.trim() || raw.split(/[/\\]/).pop() || raw;
    push({
      id: att.id,
      path: resolvePath(raw),
      name,
      kind: att.kind === 'image' ? 'image' : 'file',
      mimeType: att.mimeType,
    });
  }
  (input.attachedPaths || []).forEach((raw, index) => {
    const trimmed = String(raw || '').trim().replace(/^@/, '');
    if (!trimmed) return;
    const resolved = resolvePath(trimmed);
    const name = resolved.split(/[/\\]/).pop() || resolved;
    push({
      id: `att-path-${index}`,
      path: resolved,
      name,
      kind: /\.(png|jpe?g|gif|webp|bmp|svg)$/i.test(name) ? 'image' : 'file',
    });
  });
  return out;
}

/** Chips that have a disk path and should be painted on a user bubble. */
export function visibleAttachmentChips<T extends { filePath?: string; path?: string }>(
  attachments: readonly T[] | undefined,
): T[] {
  return (attachments || []).filter((att) => String(att.filePath || att.path || '').trim().length > 0);
}
