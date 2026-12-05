import { normalizeRel } from './reviewTracker';

/** In-memory registry for `auggie-before://` virtual documents (native Diff Editor). */
const beforeBaselineByKey = new Map<string, string>();

export function setBeforeBaseline(relPath: string, content: string): void {
  beforeBaselineByKey.set(normalizeRel(relPath), content);
}

export function getBeforeBaseline(relPath: string): string | undefined {
  return beforeBaselineByKey.get(normalizeRel(relPath));
}

export function clearBeforeBaselines(): void {
  beforeBaselineByKey.clear();
}

/** Resolve content for an `auggie-before` URI path (`/rel/path`). */
export function provideBeforeBaselineContent(uriPath: string): string {
  const key = normalizeRel(uriPath.replace(/^\//, ''));
  return getBeforeBaseline(key) ?? '';
}
