/**
 * Canonical VS Code configuration keys for this extension (pure — no vscode import).
 * Full contributed ids are `auggieChat.<key>` — keep in sync with package.json.
 */
export const EXT_CONFIG_SECTION = 'auggieChat' as const;

/** Relative keys passed to getConfiguration('auggieChat').update(key, …). */
export const EXT_CONFIG_KEYS = [
  'auggiePath',
  'diffViewMode',
  'defaultModel',
  'autoRouterDefault',
  'routerExcludedModels',
  'routerExcludedVendors',
  'routerInclude500k',
  'routerStickyFollowUps',
  'routerIncludeLongContext',
  'routerStickiness',
  'defaultEffort',
  'thinkingEffort',
  'permissionPreset',
  'enableToolSearch',
  'idleHibernateMinutes',
  'discoverWorkspaces',
  'extraRules',
  'extraSkills',
  'pluginDirs',
  'chatFontSize',
] as const;

export type ExtConfigKey = (typeof EXT_CONFIG_KEYS)[number];

export function fullConfigId(key: ExtConfigKey | string): string {
  const k = String(key || '').trim();
  if (!k) return EXT_CONFIG_SECTION;
  return k.startsWith(`${EXT_CONFIG_SECTION}.`) ? k : `${EXT_CONFIG_SECTION}.${k}`;
}

/** Read contributed property ids from a package.json-like object. */
export function contributedConfigPropertyIds(
  packageJson?: { contributes?: { configuration?: unknown } },
): Set<string> {
  const ids = new Set<string>();
  const contrib = packageJson?.contributes?.configuration;
  const blocks = Array.isArray(contrib) ? contrib : contrib ? [contrib] : [];
  for (const block of blocks) {
    const props = (block as { properties?: Record<string, unknown> })?.properties;
    if (!props || typeof props !== 'object') continue;
    for (const id of Object.keys(props)) {
      ids.add(id);
    }
  }
  return ids;
}

export function valuesEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return false;
    return a.every((v, i) => valuesEqual(v, b[i]));
  }
  return false;
}
