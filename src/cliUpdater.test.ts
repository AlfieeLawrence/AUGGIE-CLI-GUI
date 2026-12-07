import assert from 'node:assert/strict';
import test, { beforeEach } from 'node:test';
import {
  checkAuggieCliUpdate,
  clearCliUpdateCache,
  compareSemver,
  isUpdateAvailable,
  normalizeVersionString,
  upgradeAuggieCli,
} from './cliUpdater';

beforeEach(() => {
  clearCliUpdateCache();
});

test('compareSemver: equal versions are up to date', () => {
  assert.equal(compareSemver('1.2.3', '1.2.3'), 0);
  assert.equal(isUpdateAvailable('1.2.3', '1.2.3'), false);
  assert.equal(normalizeVersionString('auggie 1.2.3'), '1.2.3');
  assert.equal(normalizeVersionString('v1.2.3'), '1.2.3');
});

test('compareSemver: patch and minor updates are available', () => {
  assert.equal(compareSemver('1.2.3', '1.2.4'), -1);
  assert.equal(isUpdateAvailable('1.2.3', '1.2.4'), true);
  assert.equal(compareSemver('1.2.3', '1.3.0'), -1);
  assert.equal(isUpdateAvailable('1.2.3', '1.3.0'), true);
});

test('compareSemver: never recommend a downgrade', () => {
  assert.equal(compareSemver('1.2.4', '1.2.3'), 1);
  assert.equal(isUpdateAvailable('1.2.4', '1.2.3'), false);
  assert.equal(compareSemver('2.0.0', '1.9.9'), 1);
  assert.equal(isUpdateAvailable('2.0.0', '1.9.9'), false);
});

test('compareSemver: prerelease handling', () => {
  assert.equal(compareSemver('1.2.3-beta.1', '1.2.3-beta.2'), -1);
  assert.equal(isUpdateAvailable('1.2.3-beta.1', '1.2.3-beta.2'), true);
  assert.equal(compareSemver('1.2.3-beta.1', '1.2.3'), -1);
  assert.equal(isUpdateAvailable('1.2.3-beta.1', '1.2.3'), true);
  assert.equal(compareSemver('1.2.3', '1.2.3-beta.1'), 1);
  assert.equal(isUpdateAvailable('1.2.3', '1.2.3-beta.1'), false);
});

test('checkAuggieCliUpdate: offline / timeout returns checkFailed without throwing', async () => {
  const status = await checkAuggieCliUpdate({
    force: true,
    agentVersion: '1.2.3',
    fetchJson: async () => {
      throw new Error('timeout');
    },
    runVersion: async () => ({ code: 0, stdout: '1.2.3', stderr: '' }),
  });
  assert.equal(status.checkFailed, true);
  assert.equal(status.updateAvailable, false);
  assert.equal(status.installed, '1.2.3');
  assert.match(status.latestLabel, /Offline/i);
});

test('checkAuggieCliUpdate: update available when latest > installed', async () => {
  const status = await checkAuggieCliUpdate({
    force: true,
    agentVersion: '1.2.3',
    fetchJson: async () => ({ latest: '1.2.4', next: '1.3.0-beta.1' }),
  });
  assert.equal(status.checkFailed, false);
  assert.equal(status.updateAvailable, true);
  assert.equal(status.latest, '1.2.4');
  assert.equal(status.latestLabel, 'v1.2.4');
});

test('checkAuggieCliUpdate: prerelease prefers next/channel without downgrading', async () => {
  const status = await checkAuggieCliUpdate({
    force: true,
    agentVersion: '1.3.0-beta.1',
    fetchJson: async () => ({
      latest: '1.2.9',
      next: '1.3.0-beta.2',
      beta: '1.3.0-beta.2',
    }),
  });
  assert.equal(status.checkFailed, false);
  assert.equal(status.updateAvailable, true);
  assert.equal(status.latest, '1.3.0-beta.2');

  const noDown = await checkAuggieCliUpdate({
    force: true,
    agentVersion: '1.3.0-beta.5',
    fetchJson: async () => ({
      latest: '1.2.9',
      next: '1.3.0-beta.2',
      beta: '1.3.0-beta.2',
    }),
  });
  assert.equal(noDown.updateAvailable, false);
  assert.equal(noDown.latest, '1.3.0-beta.5');
});

test('upgradeAuggieCli: blocks while a turn is active', async () => {
  const result = await upgradeAuggieCli({
    isTurning: () => true,
    log: () => undefined,
    runStreaming: async () => ({ code: 0 }),
  });
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.equal(result.blocked, true);
    assert.match(result.message, /Wait for the current response/i);
  }
});

test('upgradeAuggieCli: falls back to npm install then reports version', async () => {
  const commands: string[] = [];
  const result = await upgradeAuggieCli({
    isTurning: () => false,
    targetVersion: '1.2.4',
    log: () => undefined,
    runStreaming: async (command, args) => {
      commands.push([command, ...args].join(' '));
      if (args.includes('upgrade')) {
        return { code: 1 };
      }
      return { code: 0 };
    },
    runVersion: async () => ({ code: 0, stdout: '1.2.4\n', stderr: '' }),
  });
  assert.equal(result.ok, true);
  if (result.ok) {
    assert.equal(result.version, '1.2.4');
    assert.equal(result.usedFallback, true);
  }
  assert.ok(commands.some((c) => c.includes('upgrade') && c.includes('--skip-confirmation')));
  assert.ok(commands.some((c) => /npm(\.cmd)?/.test(c) && c.includes('@augmentcode/auggie@1.2.4')));
});

test('upgradeAuggieCli: succeeds with auggie upgrade without npm fallback', async () => {
  let npmCalls = 0;
  const result = await upgradeAuggieCli({
    isTurning: () => false,
    log: () => undefined,
    runStreaming: async (_command, args) => {
      if (args[0] === 'install') {
        npmCalls += 1;
        return { code: 1 };
      }
      return { code: 0 };
    },
    runVersion: async () => ({ code: 0, stdout: 'v9.9.9', stderr: '' }),
  });
  assert.equal(result.ok, true);
  if (result.ok) {
    assert.equal(result.version, '9.9.9');
    assert.equal(result.usedFallback, false);
  }
  assert.equal(npmCalls, 0);
});
