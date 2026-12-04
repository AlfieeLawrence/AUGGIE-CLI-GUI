import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ReviewTracker,
  lineDiffStats,
  shouldIgnore,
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
      // no-op for memory paths
    },
  };
}

const join = (root: string, rel: string) => `${root}/${rel.replace(/\\/g, '/')}`;

test('shouldIgnore covers venv, caches, data files, and tmp', () => {
  assert.equal(shouldIgnore('.venv/lib/foo.py'), true);
  assert.equal(shouldIgnore('pkg/site-packages/x.py'), true);
  assert.equal(shouldIgnore('src/__pycache__/a.pyc'), true);
  assert.equal(shouldIgnore('.tmp-build/out'), true);
  assert.equal(shouldIgnore('report.parquet'), true);
  assert.equal(shouldIgnore('data/raw.csv'), true);
  assert.equal(shouldIgnore('db.duckdb'), true);
  assert.equal(shouldIgnore('notes.sqlite'), true);
  assert.equal(shouldIgnore('src/app.ts'), false);
  assert.equal(shouldIgnore('.!96300!README.md'), true);
  assert.equal(shouldIgnore('docs/.$foo.docx'), false);
});

test('create + edit + delete tracking with undo rollback', () => {
  const fs = memoryFs({ '/ws/src/a.ts': 'one\n' });
  const tracker = new ReviewTracker('/ws', fs, join);

  tracker.applyEvent('src/a.ts', 'modified', {
    beforeHint: 'one\n',
    afterContent: 'one\ntwo\n',
  });
  let pending = tracker.listPending();
  assert.equal(pending.length, 1);
  assert.equal(pending[0].status, 'modified');
  assert.ok((pending[0].additions ?? 0) >= 1);

  tracker.undo(['src/a.ts']);
  assert.equal(fs.read('/ws/src/a.ts'), 'one\n');
  assert.equal(tracker.listPending().length, 0);

  tracker.applyEvent('src/b.ts', 'added', { afterContent: 'hello\n' });
  fs.write('/ws/src/b.ts', 'hello\n');
  pending = tracker.listPending();
  assert.equal(pending[0].status, 'added');
  assert.ok((pending[0].additions ?? 0) >= 1);

  tracker.undo(['src/b.ts']);
  assert.equal(fs.exists('/ws/src/b.ts'), false);

  fs.write('/ws/src/c.ts', 'keep\n');
  tracker.applyEvent('src/c.ts', 'deleted', { beforeHint: 'keep\n' });
  assert.equal(tracker.listPending()[0].status, 'deleted');
  tracker.undo(['src/c.ts']);
  assert.equal(fs.read('/ws/src/c.ts'), 'keep\n');
});

test('same-turn create→delete is suppressed', () => {
  const fs = memoryFs();
  const tracker = new ReviewTracker('/ws', fs, join);
  tracker.applyEvent('src/ephemeral.ts', 'added', { afterContent: 'x\n' });
  tracker.applyEvent('src/ephemeral.ts', 'deleted', { beforeHint: null });
  assert.equal(tracker.listPending().length, 0);
});

test('keep removes pending without restoring files', () => {
  const fs = memoryFs({ '/ws/src/a.ts': 'new\n' });
  const tracker = new ReviewTracker('/ws', fs, join);
  tracker.applyEvent('src/a.ts', 'modified', {
    beforeHint: 'old\n',
    afterContent: 'new\n',
  });
  tracker.keep(['src/a.ts']);
  assert.equal(tracker.listPending().length, 0);
  assert.equal(fs.read('/ws/src/a.ts'), 'new\n');
});

test('ignored paths never enter pending', () => {
  const fs = memoryFs();
  const tracker = new ReviewTracker('/ws', fs, join);
  tracker.applyEvent('.venv/lib/x.py', 'added', { afterContent: 'x' });
  tracker.applyEvent('data/out.csv', 'added', { afterContent: 'a,b' });
  tracker.applyEvent('scratch.parquet', 'modified', {
    beforeHint: '',
    afterContent: 'x',
  });
  assert.equal(tracker.listPending().length, 0);
});

test('lineDiffStats basic counts', () => {
  assert.deepEqual(lineDiffStats(null, 'a\nb\n'), { additions: 2, deletions: 0 });
  assert.deepEqual(lineDiffStats('a\nb\n', null), { additions: 0, deletions: 2 });
  const stats = lineDiffStats('a\nb\nc\n', 'a\nx\nc\n');
  assert.equal(stats.additions, 1);
  assert.equal(stats.deletions, 1);
});

test('dirty pre-turn baseline: diffs agent edits only; undo restores dirty content not HEAD', () => {
  // User already had a large uncommitted README; HEAD is a tiny different blob.
  const head = '# Title\n';
  const dirtyPreTurn = [
    '# Title',
    '',
    '## Overview',
    'Lots of local notes the user already wrote.',
    'More uncommitted paragraphs.',
    'Even more lines that must survive Undo.',
    'line-to-edit',
    'tail',
    '',
  ].join('\n');
  const agentAfter = dirtyPreTurn.replace('line-to-edit', 'line-edited-by-agent');
  const fs = memoryFs({ '/ws/README.md': agentAfter });
  const tracker = new ReviewTracker('/ws', fs, join);

  // beforeHint must be pre-turn working tree — never HEAD — for dirty files.
  tracker.applyEvent('README.md', 'modified', {
    beforeHint: dirtyPreTurn,
    afterContent: agentAfter,
  });

  const pending = tracker.listPending();
  assert.equal(pending.length, 1);
  assert.equal(pending[0].status, 'modified');
  // Against dirty baseline: one line swap. Against HEAD this would be ~+105.
  assert.equal(pending[0].additions, 1);
  assert.equal(pending[0].deletions, 1);
  assert.notEqual(dirtyPreTurn, head);

  tracker.undo(['README.md']);
  assert.equal(fs.read('/ws/README.md'), dirtyPreTurn);
  assert.notEqual(fs.read('/ws/README.md'), head);
  assert.equal(tracker.listPending().length, 0);
});

test('net-zero edit (remove then restore same line) clears Change Tracker entry', () => {
  const before = 'a\nb\nc\n';
  const removed = 'a\nc\n';
  const fs = memoryFs({ '/ws/src/f.ts': removed });
  const tracker = new ReviewTracker('/ws', fs, join);

  tracker.applyEvent('src/f.ts', 'modified', {
    beforeHint: before,
    afterContent: removed,
  });
  assert.equal(tracker.listPending().length, 1);
  assert.equal(tracker.listPending()[0].deletions, 1);

  // Agent puts the exact line back — content equals baseline ⇒ auto-clear.
  fs.write('/ws/src/f.ts', before);
  tracker.applyEvent('src/f.ts', 'modified', {
    beforeHint: before,
    afterContent: before,
  });
  assert.equal(tracker.listPending().length, 0);
  assert.equal(fs.read('/ws/src/f.ts'), before);
});
