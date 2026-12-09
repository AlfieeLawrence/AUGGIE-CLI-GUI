import assert from 'node:assert/strict';
import test from 'node:test';
import { formatCommandHeader, formatExitFooter } from './commandLogFormat';
import { normalizePtyText } from './ptyText';
import {
  expectedCreatesForAcpEvents,
  isAllowedCreateTerminalReason,
} from './terminalCreateInvariant';

test('normalizePtyText converts LF to CRLF for xterm', () => {
  assert.equal(normalizePtyText('a\nb\n'), 'a\r\nb\r\n');
  assert.equal(normalizePtyText('a\r\nb'), 'a\r\nb');
});

test('multiple ACP terminal/create events create at most one Auggie: Log tab', () => {
  const tenCreates = Array.from({ length: 10 }, () => 'terminal/create' as const);
  const result = expectedCreatesForAcpEvents([
    ...tenCreates,
    'tool_call',
    'tool_call_update',
    'tool_call_update',
  ]);
  assert.equal(result.sharedLogCreates, 1);
  assert.equal(result.replayCreates, 0);

  const withClicks = expectedCreatesForAcpEvents([
    'terminal/create',
    'terminal/create',
    'openCommandTerminal',
    'openMcpLog',
  ]);
  assert.equal(withClicks.sharedLogCreates, 1);
  assert.equal(withClicks.replayCreates, 2);

  assert.equal(isAllowedCreateTerminalReason('shared-log'), true);
  assert.equal(isAllowedCreateTerminalReason('command-replay-click'), true);
  assert.equal(isAllowedCreateTerminalReason('mcp-replay-click'), true);
  assert.equal(isAllowedCreateTerminalReason('acp-eager'), false);
});

test('formatCommandHeader includes timestamp and command', () => {
  const header = formatCommandHeader('grep foo bar.sql', Date.UTC(2026, 0, 1, 12, 34, 56));
  assert.match(header, /─── \[\d{2}:\d{2}:\d{2}\] \$ grep foo bar\.sql ───/);
  assert.match(header, /\r\n/);
});

test('formatCommandHeader prefixes tab title for concurrent Log isolation', () => {
  const header = formatCommandHeader(
    'ls',
    Date.UTC(2026, 0, 1, 17, 43, 27),
    'Tab Title',
  );
  assert.match(header, /\[Tab Title\] \$ ls/);
});

test('formatExitFooter marks success and failure', () => {
  const ok = formatExitFooter(0, 1000, 1340);
  assert.match(ok, /✓ exit 0 · 0\.34s/);
  const bad = formatExitFooter(2, 1000, 2500);
  assert.match(bad, /✗ exit 2 · 1\.50s/);
});
