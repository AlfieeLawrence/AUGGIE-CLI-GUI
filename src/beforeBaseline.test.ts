import assert from 'node:assert/strict';
import test from 'node:test';
import {
  clearBeforeBaselines,
  getBeforeBaseline,
  provideBeforeBaselineContent,
  setBeforeBaseline,
} from './beforeBaseline';
import { ReviewTracker, type ReviewTrackerFs } from './reviewTracker';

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

test('non-git pre-turn baseline: existing file keeps before snapshot (Undo restores, never deletes)', () => {
  const fs = memoryFs({ '/ws/readme.md': 'new content\n' });
  const tracker = new ReviewTracker('/ws', fs, join);

  // Simulate non-git capture: snapshot disk content before the agent edits.
  const before = 'original readme\n';
  tracker.applyEvent('readme.md', 'modified', {
    beforeHint: before,
    afterContent: 'new content\n',
  });

  const change = tracker.get('readme.md');
  assert.equal(change?.before, before);
  assert.equal(change?.createdThisTurn, false);
  assert.equal(change?.status, 'modified');

  tracker.undo(['readme.md']);
  assert.equal(fs.read('/ws/readme.md'), before);
  assert.ok(fs.exists('/ws/readme.md'));
});

test('auggie-before virtual provider serves registered baseline for vscode.diff', () => {
  clearBeforeBaselines();
  setBeforeBaseline('src/app.ts', 'const x = 1;\n');
  assert.equal(getBeforeBaseline('src/app.ts'), 'const x = 1;\n');
  assert.equal(provideBeforeBaselineContent('/src/app.ts'), 'const x = 1;\n');
  assert.equal(provideBeforeBaselineContent('missing.ts'), '');
  clearBeforeBaselines();
});
