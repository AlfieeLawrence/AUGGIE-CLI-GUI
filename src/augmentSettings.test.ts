import assert from 'node:assert/strict';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import test from 'node:test';
import {
  allowToolInWorkspaceLocal,
  loadAugmentSettingsFromPaths,
  normalizeToolPermissions,
  parseJsonc,
  resolveNativeDefaults,
  updateHomeAugmentSettings,
  writeJsoncMerged,
} from './augmentSettings';

test('parseJsonc tolerates comments and trailing commas', () => {
  const parsed = parseJsonc(`{
    // comment
    "defaultModel": "grok-4-7",
    "defaultThinkingLevel": "medium", /* block */
    "compaction": { "enabled": true, },
  }`) as Record<string, unknown>;
  assert.equal(parsed.defaultModel, 'grok-4-7');
  assert.equal(parsed.defaultThinkingLevel, 'medium');
  assert.equal((parsed.compaction as { enabled: boolean }).enabled, true);
});

test('normalizeToolPermissions supports object schema and map form', () => {
  const fromArray = normalizeToolPermissions([
    { toolName: 'bash', permission: { type: 'allow' } },
  ]);
  assert.equal(fromArray[0].toolName, 'bash');
  assert.equal(fromArray[0].permission.type, 'allow');

  const fromMap = normalizeToolPermissions({
    edit: { type: 'deny' },
  });
  assert.equal(fromMap[0].toolName, 'edit');
  assert.equal(fromMap[0].permission.type, 'deny');
});

test('loadAugmentSettings precedence: local overrides workspace overrides home', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'auggie-settings-'));
  const homePath = path.join(root, 'home', 'settings.json');
  const workspacePath = path.join(root, 'ws', 'settings.json');
  const localPath = path.join(root, 'ws', 'settings.local.json');
  fs.mkdirSync(path.dirname(homePath), { recursive: true });
  fs.mkdirSync(path.dirname(workspacePath), { recursive: true });
  fs.writeFileSync(
    homePath,
    JSON.stringify({
      defaultModel: 'prism',
      defaultThinkingLevel: 'low',
      toolPermissions: [{ toolName: 'read', permission: { type: 'allow' } }],
    }),
    'utf8',
  );
  fs.writeFileSync(workspacePath, JSON.stringify({ defaultModel: 'grok-4-6' }), 'utf8');
  fs.writeFileSync(
    localPath,
    JSON.stringify({
      defaultModel: 'grok-4-7',
      defaultThinkingLevel: 'medium',
      toolPermissions: [{ toolName: 'bash', permission: { type: 'allow' } }],
    }),
    'utf8',
  );

  const snap = loadAugmentSettingsFromPaths({ homePath, workspacePath, localPath });
  assert.equal(snap.defaultModel, 'grok-4-7');
  assert.equal(snap.defaultThinkingLevel, 'medium');
  assert.ok(snap.toolPermissions.some((r) => r.toolName === 'bash'));
  assert.ok(snap.toolPermissions.some((r) => r.toolName === 'read'));
  fs.rmSync(root, { recursive: true, force: true });
});

test('writeJsoncMerged preserves unrelated keys', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'auggie-merge-'));
  const file = path.join(root, 'settings.json');
  fs.writeFileSync(
    file,
    JSON.stringify(
      {
        lastChangelogVersion: '1.2.3',
        indexingAllowDirs: ['C:/proj'],
        mcpServers: { secret: 'do-not-touch' },
        defaultModel: 'old',
      },
      null,
      2,
    ),
    'utf8',
  );
  writeJsoncMerged(file, { defaultModel: 'grok-4-7', defaultThinkingLevel: 'medium' });
  const next = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>;
  assert.equal(next.defaultModel, 'grok-4-7');
  assert.equal(next.defaultThinkingLevel, 'medium');
  assert.equal(next.lastChangelogVersion, '1.2.3');
  assert.deepEqual(next.indexingAllowDirs, ['C:/proj']);
  assert.deepEqual(next.mcpServers, { secret: 'do-not-touch' });
  fs.rmSync(root, { recursive: true, force: true });
});

test('resolveNativeDefaults prefers reasoningEffortPreferences for model', () => {
  const resolved = resolveNativeDefaults(
    {
      defaultModel: 'grok-4-7',
      defaultThinkingLevel: 'low',
      reasoningEffortPreferences: {
        '["augment","grok-4-7"]': 'medium',
      },
      toolPermissions: [],
      indexingAllowDirs: [],
      sources: { homePath: '/tmp' },
    },
    'grok-4-7',
  );
  assert.equal(resolved.model, 'grok-4-7');
  assert.equal(resolved.effort, 'medium');
});

test('allowToolInWorkspaceLocal writes object-schema toolPermissions', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'auggie-local-perm-'));
  const written = allowToolInWorkspaceLocal(root, 'bash');
  const data = JSON.parse(fs.readFileSync(written, 'utf8')) as {
    toolPermissions: Array<{ toolName: string; permission: { type: string } }>;
  };
  assert.equal(data.toolPermissions[0].toolName, 'bash');
  assert.equal(data.toolPermissions[0].permission.type, 'allow');
  fs.rmSync(root, { recursive: true, force: true });
});

// Keep updateHomeAugmentSettings import referenced for typecheck in isolation suites.
test('updateHomeAugmentSettings is exported', () => {
  assert.equal(typeof updateHomeAugmentSettings, 'function');
});
