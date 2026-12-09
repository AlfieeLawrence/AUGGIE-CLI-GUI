import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createStallTracker,
  noteStallOutput,
  STALL_SILENCE_MS,
  tickStallSilence,
} from './stallDetect';

test('prompt regex sets stalledOnInput', () => {
  let s = createStallTracker('npm test');
  assert.equal(s.stalledOnInput, false);
  s = noteStallOutput(s, 'Password: ');
  assert.equal(s.stalledOnInput, true);
  s = noteStallOutput(s, 'ok\n');
  assert.equal(s.stalledOnInput, false);
});

test('interactive CLI silence timer stalls after 10s with no output', () => {
  const start = 1_000_000;
  let s = createStallTracker('ssh user@host', start);
  assert.equal(s.silenceArmed, true);
  s = tickStallSilence(s, start + STALL_SILENCE_MS - 1);
  assert.equal(s.stalledOnInput, false);
  s = tickStallSilence(s, start + STALL_SILENCE_MS);
  assert.equal(s.stalledOnInput, true);
});

test('new output clears stall', () => {
  const start = 1_000_000;
  let s = createStallTracker('sudo apt update', start);
  s = tickStallSilence(s, start + STALL_SILENCE_MS + 1);
  assert.equal(s.stalledOnInput, true);
  s = noteStallOutput(s, '[y/N]', start + STALL_SILENCE_MS + 50);
  // Prompt pattern re-stalls immediately
  assert.equal(s.stalledOnInput, true);
  s = noteStallOutput(s, 'continuing…\n', start + STALL_SILENCE_MS + 100);
  assert.equal(s.stalledOnInput, false);
});
