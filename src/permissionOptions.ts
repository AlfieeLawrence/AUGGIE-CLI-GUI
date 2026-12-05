/** Minimal option shape — matches ACP PermissionOption without importing the SDK bridge. */
export interface PermissionOptionRef {
  optionId: string;
  name: string;
  kind: string;
}

/**
 * Resolve allow/deny optionIds even when Auggie mislabels both as `allow_once`.
 * Prefer reject_* kinds, then deny-like names; never treat a second allow as Deny.
 */
export function pickPermissionOptionIds(options: PermissionOptionRef[]): {
  allowOnceId?: string;
  allowAlwaysId?: string;
  denyId?: string;
} {
  const isDenyLike = (o: PermissionOptionRef): boolean => {
    const kind = (o.kind ?? '').toLowerCase();
    const name = (o.name ?? '').toLowerCase();
    return (
      kind === 'reject_once' ||
      kind === 'reject_always' ||
      /reject|deny|cancel|block|refuse|no\b/.test(kind) ||
      /^(deny|reject|cancel|block|no)\b/.test(name) ||
      /\b(deny|reject|cancel)\b/.test(name)
    );
  };
  const deny = options.find(isDenyLike);
  const allowCandidates = options.filter((o) => !isDenyLike(o));
  const allowAlways =
    allowCandidates.find((o) => o.kind === 'allow_always') ??
    allowCandidates.find((o) => /always|session|workspace/i.test(o.name ?? ''));
  const allowOnce =
    allowCandidates.find((o) => o.kind === 'allow_once') ??
    allowCandidates.find((o) => /allow|approve|yes|once/i.test(o.name ?? '')) ??
    allowCandidates[0];
  return {
    allowOnceId: allowOnce?.optionId,
    allowAlwaysId: allowAlways?.optionId,
    denyId: deny?.optionId,
  };
}
