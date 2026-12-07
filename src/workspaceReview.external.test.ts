import assert from 'node:assert/strict';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import test from 'node:test';
import { buildNativeReviewDiff } from './beforeBaseline';
import { canonicalizeFsPath, toReviewKey } from './pathCanonical';
import { ReviewTracker } from './reviewTracker';

test('toReviewKey keeps external absolute keys (no .. drop)', () => {
  const root = path.join(os.tmpdir(), 'auggie-ws-root');
  const external = path.join(os.tmpdir(), 'auggie-ext', 'note.ts');
  const ref = toReviewKey(root, external, root);
  assert.ok(ref);
  assert.equal(ref!.external, true);
  assert.equal(ref!.key, canonicalizeFsPath(external, root));
  assert.equal(ref!.absPath, ref!.key);
});

test('ReviewTracker undo deletes newly created external files', () => {
  const root = path.join(os.tmpdir(), `auggie-rev-${Date.now()}`);
  const external = path.join(os.tmpdir(), `auggie-ext-${Date.now()}.ts`);
  fs.mkdirSync(root, { recursive: true });
  fs.writeFileSync(external, 'hello', 'utf8');

  const memFs = {
    exists: (abs: string) => fs.existsSync(abs),
    read: (abs: string) => {
      try {
        return fs.readFileSync(abs, 'utf8');
      } catch {
        return null;
      }
    },
    write: (abs: string, content: string) => {
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, content, 'utf8');
    },
    unlink: (abs: string) => {
      try {
        fs.unlinkSync(abs);
      } catch {
        // ignore
      }
    },
    mkdirp: (dir: string) => fs.mkdirSync(dir, { recursive: true }),
  };

  const tracker = new ReviewTracker(root, memFs, path.join);
  const key = canonicalizeFsPath(external, root);
  tracker.applyEvent(key, 'added', {
    beforeHint: null,
    afterContent: 'hello',
  });
  const pending = tracker.listPending();
  assert.equal(pending.length, 1);
  assert.equal(pending[0]?.external, true);

  tracker.undo([key]);
  assert.equal(fs.existsSync(external), false);
  assert.equal(tracker.listPending().length, 0);
});

test('auggie-before diff plan encodes fsPath for external files', () => {
  const root = path.join(path.sep, 'workspace', 'proj');
  const abs = path.join(path.sep, 'tmp', 'outside.ts');
  const plan = buildNativeReviewDiff({
    workspaceRoot: root,
    relPath: abs,
    before: 'old',
    absPath: abs,
    external: true,
  });
  assert.match(plan.beforeQuery, /fsPath=/);
  assert.equal(plan.afterFsPath, abs);
});

test('ACP-style diff seed: oldText baseline with no prior snapshot', () => {
  const root = path.join(os.tmpdir(), `auggie-diff-${Date.now()}`);
  const external = path.join(os.tmpdir(), `auggie-diff-file-${Date.now()}.ts`);
  const tracker = new ReviewTracker(
    root,
    {
      exists: () => false,
      read: () => null,
      write: () => undefined,
      unlink: () => undefined,
      mkdirp: () => undefined,
    },
    path.join,
  );
  const key = canonicalizeFsPath(external, root);
  tracker.applyEvent(key, 'modified', {
    beforeHint: 'before\n',
    afterContent: 'after\n',
  });
  const change = tracker.get(key);
  assert.equal(change?.before, 'before\n');
  assert.equal(change?.after, 'after\n');
  assert.equal(tracker.listPending()[0]?.external, true);
});
