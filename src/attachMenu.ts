/**
 * Explicit attach-menu helpers. Clicking `+` only opens a chooser.
 * Search results never mutate pending attachments.
 */

export type AttachMenuOp = 'currentFile' | 'currentSelection' | 'search';

export interface AttachMenuItem {
  id: AttachMenuOp;
  label: string;
  detail: string;
}

export const ATTACH_MENU_ITEMS: AttachMenuItem[] = [
  {
    id: 'search',
    label: 'Attach Files / Screenshots…',
    detail: 'Choose files from disk',
  },
  {
    id: 'currentFile',
    label: 'Attach Active File',
    detail: 'Attach the active editor file',
  },
  {
    id: 'currentSelection',
    label: 'Attach Current Selection',
    detail: 'Attach the selected lines',
  },
];

/** `+` click opens the menu and leaves pending attachments unchanged. */
export function plusClickOpensAttachMenu<T>(pendingAttachments: readonly T[]): {
  openMenu: true;
  pendingAttachments: T[];
} {
  return { openMenu: true, pendingAttachments: pendingAttachments.slice() };
}

/** Cancelled or empty picker results are a no-op. */
export function applyPickerResult<T>(
  pendingAttachments: readonly T[],
  picked: readonly T[] | undefined | null,
): T[] {
  if (!picked || picked.length === 0) {
    return pendingAttachments.slice();
  }
  return [...pendingAttachments, ...picked];
}

/** `@` / `+` search hits are render-only and never become attachments. */
export function applyWorkspaceFileResults<T>(
  pendingAttachments: readonly T[],
  _results: unknown,
): T[] {
  return pendingAttachments.slice();
}

/** Ignore host attachment payloads that belong to another tab. */
export function shouldAcceptTabScopedAttachment(
  msgTabId: string | undefined,
  activeTabId: string | undefined,
): boolean {
  const incoming = String(msgTabId || '').trim();
  const active = String(activeTabId || '').trim();
  if (!incoming || !active) return false;
  return incoming === active;
}

/** Host `attach:quick` `menu` must never auto-stage files. */
export function hostAttachMenuShouldAutoAttach(): boolean {
  return false;
}
