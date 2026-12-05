import assert from 'node:assert/strict';
import test from 'node:test';
import { shouldAutoAllowPermission } from './permissions';
import { canonicalToolName, workspaceAllowedToolSet } from './toolIdentity';

test('canonicalToolName normalizes bash from command/title, not the raw command string', () => {
  assert.equal(
    canonicalToolName({
      kind: 'execute',
      toolName: '',
      title: '⚠️ Tool "bash" requires approval',
      command: 'ls -la && find . -name "*.ts" 2>/dev/null; git status | head -20',
    }),
    'bash',
  );
  assert.equal(
    canonicalToolName({ kind: 'bash', toolName: 'bash', title: 'Run shell', command: 'pwd' }),
    'bash',
  );
  assert.equal(
    canonicalToolName({ kind: 'edit', toolName: 'str_replace', title: 'Edit file' }),
    'str_replace',
  );
});

test('Allow for workspace matches canonical bash via workspaceAllowed set', () => {
  const workspaceAllowed = workspaceAllowedToolSet([
    { toolName: 'bash', permission: { type: 'allow' } },
  ]);
  assert.equal(
    shouldAutoAllowPermission({
      preset: 'strict',
      kind: 'execute',
      toolName: 'bash',
      title: 'ls -la && find .',
      sessionAllowed: new Set(),
      workspaceAllowed,
    }),
    'allow_once',
  );
  // Raw command / title must NOT be the allow key.
  assert.equal(
    shouldAutoAllowPermission({
      preset: 'strict',
      kind: 'execute',
      toolName: 'ls -la && find .',
      title: 'ls -la && find .',
      sessionAllowed: new Set(),
      workspaceAllowed,
    }),
    undefined,
  );
});
