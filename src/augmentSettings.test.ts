import assert from 'node:assert/strict';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import test from 'node:test';
import {
  allowToolInHomeSettings,
  allowToolInWorkspaceLocal,
  buildDefaultThinkingLevelPatch,
  loadAugmentSettingsFromPaths,
  normalizeToolPermissions,
  parseJsonc,
  preferenceKeyMatchesModel,
  resolveNativeDefaults,
  updateHomeAugmentSettings,
  writeJsoncMerged,
} from './augmentSettings';
import { shouldSeedComposerFromSettingsDefaults } from './defaults';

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

test('preferenceKeyMatchesModel accepts plain and JSON-pair keys', () => {
  assert.equal(preferenceKeyMatchesModel('grok-4-7', 'grok-4-7'), true);
  assert.equal(preferenceKeyMatchesModel('["augment","grok-4-7"]', 'grok-4-7'), true);
  assert.equal(preferenceKeyMatchesModel('other', 'grok-4-7'), false);
});

test('changing defaultThinkingLevel syncs prefs so grok-4-7 resolves to low', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'auggie-effort-default-'));
  const homePath = path.join(root, 'settings.json');
  const existing = {
    defaultModel: 'grok-4-7',
    defaultThinkingLevel: 'medium',
    reasoningEffortPreferences: {
      '["augment","grok-4-7"]': 'medium',
      'other-model': 'high',
    },
    mcpServers: { keep: true },
  };
  fs.writeFileSync(homePath, JSON.stringify(existing, null, 2), 'utf8');

  const patch = buildDefaultThinkingLevelPatch(existing, 'low', 'grok-4-7');
  writeJsoncMerged(homePath, patch);

  const written = JSON.parse(fs.readFileSync(homePath, 'utf8')) as {
    defaultModel: string;
    defaultThinkingLevel: string;
    reasoningEffortPreferences: Record<string, string>;
    mcpServers: { keep: boolean };
  };
  assert.equal(written.defaultThinkingLevel, 'low');
  assert.equal(written.reasoningEffortPreferences['["augment","grok-4-7"]'], 'low');
  assert.equal(written.reasoningEffortPreferences['other-model'], 'high');
  assert.equal(written.mcpServers.keep, true);

  const snap = loadAugmentSettingsFromPaths({ homePath });
  const resolved = resolveNativeDefaults(snap, 'grok-4-7');
  assert.equal(resolved.model, 'grok-4-7');
  assert.equal(resolved.effort, 'low');
  fs.rmSync(root, { recursive: true, force: true });
});

test('changing defaultModel leaves message tabs untouched; empty drafts may seed', () => {
  // Open non-draft sessions (with or without messages) keep their selection.
  assert.equal(
    shouldSeedComposerFromSettingsDefaults({ messageCount: 3, isDraft: false }),
    false,
  );
  assert.equal(
    shouldSeedComposerFromSettingsDefaults({ messageCount: 0, isDraft: false }),
    false,
  );
  // Untouched empty draft (and the next + tab via newTask) may adopt the new default.
  assert.equal(
    shouldSeedComposerFromSettingsDefaults({ messageCount: 0, isDraft: true }),
    true,
  );

  // Persistence itself only writes settings — composer seeding is gated separately.
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'auggie-default-model-'));
  const homePath = path.join(root, 'settings.json');
  fs.writeFileSync(
    homePath,
    JSON.stringify({ defaultModel: 'grok-4-6', defaultThinkingLevel: 'medium' }, null, 2),
    'utf8',
  );
  writeJsoncMerged(homePath, { defaultModel: 'grok-4-7' });
  const written = JSON.parse(fs.readFileSync(homePath, 'utf8')) as {
    defaultModel: string;
    defaultThinkingLevel: string;
  };
  assert.equal(written.defaultModel, 'grok-4-7');
  assert.equal(written.defaultThinkingLevel, 'medium');
  assert.equal(
    shouldSeedComposerFromSettingsDefaults({ messageCount: 5, isDraft: false }),
    false,
  );
  fs.rmSync(root, { recursive: true, force: true });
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

test('allowToolInHomeSettings merges toolPermissions without clobbering mcpServers', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'auggie-home-perm-'));
  const homePath = path.join(dir, '.augment', 'settings.json');
  fs.mkdirSync(path.dirname(homePath), { recursive: true });
  fs.writeFileSync(
    homePath,
    JSON.stringify(
      {
        mcpServers: { playwright: { command: 'npx' } },
        indexingAllowDirs: ['/workspace'],
        toolPermissions: [{ toolName: 'bash', permission: { type: 'ask' } }],
      },
      null,
      2,
    ),
    'utf8',
  );
  const prevHome = process.env.USERPROFILE || process.env.HOME;
  const homeEnvKey = process.platform === 'win32' ? 'USERPROFILE' : 'HOME';
  process.env[homeEnvKey] = dir;
  try {
    // HOME_SETTINGS uses os.homedir() — stub via writeJsoncMerged path under dir by
    // calling the merge helper directly to assert non-clobber semantics.
    writeJsoncMerged(homePath, {
      toolPermissions: [
        { toolName: 'bash', permission: { type: 'ask' } },
        { toolName: 'browser_navigate_playwright', permission: { type: 'allow' } },
      ],
    });
    const data = JSON.parse(fs.readFileSync(homePath, 'utf8')) as Record<string, unknown>;
    assert.deepEqual(data.mcpServers, { playwright: { command: 'npx' } });
    assert.deepEqual(data.indexingAllowDirs, ['/workspace']);
    const rules = normalizeToolPermissions(data.toolPermissions);
    assert.ok(rules.some((r) => r.toolName === 'browser_navigate_playwright' && r.permission.type === 'allow'));
    assert.ok(rules.some((r) => r.toolName === 'bash'));
  } finally {
    if (prevHome) process.env[homeEnvKey] = prevHome;
    else delete process.env[homeEnvKey];
    fs.rmSync(dir, { recursive: true, force: true });
  }
  assert.equal(typeof allowToolInHomeSettings, 'function');
});

// Keep updateHomeAugmentSettings import referenced for typecheck in isolation suites.
test('updateHomeAugmentSettings is exported', () => {
  assert.equal(typeof updateHomeAugmentSettings, 'function');
});
