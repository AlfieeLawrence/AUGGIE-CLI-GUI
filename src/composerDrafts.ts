/** Unsent composer text kept separately for each tab. */

export interface ComposerDraft {
  text: string;
  selectionStart?: number;
  selectionEnd?: number;
}

export class ComposerDraftStore {
  readonly draftsByTabId = new Map<string, ComposerDraft>();

  save(tabId: string | undefined, draft: ComposerDraft): void {
    if (!tabId) return;
    if (!draft.text) {
      this.draftsByTabId.delete(tabId);
      return;
    }
    this.draftsByTabId.set(tabId, { ...draft });
  }

  get(tabId: string | undefined): ComposerDraft {
    if (!tabId) return { text: '' };
    const draft = this.draftsByTabId.get(tabId);
    return draft ? { ...draft } : { text: '' };
  }

  /** Save the tab being left and return the draft to show for the next tab. */
  switchTab(
    fromTabId: string | undefined,
    current: ComposerDraft,
    nextTabId: string | undefined,
  ): ComposerDraft {
    if (fromTabId && fromTabId !== nextTabId) this.save(fromTabId, current);
    return this.get(nextTabId);
  }

  /** A sent or queued message consumes the draft. */
  clear(tabId: string | undefined): void {
    if (tabId) this.draftsByTabId.delete(tabId);
  }

  close(tabId: string): void {
    this.draftsByTabId.delete(tabId);
  }
}
