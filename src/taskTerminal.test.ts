import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizePtyText } from './ptyText';

test('normalizePtyText converts LF to CRLF for xterm', () => {
  assert.equal(normalizePtyText('a\nb\n'), 'a\r\nb\r\n');
  assert.equal(normalizePtyText('a\r\nb'), 'a\r\nb');
});
