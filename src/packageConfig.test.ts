import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  EXT_CONFIG_KEYS,
  EXT_CONFIG_SECTION,
  contributedConfigPropertyIds,
  fullConfigId,
} from './extensionConfigKeys';

function loadPackageJson(): {
  version?: string;
  contributes?: { configuration?: unknown };
} {
  const pkgPath = path.join(__dirname, '..', 'package.json');
  return JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
}

function collectSourceTsFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name === 'dist-test') {
        continue;
      }
      out.push(...collectSourceTsFiles(full));
      continue;
    }
    if (entry.isFile() && entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts')) {
      out.push(full);
    }
  }
  return out;
}

/**
 * Extract relative keys from:
 *   getConfiguration('auggieChat').update('key', …)
 *   cfg.update('key', …) after getConfiguration('auggieChat')
 *   updateExtConfigIfChanged('key', …)
 */
function extractAuggieChatUpdateKeys(source: string): string[] {
  const keys: string[] = [];
  const patterns = [
    /getConfiguration\(\s*['"]auggieChat['"]\s*\)\s*\.update\(\s*['"]([a-zA-Z0-9_]+)['"]/g,
    /updateExtConfigIfChanged\(\s*['"]([a-zA-Z0-9_]+)['"]/g,
  ];
  for (const re of patterns) {
    let match: RegExpExecArray | null;
    while ((match = re.exec(source))) {
      keys.push(match[1]);
    }
  }
  // Heuristic: cfg/config.update('key') in files that also call getConfiguration('auggieChat')
  if (/getConfiguration\(\s*['"]auggieChat['"]\s*\)/.test(source)) {
    const re = /(?:cfg|config)\.update\(\s*['"]([a-zA-Z0-9_]+)['"]/g;
    let match: RegExpExecArray | null;
    while ((match = re.exec(source))) {
      keys.push(match[1]);
    }
  }
  return keys;
}

test('package.json registers all Auto router configuration keys', () => {
  const pkg = loadPackageJson();
  const props = contributedConfigPropertyIds(pkg);
  const required = [
    'auggieChat.autoRouterDefault',
    'auggieChat.routerExcludedModels',
    'auggieChat.routerExcludedVendors',
    'auggieChat.routerInclude500k',
    'auggieChat.routerStickyFollowUps',
  ];
  for (const key of required) {
    assert.ok(props.has(key), `missing contributes.configuration.properties.${key}`);
  }

  const autoDefault = (
    (pkg.contributes?.configuration as { properties?: Record<string, { type?: string; default?: string; enum?: string[] }> })
      ?.properties || {}
  )['auggieChat.autoRouterDefault'];
  assert.equal(autoDefault?.type, 'string');
  assert.equal(autoDefault?.default, '');
  // Empty-string enum values can prevent registration in some VS Code builds — do not use enum here.
  assert.equal(autoDefault?.enum, undefined);

  const include500k = (
    (pkg.contributes?.configuration as { properties?: Record<string, { type?: string; default?: boolean }> })
      ?.properties || {}
  )['auggieChat.routerInclude500k'];
  assert.equal(include500k?.type, 'boolean');
  assert.equal(include500k?.default, false);

  const sticky = (
    (pkg.contributes?.configuration as { properties?: Record<string, { type?: string; default?: boolean }> })
      ?.properties || {}
  )['auggieChat.routerStickyFollowUps'];
  assert.equal(sticky?.type, 'boolean');
  assert.equal(sticky?.default, true);
});

test('EXT_CONFIG_KEYS constants all exist in package.json contributes.configuration', () => {
  const props = contributedConfigPropertyIds(loadPackageJson());
  for (const key of EXT_CONFIG_KEYS) {
    assert.ok(
      props.has(fullConfigId(key)),
      `EXT_CONFIG_KEYS entry ${key} missing as ${fullConfigId(key)} in package.json`,
    );
  }
  assert.equal(EXT_CONFIG_SECTION, 'auggieChat');
});

test('every auggieChat config.update / updateExtConfigIfChanged key is registered', () => {
  const props = contributedConfigPropertyIds(loadPackageJson());
  const srcRoot = path.join(__dirname, '..', 'src');
  const files = collectSourceTsFiles(srcRoot);
  assert.ok(files.length > 10, 'expected to scan src/*.ts');

  const found = new Map<string, string[]>();
  for (const file of files) {
    const text = fs.readFileSync(file, 'utf8');
    for (const key of extractAuggieChatUpdateKeys(text)) {
      const list = found.get(key) ?? [];
      list.push(path.relative(srcRoot, file).replace(/\\/g, '/'));
      found.set(key, list);
    }
  }

  assert.ok(
    found.has('autoRouterDefault'),
    'expected at least one update of autoRouterDefault in src/',
  );

  const unregistered: string[] = [];
  for (const [key, filesForKey] of found) {
    const full = fullConfigId(key);
    if (!props.has(full)) {
      unregistered.push(`${full} (from ${filesForKey.join(', ')})`);
    }
  }
  assert.deepEqual(
    unregistered,
    [],
    `unregistered configuration keys written via update():\n${unregistered.join('\n')}`,
  );
});

test('only one contributes.configuration block and no duplicate property ids', () => {
  const pkg = loadPackageJson();
  const contrib = pkg.contributes?.configuration;
  assert.ok(contrib, 'missing contributes.configuration');
  assert.equal(Array.isArray(contrib), false, 'expected a single configuration object (not array)');
  const props = (contrib as { properties?: Record<string, unknown> }).properties || {};
  const ids = Object.keys(props);
  assert.equal(ids.length, new Set(ids).size, 'duplicate configuration property ids');
});
