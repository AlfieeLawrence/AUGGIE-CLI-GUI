import assert from 'node:assert/strict';
import * as path from 'path';
import test from 'node:test';
import {
  isAssistedAutoAllowPath,
  isAssistedFileOp,
  isMcpTool,
  isSafeWorkspaceToolPath,
  isWorkspaceFileMutation,
  isWorkspaceFileTool,
  permissionCliArgs,
  shouldAutoAllowPermission,
} from './permissions';

const WS = path.resolve('/workspace/proj');

test('permissionCliArgs warm ACP always asks edit/write/bash; allows read-only tools', () => {
  for (const preset of ['assisted', 'strict', 'autopilot'] as const) {
    const args = permissionCliArgs(preset);
    assert.ok(args.includes('edit:ask-user'), preset);
    assert.ok(args.includes('write:ask-user'), preset);
    assert.ok(args.includes('bash:ask-user'), preset);
    assert.ok(args.includes('execute-tool:ask-user'), preset);
    assert.ok(args.includes('read:allow'), preset);
    assert.ok(args.includes('grep:allow'), preset);
    assert.ok(args.includes('find:allow'), preset);
    assert.ok(args.includes('ls:allow'), preset);
    assert.ok(!args.includes('edit:allow'), preset);
  }
});

test('isSafeWorkspaceToolPath rejects outside workspace and .augment/', () => {
  assert.equal(isSafeWorkspaceToolPath('src/a.ts', WS), true);
  assert.equal(isSafeWorkspaceToolPath(path.join(WS, 'src', 'a.ts'), WS), true);
  assert.equal(isSafeWorkspaceToolPath('.augment/settings.json', WS), false);
  assert.equal(isSafeWorkspaceToolPath('.augment/settings.local.json', WS), false);
  assert.equal(isSafeWorkspaceToolPath('../other/secret.ts', WS), false);
  assert.equal(isSafeWorkspaceToolPath('/tmp/outside.ts', WS), false);
  assert.equal(isSafeWorkspaceToolPath(undefined, WS), false);
  assert.equal(isSafeWorkspaceToolPath('src/a.ts', undefined), false);
});

test('Assisted auto-allows only safe in-workspace file ops', () => {
  assert.equal(
    shouldAutoAllowPermission({
      preset: 'assisted',
      kind: 'edit',
      toolName: 'str_replace',
      title: 'Edit file',
      filePath: 'src/a.ts',
      workspaceRoot: WS,
      sessionAllowed: new Set(),
    }),
    'allow_once',
  );
  assert.equal(
    shouldAutoAllowPermission({
      preset: 'assisted',
      kind: 'edit',
      toolName: 'str_replace',
      title: 'Edit settings',
      filePath: '.augment/settings.json',
      workspaceRoot: WS,
      sessionAllowed: new Set(),
    }),
    undefined,
  );
  assert.equal(
    shouldAutoAllowPermission({
      preset: 'assisted',
      kind: 'read',
      toolName: 'read_file',
      title: 'Read',
      filePath: '../outside.ts',
      workspaceRoot: WS,
      sessionAllowed: new Set(),
    }),
    undefined,
  );
  // Pathless edit (Auggie CLI 1.2.3) → auto-approve in Assisted.
  assert.equal(
    shouldAutoAllowPermission({
      preset: 'assisted',
      kind: 'edit',
      toolName: 'edit',
      title: 'Tool "edit" requires approval',
      workspaceRoot: WS,
      sessionAllowed: new Set(),
    }),
    'allow_once',
  );
  assert.equal(isAssistedAutoAllowPath(undefined, WS), true);
  assert.equal(isAssistedAutoAllowPath('.augment/settings.json', WS), false);
  assert.equal(isAssistedAutoAllowPath('/tmp/outside.ts', WS), false);

  // Explicit @ / Attach external file: Assisted may auto-allow read only.
  assert.equal(
    shouldAutoAllowPermission({
      preset: 'assisted',
      kind: 'read',
      toolName: 'read_file',
      title: 'Read',
      filePath: '/tmp/outside.ts',
      workspaceRoot: WS,
      sessionAllowed: new Set(),
      attachedReadAllowlist: ['/tmp/outside.ts'],
    }),
    'allow_once',
  );
  assert.equal(
    shouldAutoAllowPermission({
      preset: 'assisted',
      kind: 'edit',
      toolName: 'edit',
      title: 'Edit',
      filePath: '/tmp/outside.ts',
      workspaceRoot: WS,
      sessionAllowed: new Set(),
      attachedReadAllowlist: ['/tmp/outside.ts'],
    }),
    undefined,
  );
});

test('Assisted prompts on explicit .augment/ / outside paths and bash; Strict prompts on edit', () => {
  assert.equal(
    shouldAutoAllowPermission({
      preset: 'assisted',
      kind: 'edit',
      toolName: 'edit',
      title: 'Edit',
      filePath: '.augment/rules.md',
      workspaceRoot: WS,
      sessionAllowed: new Set(),
    }),
    undefined,
  );
  assert.equal(
    shouldAutoAllowPermission({
      preset: 'assisted',
      kind: 'edit',
      toolName: 'edit',
      title: 'Edit',
      filePath: '../outside.ts',
      workspaceRoot: WS,
      sessionAllowed: new Set(),
    }),
    undefined,
  );
  assert.equal(
    shouldAutoAllowPermission({
      preset: 'assisted',
      kind: 'execute',
      toolName: 'bash',
      title: 'Run',
      workspaceRoot: WS,
      sessionAllowed: new Set(),
    }),
    undefined,
  );
  assert.equal(
    shouldAutoAllowPermission({
      preset: 'strict',
      kind: 'edit',
      toolName: 'edit',
      title: 'Edit',
      // Pathless still prompts in Strict
      workspaceRoot: WS,
      sessionAllowed: new Set(),
    }),
    undefined,
  );
});

test('Assisted/Strict never auto-approve MCP or unrecognized tools', () => {
  assert.equal(isMcpTool('execute', 'execute-tool', 'MCP'), true);
  assert.equal(isMcpTool('execute', 'search_gmail', 'Gmail search'), true);
  assert.equal(
    shouldAutoAllowPermission({
      preset: 'assisted',
      kind: 'execute',
      toolName: 'execute-tool',
      title: 'MCP tool',
      filePath: 'src/a.ts',
      workspaceRoot: WS,
      sessionAllowed: new Set(),
    }),
    undefined,
  );
  assert.equal(
    shouldAutoAllowPermission({
      preset: 'assisted',
      kind: 'other',
      toolName: 'mystery_tool',
      title: 'Unknown',
      workspaceRoot: WS,
      sessionAllowed: new Set(),
    }),
    undefined,
  );
  assert.equal(
    shouldAutoAllowPermission({
      preset: 'strict',
      kind: 'edit',
      toolName: 'str_replace',
      title: 'Edit file',
      filePath: 'src/a.ts',
      workspaceRoot: WS,
      sessionAllowed: new Set(),
    }),
    undefined,
  );
  assert.equal(
    shouldAutoAllowPermission({
      preset: 'strict',
      kind: 'execute',
      toolName: 'bash',
      title: 'Run',
      sessionAllowed: new Set(['bash']),
    }),
    'allow_once',
  );
});

test('Autopilot still auto-allows (native deny remains upstream)', () => {
  assert.equal(
    shouldAutoAllowPermission({
      preset: 'autopilot',
      kind: 'execute',
      toolName: 'bash',
      title: 'Run command',
      sessionAllowed: new Set(),
    }),
    'allow_once',
  );
});

test('workspace file classifiers', () => {
  assert.equal(isAssistedFileOp('read', 'read_file', 'Read'), true);
  assert.equal(isWorkspaceFileTool('read', 'read_file', 'Read'), true);
  assert.equal(isWorkspaceFileMutation('read', 'read_file', 'Read'), false);
  assert.equal(isWorkspaceFileMutation('edit', 'str_replace', 'Edit'), true);
  assert.equal(isAssistedFileOp('execute', 'bash', 'Bash'), false);
  assert.equal(isAssistedFileOp('execute', 'search_gmail', 'Gmail'), false);
});
