import assert from 'node:assert/strict';
import test from 'node:test';
import { formatCommandHeader, formatExitFooter } from './commandLogFormat';
import { normalizePtyText } from './ptyText';

test('normalizePtyText converts LF to CRLF for xterm', () => {
  assert.equal(normalizePtyText('a\nb\n'), 'a\r\nb\r\n');
  assert.equal(normalizePtyText('a\r\nb'), 'a\r\nb');
});

test('formatCommandHeader includes timestamp and command', () => {
  const header = formatCommandHeader('grep foo bar.sql', Date.UTC(2026, 0, 1, 12, 34, 56));
  assert.match(header, /─── \[\d{2}:\d{2}:\d{2}\] \$ grep foo bar\.sql ───/);
  assert.match(header, /\r\n/);
});

test('formatExitFooter marks success and failure', () => {
  const ok = formatExitFooter(0, 1000, 1340);
  assert.match(ok, /✓ exit 0 · 0\.34s/);
  const bad = formatExitFooter(2, 1000, 2500);
  assert.match(bad, /✗ exit 2 · 1\.50s/);
});
