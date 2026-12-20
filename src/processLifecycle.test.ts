import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import { attachChildProcessLifecycle, isChildProcessLive } from './processLifecycle';

test('isChildProcessLive requires a running, unkilled process', () => {
  assert.equal(isChildProcessLive(null), false);
  assert.equal(
    isChildProcessLive({ exitCode: null, signalCode: null, killed: false }),
    true,
  );
  assert.equal(
    isChildProcessLive({ exitCode: null, signalCode: 'SIGPIPE', killed: false }),
    false,
  );
  assert.equal(
    isChildProcessLive({ exitCode: 0, signalCode: null, killed: false }),
    false,
  );
  assert.equal(
    isChildProcessLive({ exitCode: null, signalCode: null, killed: true }),
    false,
  );
});

test('lifecycle completes on SIGPIPE close with code null', () => {
  const child = new EventEmitter();
  const seen: Array<{ code: number | null; signal: NodeJS.Signals | null }> = [];
  attachChildProcessLifecycle(child, (info) => {
    seen.push({ code: info.code, signal: info.signal });
  });
  child.emit('close', null, 'SIGPIPE');
  child.emit('exit', null, 'SIGPIPE');
  assert.equal(seen.length, 1);
  assert.deepEqual(seen[0], { code: null, signal: 'SIGPIPE' });
});
