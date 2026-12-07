/** Aggregate +X −Y totals for the Change Review header. */
export function aggregateReviewDiffTotals(
  files: ReadonlyArray<{ additions?: number; deletions?: number }>,
): { fileCount: number; additions: number; deletions: number } {
  let additions = 0;
  let deletions = 0;
  for (const f of files) {
    if (typeof f.additions === 'number' && Number.isFinite(f.additions)) {
      additions += Math.max(0, f.additions);
    }
    if (typeof f.deletions === 'number' && Number.isFinite(f.deletions)) {
      deletions += Math.max(0, f.deletions);
    }
  }
  return { fileCount: files.length, additions, deletions };
}

export function formatReviewDiffTotals(totals: {
  additions: number;
  deletions: number;
}): string {
  return `+${totals.additions} −${totals.deletions}`;
}

/**
 * Collapse state for the Change Review dock.
 * User toggle wins; otherwise auto-expand only when new changed files arrive.
 */
export function nextReviewDockCollapsed(input: {
  currentlyCollapsed: boolean;
  userToggled?: boolean;
  /** True when this update introduced at least one new path. */
  newFilesAdded?: boolean;
}): boolean {
  if (input.userToggled) {
    return !input.currentlyCollapsed;
  }
  if (input.newFilesAdded) {
    return false;
  }
  return input.currentlyCollapsed;
}

/** Detect newly added review paths vs a previous snapshot. */
export function reviewPathsAdded(
  previous: ReadonlyArray<{ path: string }>,
  next: ReadonlyArray<{ path: string }>,
): boolean {
  if (!next.length) return false;
  const prev = new Set(previous.map((f) => f.path));
  return next.some((f) => !prev.has(f.path));
}
