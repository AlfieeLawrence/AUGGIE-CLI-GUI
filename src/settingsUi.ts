/**
 * Pure Settings-drawer helpers (labels + scroll anchors) for the thin webview GUI.
 */

import type { PermissionPreset } from './types';

export const PERMISSION_SEGMENTS: ReadonlyArray<{
  id: PermissionPreset;
  label: string;
}> = [
  { id: 'strict', label: 'Read-Only' },
  { id: 'assisted', label: 'Assisted' },
  { id: 'interactive_plus', label: 'Interactive+' },
  { id: 'autopilot', label: 'Autopilot' },
];

/** Always non-empty disclosure title for the per-model exclusion `<summary>`. */
export function formatExcludedModelsSummary(count: number): string {
  const n = Number.isFinite(count) ? Math.max(0, Math.floor(count)) : 0;
  return `Excluded models (${n})`;
}

export interface SettingsScrollAnchors {
  panelScrollTop: number;
  scrollTop: number;
  dropdownOpen: boolean;
}

/**
 * Merge scroll anchors so optimistic Settings re-renders (chip / toggle / segment
 * clicks) never jump the panel or collapse the exclusion disclosure.
 */
export function nextSettingsScrollAnchors(
  current: SettingsScrollAnchors,
  patch: Partial<SettingsScrollAnchors> = {},
): SettingsScrollAnchors {
  return {
    panelScrollTop:
      typeof patch.panelScrollTop === 'number' && Number.isFinite(patch.panelScrollTop)
        ? Math.max(0, patch.panelScrollTop)
        : current.panelScrollTop,
    scrollTop:
      typeof patch.scrollTop === 'number' && Number.isFinite(patch.scrollTop)
        ? Math.max(0, patch.scrollTop)
        : current.scrollTop,
    dropdownOpen:
      typeof patch.dropdownOpen === 'boolean' ? patch.dropdownOpen : current.dropdownOpen,
  };
}

/** Compact CLI status line for the Settings Auggie CLI card. */
/** The one action button on the CLI status card. */
export function cliActionButton(input: {
  updateAvailable?: boolean;
  latestVersion?: string;
  checkFailed?: boolean;
  checking?: boolean;
}): { label: string; op: 'updateCli' | 'checkCliUpdate'; disabled: boolean } {
  const disabled = Boolean(input.checking);
  const latest = String(input.latestVersion || '').trim().replace(/^v/i, '');
  if (input.updateAvailable) {
    return { label: latest ? `Update CLI to v${latest}` : 'Update CLI', op: 'updateCli', disabled };
  }
  if (input.checkFailed) return { label: 'Update CLI', op: 'updateCli', disabled };
  return { label: 'Check for updates', op: 'checkCliUpdate', disabled };
}

export function formatCliStatusLine(input: {
  installedVersion?: string;
  updateAvailable?: boolean;
  latestVersion?: string;
  checkFailed?: boolean;
}): string {
  const ver = String(input.installedVersion || '').trim();
  const prefix = ver ? `v${ver.replace(/^v/i, '')}` : 'Version unknown';
  if (input.updateAvailable && input.latestVersion) {
    return `${prefix} · Update available (v${String(input.latestVersion).replace(/^v/i, '')})`;
  }
  if (input.updateAvailable) return `${prefix} · Update available`;
  if (input.checkFailed) return `${prefix} · Check failed`;
  return `${prefix} · Up to date`;
}
