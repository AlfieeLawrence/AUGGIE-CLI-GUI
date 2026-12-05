import assert from 'node:assert/strict';
import test from 'node:test';
import { provideBeforeBaselineContent } from './beforeBaseline';
import { ReviewLifecycleController } from './reviewLifecycle';
import type { ReviewTrackerFs } from './reviewTracker';

function memoryFs(initial: Record<string, string> = {}): ReviewTrackerFs & {
  store: Map<string, string>;
} {
  const store = new Map<string, string>(Object.entries(initial));
  return {
    store,
    exists: (abs) => store.has(abs),
    read: (abs) => (store.has(abs) ? store.get(abs)! : null),
    write: (abs, content) => {
      store.set(abs, content);
    },
    unlink: (abs) => {
      store.delete(abs);
    },
    mkdirp: () => {
      // no-op
    },
  };
}

const join = (root: string, rel: string) => `${root}/${rel.replace(/\\/g, '/')}`;

/**
 * File with changes on lines 2 and 7 (separate hunks) AND a contiguous mid-block.
 * Lines (1-based):
 * 1 hdr
 * 2 OLD_TOP → NEW_TOP   (separate hunk)
 * 3 mid
 * 4 keep-me
 * 5 OLD_A → NEW_A       (contiguous block with line 6–7 style)
 * 6 OLD_B → NEW_B
 * 7 OLD_C → NEW_C       (lower line to Keep first)
 * 8 foot
 */
function seedSeparateAndContiguous(ctrl: ReviewLifecycleController): {
  rel: string;
  baseline: string;
  live: string;
  line2: number;
  line7: number;
} {
  const baseline =
    'hdr\nOLD_TOP\nmid\nkeep-me\nOLD_A\nOLD_B\nOLD_C\nfoot\n';
  const live = 'hdr\nNEW_TOP\nmid\nkeep-me\nNEW_A\nNEW_B\nNEW_C\nfoot\n';
  const rel = 'src/demo.ts';
  ctrl.seedPending(rel, baseline, live);
  return { rel, baseline, live, line2: 2, line7: 7 };
}

test('lifecycle: keepSelected line7 then undoSelected line2 — provider keeps line7, recompute cannot rewind', () => {
  const ctrl = new ReviewLifecycleController('/ws', memoryFs(), join, 'thread-a');
  try {
    const { rel, line2, line7 } = seedSeparateAndContiguous(ctrl);
    assert.ok(ctrl.pendingHunks(rel).length >= 2);

    assert.equal(ctrl.keepSelected(rel, line7, line7), true);
    const baselineAfterKeep = ctrl.getBaselineText(rel)!;
    assert.match(baselineAfterKeep, /NEW_C/);
    assert.equal(ctrl.provideBefore(rel), baselineAfterKeep);
    assert.equal(
      provideBeforeBaselineContent(`/${rel}`, 'thread=thread-a'),
      baselineAfterKeep,
    );
    const pendingAfterKeep = ctrl.pendingHunks(rel).flatMap((h) => h.modLines);
    assert.ok(!pendingAfterKeep.includes('NEW_C'));

    // Undo line 2 + explicit onDidChange/onDidSave recompute.
    assert.equal(ctrl.undoSelected(rel, line2, line2), true);
    ctrl.recomputeFromLive(rel, ctrl.getLiveText(rel)!);

    assert.equal(ctrl.getBaselineText(rel), baselineAfterKeep);
    assert.equal(ctrl.provideBefore(rel), baselineAfterKeep);
    assert.match(ctrl.getLiveText(rel)!, /NEW_C/);
    assert.equal(ctrl.getLiveText(rel)!.includes('NEW_TOP'), false);
    const pendingAfterUndo = ctrl.pendingHunks(rel).flatMap((h) => h.modLines);
    assert.ok(!pendingAfterUndo.includes('NEW_C'));
  } finally {
    ctrl.dispose();
  }
});

test('lifecycle: keepChange line7 then undoChange line2 — baselineHash stable across recompute', () => {
  const ctrl = new ReviewLifecycleController('/ws', memoryFs(), join, 'thread-b');
  try {
    const { rel, line2, line7 } = seedSeparateAndContiguous(ctrl);

    assert.equal(ctrl.keepChange(rel, line7), true);
    const baselineAfterKeep = ctrl.getBaselineText(rel)!;
    assert.match(baselineAfterKeep, /NEW_C/);
    assert.equal(ctrl.provideBefore(rel), baselineAfterKeep);
    // keepChange folds the whole contiguous block at line7; only TOP remains pending.
    assert.ok(ctrl.pendingHunks(rel).some((h) => h.modLines.includes('NEW_TOP')));
    assert.ok(!ctrl.pendingHunks(rel).flatMap((h) => h.modLines).includes('NEW_C'));

    assert.equal(ctrl.undoChange(rel, line2), true);
    const liveAfterUndo =
      ctrl.getLiveText(rel) ??
      // Entry may already be net-zero cleared — reconstruct expected live from undo.
      baselineAfterKeep;
    // Explicit watcher/save recomputes must not resurrect NEW_C as pending.
    ctrl.recomputeFromLive(rel, liveAfterUndo);
    ctrl.recomputeFromLive(rel, liveAfterUndo);

    if (ctrl.getChange(rel)) {
      assert.equal(ctrl.getBaselineText(rel), baselineAfterKeep);
      assert.equal(ctrl.provideBefore(rel), baselineAfterKeep);
      assert.ok(!ctrl.pendingHunks(rel).flatMap((h) => h.modLines).includes('NEW_C'));
    } else {
      // Auto-cleared: undoing the last remaining hunk made baseline === live.
      assert.equal(ctrl.provideBefore(rel), '');
      assert.match(liveAfterUndo, /NEW_C/);
      assert.equal(liveAfterUndo.includes('NEW_TOP'), false);
    }
  } finally {
    ctrl.dispose();
  }
});

test('lifecycle: contiguous block keep lower then undo above never resurrects kept line', () => {
  const ctrl = new ReviewLifecycleController('/ws', memoryFs(), join);
  try {
    const baseline = 'a\nOLD1\nOLD2\nOLD3\nz\n';
    const live = 'a\nNEW1\nNEW2\nNEW3\nz\n';
    const rel = 'block.ts';
    ctrl.seedPending(rel, baseline, live);
    // Single contiguous change covering lines 2–4.
    assert.equal(ctrl.pendingHunks(rel).length, 1);

    assert.equal(ctrl.keepSelected(rel, 4, 4), true); // Keep NEW3
    const keptBaseline = ctrl.getBaselineText(rel)!;
    assert.match(keptBaseline, /NEW3/);
    assert.equal(ctrl.provideBefore(rel), keptBaseline);

    assert.equal(ctrl.undoSelected(rel, 2, 2), true); // Undo NEW1
    ctrl.recomputeFromLive(rel, ctrl.getLiveText(rel)!);

    assert.equal(ctrl.getBaselineText(rel), keptBaseline);
    assert.equal(ctrl.provideBefore(rel), keptBaseline);
    assert.match(ctrl.getLiveText(rel)!, /NEW3/);
    assert.equal(ctrl.getLiveText(rel)!.includes('NEW1'), false);
    assert.ok(!ctrl.pendingHunks(rel).flatMap((h) => h.modLines).includes('NEW3'));
  } finally {
    ctrl.dispose();
  }
});

test('log sequence: keep line7 → undo line2 clears → watcher/save must NOT resurrect against old preTurn', () => {
  const ctrl = new ReviewLifecycleController('/ws', memoryFs(), join, 'thread-log');
  try {
    // Matches ACP log: pre-turn 1c90eb44-style baseline, live with lines 2 & 7 changed.
    const preTurn =
      'line1\nOLD2\nline3\nline4\nline5\nline6\nOLD7\n';
    const live =
      'line1\nNEW2\nline3\nline4\nline5\nline6\nNEW7\n';
    const rel = 'text.md';

    ctrl.startTurn();
    ctrl.seedPending(rel, preTurn, live);
    assert.equal(ctrl.getPreTurnBaseline(rel), preTurn);
    assert.ok(ctrl.pendingHunks(rel).length >= 2);
    ctrl.endTurn(); // turn over — watchers must not create NEW pending entries

    // Keep line 7 → baseline advances (pendingHunkCount drops).
    assert.equal(ctrl.keepSelected(rel, 7, 7), true);
    const advanced = ctrl.getBaselineText(rel)!;
    assert.match(advanced, /NEW7/);
    assert.notEqual(advanced, preTurn);
    // Pre-turn snapshot must advance with Keep (not stay frozen at preTurn).
    assert.equal(ctrl.getPreTurnBaseline(rel), advanced);

    // Undo line 2 → live catches advanced baseline → net-zero clear (pendingHunkCount=0).
    assert.equal(ctrl.undoSelected(rel, 2, 2), true);
    assert.equal(ctrl.getChange(rel), undefined);
    assert.equal(ctrl.pendingCount(), 0);
    assert.equal(ctrl.getPreTurnBaseline(rel), undefined);

    // Exact post-clear race from the log: onDidSave + FileSystemWatcher fire with
    // disk content === advanced baseline (8e6fdfdf). Must stay cleared.
    ctrl.simulateWatcherOrSave(rel, advanced);
    ctrl.simulateWatcherOrSave(rel, advanced);
    assert.equal(ctrl.pendingCount(), 0);
    assert.equal(ctrl.getChange(rel), undefined);
    assert.equal(ctrl.provideBefore(rel), '');
  } finally {
    ctrl.dispose();
  }
});

test('lifecycle: recompute never rewinds baseline to a stale pre-Keep snapshot', () => {
  const ctrl = new ReviewLifecycleController('/ws', memoryFs(), join);
  try {
    const { rel, baseline, live, line7 } = seedSeparateAndContiguous(ctrl);
    const stale = ctrl.exportSnapshots(); // pre-Keep

    assert.equal(ctrl.keepSelected(rel, line7, line7), true);
    const advanced = ctrl.getBaselineText(rel)!;
    assert.notEqual(advanced, baseline);

    // Simulate a buggy watcher reloading a stale thread snapshot, then recompute.
    // Production withReviewThread persists Keep before live-sync; this asserts
    // recompute alone cannot invent a rewind if baseline is already advanced.
    // If someone importSnapshots(stale) that WOULD rewind — so we assert the
    // correct order: persist Keep first (already done), then recompute.
    ctrl.recomputeFromLive(rel, live);
    assert.equal(ctrl.getBaselineText(rel), advanced);
    assert.equal(ctrl.provideBefore(rel), advanced);

    // If a stale import happens, Keep must be re-applied from reviewByThread
    // that was exported after Keep — not from preTurn. Document the hazard:
    ctrl.importSnapshots(stale);
    assert.equal(ctrl.getBaselineText(rel), baseline); // stale import rewinds (hazard)
    // Production fix: reviewByThread always exported AFTER Keep, so live-sync
    // importSnapshots loads the advanced baseline — not `stale`.
    ctrl.importSnapshots(
      new Map([[rel, { ...stale.get(rel)!, before: advanced, after: live }]]),
    );
    ctrl.recomputeFromLive(rel, live);
    assert.equal(ctrl.getBaselineText(rel), advanced);
    assert.equal(ctrl.provideBefore(rel), advanced);
  } finally {
    ctrl.dispose();
  }
});
