import assert from 'node:assert/strict';
import * as path from 'path';
import test from 'node:test';
import {
  buildFileMentionHits,
  collectOpenTextTabFiles,
  isExactAttachedPath,
  resolveAttachmentPath,
  shortenHomePath,
} from './fileMentions';
import { shouldAutoAllowPermission } from './permissions';

const WS = path.resolve('/workspace/project');
const HOME = path.resolve('/home/user');
const EXTERNAL = path.join(HOME, 'notes', 'scratch.ts');

test('@ picker returns open external TabInputText files ahead of workspace, deduped + tagged', () => {
  const openTabs = collectOpenTextTabFiles(
    [
      {
        activeTab: { input: { uri: { scheme: 'file', fsPath: EXTERNAL } } },
        tabs: [
          { input: { uri: { scheme: 'file', fsPath: EXTERNAL } } },
          { input: { uri: { scheme: 'file', fsPath: path.join(WS, 'src', 'a.ts') } } },
          { input: { uri: { scheme: 'untitled', fsPath: 'Untitled-1' } } },
        ],
      },
    ],
    (input): input is { uri: { scheme: string; fsPath: string } } =>
      Boolean(input && typeof input === 'object' && 'uri' in (input as object)),
  );

  assert.equal(openTabs.length, 2);
  assert.ok(openTabs.some((t) => t.fsPath === EXTERNAL && t.isActive));

  const hits = buildFileMentionHits({
    query: '',
    workspaceRoot: WS,
    homeDir: HOME,
    openTabs: [
      { fsPath: EXTERNAL, isActive: true },
      { fsPath: path.join(WS, 'src', 'a.ts'), isActive: false },
      // Duplicate of workspace file also returned by findFiles — must dedupe.
      { fsPath: path.join(WS, 'src', 'a.ts'), isActive: false },
    ],
    workspaceRels: ['src/a.ts', 'src/b.ts', 'readme.md'],
    limit: 40,
  });

  assert.equal(hits[0]?.external, true);
  assert.equal(hits[0]?.badge, 'Open · External');
  assert.equal(hits[0]?.path, EXTERNAL);
  assert.equal(hits[0]?.label, 'scratch.ts');
  assert.equal(hits[0]?.detail, shortenHomePath(EXTERNAL, HOME));
  assert.equal(hits[0]?.active, true);

  const workspaceOpen = hits.find((h) => h.path === 'src/a.ts' || h.path.endsWith('src/a.ts'));
  assert.ok(workspaceOpen);
  assert.equal(workspaceOpen?.external, false);
  assert.equal(workspaceOpen?.badge, 'Open');
  assert.equal(hits.filter((h) => h.path === 'src/a.ts' || h.label === 'a.ts').length, 1);

  assert.ok(hits.some((h) => h.path === 'src/b.ts' && !h.open));
});

test('@ picker filters open external files by filename', () => {
  const hits = buildFileMentionHits({
    query: 'scratch',
    workspaceRoot: WS,
    homeDir: HOME,
    openTabs: [
      { fsPath: EXTERNAL, isActive: true },
      { fsPath: path.join(HOME, 'other', 'ignore.ts'), isActive: false },
    ],
    workspaceRels: ['src/a.ts'],
  });
  assert.equal(hits.length, 1);
  assert.equal(hits[0]?.label, 'scratch.ts');
  assert.equal(hits[0]?.external, true);
});

test('selecting an external @ file keeps a clean absolute attachment path', () => {
  const abs = resolveAttachmentPath(EXTERNAL, WS);
  assert.equal(abs, path.resolve(EXTERNAL));
  assert.equal(resolveAttachmentPath(`@${EXTERNAL}`, WS), path.resolve(EXTERNAL));
  // Workspace-relative still resolves under root (Attach paperclip behavior).
  assert.equal(
    resolveAttachmentPath('src/a.ts', WS),
    path.resolve(WS, 'src/a.ts'),
  );
});

test('Assisted allows read on exact attached external path; prompts otherwise', () => {
  const allowlist = [EXTERNAL];
  assert.equal(
    shouldAutoAllowPermission({
      preset: 'assisted',
      kind: 'read',
      toolName: 'read_file',
      title: 'Read file',
      filePath: EXTERNAL,
      workspaceRoot: WS,
      sessionAllowed: new Set(),
      attachedReadAllowlist: allowlist,
    }),
    'allow_once',
  );
  // Unrelated external path still prompts.
  assert.equal(
    shouldAutoAllowPermission({
      preset: 'assisted',
      kind: 'read',
      toolName: 'read_file',
      title: 'Read file',
      filePath: path.join(HOME, 'other', 'secret.ts'),
      workspaceRoot: WS,
      sessionAllowed: new Set(),
      attachedReadAllowlist: allowlist,
    }),
    undefined,
  );
  // edit/write on the attached external still prompts.
  assert.equal(
    shouldAutoAllowPermission({
      preset: 'assisted',
      kind: 'edit',
      toolName: 'edit',
      title: 'Edit',
      filePath: EXTERNAL,
      workspaceRoot: WS,
      sessionAllowed: new Set(),
      attachedReadAllowlist: allowlist,
    }),
    undefined,
  );
  assert.equal(isExactAttachedPath(EXTERNAL, allowlist, WS), true);
  assert.equal(isExactAttachedPath(path.join(HOME, 'other', 'x.ts'), allowlist, WS), false);
});
