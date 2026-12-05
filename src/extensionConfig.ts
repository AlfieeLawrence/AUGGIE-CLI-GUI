import * as vscode from 'vscode';
import { acpLog } from './acpLog';
import {
  EXT_CONFIG_SECTION,
  contributedConfigPropertyIds,
  fullConfigId,
  valuesEqual,
  type ExtConfigKey,
} from './extensionConfigKeys';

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

  // Treat undefined/'' equivalently for string clears when both mean "unset/empty".
  const normalizedExisting = existing === undefined && value === '' ? '' : existing;
  if (valuesEqual(normalizedExisting, value)) {
    return { updated: false, ok: true };
  }

  if (!isContributedConfigKey(key)) {
    const error = `${fullConfigId(key)} is not a registered configuration`;
    acpLog.warn('config.update.skipped_unregistered', { key: fullConfigId(key), error });
    return { updated: false, ok: false, error };
  }

  try {
    await cfg.update(key, value, target);
    return { updated: true, ok: true };
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    acpLog.error('config.update.failed', { key: fullConfigId(key), error });
    return { updated: false, ok: false, error };
  }
}
