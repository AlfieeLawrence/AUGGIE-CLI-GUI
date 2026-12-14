import assert from 'node:assert/strict';
import test from 'node:test';
import {
  aggregateReviewDiffTotals,
  formatReviewDiffTotals,
  nextReviewDockCollapsed,
  reviewPathsAdded,
} from './reviewDock';

test('aggregateReviewDiffTotals sums +X −Y across files', () => {
  const totals = aggregateReviewDiffTotals([
    { additions: 10, deletions: 2 },
    { additions: 5, deletions: 1 },
    { additions: undefined, deletions: 3 },
  ]);
  assert.equal(totals.fileCount, 3);
  assert.equal(totals.additions, 15);
  assert.equal(totals.deletions, 6);
  assert.equal(formatReviewDiffTotals(totals), '+15 −6');
});

test('Change Review stays collapsed until the user toggles (never auto-expands)', () => {
  assert.equal(
    nextReviewDockCollapsed({ currentlyCollapsed: true }),
    true,
  );
  assert.equal(
    nextReviewDockCollapsed({ currentlyCollapsed: true, userToggled: true }),
    false,
  );
  assert.equal(
    nextReviewDockCollapsed({ currentlyCollapsed: false, userToggled: true }),
    true,
  );
  // New files while collapsed → stay collapsed.
  assert.equal(
    nextReviewDockCollapsed({ currentlyCollapsed: true, newFilesAdded: true }),
    true,
  );
  assert.equal(
    nextReviewDockCollapsed({ currentlyCollapsed: true, newFilesAdded: false }),
    true,
  );
  assert.equal(
    nextReviewDockCollapsed({ currentlyCollapsed: false, newFilesAdded: true }),
    false,
  );

  assert.equal(
    reviewPathsAdded([{ path: 'a.ts' }], [{ path: 'a.ts' }, { path: 'b.ts' }]),
    true,
  );
  assert.equal(
    reviewPathsAdded([{ path: 'a.ts' }], [{ path: 'a.ts' }]),
    false,
  );
});
