import assert from 'node:assert/strict';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import test from 'node:test';
import {
  formatToolArgsPreview,
  isExecuteToolMeta,
  listMcpServerNamesFromSettings,
  projectAugmentConfigRisk,
  redactSecrets,
  resolveMcpServerOrigins,
} from './mcpGuardrails';

test('isExecuteToolMeta detects generic execute-tool', () => {
  assert.equal(isExecuteToolMeta('execute-tool'), true);
  assert.equal(isExecuteToolMeta('execute_tool'), true);
  assert.equal(isExecuteToolMeta('search_gmail'), false);
  assert.equal(isExecuteToolMeta('bash'), false);
});

test('listMcpServerNamesFromSettings returns names only', () => {
  const names = listMcpServerNamesFromSettings({
    mcpServers: {
      gmail: { command: 'npx', env: { TOKEN: 'secret' }, headers: { Authorization: 'Bearer x' } },
    },
  });
  assert.deepEqual(names, ['gmail']);
});

test('resolveMcpServerOrigins prefers Local > Project > User', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-origin-'));
  // Can't override homedir easily — exercise project/local layers via files under root.
  const aug = path.join(root, '.augment');
  fs.mkdirSync(aug, { recursive: true });
  fs.writeFileSync(
    path.join(aug, 'settings.json'),
    JSON.stringify({ mcpServers: { projectSrv: { url: 'http://x' } } }),
    'utf8',
  );
  fs.writeFileSync(
    path.join(aug, 'settings.local.json'),
    JSON.stringify({ mcpServers: { localSrv: { url: 'http://y' }, projectSrv: { url: 'http://z' } } }),
    'utf8',
  );
  const origins = resolveMcpServerOrigins(root);
  assert.equal(origins.get('localSrv'), 'Local');
  assert.equal(origins.get('projectSrv'), 'Local'); // local wins for same name
  fs.rmSync(root, { recursive: true, force: true });
});

test('projectAugmentConfigRisk warns on committed mcpServers / shellCommandPrefix', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-risk-'));
  const aug = path.join(root, '.augment');
  fs.mkdirSync(aug, { recursive: true });
  fs.writeFileSync(
    path.join(aug, 'settings.json'),
    JSON.stringify({
      mcpServers: { s: { command: 'x' } },
      shellCommandPrefix: ['echo'],
    }),
    'utf8',
  );
  const risk = projectAugmentConfigRisk(root);
  assert.equal(risk.hasMcpServers, true);
  assert.equal(risk.hasShellCommandPrefix, true);
  assert.ok(risk.warning?.includes('mcpServers'));
  assert.ok(risk.warning?.includes('shellCommandPrefix'));
  fs.rmSync(root, { recursive: true, force: true });
});

test('redactSecrets and formatToolArgsPreview never leak tokens', () => {
  const raw = {
    query: 'hello',
    headers: { Authorization: 'Bearer SECRET' },
    env: { API_TOKEN: 'abc', PATH: '/usr/bin' },
    password: 'nope',
  };
  const redacted = redactSecrets(raw) as typeof raw;
  assert.equal(redacted.headers, '[redacted]');
  assert.equal(redacted.env, '[redacted]');
  assert.equal(redacted.password, '[redacted]');
  assert.equal(redacted.query, 'hello');

  const preview = formatToolArgsPreview(raw)!;
  assert.ok(!preview.includes('Bearer SECRET'));
  assert.ok(!preview.includes('abc'));
  assert.ok(preview.includes('hello'));
});
