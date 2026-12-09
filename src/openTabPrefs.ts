import type { ThinkingEffort } from './defaults';
import type { PermissionPreset } from './permissions';

/** Composer selections scoped to one open sidebar tab (`openTabControls`). */
export interface OpenTabComposerPrefs {
  model: string;
  effort: ThinkingEffort;
  permissionMode: PermissionPreset;
  /**
   * True when the user set permission via the chat composer.
   * Settings Default Permission Mode must not overwrite overridden tabs.
   */
  permissionModeOverridden?: boolean;
  /** Last concrete ACP model resolved while this tab was on an Auto profile. */
  lastRoutedModelId?: string;
  /** Auto profile that produced lastRoutedModelId (stickiness resets on profile change). */
  lastRoutedProfile?: string;
  /** Tier of lastRoutedModelId (correction escalation). */
  lastRoutedTier?: 1 | 2 | 3 | 4;
  /** Auto turns completed on this tab (for cache-aware stickiness). */
  autoTurnIndex?: number;
}

export type OpenTabControls = OpenTabPrefsStore;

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
      permissionModeOverridden: Boolean(value.permissionModeOverridden),
    };
    if (value.lastRoutedModelId) {
      next.lastRoutedModelId = value.lastRoutedModelId;
    }
    if (value.lastRoutedProfile) {
      next.lastRoutedProfile = value.lastRoutedProfile;
    }
    if (value.lastRoutedTier === 1 || value.lastRoutedTier === 2 || value.lastRoutedTier === 3 || value.lastRoutedTier === 4) {
      next.lastRoutedTier = value.lastRoutedTier;
    }
    if (typeof value.autoTurnIndex === 'number') {
      next.autoTurnIndex = value.autoTurnIndex;
    }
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

/**
 * Permission mode for ACP policy: prefer the target/running tab's openTabControls
 * entry; fall back to the Global Settings default only when no tab entry exists.
 */
export function resolvePermissionModeForThread(
  store: OpenTabPrefsStore,
  threadId: string | undefined,
  globalDefault: PermissionPreset,
): PermissionPreset {
  const id = (threadId || '').trim();
  if (id) {
    const prefs = store.get(id);
    if (prefs) {
      return prefs.permissionMode;
    }
  }
  return globalDefault;
}

/**
 * Whether Settings Default Permission Mode may update an open tab.
 * Never touch overridden tabs or non-draft sessions with content.
 */
export function shouldApplyDefaultPermissionToTab(
  prefs: OpenTabComposerPrefs | undefined,
  opts: { isDraft: boolean; messageCount: number },
): boolean {
  if (prefs?.permissionModeOverridden) {
    return false;
  }
  // Missing entry → will seed on next activate; applying now is only for open empty drafts.
  if (!prefs) {
    return Boolean(opts.isDraft) && !(Number(opts.messageCount) > 0);
  }
  return Boolean(opts.isDraft) && !(Number(opts.messageCount) > 0);
}

/** Normalize a raw permission preset string. */
export function normalizePermissionPreset(raw: string | undefined): PermissionPreset {
  const v = (raw || 'assisted').trim().toLowerCase();
  if (v === 'strict') return 'strict';
  if (v === 'autopilot') return 'autopilot';
  if (
    v === 'interactive_plus' ||
    v === 'interactive+' ||
    v === 'interactive-plus' ||
    v === 'workspace'
  ) {
    return 'interactive_plus';
  }
  return 'assisted';
}

/**
 * Detect stale workspace / folder shadows that would hide ConfigurationTarget.Global.
 */
export function hasPermissionPresetWorkspaceShadow(inspected: {
  workspaceValue?: string;
  workspaceFolderValue?: string;
} | undefined): boolean {
  if (!inspected) {
    return false;
  }
  return inspected.workspaceValue !== undefined || inspected.workspaceFolderValue !== undefined;
}
