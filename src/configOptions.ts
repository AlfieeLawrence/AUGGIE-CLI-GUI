export interface SessionConfigOption {
  id?: string;
  configId?: string;
  name?: string;
  category?: string | null;
  type?: string;
  currentValue?: string | boolean;
  options?: Array<
    | { value?: string; id?: string; name?: string }
    | { group?: string; groupId?: string; name?: string; options?: Array<{ value?: string; id?: string; name?: string }> }
  >;
}

export interface ResolvedConfigTargets {
  modelConfigId?: string;
  thoughtConfigId?: string;
  modelOption?: SessionConfigOption;
  thoughtOption?: SessionConfigOption;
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
    modelOption: modelOpt,
    thoughtOption: thoughtOpt,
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

/** Flatten select option values (including grouped options). */
export function flattenSelectValues(
  option: SessionConfigOption | undefined,
): Array<{ value: string; name?: string }> {
  if (!option?.options?.length) {
    return [];
  }
  const out: Array<{ value: string; name?: string }> = [];
  for (const entry of option.options) {
    if (!entry || typeof entry !== 'object') {
      continue;
    }
    if ('options' in entry && Array.isArray(entry.options)) {
      for (const child of entry.options) {
        const value = String(child.value ?? child.id ?? '').trim();
        if (value) {
          out.push({ value, name: child.name });
        }
      }
      continue;
    }
    const value = String(
      (entry as { value?: string; id?: string }).value ??
        (entry as { value?: string; id?: string }).id ??
        '',
    ).trim();
    if (value) {
      out.push({ value, name: (entry as { name?: string }).name });
    }
  }
  return out;
}

/**
 * Map a desired catalog model/effort id onto an advertised ACP select value.
 * Agents reject unknown values — never send a raw catalog id that isn't listed.
 */
export function resolveSelectValue(
  option: SessionConfigOption | undefined,
  desired: string | undefined,
): string | undefined {
  const want = desired?.trim();
  if (!want) {
    return undefined;
  }
  const values = flattenSelectValues(option);
  if (!values.length) {
    // Agent didn't advertise a list — send the desired id and let it accept/reject.
    return want;
  }

  const lower = want.toLowerCase();
  const exact = values.find((v) => v.value.toLowerCase() === lower);
  if (exact) {
    return exact.value;
  }
  const byName = values.find((v) => (v.name || '').toLowerCase() === lower);
  if (byName) {
    return byName.value;
  }
  const normalizePrefix = (value: string) => {
    const text = value.trim().toLowerCase();
    return text.startsWith('augment/') ? text.slice('augment/'.length) : text;
  };
  const normalizedWant = normalizePrefix(lower);
  const normalizedHit = values.find((v) => normalizePrefix(v.value) === normalizedWant);
  if (normalizedHit) {
    return normalizedHit.value;
  }

  // Catalog ids often look like "claude-opus-5.5"; ACP values may be shorter aliases.
  const includes = values.find(
    (v) =>
      v.value.toLowerCase().includes(lower) ||
      lower.includes(v.value.toLowerCase()) ||
      (v.name || '').toLowerCase().includes(lower) ||
      lower.includes((v.name || '').toLowerCase()),
  );
  if (includes) {
    return includes.value;
  }
  // Strip provider prefix (anthropic/claude-…) and retry.
  const bare = lower.includes('/') ? lower.split('/').pop()! : lower;
  const bareHit = values.find(
    (v) =>
      v.value.toLowerCase() === bare ||
      v.value.toLowerCase().endsWith(bare) ||
      bare.endsWith(v.value.toLowerCase()),
  );
  return bareHit?.value;
}

/** True when currentValue already matches the desired select value. */
export function selectValueMatches(
  current: string | boolean | undefined,
  desired: string | undefined,
): boolean {
  if (desired == null || desired === '') {
    return true;
  }
  if (current == null) {
    return false;
  }
  const a = String(current).trim().toLowerCase();
  const b = desired.trim().toLowerCase();
  if (a === b) {
    return true;
  }
  return a.endsWith(b) || b.endsWith(a) || a.includes(b) || b.includes(a);
}

/** Candidate configIds to try when session/new did not advertise categories. */
export function fallbackModelConfigIds(): string[] {
  return ['model', 'models'];
}

export function fallbackThoughtConfigIds(): string[] {
  return ['thought_level', 'thinking', 'thinking_effort', 'effort'];
}
