import assert from 'node:assert/strict';
import * as path from 'path';
import test from 'node:test';
import {
  listWorkspaceReviewFiles,
  newFilesSinceTurnStart,
  type WorkspaceWalkFs,
} from './workspaceWalk';
import { reconcileDiskEdit, ReviewTracker, type ReviewTrackerFs } from './reviewTracker';

function memoryWalkFs(files: Record<string, string>): WorkspaceWalkFs & {
  store: Map<string, string>;
} {
  const store = new Map(Object.entries(files));
  const dirs = new Set<string>();
  for (const abs of store.keys()) {
    let dir = path.dirname(abs);
    while (dir && dir !== path.dirname(dir)) {
      dirs.add(dir);
      dir = path.dirname(dir);
    }
  }
  return {
    store,
    async readdir(dir, _opts) {
      const prefix = dir.endsWith(path.sep) ? dir : dir + path.sep;
      const names = new Set<string>();
      const ents: Array<{
        name: string;
        isFile(): boolean;
        isDirectory(): boolean;
      }> = [];
      for (const abs of store.keys()) {
        if (!abs.startsWith(prefix) && abs !== dir) continue;
        const rest = abs.slice(prefix.length);
        if (!rest || rest.includes('\0')) continue;
        const name = rest.split(/[/\\]/)[0]!;
        if (names.has(name)) continue;
        names.add(name);
        const child = path.join(dir, name);
        const isFile = store.has(child);
        const isDirectory = !isFile && [...store.keys()].some((k) => k.startsWith(child + path.sep));
        ents.push({
          name,
          isFile: () => isFile,
          isDirectory: () => isDirectory,
        });
      }
      // Also surface intermediate dirs that only exist via nested files.
      for (const d of dirs) {
        if (path.dirname(d) !== dir) continue;
        const name = path.basename(d);
        if (names.has(name)) continue;
        names.add(name);
        ents.push({
          name,
          isFile: () => false,
          isDirectory: () => true,
        });
      }
      return ents as unknown as import('fs').Dirent[];
    },
    async stat(abs) {
      const content = store.get(abs);
      if (content == null) throw new Error('enoent');
      return { isFile: () => true, size: Buffer.byteLength(content, 'utf8') };
    },
  };
}

function memoryTrackerFs(initial: Record<string, string> = {}): ReviewTrackerFs & {
  store: Map<string, string>;
} {
  const store = new Map(Object.entries(initial));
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
    mkdirp: () => undefined,
  };
}

test('new nested directory files appear in pendingReview with +N -0 (no directories)', async () => {
  const root = path.resolve('/ws/docling-root');
  const join = (...parts: string[]) => path.join(...parts);

  // Turn start: empty project (no review files yet).
  const startFs = memoryWalkFs({});
  const startFiles = await listWorkspaceReviewFiles(root, { fsImpl: startFs });
  assert.deepEqual(startFiles, []);

  // End turn: subagent created 6 markdown files under a brand-new nested dir.
  const created: Record<string, string> = {};
  for (let i = 1; i <= 6; i++) {
    const abs = join(root, 'docling-test', 'tests', `case-${i}.md`);
    created[abs] = `# Case ${i}\n\nbody line\n`;
  }
  // A directory path must never be treated as a file entry.
  const endFs = memoryWalkFs(created);
  const endFiles = await listWorkspaceReviewFiles(root, { fsImpl: endFs });
  assert.equal(endFiles.length, 6);
  assert.ok(endFiles.every((f) => f.startsWith('docling-test/tests/')));
  assert.ok(endFiles.every((f) => f.endsWith('.md')));
  assert.ok(!endFiles.some((f) => f === 'docling-test' || f === 'docling-test/tests'));

  const startSet = new Set(startFiles);
  const createdKeys = newFilesSinceTurnStart(startSet, endFiles);
  assert.equal(createdKeys.length, 6);

  const trackerFs = memoryTrackerFs(created);
  const tracker = new ReviewTracker(root, trackerFs, (r, rel) => join(r, ...rel.split('/')));
  for (const key of createdKeys) {
    const abs = join(root, ...key.split('/'));
    const after = trackerFs.read(abs);
    assert.ok(after);
    reconcileDiskEdit(tracker, key, null, after);
  }

  const pending = tracker.listPending();
  assert.equal(pending.length, 6);
  for (const row of pending) {
    assert.equal(row.status, 'added');
    assert.ok((row.additions ?? 0) > 0);
    assert.equal(row.deletions ?? 0, 0);
    assert.ok(!row.path.endsWith('/') && !row.path.endsWith('\\'));
  }
});

test('listWorkspaceReviewFiles skips node_modules / .git / binary extensions', async () => {
  const root = path.resolve('/ws/skip-root');
  const files = {
    [path.join(root, 'ok.ts')]: ' cons t x = 1;\n'.replace(' cons t', 'const'),
    [path.join(root, 'node_modules', 'pkg', 'index.js')]: 'module.exports=1\n',
    [path.join(root, '.git', 'HEAD')]: 'ref: refs/heads/main\n',
    [path.join(root, 'pic.png')]: 'not-really-png',
  };
  const listed = await listWorkspaceReviewFiles(root, {
    fsImpl: memoryWalkFs(files),
  });
  assert.deepEqual(listed, ['ok.ts']);
});
