import assert from 'node:assert/strict';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import test from 'node:test';
import {
  cleanupTabAttachments,
  stageDroppedPath,
  stagePastedImage,
  unlinkEphemeralAttachment,
} from './attachmentStaging';

test('stagePastedImage writes under tmp auggie-attachments and never needs base64 after', () => {
  const tabId = `test-tab-${Date.now()}`;
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64',
  );
  const staged = stagePastedImage({
    tabId,
    mimeType: 'image/png',
    base64: png.toString('base64'),
    filename: 'paste.png',
  });
  assert.equal(staged.kind, 'image');
  assert.equal(staged.ephemeral, true);
  assert.ok(staged.filePath.includes(path.join('auggie-attachments', tabId)));
  assert.ok(fs.existsSync(staged.filePath));
  assert.equal(fs.readFileSync(staged.filePath).compare(png), 0);
  unlinkEphemeralAttachment(staged);
  cleanupTabAttachments(tabId);
  assert.equal(fs.existsSync(path.join(os.tmpdir(), 'auggie-attachments', tabId)), false);
});

test('stageDroppedPath keeps real disk paths in place (no tmp copy)', () => {
  const tabId = `test-tab-${Date.now()}`;
  const real = path.join(os.tmpdir(), `auggie-real-${Date.now()}.sql`);
  fs.writeFileSync(real, 'select 1;\n');
  try {
    const staged = stageDroppedPath({
      tabId,
      filePath: real,
      name: 'schema.sql',
    });
    assert.equal(staged.ephemeral, false);
    assert.equal(staged.filePath, real);
    assert.equal(staged.kind, 'file');
    assert.ok(fs.existsSync(real));
  } finally {
    try {
      fs.unlinkSync(real);
    } catch {
      // ignore
    }
    cleanupTabAttachments(tabId);
  }
});
