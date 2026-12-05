import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

test('package.json registers all Auto router configuration keys', () => {
  const pkgPath = path.join(__dirname, '..', 'package.json');
  const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as {
    contributes?: {
      configuration?: {
        properties?: Record<string, unknown>;
      };
    };
  };
  const props = pkg.contributes?.configuration?.properties ?? {};
  const required = [
    'auggieChat.autoRouterDefault',
    'auggieChat.routerExcludedModels',
    'auggieChat.routerExcludedVendors',
    'auggieChat.routerInclude500k',
    'auggieChat.routerStickyFollowUps',
  ];
  for (const key of required) {
    assert.ok(props[key], `missing contributes.configuration.properties.${key}`);
  }

  const autoDefault = props['auggieChat.autoRouterDefault'] as {
    type?: string;
    enum?: string[];
    default?: string;
  };
  assert.equal(autoDefault.type, 'string');
  assert.deepEqual(autoDefault.enum, ['', 'auto:efficient', 'auto:regular', 'auto:max']);
  assert.equal(autoDefault.default, '');

  const include500k = props['auggieChat.routerInclude500k'] as {
    type?: string;
    default?: boolean;
  };
  assert.equal(include500k.type, 'boolean');
  assert.equal(include500k.default, false);

  const sticky = props['auggieChat.routerStickyFollowUps'] as {
    type?: string;
    default?: boolean;
  };
  assert.equal(sticky.type, 'boolean');
  assert.equal(sticky.default, true);
});
