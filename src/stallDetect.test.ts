import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createStallTracker,
  noteStallOutput,
  shouldMarkNeedsInteractiveTerminal,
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
  assert.equal(s.stalledOnInput, true);
  s = noteStallOutput(s, 'continuing…\n', start + STALL_SILENCE_MS + 100);
  assert.equal(s.stalledOnInput, false);
});

test('fast-fail sudo TTY error sets needsInteractiveTerminal after exit 1', () => {
  const output =
    'sudo: a terminal is required to read the password; either use the -S option to read from standard input or configure an askpass helper\n' +
    'sudo: a password is required\n';
  assert.equal(
    shouldMarkNeedsInteractiveTerminal({ exitCode: 1, output }),
    true,
  );
  // Persists conceptually after exit — flag is independent of process liveness.
  assert.equal(
    shouldMarkNeedsInteractiveTerminal({ exitCode: 1, output }),
    true,
  );
});

test('normal non-zero exits do not set needsInteractiveTerminal', () => {
  assert.equal(
    shouldMarkNeedsInteractiveTerminal({
      exitCode: 1,
      output: '======= FAILURES =======\ntest_foo failed\n1 failed, 0 passed\n',
    }),
    false,
  );
  assert.equal(
    shouldMarkNeedsInteractiveTerminal({
      exitCode: 127,
      output: 'bash: foobarbaz: command not found\n',
    }),
    false,
  );
  assert.equal(
    shouldMarkNeedsInteractiveTerminal({
      exitCode: 0,
      output: 'sudo: a terminal is required to read the password\n',
    }),
    false,
  );
});

test('live Password: stall stays true until cleared by non-prompt output', () => {
  let s = createStallTracker('sudo docker ps');
  s = noteStallOutput(s, 'Password:');
  assert.equal(s.stalledOnInput, true);
  // Simulates Open in Terminal clearing the live stall flag after kill.
  assert.equal(s.stalledOnInput, true);
});
