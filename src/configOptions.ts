export interface SessionConfigOption {
  id?: string;
  configId?: string;
  name?: string;
  category?: string | null;
  type?: string;
  currentValue?: string | boolean;
  options?: Array<{ value?: string; id?: string; name?: string } | { options?: unknown }>;
}

export interface ResolvedConfigTargets {
  modelConfigId?: string;
  thoughtConfigId?: string;
  raw: SessionConfigOption[];
}

/**
 * Resolve ACP session/new configOptions for model + thought_level categories.
 * Prefer category matches; fall back to known id/name heuristics.
 */
export function resolveConfigTargets(options: SessionConfigOption[] | undefined): ResolvedConfigTargets {
  const raw = Array.isArray(options) ? options : [];
  const byCategory = (category: string) =>
    raw.find((o) => String(o.category ?? '').toLowerCase() === category);

  const modelOpt =
    byCategory('model') ||
    raw.find((o) => /^(model|models)$/i.test(String(o.configId ?? o.id ?? ''))) ||
    raw.find((o) => /model/i.test(String(o.name ?? '')));

  const thoughtOpt =
    byCategory('thought_level') ||
    raw.find((o) =>
      /^(thinking|thinking_effort|thought_level|effort)$/i.test(String(o.configId ?? o.id ?? '')),
    ) ||
    raw.find((o) => /think|effort|reason/i.test(String(o.name ?? '')));

  return {
    modelConfigId: optionId(modelOpt),
    thoughtConfigId: optionId(thoughtOpt),
    raw,
  };
}

export function optionId(option: SessionConfigOption | undefined): string | undefined {
  if (!option) {
    return undefined;
  }
  const id = option.configId ?? option.id;
  return typeof id === 'string' && id.trim() ? id.trim() : undefined;
}

/** Candidate configIds to try when session/new did not advertise categories. */
export function fallbackModelConfigIds(): string[] {
  return ['model', 'models'];
}

export function fallbackThoughtConfigIds(): string[] {
  return ['thought_level', 'thinking', 'thinking_effort', 'effort'];
}
