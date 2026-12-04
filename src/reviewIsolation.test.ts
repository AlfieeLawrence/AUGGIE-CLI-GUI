import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ReviewTracker,
  type ReviewTrackerFs,
  type TrackedChange,
} from './reviewTracker';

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

test('per-thread tracker isolation: Session A pending never appears on Session B', () => {
  const fs = memoryFs({
    '/ws/a.ts': 'a-new\n',
    '/ws/b.ts': 'b-new\n',
  });
  const tracker = new ReviewTracker('/ws', fs, join);
  const byThread = new Map<string, Map<string, TrackedChange>>();

  tracker.applyEvent('a.ts', 'modified', {
    beforeHint: 'a-old\n',
    afterContent: 'a-new\n',
  });
  byThread.set('thread-a', tracker.exportSnapshots());
  assert.equal(tracker.listPending().length, 1);
  assert.equal(tracker.listPending()[0].path, 'a.ts');

  // Switch to B: empty dock.
  byThread.set('thread-b', new Map());
  tracker.importSnapshots(byThread.get('thread-b'));
  assert.deepEqual(tracker.listPending(), []);

  tracker.applyEvent('b.ts', 'modified', {
    beforeHint: 'b-old\n',
    afterContent: 'b-new\n',
  });
  byThread.set('thread-b', tracker.exportSnapshots());
  assert.equal(tracker.listPending()[0].path, 'b.ts');

  // Switch back to A — only a.ts, with original baseline intact.
  tracker.importSnapshots(byThread.get('thread-a'));
  const pendingA = tracker.listPending();
  assert.equal(pendingA.length, 1);
  assert.equal(pendingA[0].path, 'a.ts');
  assert.equal(tracker.get('a.ts')?.before, 'a-old\n');
});

test('in-memory reset on host reload auto-keeps (no disk restore)', () => {
  const fs = memoryFs({ '/ws/x.ts': 'new\n' });
  const tracker = new ReviewTracker('/ws', fs, join);
  tracker.applyEvent('x.ts', 'modified', {
    beforeHint: 'old\n',
    afterContent: 'new\n',
  });
  const ephemeral = tracker.exportSnapshots();
  assert.equal(ephemeral.size, 1);

  // Simulate VS Code reload: Extension Host map is gone; new tracker starts empty.
  const reloaded = new ReviewTracker('/ws', fs, join);
  reloaded.importSnapshots(undefined);
  assert.equal(reloaded.listPending().length, 0);
  // Working tree left as-is (auto-keep) — Undo cannot revive a stale baseline.
  assert.equal(fs.read('/ws/x.ts'), 'new\n');
});
