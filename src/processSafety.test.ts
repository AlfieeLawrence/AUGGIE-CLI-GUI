import assert from 'node:assert/strict';
import test from 'node:test';
import {
  assertSafeFsPath,
  canSignalListeningPid,
  runExecFile,
  validatePort,
} from './processSafety';

test('validatePort accepts only integers 1..65535', () => {
  assert.equal(validatePort(80), 80);
  assert.equal(validatePort('443'), 443);
  assert.equal(validatePort(1), 1);
  assert.equal(validatePort(65535), 65535);
  assert.equal(validatePort(0), undefined);
  assert.equal(validatePort(65536), undefined);
  assert.equal(validatePort('22; rm -rf /'), undefined);
  assert.equal(validatePort('abc'), undefined);
  assert.equal(validatePort(3.5), undefined);
});

test('assertSafeFsPath rejects null bytes and empty paths', () => {
  assert.equal(assertSafeFsPath('/tmp/ok.ts'), '/tmp/ok.ts');
  assert.throws(() => assertSafeFsPath(''), /Invalid path/);
  assert.throws(() => assertSafeFsPath('a\0b'), /Invalid path/);
});

test('canSignalListeningPid requires pid in local listening set', () => {
  assert.equal(canSignalListeningPid(4242, [4242, 7]), 4242);
  assert.equal(canSignalListeningPid(99, new Set([1, 2])), undefined);
  assert.equal(canSignalListeningPid(-1, [1]), undefined);
  assert.equal(canSignalListeningPid(1.5, [1]), undefined);
});

test('runExecFile handles paths with spaces without shell interpolation', async () => {
  const root = process.cwd();
  // `node -e` with argv array — spaces in a later arg must not become shell words.
  const spaced = 'augment-test-location local';
  const result = await runExecFile(
    process.execPath,
    ['-e', 'process.stdout.write(process.argv[1])', spaced],
    { cwd: root, timeoutMs: 10_000 },
  );
  assert.equal(result.code, 0);
  assert.equal(result.stdout, spaced);
});
