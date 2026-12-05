import assert from 'node:assert/strict';
import test from 'node:test';
import {
  StaleHunkError,
  applyKeepChangeAtLine,
  applyKeepHunkToBefore,
  applyKeepSelectedLinesToBefore,
  applyUndoChangeAtLine,
  applyUndoHunkToAfter,
  applyUndoSelectedLinesToAfter,
  assertHunkFresh,
  computeDiffHunks,
  computeDiffOps,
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

test('computeDiffOps emits equal|insert|delete with line numbers', () => {
  const ops = computeDiffOps('a\nb\n', 'a\nB\n');
  assert.deepEqual(
    ops.map((o) => o.kind),
    ['equal', 'delete', 'insert'],
  );
  assert.equal(ops[0]?.liveLine, 1);
  assert.equal(ops[2]?.liveLine, 2);
});

test('keepChange folds only one change into baseline while leaving others pending', () => {
  const before = 'line1\nOLD_A\nline3\nOLD_B\nline5\n';
  const after = 'line1\nNEW_A\nline3\nNEW_B\nline5\n';
  const hunks = computeDiffHunks(before, after);
  assert.equal(hunks.length, 2);

  const kept = applyKeepChangeAtLine(before, after, hunks[0]!.modStart);
  assert.equal(kept.touched, true);
  const remaining = computeDiffHunks(kept.baseline, after);
  assert.equal(remaining.length, 1);
  assert.deepEqual(remaining[0]?.modLines, ['NEW_B']);
  assert.deepEqual(remaining[0]?.origLines, ['OLD_B']);
  assert.equal(after, 'line1\nNEW_A\nline3\nNEW_B\nline5\n');
});

test('undoChange reverts only one change in live text while preserving others', () => {
  const before = 'line1\nOLD_A\nline3\nOLD_B\nline5\n';
  const after = 'line1\nNEW_A\nline3\nNEW_B\nline5\n';
  const hunks = computeDiffHunks(before, after);
  assert.equal(hunks.length, 2);

  const undone = applyUndoChangeAtLine(before, after, hunks[1]!.modStart);
  assert.equal(undone.touched, true);
  const remaining = computeDiffHunks(before, undone.live);
  assert.equal(remaining.length, 1);
  assert.deepEqual(remaining[0]?.modLines, ['NEW_A']);
  assert.deepEqual(remaining[0]?.origLines, ['OLD_A']);
});

test('keepSelected and undoSelected on multi-line changes', () => {
  const before = 'keep\nAAA\nBBB\nCCC\nend\n';
  const after = 'keep\naaa\nbbb\nccc\nend\n';
  const hunks = computeDiffHunks(before, after);
  assert.equal(hunks.length, 1);
  const hunk = hunks[0]!;
  const midLine = hunk.modStart + 1;
  const kept = applyKeepSelectedLinesToBefore(before, after, midLine, midLine);
  assert.equal(kept.touched, true);
  const afterKeep = computeDiffHunks(kept.baseline, after);
  const remainingMod = afterKeep.reduce((n, h) => n + h.modCount, 0);
  assert.ok(remainingMod < hunk.modCount);

  const undone = applyUndoSelectedLinesToAfter(before, after, midLine, midLine);
  assert.equal(undone.touched, true);
  const afterUndo = computeDiffHunks(before, undone.live);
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
  assert.throws(() => assertHunkFresh(hunk, before, shiftedAfter), StaleHunkError);

  const atOldLine = applyKeepSelectedLinesToBefore(
    before,
    shiftedAfter,
    hunk.modStart,
    hunk.modStart,
  );
  assert.equal(atOldLine.touched, false);
  assert.equal(atOldLine.baseline, before);

  const atOldUndo = applyUndoSelectedLinesToAfter(
    before,
    shiftedAfter,
    hunk.modStart,
    hunk.modStart,
  );
  assert.equal(atOldUndo.touched, false);
  assert.equal(atOldUndo.live, shiftedAfter);
});

test('findHunkAtModifiedLine locates the covering change', () => {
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

  assert.equal(tracker.refreshAfter('f.ts', 'newer\n'), 'updated');
  assert.equal(tracker.get('f.ts')?.after, 'newer\n');
  assert.equal(tracker.listPending().length, 1);

  // Live sync never resets baseline — only after refreshes; full revert auto-clears.
  assert.equal(tracker.get('f.ts')?.before, 'old\n');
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

  tracker.importSnapshots(byThread.get('thread-1'));
  tracker.keep(['a.ts']);
  byThread.set('thread-1', tracker.exportSnapshots());
  const emitKeep = tracker.listPending();
  assert.equal(emitKeep.length, 1);
  assert.equal(emitKeep[0]?.path, 'b.ts');
  assert.ok((emitKeep[0]?.additions ?? 0) + (emitKeep[0]?.deletions ?? 0) > 0);
  assert.equal(fs.read('/ws/a.ts'), 'after-a\n');

  tracker.importSnapshots(byThread.get('thread-1'));
  tracker.undo(['b.ts']);
  byThread.set('thread-1', tracker.exportSnapshots());
  const emitUndo = tracker.listPending();
  assert.equal(emitUndo.length, 0);
  assert.equal(fs.read('/ws/b.ts'), 'before-b\n');
});

test('updateBefore keepChange folds baseline and auto-clears when no changes remain', () => {
  const fs = memoryFs({ '/ws/f.ts': 'line1\nNEW_A\nline3\nNEW_B\nline5\n' });
  const tracker = new ReviewTracker('/ws', fs, join);
  const before = 'line1\nOLD_A\nline3\nOLD_B\nline5\n';
  const after = 'line1\nNEW_A\nline3\nNEW_B\nline5\n';
  tracker.applyEvent('f.ts', 'modified', { beforeHint: before, afterContent: after });
  const hunks = computeDiffHunks(before, after);
  assert.equal(hunks.length, 2);

  const nextBefore = applyKeepChangeAtLine(before, after, hunks[0]!.modStart).baseline;
  assert.equal(tracker.updateBefore('f.ts', nextBefore), 'updated');
  assert.equal(tracker.listPending().length, 1);
  const remaining = computeDiffHunks(tracker.get('f.ts')!.before!, after);
  assert.equal(remaining.length, 1);

  const finalBefore = applyKeepChangeAtLine(nextBefore, after, remaining[0]!.modStart).baseline;
  assert.equal(tracker.updateBefore('f.ts', finalBefore), 'cleared');
  assert.equal(tracker.listPending().length, 0);
});

test('keep lower line then undo line above never resurrects the kept line', () => {
  // Separate blocks + consecutive lines in one block.
  const baseline = 'hdr\nOLD_TOP\nmid\nOLD_A\nOLD_B\nfoot\n';
  const live = 'hdr\nNEW_TOP\nmid\nNEW_A\nNEW_B\nfoot\n';
  const hunks = computeDiffHunks(baseline, live);
  assert.ok(hunks.length >= 2);

  const topLine = hunks[0]!.modStart; // NEW_TOP
  const lowerBlock = hunks[hunks.length - 1]!;
  const lowerLine = lowerBlock.modStart + lowerBlock.modCount - 1; // NEW_B (bottom of consecutive block)

  // Keep the lower line only.
  const kept = applyKeepSelectedLinesToBefore(baseline, live, lowerLine, lowerLine);
  assert.equal(kept.touched, true);
  assert.match(kept.baseline, /NEW_B/);
  // Lower kept line must now be equal — not pending.
  const pendingAfterKeep = computeDiffHunks(kept.baseline, live);
  const pendingModLines = pendingAfterKeep.flatMap((h) => h.modLines);
  assert.ok(!pendingModLines.includes('NEW_B'));
  assert.ok(pendingModLines.includes('NEW_TOP') || pendingModLines.includes('NEW_A'));

  // Undo the line ABOVE (top change) against the advanced baseline.
  const undone = applyUndoChangeAtLine(kept.baseline, live, topLine);
  assert.equal(undone.touched, true);
  // Live no longer has NEW_TOP.
  assert.equal(undone.live.includes('NEW_TOP'), false);
  assert.match(undone.live, /NEW_B/);
  // Kept lower line must NOT reappear as a pending change.
  const pendingAfterUndo = computeDiffHunks(kept.baseline, undone.live);
  const resurrected = pendingAfterUndo.flatMap((h) => h.modLines);
  assert.ok(!resurrected.includes('NEW_B'));
  assert.ok(!pendingAfterUndo.some((h) => h.origLines.includes('OLD_B') && h.modLines.includes('NEW_B')));

  // Keep the remaining upper pending line(s) → auto-clear when baseline === live.
  let curBaseline = kept.baseline;
  let curLive = undone.live;
  for (let guard = 0; guard < 8; guard++) {
    const left = computeDiffHunks(curBaseline, curLive);
    if (!left.length) {
      break;
    }
    const keepNext = applyKeepChangeAtLine(curBaseline, curLive, left[0]!.modStart);
    assert.equal(keepNext.touched, true);
    curBaseline = keepNext.baseline;
  }
  assert.equal(curBaseline, curLive);

  // Tracker auto-clears when baseline catches live.
  const fs = memoryFs({ '/ws/multi.ts': live });
  const tracker = new ReviewTracker('/ws', fs, join);
  tracker.applyEvent('multi.ts', 'modified', {
    beforeHint: baseline,
    afterContent: live,
  });
  assert.equal(tracker.updateBefore('multi.ts', kept.baseline), 'updated');
  assert.equal(tracker.refreshAfter('multi.ts', undone.live), 'updated');
  // Finish keeping remaining diffs.
  let b = tracker.get('multi.ts')!.before!;
  let a = tracker.get('multi.ts')!.after!;
  while (computeDiffHunks(b, a).length) {
    const h = computeDiffHunks(b, a)[0]!;
    b = applyKeepChangeAtLine(b, a, h.modStart).baseline;
    assert.equal(tracker.updateBefore('multi.ts', b), tracker.get('multi.ts') ? 'updated' : 'cleared');
    if (!tracker.get('multi.ts')) {
      break;
    }
  }
  assert.equal(tracker.listPending().length, 0);
});

test('legacy applyKeepHunkToBefore / applyUndoHunkToAfter still splice', () => {
  const before = 'a\nb\nc\n';
  const after = 'a\nB\nc\n';
  const hunk = computeDiffHunks(before, after)[0]!;
  const nextBefore = applyKeepHunkToBefore(before, hunk);
  assert.match(nextBefore, /B/);
  const nextAfter = applyUndoHunkToAfter(after, hunk);
  assert.match(nextAfter, /b/);
});
