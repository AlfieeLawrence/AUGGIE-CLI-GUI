import assert from 'node:assert/strict';
import test from 'node:test';
import {
  StaleHunkError,
  applyKeepHunkToBefore,
  applyKeepSelectedLinesToBefore,
  applyUndoHunkToAfter,
  applyUndoSelectedLinesToAfter,
  assertHunkFresh,
  computeDiffHunks,
  findHunkAtModifiedLine,
} from './diffHunks';
import { ReviewTracker, type ReviewTrackerFs, type TrackedChange } from './reviewTracker';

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

test('computeDiffHunks finds ordered change hunks', () => {
  const before = 'a\nb\nc\nd\n';
  const after = 'a\nB\nc\nD\nE\n';
  const hunks = computeDiffHunks(before, after);
  assert.ok(hunks.length >= 2);
  assert.equal(hunks[0]?.origLines.join('\n'), 'b');
  assert.equal(hunks[0]?.modLines.join('\n'), 'B');
});

test('keepHunk folds only one hunk into before while leaving other hunks pending', () => {
  const before = 'line1\nOLD_A\nline3\nOLD_B\nline5\n';
  const after = 'line1\nNEW_A\nline3\nNEW_B\nline5\n';
  const hunks = computeDiffHunks(before, after);
  assert.equal(hunks.length, 2);

  const nextBefore = applyKeepHunkToBefore(before, hunks[0]!);
  const remaining = computeDiffHunks(nextBefore, after);
  assert.equal(remaining.length, 1);
  assert.deepEqual(remaining[0]?.modLines, ['NEW_B']);
  assert.deepEqual(remaining[0]?.origLines, ['OLD_B']);
  // Live after unchanged — only before advanced.
  assert.equal(after, 'line1\nNEW_A\nline3\nNEW_B\nline5\n');
});

test('undoHunk reverts only one hunk in the live text while preserving other hunks', () => {
  const before = 'line1\nOLD_A\nline3\nOLD_B\nline5\n';
  const after = 'line1\nNEW_A\nline3\nNEW_B\nline5\n';
  const hunks = computeDiffHunks(before, after);
  assert.equal(hunks.length, 2);

  const nextAfter = applyUndoHunkToAfter(after, hunks[1]!);
  const remaining = computeDiffHunks(before, nextAfter);
  assert.equal(remaining.length, 1);
  assert.deepEqual(remaining[0]?.modLines, ['NEW_A']);
  assert.deepEqual(remaining[0]?.origLines, ['OLD_A']);
});

test('keepSelectedLines and undoSelectedLines on multi-line hunks', () => {
  const before = 'keep\nAAA\nBBB\nCCC\nend\n';
  const after = 'keep\naaa\nbbb\nccc\nend\n';
  const hunks = computeDiffHunks(before, after);
  assert.equal(hunks.length, 1);
  const hunk = hunks[0]!;
  // Select only the middle modified line (bbb).
  const midLine = hunk.modStart + 1;
  const kept = applyKeepSelectedLinesToBefore(before, after, midLine, midLine);
  assert.equal(kept.touched, true);
  const afterKeep = computeDiffHunks(kept.before, after);
  // Remaining pending changes should be fewer lines than the original hunk.
  const remainingMod = afterKeep.reduce((n, h) => n + h.modCount, 0);
  assert.ok(remainingMod < hunk.modCount);

  const undone = applyUndoSelectedLinesToAfter(before, after, midLine, midLine);
  assert.equal(undone.touched, true);
  const afterUndo = computeDiffHunks(before, undone.after);
  const remainingOrig = afterUndo.reduce((n, h) => n + h.modCount, 0);
  assert.ok(remainingOrig < hunk.modCount);
});

test('stale-hunk rejection when lines shifted', () => {
  const before = 'a\nb\nc\n';
  const after = 'a\nB\nc\n';
  const hunks = computeDiffHunks(before, after);
  const hunk = hunks[0]!;
  assertHunkFresh(hunk, before, after);

  const shiftedAfter = 'X\na\nB\nc\n';
  // Keep/Undo Hunk (CodeLens) refuse a captured hunk once lines shifted.
  assert.throws(() => assertHunkFresh(hunk, before, shiftedAfter), StaleHunkError);

  // Selected-lines helpers recompute from live text; the stale modStart no longer
  // intersects the shifted change, so Keep Selected is a clean no-op.
  const atOldLine = applyKeepSelectedLinesToBefore(
    before,
    shiftedAfter,
    hunk.modStart,
    hunk.modStart,
  );
  assert.equal(atOldLine.touched, false);
  assert.equal(atOldLine.before, before);

  const atOldUndo = applyUndoSelectedLinesToAfter(
    before,
    shiftedAfter,
    hunk.modStart,
    hunk.modStart,
  );
  assert.equal(atOldUndo.touched, false);
  assert.equal(atOldUndo.after, shiftedAfter);
});

test('findHunkAtModifiedLine locates the covering hunk', () => {
  const before = 'a\nb\nc\n';
  const after = 'a\nB\nc\n';
  const hunks = computeDiffHunks(before, after);
  const hit = findHunkAtModifiedLine(hunks, hunks[0]!.modStart);
  assert.ok(hit);
  assert.deepEqual(hit?.modLines, ['B']);
});

test('refreshAfter live-sync updates counts and auto-clears when current === before', () => {
  const fs = memoryFs({ '/ws/f.ts': 'new\n' });
  const tracker = new ReviewTracker('/ws', fs, join);
  tracker.applyEvent('f.ts', 'modified', {
    beforeHint: 'old\n',
    afterContent: 'new\n',
  });
  assert.equal(tracker.listPending().length, 1);
  assert.ok((tracker.listPending()[0]?.additions ?? 0) >= 1);

  // Manual edit toward a different after — still pending, counts refresh.
  assert.equal(tracker.refreshAfter('f.ts', 'newer\n'), 'updated');
  assert.equal(tracker.get('f.ts')?.after, 'newer\n');
  assert.equal(tracker.listPending().length, 1);

  // Full gutter revert → net-zero auto-clear.
  assert.equal(tracker.refreshAfter('f.ts', 'old\n'), 'cleared');
  assert.equal(tracker.listPending().length, 0);
});

test('Keep File / Undo File update owning thread pending list and review:files payload', () => {
  const fs = memoryFs({
    '/ws/a.ts': 'after-a\n',
    '/ws/b.ts': 'after-b\n',
  });
  const tracker = new ReviewTracker('/ws', fs, join);
  const byThread = new Map<string, Map<string, TrackedChange>>();

  tracker.applyEvent('a.ts', 'modified', { beforeHint: 'before-a\n', afterContent: 'after-a\n' });
  tracker.applyEvent('b.ts', 'modified', { beforeHint: 'before-b\n', afterContent: 'after-b\n' });
  byThread.set('thread-1', tracker.exportSnapshots());
  assert.equal(tracker.listPending().length, 2);

  // Diff-title Keep File on a.ts for the owning thread.
  tracker.importSnapshots(byThread.get('thread-1'));
  tracker.keep(['a.ts']);
  byThread.set('thread-1', tracker.exportSnapshots());
  const emitKeep = tracker.listPending(); // mirrors pushReviewForActiveThread → review:files
  assert.equal(emitKeep.length, 1);
  assert.equal(emitKeep[0]?.path, 'b.ts');
  assert.ok((emitKeep[0]?.additions ?? 0) + (emitKeep[0]?.deletions ?? 0) > 0);
  assert.equal(fs.read('/ws/a.ts'), 'after-a\n');

  // Diff-title Undo File on b.ts — restores before, clears pending, empty dock emit.
  tracker.importSnapshots(byThread.get('thread-1'));
  tracker.undo(['b.ts']);
  byThread.set('thread-1', tracker.exportSnapshots());
  const emitUndo = tracker.listPending();
  assert.equal(emitUndo.length, 0);
  assert.equal(fs.read('/ws/b.ts'), 'before-b\n');
});

test('updateBefore keepHunk folds baseline and auto-clears when no hunks remain', () => {
  const fs = memoryFs({ '/ws/f.ts': 'line1\nNEW_A\nline3\nNEW_B\nline5\n' });
  const tracker = new ReviewTracker('/ws', fs, join);
  const before = 'line1\nOLD_A\nline3\nOLD_B\nline5\n';
  const after = 'line1\nNEW_A\nline3\nNEW_B\nline5\n';
  tracker.applyEvent('f.ts', 'modified', { beforeHint: before, afterContent: after });
  const hunks = computeDiffHunks(before, after);
  assert.equal(hunks.length, 2);

  const nextBefore = applyKeepHunkToBefore(before, hunks[0]!);
  assert.equal(tracker.updateBefore('f.ts', nextBefore), 'updated');
  assert.equal(tracker.listPending().length, 1);
  const remaining = computeDiffHunks(tracker.get('f.ts')!.before!, after);
  assert.equal(remaining.length, 1);

  const finalBefore = applyKeepHunkToBefore(nextBefore, remaining[0]!);
  assert.equal(tracker.updateBefore('f.ts', finalBefore), 'cleared');
  assert.equal(tracker.listPending().length, 0);
});
