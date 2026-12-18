import assert from 'node:assert/strict';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import test from 'node:test';
import {
  cleanupTabAttachments,
  stagePastedImage,
  uniquePasteFilename,
} from './attachmentStaging';
import { detectComposerTrigger } from './composerTriggers';
import {
  collectDropUris,
  parseResourceUrlsJson,
  parseUriList,
  urisToDropItems,
} from './dropTransfer';
import { formatLiveActivityLabel, formatTurnRunningStatusLine } from './liveStatusFormat';
import { OpenTabPrefsStore, resolvePermissionModeForThread } from './openTabPrefs';
import { positionPopover } from './popoverPosition';
import { nextReviewDockCollapsed } from './reviewDock';
import {
  createScrollPinState,
  distanceFromBottom,
  noteUserScroll,
  pinOnSend,
  shouldAutoScroll,
} from './scrollPin';
import { createTabSessionState } from './tabSession';
import { formatTurnRunningStatus } from './stepRowFormat';

test('two TabSessions keep independent permission modes for policy', () => {
  const store = new OpenTabPrefsStore();
  store.set('tab-auto', {
    model: 'm',
    effort: 'medium',
    permissionMode: 'autopilot',
    permissionModeOverridden: true,
  });
  store.set('tab-plus', {
    model: 'm',
    effort: 'medium',
    permissionMode: 'interactive_plus',
    permissionModeOverridden: true,
  });
  const a = createTabSessionState({
    tabId: 'tab-auto',
    workspaceRoot: '/a',
    permissionMode: 'autopilot',
  });
  const b = createTabSessionState({
    tabId: 'tab-plus',
    workspaceRoot: '/b',
    permissionMode: 'interactive_plus',
  });
  assert.equal(a.permissionMode, 'autopilot');
  assert.equal(b.permissionMode, 'interactive_plus');
  assert.equal(
    resolvePermissionModeForThread(store, 'tab-auto', 'assisted'),
    'autopilot',
  );
  assert.equal(
    resolvePermissionModeForThread(store, 'tab-plus', 'assisted'),
    'interactive_plus',
  );
  // Active-tab fallback must not bleed into the other tab's resolved mode.
  assert.notEqual(
    resolvePermissionModeForThread(store, 'tab-auto', 'assisted'),
    resolvePermissionModeForThread(store, 'tab-plus', 'assisted'),
  );
});

test('live status formatter prefers real command and MCP server/tool labels', () => {
  assert.equal(
    formatLiveActivityLabel({
      label: 'Run terminal command',
      command: 'pytest tests/test_silver.py',
    }),
    '$ pytest tests/test_silver.py',
  );
  assert.equal(
    formatLiveActivityLabel({
      label: 'Run MCP tool: tool',
      toolName: 'MCP postgres / execute_sql',
      argsPreview: 'SELECT 1',
    }),
    'MCP postgres / execute_sql · SELECT 1',
  );
  assert.match(
    formatTurnRunningStatusLine({
      running: true,
      elapsedMs: 4000,
      step: { command: 'pytest tests/test_silver.py' },
    }) || '',
    /\$ pytest tests\/test_silver\.py · 4s/,
  );
  assert.match(
    formatTurnRunningStatus({
      running: true,
      elapsedMs: 1000,
      step: {
        label: 'Run MCP tool: tool',
        toolName: 'MCP postgres / execute_sql',
        argsPreview: 'SELECT 1',
      },
    }) || '',
    /MCP postgres \/ execute_sql/,
  );
});

test('filesChangedExpanded / review dock stays collapsed across file updates', () => {
  let collapsed = true;
  for (let i = 0; i < 5; i++) {
    collapsed = nextReviewDockCollapsed({
      currentlyCollapsed: collapsed,
      newFilesAdded: true,
    });
    assert.equal(collapsed, true);
  }
  collapsed = nextReviewDockCollapsed({
    currentlyCollapsed: collapsed,
    userToggled: true,
  });
  assert.equal(collapsed, false);
});

test('sticky auto-scroll pin / unpin thresholds', () => {
  let pin = createScrollPinState(true);
  pin = pinOnSend(pin);
  assert.equal(shouldAutoScroll(pin), true);
  const distUp = distanceFromBottom(1000, 0, 200); // 800
  pin = noteUserScroll(pin, distUp);
  assert.equal(pin.isPinnedToBottom, false);
  assert.equal(shouldAutoScroll(pin), false);
  pin = noteUserScroll(pin, 20); // ≤24 → re-pin
  assert.equal(pin.isPinnedToBottom, true);
  pin = noteUserScroll(pin, 40); // >36 → unpin
  assert.equal(pin.isPinnedToBottom, false);
});

test('multi-image paste generates unique staged filenames and appends', () => {
  const tabId = `ux262-paste-${Date.now()}`;
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64',
  ).toString('base64');
  const a = stagePastedImage({ tabId, mimeType: 'image/png', base64: png });
  const b = stagePastedImage({ tabId, mimeType: 'image/png', base64: png });
  const c = stagePastedImage({ tabId, mimeType: 'image/png', base64: png });
  assert.notEqual(a.filePath, b.filePath);
  assert.notEqual(b.filePath, c.filePath);
  assert.ok(fs.existsSync(a.filePath));
  assert.ok(fs.existsSync(b.filePath));
  assert.ok(fs.existsSync(c.filePath));
  const names = new Set([a.name, b.name, c.name]);
  assert.equal(names.size, 3);
  assert.match(uniquePasteFilename('image/png'), /^\d+-\d+-file\.png$/);
  cleanupTabAttachments(tabId);
});

test('drop parser handles ResourceURLs JSON, uri-list, and paths', () => {
  const uris = collectDropUris({
    resourceUrlsJson: JSON.stringify([
      'file:///C:/repo/a.ts',
      'file:///C:/repo/b.ts',
    ]),
    codeUriList: 'file:///C:/repo/b.ts\n# comment\nfile:///C:/repo/c.ts',
    uriList: 'file:///C:/repo/d.ts',
  });
  assert.deepEqual(parseResourceUrlsJson('["file:///tmp/x"]'), ['file:///tmp/x']);
  assert.deepEqual(parseUriList('file:///a\n#x\nfile:///b'), ['file:///a', 'file:///b']);
  assert.ok(uris.length >= 3);
  const items = urisToDropItems(uris);
  assert.ok(items.every((i) => i.filePath && i.name));
  const paths = items.map((i) => i.filePath!.replace(/\\/g, '/').toLowerCase());
  assert.equal(new Set(paths).size, paths.length);
});

test('user message attachments metadata has no base64', () => {
  const attachments = [
    {
      id: 'att-1',
      path: path.join(os.tmpdir(), 'shot.png'),
      name: 'shot.png',
      kind: 'image' as const,
    },
  ];
  const serialized = JSON.stringify({ role: 'user', text: 'hi', attachments });
  assert.ok(!/base64|iVBOR|data:image/i.test(serialized));
  assert.equal(JSON.parse(serialized).attachments[0].path, attachments[0].path);
});

test('composer triggers detect @ and / relative to caret', () => {
  assert.deepEqual(detectComposerTrigger('/help', 5)?.kind, 'slash');
  assert.deepEqual(detectComposerTrigger('hello @src/', 11)?.kind, 'mention');
  assert.equal(detectComposerTrigger('hello @src/ foo', 15), null);
  assert.equal(detectComposerTrigger('not a slash /mid', 16), null);
});

test('popover positioning never uses negative top for upward menus', () => {
  const place = positionPopover({
    anchor: { top: 40, bottom: 60, left: 10, right: 110, width: 100, height: 20 },
    popoverWidth: 240,
    popoverHeight: 300,
    viewportW: 400,
    viewportH: 200,
    preferUp: true,
  });
  if (place.openUp) {
    assert.ok((place.bottom ?? 0) >= 8);
    assert.equal(place.top, undefined);
  } else {
    assert.ok((place.top ?? 0) >= 8);
  }
  assert.ok(place.left >= 8);
  assert.ok(place.maxHeight >= 120);
});
