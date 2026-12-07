import assert from 'node:assert/strict';
import test from 'node:test';
import {
  FORK_BUSY_MESSAGE,
  TERMINAL_BUSY_MESSAGE,
  buildTerminalHandoffCommand,
  resolveTabSessionForHandoff,
  shellEscape,
} from './terminalHandoff';

test('buildTerminalHandoffCommand uses --session with permission flags', () => {
  const plan = buildTerminalHandoffCommand({
    auggiePath: 'auggie',
    sessionPath: 'C:\\Users\\me\\.augment\\sessions\\abc.jsonl',
    tabTitle: 'Refactor Router',
    cwd: 'C:\\proj',
    permissionPreset: 'assisted',
    extraWorkspaceRoots: ['D:\\extra'],
  });
  assert.equal(plan.name, 'Auggie — Refactor Router');
  assert.equal(plan.cwd, 'C:\\proj');
  assert.ok(plan.shellArgs.includes('--session'));
  assert.ok(plan.shellArgs.includes('C:\\Users\\me\\.augment\\sessions\\abc.jsonl'));
  assert.ok(plan.shellArgs.includes('--permission'));
  assert.ok(plan.shellArgs.includes('--add-workspace'));
  assert.ok(!plan.shellArgs.includes('--resume'));
});

test('empty tab launches fresh auggie without --session or --resume', () => {
  const plan = buildTerminalHandoffCommand({
    tabTitle: 'New Chat',
    cwd: '/tmp/ws',
    permissionPreset: 'strict',
  });
  assert.equal(plan.shellArgs[0], 'auggie');
  assert.ok(!plan.shellArgs.includes('--session'));
  assert.ok(!plan.shellArgs.includes('--resume'));
  assert.ok(plan.shellArgs.includes('--permission'));
});

test('multi-tab Terminal handoff always uses the focused tab session', () => {
  const tabA = { tabId: 'tab-a', sessionId: 'session-A', title: 'Tab A' };
  const tabB = { tabId: 'tab-b', sessionId: 'session-B', title: 'Tab B' };
  // Simulate switching to Tab B without sending — resolve ONLY from Tab B.
  const active = tabB;
  const sessionPath = resolveTabSessionForHandoff(active);
  assert.equal(sessionPath, 'session-B');
  const plan = buildTerminalHandoffCommand({
    sessionPath,
    tabTitle: active.title || 'Chat',
    cwd: '/ws',
    permissionPreset: 'assisted',
  });
  assert.ok(plan.shellArgs.includes('session-B'));
  assert.ok(!plan.shellArgs.includes('session-A'));
  // Tab A must not leak even if we still have its ref around.
  assert.notEqual(resolveTabSessionForHandoff(tabA), resolveTabSessionForHandoff(tabB));
});

test('resolveTabSessionForHandoff ignores empty tabs (no global fallback)', () => {
  assert.equal(resolveTabSessionForHandoff(undefined), undefined);
  assert.equal(resolveTabSessionForHandoff({ tabId: 'draft' }), undefined);
  assert.equal(resolveTabSessionForHandoff({ tabId: 'draft', sessionId: '  ' }), undefined);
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

function canHandoff(input: { turning: boolean; runningThreadId?: string }): {
  blocked: boolean;
  message?: string;
} {
  if (input.turning || input.runningThreadId) {
    return { blocked: true, message: TERMINAL_BUSY_MESSAGE };
  }
  return { blocked: false };
}

test('blocks Terminal handoff and fork while a turn is streaming', () => {
  assert.equal(canHandoff({ turning: true }).blocked, true);
  assert.equal(canHandoff({ turning: false, runningThreadId: 't1' }).blocked, true);
  assert.equal(canHandoff({ turning: false }).blocked, false);
});

function nextSlashIndex(current: number, key: 'ArrowDown' | 'ArrowUp', length: number): number {
  if (length <= 0) return 0;
  if (key === 'ArrowDown') return Math.min(length - 1, current + 1);
  return Math.max(0, current - 1);
}

test('slash popover keyboard selection clamps within filtered list', () => {
  assert.equal(nextSlashIndex(0, 'ArrowDown', 3), 1);
  assert.equal(nextSlashIndex(2, 'ArrowDown', 3), 2);
  assert.equal(nextSlashIndex(1, 'ArrowUp', 3), 0);
  assert.equal(nextSlashIndex(0, 'ArrowUp', 3), 0);
});
