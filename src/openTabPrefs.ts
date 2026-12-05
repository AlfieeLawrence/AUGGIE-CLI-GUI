import type { ThinkingEffort } from './defaults';
import type { PermissionPreset } from './permissions';

/** Composer selections scoped to one open sidebar tab. */
export interface OpenTabComposerPrefs {
  model: string;
  effort: ThinkingEffort;
  permissionMode: PermissionPreset;
}

/**
 * In-memory per-open-tab model / effort / permissionMode.
 * Closing a tab deletes its entry so History reopen / new draft seed from defaults.
 */
export class OpenTabPrefsStore {
  private readonly prefs = new Map<string, OpenTabComposerPrefs>();

  get(threadId: string): OpenTabComposerPrefs | undefined {
    const id = threadId.trim();
    return id ? this.prefs.get(id) : undefined;
  }

  has(threadId: string): boolean {
    const id = threadId.trim();
    return Boolean(id && this.prefs.has(id));
  }

  set(threadId: string, value: OpenTabComposerPrefs): OpenTabComposerPrefs {
    const id = threadId.trim();
    const next: OpenTabComposerPrefs = {
      model: value.model,
      effort: value.effort,
      permissionMode: value.permissionMode,
    };
    this.prefs.set(id, next);
    return { ...next };
  }

  update(
    threadId: string,
    patch: Partial<OpenTabComposerPrefs>,
  ): OpenTabComposerPrefs | undefined {
    const cur = this.get(threadId);
    if (!cur) {
      return undefined;
    }
    return this.set(threadId, { ...cur, ...patch });
  }

  /**
   * Return existing prefs, or seed from `defaults` when the tab is newly opened.
   */
  ensure(threadId: string, defaults: OpenTabComposerPrefs): OpenTabComposerPrefs {
    const existing = this.get(threadId);
    if (existing) {
      return { ...existing };
    }
    return this.set(threadId, defaults);
  }

  /** Drop prefs when the tab is closed (History reopen must re-seed defaults). */
  delete(threadId: string): boolean {
    const id = threadId.trim();
    return id ? this.prefs.delete(id) : false;
  }

  clear(): void {
    this.prefs.clear();
  }

  size(): number {
    return this.prefs.size;
  }

  /** Test / debug helper. */
  snapshot(): Map<string, OpenTabComposerPrefs> {
    const out = new Map<string, OpenTabComposerPrefs>();
    for (const [id, value] of this.prefs) {
      out.set(id, { ...value });
    }
    return out;
  }
}

/**
 * Resolve whether reopening a thread should use stored open-tab prefs or defaults.
 * Closed tabs have no entry → defaults. Still-open tabs keep their map entry.
 */
export function resolveComposerPrefsForOpen(
  store: OpenTabPrefsStore,
  threadId: string,
  defaults: OpenTabComposerPrefs,
): OpenTabComposerPrefs {
  return store.ensure(threadId, defaults);
}
