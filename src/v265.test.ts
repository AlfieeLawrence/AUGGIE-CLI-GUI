import assert from 'node:assert/strict';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import test from 'node:test';
import {
  appendAttachmentEvents,
  cleanupTabAttachments,
  stageDroppedPath,
  stagePastedImage,
  uniqueStagedFilename,
} from './attachmentStaging';
import {
  attachFilesDialogOptions,
  BASE64_CHUNK_BYTES,
  collectClipboardFiles,
  encodeBase64Chunked,
  harvestDropItems,
  inferDroppedMime,
} from './dropTransfer';
import {
  recordStagedAttachment,
  resolveSentAttachments,
  visibleAttachmentChips,
  type PendingAttachment,
} from './pendingAttachments';
import { createTabSessionState } from './tabSession';

function pngPayload(marker: number): string {
  return Buffer.from([0x89, 0x50, 0x4e, 0x47, marker, marker + 1, marker + 2]).toString('base64');
}

test('three image.png pastes stage unique files and all survive send', () => {
  const tabId = `v265-paste-${Date.now()}`;
  const tab = createTabSessionState({ tabId, workspaceRoot: '/work' });
  const staged = [1, 2, 3].map((marker) =>
    stagePastedImage({
      tabId,
      mimeType: 'image/png',
      base64: pngPayload(marker),
      filename: 'image.png',
    }),
  );
  try {
    for (const file of staged) {
      assert.equal(
        recordStagedAttachment(tab, { ...file, mimeType: 'image/png' }),
        true,
      );
    }
    assert.equal(tab.pendingAttachments.length, 3);
    assert.equal(tab.explicitlyAllowedPaths.size, 3);
    const names = staged.map((file) => file.name);
    assert.equal(new Set(names).size, 3);
    assert.equal(new Set(staged.map((file) => file.filePath)).size, 3);
    for (const file of staged) {
      assert.match(file.name, /^\d+-\d+-image\.png$/);
      assert.match(uniqueStagedFilename('image.png', 'image/png'), /^\d+-\d+-image\.png$/);
      assert.ok(file.filePath.includes(path.join('auggie-attachments', tabId)));
      assert.ok(tab.explicitlyAllowedPaths.has(file.filePath));
      assert.equal(file.ephemeral, true);
    }
    assert.equal(fs.readFileSync(staged[0]!.filePath)[4], 1);
    assert.equal(fs.readFileSync(staged[1]!.filePath)[4], 2);
    assert.equal(fs.readFileSync(staged[2]!.filePath)[4], 3);

    const again = stagePastedImage({
      tabId,
      mimeType: 'image/png',
      base64: pngPayload(9),
      filename: 'image.png',
    });
    assert.equal(recordStagedAttachment(tab, { ...again, mimeType: 'image/png' }), true);
    assert.equal(tab.pendingAttachments.length, 4);

    const sent = resolveSentAttachments({
      attachments: tab.pendingAttachments,
      attachedPaths: tab.pendingAttachments.map((att) => att.filePath),
    });
    assert.equal(sent.length, 4);
    assert.equal(visibleAttachmentChips(sent.map((att) => ({ path: att.path, name: att.name }))).length, 4);
    assert.deepEqual(
      sent.map((att) => att.path),
      tab.pendingAttachments.map((att) => att.filePath),
    );
    const serialized = JSON.stringify({ role: 'user', text: 'see shots', attachments: sent });
    assert.equal(/base64|data:image/i.test(serialized), false);

    const eventsCsv = path.join(os.tmpdir(), `auggie-events-${tabId}.csv`);
    appendAttachmentEvents(
      eventsCsv,
      sent.slice(0, 3).map((att) => ({
        id: att.id,
        name: att.name,
        path: att.path,
        kind: att.kind,
        mimeType: att.mimeType,
      })),
    );
    const blob = 'A'.repeat(400);
    appendAttachmentEvents(eventsCsv, [
      {
        id: 'blob',
        name: 'image.png',
        path: staged[0]!.filePath,
        kind: 'image',
        mimeType: blob,
      },
    ]);
    const csv = fs.readFileSync(eventsCsv, 'utf8');
    assert.match(csv, /^at,kind,id,name,path,mimeType/);
    for (const file of staged) assert.ok(csv.includes(file.filePath));
    assert.equal(csv.includes(blob), false);
    assert.ok(csv.includes('[omitted]'));
    assert.equal(/;base64,|data:image/i.test(csv), false);
    fs.unlinkSync(eventsCsv);
  } finally {
    cleanupTabAttachments(tabId);
  }
});

test('chunked base64 encodes a >2MB buffer without stack overflow', () => {
  assert.equal(BASE64_CHUNK_BYTES, 32 * 1024);
  const big = new Uint8Array(2 * 1024 * 1024 + 1);
  for (let i = 0; i < big.length; i++) big[i] = i % 256;
  const encoded = encodeBase64Chunked(big);
  assert.equal(encoded, Buffer.from(big).toString('base64'));
  assert.equal(encoded.length > 2_000_000, true);
});

test('multi-file drops append every ResourceURL and pathless file', () => {
  const uris = ['file:///repo/a.ts', 'file:///repo/b.ts', 'file:///repo/c.ts'];
  const first = harvestDropItems({
    resourceUrlsJson: JSON.stringify(uris),
    codeUriList: 'file:///repo/b.ts\nfile:///repo/d.ts',
    files: [
      { name: 'image.png', type: '' },
      { name: 'image.png', type: '' },
      { name: 'image.png', type: 'image/png' },
    ],
    itemFiles: [{ name: 'extra.gif', type: '' }],
  });
  const uriItems = first.filter((item) => item.filePath);
  const byteItems = first.filter((item) => item.byteIndex != null);
  assert.ok(uriItems.length >= 3);
  assert.equal(byteItems.length, 4);
  assert.deepEqual(
    byteItems.map((item) => item.byteIndex),
    [0, 1, 2, 3],
  );
  assert.equal(byteItems[0]?.mimeType, 'image/png');
  assert.equal(byteItems[2]?.mimeType, 'image/png');
  assert.equal(byteItems[3]?.mimeType, 'image/gif');

  const tab = createTabSessionState({ tabId: 'drop-tab', workspaceRoot: '/repo' });
  const toPending = (batch: string, items: typeof first): PendingAttachment[] =>
    items.map((item, index) => ({
      id: `${batch}-${index}`,
      name: item.name,
      filePath: item.filePath || `/tmp/staged/${batch}-${index}-${item.name}`,
      kind: item.byteIndex == null ? 'file' : 'image',
      ephemeral: item.byteIndex != null,
      mimeType: item.mimeType,
    }));
  for (const att of toPending('a', first)) {
    assert.equal(recordStagedAttachment(tab, att), true);
  }
  const before = tab.pendingAttachments.length;
  assert.equal(before, first.length);
  const more = harvestDropItems({
    files: [
      { name: 'image.png', type: '' },
      { name: 'image.png', type: '' },
      { name: 'image.png', type: '' },
    ],
  });
  assert.equal(more.length, 3);
  for (const att of toPending('b', more)) {
    assert.equal(recordStagedAttachment(tab, att), true);
  }
  assert.equal(tab.pendingAttachments.length, before + 3);
  assert.equal(tab.explicitlyAllowedPaths.size, before + 3);

  const echoed = harvestDropItems({
    resourceUrlsJson: JSON.stringify(['file:///repo/a.ts']),
    files: [{ name: 'a.ts', type: 'text/plain', path: '/repo/a.ts' }],
  });
  assert.equal(echoed.length, 1);
  assert.equal(echoed[0]?.filePath, '/repo/a.ts');
  assert.equal(echoed[0]?.byteIndex, undefined);

  const shot = harvestDropItems({
    resourceUrlsJson: JSON.stringify([
      'file:///var/folders/x/NSIRD_screencaptureui_abc/image.png',
    ]),
    files: [
      {
        name: 'image.png',
        type: '',
        path: '/var/folders/x/NSIRD_screencaptureui_abc/image.png',
      },
    ],
  });
  assert.equal(shot.length, 1);
  assert.equal(shot[0]?.filePath, undefined);
  assert.equal(shot[0]?.byteIndex, 0);
  assert.equal(shot[0]?.mimeType, 'image/png');
});

test('clipboard collection keeps every image and does not stop after the first', () => {
  const images = [1, 2, 3].map((n) => ({ name: 'image.png', n }));
  const collected = collectClipboardFiles({
    items: [
      { kind: 'file', type: 'image/png', file: images[0]! },
      { kind: 'string', type: 'text/plain', file: null },
      { kind: 'file', type: 'image/png', file: images[1]! },
      { kind: 'file', type: 'image/png', file: images[2]! },
    ],
    files: [images[2]!, { name: 'notes.txt', n: 4 }],
  });
  assert.deepEqual(
    collected.map((file) => file.n),
    [1, 2, 3, 4],
  );
});

test('blank screenshot MIME is inferred and NSIRD paths are byte-staged', () => {
  assert.equal(inferDroppedMime('', 'shot.png'), 'image/png');
  assert.equal(inferDroppedMime('', 'shot.jpg'), 'image/jpeg');
  assert.equal(inferDroppedMime('', 'shot.jpeg'), 'image/jpeg');
  assert.equal(inferDroppedMime('', 'shot.webp'), 'image/webp');
  assert.equal(inferDroppedMime('', 'shot.gif'), 'image/gif');
  assert.equal(inferDroppedMime('image/png', 'shot.jpg'), 'image/png');
  assert.equal(attachFilesDialogOptions().canSelectMany, true);

  const tabId = `v265-nsird-${Date.now()}`;
  const screenDir = path.join(os.tmpdir(), `NSIRD_screencaptureui_${Date.now()}`);
  fs.mkdirSync(screenDir, { recursive: true });
  const ephemeral = path.join(screenDir, 'image.png');
  fs.writeFileSync(ephemeral, 'gone-soon');
  try {
    const staged = stageDroppedPath({
      tabId,
      filePath: ephemeral,
      name: 'image.png',
      mimeType: '',
      base64: Buffer.from('real-bytes').toString('base64'),
    });
    assert.equal(staged.ephemeral, true);
    assert.equal(staged.filePath.includes('NSIRD_screencaptureui'), false);
    assert.match(path.basename(staged.filePath), /^\d+-\d+-image\.png$/);
    assert.equal(fs.readFileSync(staged.filePath, 'utf8'), 'real-bytes');
    assert.equal(fs.readFileSync(ephemeral, 'utf8'), 'gone-soon');

    const a = stageDroppedPath({
      tabId,
      name: 'notes.txt',
      mimeType: 'text/plain',
      base64: Buffer.from('one').toString('base64'),
    });
    const b = stageDroppedPath({
      tabId,
      name: 'notes.txt',
      mimeType: 'text/plain',
      base64: Buffer.from('two').toString('base64'),
    });
    assert.notEqual(a.filePath, b.filePath);
    assert.equal(fs.readFileSync(a.filePath, 'utf8'), 'one');
    assert.equal(fs.readFileSync(b.filePath, 'utf8'), 'two');

    const tab = createTabSessionState({ tabId: `${tabId}-ws`, workspaceRoot: '/work' });
    const disk = path.join(os.tmpdir(), `auggie-ws-${Date.now()}.txt`);
    fs.writeFileSync(disk, 'workspace');
    const first = stageDroppedPath({ tabId, filePath: disk, name: 'note.txt' });
    const second = stageDroppedPath({ tabId, filePath: disk, name: 'note.txt' });
    assert.equal(first.ephemeral, false);
    assert.equal(first.filePath, disk);
    assert.equal(recordStagedAttachment(tab, { ...first }), true);
    assert.equal(recordStagedAttachment(tab, { ...second, id: `${second.id}-again` }), false);
    assert.equal(tab.pendingAttachments.length, 1);
    assert.equal(tab.explicitlyAllowedPaths.size, 1);
    fs.unlinkSync(disk);
  } finally {
    fs.rmSync(screenDir, { recursive: true, force: true });
    cleanupTabAttachments(tabId);
  }
});
