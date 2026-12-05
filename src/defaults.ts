import type { CatalogModel } from './modelCatalog';

export type ThinkingEffort =
  | ''
  | 'off'
  | 'minimal'
  | 'low'
  | 'medium'
  | 'high'
  | 'xhigh'
  | 'max';

export const EFFORT_ORDER: ThinkingEffort[] = [
  '',
  'off',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
];

const FALLBACK_EFFORTS = ['low', 'medium', 'high', 'max'] as ThinkingEffort[];

/**
 * Validate preferred model against the live catalog; fall back to catalog default.
 */
export function resolveDefaultModel(
  models: CatalogModel[],
  preferred: string | undefined,
  catalogDefault?: string,
): string | undefined {
  const id = preferred?.trim();
  if (id && models.some((m) => m.id === id)) {
    return id;
  }
  if (catalogDefault && models.some((m) => m.id === catalogDefault)) {
    return catalogDefault;
  }
  return models.find((m) => !/prism|butler_/i.test(m.id))?.id ?? models[0]?.id;
}

/**
 * Validate preferred effort against a model's selectable levels.
 * Empty string means "account/model default" (omit --thinking when possible).
 */
export function resolveDefaultEffort(
  model: CatalogModel | undefined,
  preferred: string | undefined,
): ThinkingEffort {
  const levels = normalizeEffortLevels(model?.effortLevels);
  const want = (preferred ?? '').trim().toLowerCase() as ThinkingEffort;

  if (want === '') {
    return '';
  }
  if (levels.includes(want)) {
    return want;
  }
  for (const candidate of ['medium', 'low', 'high', 'minimal', 'xhigh', 'max', 'off'] as ThinkingEffort[]) {
    if (levels.includes(candidate)) {
      return candidate;
    }
  }
  return (levels[0] as ThinkingEffort) || '';
}

export function normalizeEffortLevels(raw: string[] | undefined): ThinkingEffort[] {
  if (!raw?.length) {
    return FALLBACK_EFFORTS.slice();
  }
  const cleaned = raw
    .map((v) => v.trim().toLowerCase())
    .filter(Boolean) as ThinkingEffort[];
  return cleaned.length ? cleaned : FALLBACK_EFFORTS.slice();
}

export function formatModelEffortBadge(
  modelLabel: string | undefined,
  effort: string | undefined,
): string {
  const model = (modelLabel || '').trim() || 'Model';
  const e = (effort || '').trim();
  if (!e || e === 'off') {
    return e === 'off' ? `${model} · off` : model;
  }
  return `${model} · ${e}`;
}

/**
 * Settings Default Model / Default Thinking Level may seed only untouched empty
 * draft tabs. Open non-draft sessions (with or without messages) keep their
 * composer selection. `newTask` (+) always reseeds from settings for the next draft.
 */
export function shouldSeedComposerFromSettingsDefaults(
  messageCountOrOpts: number | { messageCount: number; isDraft: boolean },
  isDraftLegacy?: boolean,
): boolean {
  if (typeof messageCountOrOpts === 'number') {
    // Legacy: messageCount only — treat as draft when second arg omitted/true.
    const isDraft = isDraftLegacy !== false;
    return isDraft && !(Number(messageCountOrOpts) > 0);
  }
  return Boolean(messageCountOrOpts.isDraft) && !(Number(messageCountOrOpts.messageCount) > 0);
}
