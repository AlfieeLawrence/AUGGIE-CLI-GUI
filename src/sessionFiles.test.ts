import assert from 'node:assert/strict';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import test from 'node:test';
import {
  ensureSessionDir,
  isSessionFilePath,
  isSessionUuid,
  resumeTargetForThread,
  sanitizeThreadId,
  sessionFileForThread,
  sessionFileHasContent,
} from './sessionFiles';

test('sanitizeThreadId strips unsafe characters', () => {
  assert.equal(sanitizeThreadId('ui-abc/../x'), 'ui-abc_.._x');
  assert.equal(sanitizeThreadId('ui hello!'), 'ui_hello');
  assert.ok(sanitizeThreadId('!!!').length > 0);
});

test('isSessionFilePath detects files vs ui ids', () => {
  assert.equal(isSessionFilePath('ui-123'), false);
  assert.equal(isSessionFilePath('C:\\tmp\\sessions\\a.jsonl'), true);
  assert.equal(isSessionFilePath('/tmp/sessions/a.jsonl'), true);
});

test('isSessionUuid and resumeTargetForThread ignore empty pins', () => {
  assert.equal(isSessionUuid('5d47d577-ded8-43d4-a85e-636a87f9bf68'), true);
  assert.equal(isSessionUuid('ui-123'), false);
  assert.equal(resumeTargetForThread('5d47d577-ded8-43d4-a85e-636a87f9bf68'), '5d47d577-ded8-43d4-a85e-636a87f9bf68');
  assert.equal(resumeTargetForThread(undefined), undefined);

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'auggie-sess-'));
  const empty = path.join(root, 'empty.jsonl');
  fs.writeFileSync(empty, '', 'utf8');
  assert.equal(sessionFileHasContent(empty), false);
  assert.equal(resumeTargetForThread(empty), undefined);
  fs.writeFileSync(empty, '{"ok":1}\n', 'utf8');
  assert.equal(sessionFileHasContent(empty), true);
  assert.equal(resumeTargetForThread(empty), empty);
  fs.rmSync(root, { recursive: true, force: true });
});

test('sessionFileForThread creates durable path under storage', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'auggie-sess-'));
  const file = sessionFileForThread(
    { storageUri: { fsPath: root } as never, globalStorageUri: { fsPath: root } as never },
    'ui-test-1',
  );
  assert.ok(file.includes(`${path.sep}sessions${path.sep}`));
  assert.ok(file.endsWith('.jsonl'));
  ensureSessionDir(file);
  assert.equal(fs.existsSync(path.dirname(file)), true);
  assert.equal(fs.existsSync(file), false);
  fs.rmSync(root, { recursive: true, force: true });
});
