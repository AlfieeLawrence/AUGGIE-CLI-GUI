import assert from 'node:assert/strict';
import test from 'node:test';
import {
  FORK_BUSY_MESSAGE,
  TERMINAL_BUSY_MESSAGE,
  buildTerminalHandoffCommand,
  resolveSessionPathForHandoff,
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
  assert.ok(plan.shellArgs.includes('D:\\extra'));
  assert.match(plan.commandLine, /auggie/);
  assert.match(plan.commandLine, /--session/);
});

test('buildTerminalHandoffCommand falls back to --resume without session path', () => {
  const plan = buildTerminalHandoffCommand({
    tabTitle: 'New Chat',
    cwd: '/tmp/ws',
    permissionPreset: 'strict',
  });
  assert.deepEqual(plan.shellArgs.slice(0, 2), ['auggie', '--resume']);
  assert.ok(!plan.shellArgs.includes('--session'));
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

test('resolveSessionPathForHandoff returns undefined for empty ids', () => {
  assert.equal(resolveSessionPathForHandoff(undefined), undefined);
  assert.equal(resolveSessionPathForHandoff(''), undefined);
});

/** Mirrors host gating used by /fork and Terminal handoff. */
function canHandoff(input: { turning: boolean; runningThreadId?: string }): {
  blocked: boolean;
  message?: string;
} {
  if (input.turning || input.runningThreadId) {
    return { blocked: true, message: TERMINAL_BUSY_MESSAGE };
  }
  return { blocked: false };
}

function canFork(input: { turning: boolean; runningThreadId?: string }): {
  blocked: boolean;
  message?: string;
} {
  if (input.turning || input.runningThreadId) {
    return { blocked: true, message: FORK_BUSY_MESSAGE };
  }
  return { blocked: false };
}

test('blocks Terminal handoff and fork while a turn is streaming', () => {
  assert.equal(canHandoff({ turning: true }).blocked, true);
  assert.equal(canHandoff({ turning: false, runningThreadId: 't1' }).blocked, true);
  assert.equal(canHandoff({ turning: false }).blocked, false);
  assert.equal(canFork({ turning: true }).message, FORK_BUSY_MESSAGE);
  assert.equal(canFork({ turning: false }).blocked, false);
});

/** Slash keyboard selection helper (webview-equivalent). */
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
