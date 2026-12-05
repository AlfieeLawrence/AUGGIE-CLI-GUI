import * as vscode from 'vscode';
import { acpLog } from './acpLog';
import {
  EXT_CONFIG_SECTION,
  contributedConfigPropertyIds,
  fullConfigId,
  valuesEqual,
  type ExtConfigKey,
} from './extensionConfigKeys';
import { sortedStringArraysEqual } from './routerExclusions';

export {
  EXT_CONFIG_KEYS,
  EXT_CONFIG_SECTION,
  contributedConfigPropertyIds,
  fullConfigId,
  type ExtConfigKey,
} from './extensionConfigKeys';

export function isContributedConfigKey(
  key: string,
  contributed: Set<string> = contributedConfigPropertyIds(
    vscode.extensions.getExtension('augment-local.auggie-local-chat')?.packageJSON,
  ),
): boolean {
  return contributed.has(fullConfigId(key));
}

function configValuesEqual(existing: unknown, value: unknown): boolean {
  if (Array.isArray(value) || Array.isArray(existing)) {
    return sortedStringArraysEqual(existing ?? [], value ?? []);
  }
  // Treat undefined/'' equivalently for string clears when both mean "unset/empty".
  const normalizedExisting = existing === undefined && value === '' ? '' : existing;
  return valuesEqual(normalizedExisting, value);
}

/**
 * Clear Workspace / WorkspaceFolder shadows so Global writes are what `get()` returns.
 */
export async function clearExtConfigShadows(key: ExtConfigKey): Promise<void> {
  const cfg = vscode.workspace.getConfiguration(EXT_CONFIG_SECTION);
  const inspected = cfg.inspect(key);
  if (inspected?.workspaceValue !== undefined) {
    try {
      await cfg.update(key, undefined, vscode.ConfigurationTarget.Workspace);
    } catch (err) {
      acpLog.warn('config.shadow.clear_failed', {
        key: fullConfigId(key),
        target: 'workspace',
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
  if (inspected?.workspaceFolderValue !== undefined) {
    try {
      await cfg.update(key, undefined, vscode.ConfigurationTarget.WorkspaceFolder);
    } catch (err) {
      acpLog.warn('config.shadow.clear_failed', {
        key: fullConfigId(key),
        target: 'workspaceFolder',
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
}

/**
 * Write one User/Global setting only when the value changed.
 * Never throws to the caller — logs to Auggie ACP and returns ok=false on failure
 * so one bad key cannot block other settings writes.
 */
export async function updateExtConfigIfChanged(
  key: ExtConfigKey,
  value: unknown,
  target: vscode.ConfigurationTarget = vscode.ConfigurationTarget.Global,
): Promise<{ updated: boolean; ok: boolean; error?: string }> {
  const cfg = vscode.workspace.getConfiguration(EXT_CONFIG_SECTION);
  const current = cfg.inspect(key);
  const existing =
    target === vscode.ConfigurationTarget.Global
      ? current?.globalValue
      : target === vscode.ConfigurationTarget.Workspace
        ? current?.workspaceValue
        : current?.workspaceFolderValue;

  const hasShadow =
    target === vscode.ConfigurationTarget.Global &&
    (current?.workspaceValue !== undefined || current?.workspaceFolderValue !== undefined);

  if (!hasShadow && configValuesEqual(existing, value)) {
    return { updated: false, ok: true };
  }

  if (!isContributedConfigKey(key)) {
    const error = `${fullConfigId(key)} is not a registered configuration`;
    acpLog.warn('config.update.skipped_unregistered', { key: fullConfigId(key), error });
    return { updated: false, ok: false, error };
  }

  try {
    if (target === vscode.ConfigurationTarget.Global) {
      await clearExtConfigShadows(key);
    }
    // Skip Global write when only shadows needed clearing and Global already matches.
    if (configValuesEqual(cfg.inspect(key)?.globalValue, value)) {
      return { updated: hasShadow, ok: true };
    }
    await cfg.update(key, value, target);
    return { updated: true, ok: true };
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    acpLog.error('config.update.failed', { key: fullConfigId(key), error });
    return { updated: false, ok: false, error };
  }
}
