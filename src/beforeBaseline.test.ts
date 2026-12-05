import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildNativeReviewDiff,
  clearBeforeBaselines,
  getBeforeBaseline,
  provideBeforeBaselineContent,
  setBeforeBaseline,
} from './beforeBaseline';
import { ReviewTracker, type ReviewTrackerFs } from './reviewTracker';
import { shouldSeedComposerFromSettingsDefaults } from './defaults';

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

test('auggie-before returns exact pre-turn baseline for modified and empty for created', () => {
  clearBeforeBaselines();
  const modifiedBefore = 'line one\nline two\n';
  setBeforeBaseline('src/mod.ts', modifiedBefore, 'thread-a');
  assert.equal(
    provideBeforeBaselineContent('/src/mod.ts', 'thread=thread-a'),
    modifiedBefore,
  );

  // Newly created files: register "" so Diff Editor paints all lines green.
  setBeforeBaseline('src/new.ts', '', 'thread-a');
  assert.equal(provideBeforeBaselineContent('/src/new.ts', 'thread=thread-a'), '');
  clearBeforeBaselines();
});

test('clicking a review row plans vscode.diff with (beforeUri, liveFileUri)', () => {
  const modified = buildNativeReviewDiff({
    workspaceRoot: '/ws with spaces',
    relPath: 'src/app.ts',
    before: 'const x = 1;\n',
    threadId: 't1',
    absPath: '/ws with spaces/src/app.ts',
  });
  assert.equal(modified.command, 'vscode.diff');
  assert.equal(modified.scheme, 'auggie-before');
  assert.equal(modified.beforePath, '/src/app.ts');
  assert.equal(modified.beforeContent, 'const x = 1;\n');
  assert.equal(modified.afterFsPath, '/ws with spaces/src/app.ts');
  assert.match(modified.beforeQuery, /thread=t1/);
  assert.match(modified.title, /gutter/);

  const created = buildNativeReviewDiff({
    workspaceRoot: '/ws',
    relPath: 'brand-new.ts',
    before: null,
    createdThisTurn: true,
    absPath: '/ws/brand-new.ts',
  });
  assert.equal(created.command, 'vscode.diff');
  assert.equal(created.beforeContent, '');
  assert.equal(created.afterFsPath, '/ws/brand-new.ts');
  // Must never fall back to plain open — always vscode.diff.
  assert.notEqual(created.command, 'vscode.open');
});

test('saving Settings defaults leaves open non-draft sessions untouched', () => {
  // Open session with messages — never seed composer / never ACP set_config_option.
  assert.equal(
    shouldSeedComposerFromSettingsDefaults({ messageCount: 4, isDraft: false }),
    false,
  );
  // Empty non-draft history row — still leave selection alone.
  assert.equal(
    shouldSeedComposerFromSettingsDefaults({ messageCount: 0, isDraft: false }),
    false,
  );
  // Untouched blank draft may adopt the new default.
  assert.equal(
    shouldSeedComposerFromSettingsDefaults({ messageCount: 0, isDraft: true }),
    true,
  );
  // Draft that already started chatting keeps its selection.
  assert.equal(
    shouldSeedComposerFromSettingsDefaults({ messageCount: 2, isDraft: true }),
    false,
  );
});
