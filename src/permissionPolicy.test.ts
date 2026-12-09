import assert from 'node:assert/strict';
import * as os from 'os';
import * as path from 'path';
import test from 'node:test';
import {
  evaluateInteractivePlusPermission,
  isInsideWorkspace,
} from './permissionPolicy';

const root = path.join(os.tmpdir(), 'auggie-interactive-plus-ws');

test('Interactive+ allows workspace file ops and asks for MCP', () => {
  const file = evaluateInteractivePlusPermission({
    toolKind: 'file',
    workspaceRoot: root,
    explicitlyAllowedPaths: new Set(),
    targetPaths: [path.join(root, 'src', 'a.ts')],
  });
  assert.equal(file.decision, 'allow');

  const mcp = evaluateInteractivePlusPermission({
    toolKind: 'mcp',
    workspaceRoot: root,
    explicitlyAllowedPaths: new Set(),
  });
  assert.equal(mcp.decision, 'ask');
});

test('Interactive+ asks for git commit/push and allows pytest', () => {
  const push = evaluateInteractivePlusPermission({
    toolKind: 'shell',
    workspaceRoot: root,
    explicitlyAllowedPaths: new Set(),
    command: 'git status && git push origin main',
    cwd: root,
  });
  assert.equal(push.decision, 'ask');

  const testCmd = evaluateInteractivePlusPermission({
    toolKind: 'shell',
    workspaceRoot: root,
    explicitlyAllowedPaths: new Set(),
    command: 'pytest -q',
    cwd: root,
  });
  assert.equal(testCmd.decision, 'allow');
});

test('Interactive+ allows explicitly attached external paths', () => {
  const external = path.join(os.tmpdir(), 'outside-auggie-file.sql');
  const allowed = new Set([external]);
  const ok = evaluateInteractivePlusPermission({
    toolKind: 'file',
    workspaceRoot: root,
    explicitlyAllowedPaths: allowed,
    targetPaths: [external],
  });
  assert.equal(ok.decision, 'allow');

  const denied = evaluateInteractivePlusPermission({
    toolKind: 'file',
    workspaceRoot: root,
    explicitlyAllowedPaths: new Set(),
    targetPaths: [external],
  });
  assert.equal(denied.decision, 'ask');
  assert.equal(isInsideWorkspace(path.join(root, 'x'), root), true);
});
