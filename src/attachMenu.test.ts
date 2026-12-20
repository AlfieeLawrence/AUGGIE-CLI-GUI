import assert from 'node:assert/strict';
import * as fs from 'fs';
import * as path from 'path';
import test from 'node:test';
import {
  applyPickerResult,
  applyWorkspaceFileResults,
  ATTACH_MENU_ITEMS,
  hostAttachMenuShouldAutoAttach,
  plusClickOpensAttachMenu,
  shouldAcceptTabScopedAttachment,
} from './attachMenu';

test('clicking + opens the attach menu with zero changes to pendingAttachments', () => {
  const pending = [{ id: 'a1', filePath: '/tmp/a.ts' }];
  const result = plusClickOpensAttachMenu(pending);
  assert.equal(result.openMenu, true);
  assert.deepEqual(result.pendingAttachments, pending);
  assert.equal(pending.length, 1);
  assert.equal(ATTACH_MENU_ITEMS.length >= 3, true);
  assert.equal(hostAttachMenuShouldAutoAttach(), false);
});

test('cancelling the file picker dialog leaves pendingAttachments unchanged', () => {
  const pending = [{ id: 'a1', filePath: '/tmp/a.ts' }];
  assert.deepEqual(applyPickerResult(pending, undefined), pending);
  assert.deepEqual(applyPickerResult(pending, null), pending);
  assert.deepEqual(applyPickerResult(pending, []), pending);
});

test('workspaceFileResults updates do not mutate pendingAttachments', () => {
  const pending = [{ id: 'a1', filePath: '/tmp/a.ts' }];
  const next = applyWorkspaceFileResults(pending, [
    { path: 'src/secret.ts' },
    { path: 'README.md' },
  ]);
  assert.deepEqual(next, pending);
  assert.equal(pending.length, 1);
});

test('attachment payloads from another tab are ignored', () => {
  assert.equal(shouldAcceptTabScopedAttachment('tab-b', 'tab-a'), false);
  assert.equal(shouldAcceptTabScopedAttachment(undefined, 'tab-a'), false);
  assert.equal(shouldAcceptTabScopedAttachment('tab-a', 'tab-a'), true);
});

test('webview + host attach wiring never auto-attaches on + click', () => {
  const root = path.join(__dirname, '..');
  const main = fs.readFileSync(path.join(root, 'webview', 'main.ts'), 'utf8');
  const host = fs.readFileSync(path.join(root, 'src', 'chatViewProvider.ts'), 'utf8');
  assert.match(main, /attachBtn\.addEventListener\('mousedown'/);
  assert.match(main, /stopPropagation\(\)/);
  assert.match(main, /toggleAttachMenu/);
  assert.doesNotMatch(
    main,
    /attachBtn\.addEventListener\('click', \(\) => post\(\{ type: 'attach:quick', op: 'menu' \}\)\)/,
  );
  assert.match(host, /if \(msg\.op === 'menu'\)/);
  assert.doesNotMatch(
    host,
    /if \(msg\.op === 'currentFile' \|\| msg\.op === 'menu'\)/,
  );
});
