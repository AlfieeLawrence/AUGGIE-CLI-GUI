import assert from 'node:assert/strict';
import test from 'node:test';
import { shouldWarnLocalSettingsNotGitignored } from './mcpGuardrails';

test('suppresses .gitignore warning in non-git directories', async () => {
  const warn = await shouldWarnLocalSettingsNotGitignored('/tmp/not-a-repo', {
    isInsideGit: async () => false,
    isIgnored: async () => false,
  });
  assert.equal(warn, false);
});

test('shows .gitignore warning in git repos when settings.local.json is not ignored', async () => {
  const warn = await shouldWarnLocalSettingsNotGitignored('/tmp/git-repo', {
    isInsideGit: async () => true,
    isIgnored: async () => false,
  });
  assert.equal(warn, true);
});

test('suppresses .gitignore warning in git repos when settings.local.json is ignored', async () => {
  const warn = await shouldWarnLocalSettingsNotGitignored('/tmp/git-repo', {
    isInsideGit: async () => true,
    isIgnored: async () => true,
  });
  assert.equal(warn, false);
});
