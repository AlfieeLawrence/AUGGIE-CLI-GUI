import assert from 'node:assert/strict';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import test from 'node:test';
import {
  ensureSessionFile,
  isSessionFilePath,
  sanitizeThreadId,
  sessionFileForThread,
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

test('sessionFileForThread creates durable path under storage', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'auggie-sess-'));
  const file = sessionFileForThread(
    { storageUri: { fsPath: root } as never, globalStorageUri: { fsPath: root } as never },
    'ui-test-1',
  );
  assert.ok(file.includes(`${path.sep}sessions${path.sep}`));
  assert.ok(file.endsWith('.jsonl'));
  ensureSessionFile(file);
  assert.equal(fs.existsSync(file), true);
  fs.rmSync(root, { recursive: true, force: true });
});
