import assert from 'node:assert/strict';
import * as path from 'path';
import test from 'node:test';
import {
  ReviewTracker,
  reconcileDiskEdit,
  toWorkspaceRel,
  type ReviewTrackerFs,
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

const join = (root: string, rel: string) => path.join(root, ...rel.split('/'));

test('toWorkspaceRel handles workspace roots with spaces', () => {
  const root = path.resolve('/Users/me/augment-test-location local');
  const abs = path.join(root, 'README.md');
  assert.equal(toWorkspaceRel(root, abs), 'README.md');
  assert.equal(toWorkspaceRel(root, 'notes/todo.md'), 'notes/todo.md');
  assert.equal(toWorkspaceRel(root, path.join(root, 'src', 'a.ts')), 'src/a.ts');
  assert.equal(toWorkspaceRel(root, path.join(root, '..', 'outside.ts')), undefined);
});

test('disk-based before/after diffs even when a dirty TextDocument buffer differs', () => {
  const root = path.resolve('/ws with spaces');
  const abs = path.join(root, 'README.md');
  // Disk content (what Auggie reads/writes).
  const diskBefore = '# Saved on disk\n';
  const diskAfter = '# Saved on disk\n\n## Auggie edit\n';
  // Unsaved editor buffer — must NOT be used as before/after for Change Tracker.
  const dirtyBuffer = '# Unsaved local edits that VS Code has not written\n';

  const fs = memoryFs({ [abs]: diskAfter });
  const tracker = new ReviewTracker(root, fs, join);

  // Simulate: before captured from disk at turn start; after from disk after Auggie write.
  // Dirty buffer is intentionally ignored.
  assert.notEqual(dirtyBuffer, diskBefore);
  assert.notEqual(dirtyBuffer, diskAfter);

  tracker.applyEvent('README.md', 'modified', {
    beforeHint: diskBefore,
    afterContent: diskAfter,
  });

  const change = tracker.get('README.md');
  assert.equal(change?.before, diskBefore);
  assert.equal(change?.after, diskAfter);
  assert.notEqual(change?.before, dirtyBuffer);
  assert.notEqual(change?.after, dirtyBuffer);
  const pending = tracker.listPending();
  assert.equal(pending.length, 1);
  assert.ok((pending[0].additions ?? 0) >= 1);
});

test('post-turn step-path reconcile catches edits when watcher misses the event', () => {
  const root = path.resolve('/ws with spaces');
  const abs = path.join(root, 'src', 'app.ts');
  const before = 'const x = 1;\n';
  const after = 'const x = 2;\n';
  const fs = memoryFs({ [abs]: after });
  const tracker = new ReviewTracker(root, fs, join);

  // Watcher missed the change — dock empty until reconcile from Edited step path.
  assert.equal(tracker.listPending().length, 0);

  const changed = reconcileDiskEdit(tracker, 'src/app.ts', before, after);
  assert.equal(changed, true);
  assert.equal(tracker.listPending().length, 1);
  assert.equal(tracker.get('src/app.ts')?.before, before);
  assert.equal(tracker.get('src/app.ts')?.after, after);

  // When disk matches baseline again, pending entry is cleared (net-zero).
  assert.equal(reconcileDiskEdit(tracker, 'src/app.ts', before, before), true);
  assert.equal(tracker.listPending().length, 0);
});
