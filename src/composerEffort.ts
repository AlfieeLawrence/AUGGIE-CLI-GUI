import type { ThinkingEffort } from './defaults';
import { isVirtualAutoModel } from './modelRouter';

/** Tooltip when the composer effort control is locked to Auto. */
export const AUTO_EFFORT_TOOLTIP =
  'Managed by Auto router (live per-turn effort switching will activate automatically when Auggie exposes ACP thought_level)';

export interface ComposerEffortControlState {
  disabled: boolean;
  /** Visible select label — `"Auto"` while an Auto profile is selected. */
  display: string;
  /** Underlying manual effort preserved across Auto toggles (never `"auto"`). */
  storedEffort: ThinkingEffort;
  title: string;
}

/**
 * Composer effort dropdown presentation for the active tab's model selection.
 * Auto profiles lock the control; concrete models keep the stored manual effort.
 */
export function resolveComposerEffortControl(
  selectedModel: string,
  storedManualEffort: ThinkingEffort,
): ComposerEffortControlState {
  const stored = normalizeStoredEffort(storedManualEffort);
  if (isVirtualAutoModel(selectedModel)) {
    return {
      disabled: true,
      display: 'Auto',
      storedEffort: stored,
      title: AUTO_EFFORT_TOOLTIP,
    };
  }
  return {
    disabled: false,
    display: stored || 'default',
    storedEffort: stored,
    title: 'Thinking effort',
  };
}

/** Reject virtual/"auto" strings — effort state must stay a real ThinkingEffort. */
export function normalizeStoredEffort(raw: string | undefined): ThinkingEffort {
  const v = (raw ?? '').trim().toLowerCase();
  if (!v || v === 'auto' || isVirtualAutoModel(v)) {
    return 'medium';
  }
  return v as ThinkingEffort;
}

/**
 * Apply a composer model change while preserving manual effort across Auto toggles.
 * Incoming effort updates are ignored while the tab is (or becomes) Auto.
 */
export function applyComposerModelEffortTransition(input: {
  previousModel: string;
  nextModel: string;
  storedManualEffort: ThinkingEffort;
  /** Effort from the webview; ignored when next (or current Auto) selection is Auto. */
  incomingEffort?: string;
}): { model: string; effort: ThinkingEffort; ignoreEffortUpdate: boolean } {
  const nextModel = (input.nextModel || '').trim() || input.previousModel;
  const stored = normalizeStoredEffort(input.storedManualEffort);
  const nextIsAuto = isVirtualAutoModel(nextModel);

  if (nextIsAuto) {
    return {
      model: nextModel,
      effort: stored,
      ignoreEffortUpdate: true,
    };
  }

  // Leaving Auto (or staying manual): restore / keep stored manual effort.
  // Prefer stored over incoming when the previous selection was Auto so a
  // stale "Auto" display value cannot leak into effort state.
  if (isVirtualAutoModel(input.previousModel)) {
    return {
      model: nextModel,
      effort: stored,
      ignoreEffortUpdate: true,
    };
  }

  const incoming = (input.incomingEffort ?? '').trim();
  if (!incoming || incoming.toLowerCase() === 'auto' || isVirtualAutoModel(incoming)) {
    return {
      model: nextModel,
      effort: stored,
      ignoreEffortUpdate: Boolean(incoming),
    };
  }

  return {
    model: nextModel,
    effort: normalizeStoredEffort(incoming),
    ignoreEffortUpdate: false,
  };
}

/**
 * Whether the host should accept a thinkingEffort patch from the webview.
 * Always false while the tab's selected model is an Auto profile.
 */
export function shouldAcceptComposerEffortUpdate(
  selectedModel: string,
  incomingEffort: string | undefined,
): boolean {
  if (isVirtualAutoModel(selectedModel)) {
    return false;
  }
  const v = (incomingEffort ?? '').trim().toLowerCase();
  if (!v) {
    return true; // empty = account default is a valid manual choice
  }
  if (v === 'auto' || isVirtualAutoModel(v)) {
    return false;
  }
  return true;
}
