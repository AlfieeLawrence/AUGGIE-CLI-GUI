import assert from 'node:assert/strict';
import * as os from 'os';
import * as path from 'path';
import test from 'node:test';
import {
  evaluateInteractivePlusPermission,
  isInsideWorkspace,
} from './permissionPolicy';

const root = path.join(os.tmpdir(), 'auggie-interactive-plus-ws');

test('Interactive+ allows workspace file ops and asks for unknown MCP', () => {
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

test('Interactive+ MCP local read/write split', () => {
  const search = evaluateInteractivePlusPermission({
    toolKind: 'mcp',
    workspaceRoot: root,
    explicitlyAllowedPaths: new Set(),
    mcpToolName: 'search_objects_local',
    mcpServer: 'pg_local',
  });
  assert.equal(search.decision, 'allow');

  const selectOk = evaluateInteractivePlusPermission({
    toolKind: 'mcp',
    workspaceRoot: root,
    explicitlyAllowedPaths: new Set(),
    mcpToolName: 'execute_sql_local',
    mcpServer: 'pg_local',
    mcpRawInput: { sql: 'SELECT * FROM users LIMIT 5' },
  });
  assert.equal(selectOk.decision, 'allow');

  const explainOk = evaluateInteractivePlusPermission({
    toolKind: 'mcp',
    workspaceRoot: root,
    explicitlyAllowedPaths: new Set(),
    mcpToolName: 'execute_sql_local',
    mcpRawInput: { sql: 'EXPLAIN SELECT 1' },
  });
  assert.equal(explainOk.decision, 'allow');

  const insertAsk = evaluateInteractivePlusPermission({
    toolKind: 'mcp',
    workspaceRoot: root,
    explicitlyAllowedPaths: new Set(),
    mcpToolName: 'execute_sql_local',
    mcpRawInput: { sql: 'INSERT INTO t VALUES (1)' },
  });
  assert.equal(insertAsk.decision, 'ask');

  const alterAsk = evaluateInteractivePlusPermission({
    toolKind: 'mcp',
    workspaceRoot: root,
    explicitlyAllowedPaths: new Set(),
    mcpToolName: 'execute_sql_local',
    mcpRawInput: { sql: 'ALTER TABLE t ADD COLUMN x int' },
  });
  assert.equal(alterAsk.decision, 'ask');

  const multiAsk = evaluateInteractivePlusPermission({
    toolKind: 'mcp',
    workspaceRoot: root,
    explicitlyAllowedPaths: new Set(),
    mcpToolName: 'execute_sql_local',
    mcpRawInput: { sql: 'SELECT 1; DELETE FROM t' },
  });
  assert.equal(multiAsk.decision, 'ask');

  const prodAsk = evaluateInteractivePlusPermission({
    toolKind: 'mcp',
    workspaceRoot: root,
    explicitlyAllowedPaths: new Set(),
    mcpToolName: 'execute_sql_prod',
    mcpServer: 'pg_prod',
    mcpRawInput: { sql: 'SELECT 1' },
  });
  assert.equal(prodAsk.decision, 'ask');

  const playwrightAsk = evaluateInteractivePlusPermission({
    toolKind: 'mcp',
    workspaceRoot: root,
    explicitlyAllowedPaths: new Set(),
    mcpToolName: 'browser_navigate',
    mcpServer: 'playwright',
  });
  assert.equal(playwrightAsk.decision, 'ask');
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
