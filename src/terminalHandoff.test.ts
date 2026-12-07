import assert from 'node:assert/strict';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import test from 'node:test';
import {
  FORK_BUSY_MESSAGE,
  TERMINAL_BUSY_MESSAGE,
  buildTerminalHandoffCommand,
  clearHandedOffTab,
  isTabHandedOff,
  resolveTabSessionForHandoff,
  setHandedOffTab,
  shellEscape,
} from './terminalHandoff';
import { clearSessionTelemetryCaches } from './sessionTelemetry';

test('buildTerminalHandoffCommand uses --session only for existing paths', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'auggie-hand-'));
  try {
    const sessionFile = path.join(tmp, 'sess.jsonl');
    fs.writeFileSync(sessionFile, '{}\n');
    const plan = buildTerminalHandoffCommand({
      auggiePath: 'auggie',
      sessionPath: sessionFile,
      tabTitle: 'Refactor Router',
      cwd: 'C:\\proj',
      permissionPreset: 'assisted',
    });
    assert.ok(plan.shellArgs.includes('--session'));
    assert.ok(plan.shellArgs.includes(sessionFile));
    assert.ok(!plan.shellArgs.includes('--resume'));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('omits --session when brand-new tab UUID has no .jsonl on disk', () => {
  clearSessionTelemetryCaches();
  const prev = process.env.AUGMENT_CACHE_DIR;
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'auggie-empty-sess-'));
  process.env.AUGMENT_CACHE_DIR = root;
  try {
    const tab = {
      tabId: 'tab-new',
      sessionId: 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',
      title: 'New Chat',
    };
    const sessionPath = resolveTabSessionForHandoff(tab);
    assert.equal(sessionPath, undefined);
    const plan = buildTerminalHandoffCommand({
      sessionPath,
      tabTitle: tab.title,
      cwd: '/ws',
      permissionPreset: 'assisted',
    });
    assert.ok(!plan.shellArgs.includes('--session'));
    assert.ok(!plan.shellArgs.includes('--resume'));
    assert.equal(plan.shellArgs[0], 'auggie');
  } finally {
    if (prev === undefined) delete process.env.AUGMENT_CACHE_DIR;
    else process.env.AUGMENT_CACHE_DIR = prev;
    fs.rmSync(root, { recursive: true, force: true });
    clearSessionTelemetryCaches();
  }
});

test('passes --session when active tab jsonl exists under sessions-v2', () => {
  clearSessionTelemetryCaches();
  const prev = process.env.AUGMENT_CACHE_DIR;
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'auggie-v2-sess-'));
  process.env.AUGMENT_CACHE_DIR = root;
  try {
    const uuid = 'cccccccc-cccc-cccc-cccc-cccccccccccc';
    const nest = path.join(root, 'sessions-v2', '--C-Users-proj--');
    fs.mkdirSync(nest, { recursive: true });
    const jsonl = path.join(nest, `${uuid}.jsonl`);
    fs.writeFileSync(jsonl, `${JSON.stringify({ type: 'session', id: uuid })}\n`);
    const sessionPath = resolveTabSessionForHandoff({
      tabId: 'tab-b',
      sessionId: uuid,
      title: 'Tab B',
    });
    assert.equal(sessionPath, jsonl);
    const plan = buildTerminalHandoffCommand({
      sessionPath,
      tabTitle: 'Tab B',
      cwd: '/ws',
      permissionPreset: 'assisted',
    });
    assert.ok(plan.shellArgs.includes('--session'));
    assert.ok(plan.shellArgs.includes(jsonl));
  } finally {
    if (prev === undefined) delete process.env.AUGMENT_CACHE_DIR;
    else process.env.AUGMENT_CACHE_DIR = prev;
    fs.rmSync(root, { recursive: true, force: true });
    clearSessionTelemetryCaches();
  }
});

test('multi-tab Terminal never leaks session-A onto focused tab-B', () => {
  const tabA = { tabId: 'tab-a', sessionId: 'session-A', title: 'Tab A' };
  const tabB = { tabId: 'tab-b', sessionId: 'session-B', title: 'Tab B' };
  // Without files on disk, both resolve to undefined (fresh) — never each other's ids.
  assert.equal(resolveTabSessionForHandoff(tabA), undefined);
  assert.equal(resolveTabSessionForHandoff(tabB), undefined);
});

test('per-tab handedOffTabs banner state never leaks across tabs', () => {
  let map = {};
  map = setHandedOffTab(map, 'tab-a', { terminalName: 'Auggie — A', openedAt: 1 });
  assert.equal(isTabHandedOff(map, 'tab-a'), true);
  assert.equal(isTabHandedOff(map, 'tab-b'), false);
  map = setHandedOffTab(map, 'tab-b', { terminalName: 'Auggie — B', openedAt: 2 });
  assert.equal(isTabHandedOff(map, 'tab-a'), true);
  assert.equal(isTabHandedOff(map, 'tab-b'), true);
  map = clearHandedOffTab(map, 'tab-a');
  assert.equal(isTabHandedOff(map, 'tab-a'), false);
  assert.equal(isTabHandedOff(map, 'tab-b'), true);
});

test('shellEscape quotes paths with spaces', () => {
  if (process.platform === 'win32') {
    assert.equal(shellEscape('C:\\My Docs\\s.jsonl'), '"C:\\My Docs\\s.jsonl"');
  } else {
    assert.equal(shellEscape('/tmp/my file.jsonl'), `'/tmp/my file.jsonl'`);
  }
  assert.equal(shellEscape('auggie'), 'auggie');
});

test('busy messages are user-facing and specific', () => {
  assert.match(TERMINAL_BUSY_MESSAGE, /Terminal/i);
  assert.match(FORK_BUSY_MESSAGE, /fork/i);
});
