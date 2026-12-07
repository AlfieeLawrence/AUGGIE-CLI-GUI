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

test('Change Review collapse persists across transcript updates and auto-expands on new files', () => {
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
  // New files while collapsed → auto-expand.
  assert.equal(
    nextReviewDockCollapsed({ currentlyCollapsed: true, newFilesAdded: true }),
    false,
  );
  // Same set while collapsed → stay collapsed (persist across re-renders).
  assert.equal(
    nextReviewDockCollapsed({ currentlyCollapsed: true, newFilesAdded: false }),
    true,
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
