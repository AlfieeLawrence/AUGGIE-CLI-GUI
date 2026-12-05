import assert from 'node:assert/strict';
import test from 'node:test';
import {
  applySettingsSyncExclusions,
  catalogHasPrism,
  createModelExclusionUiState,
  detectPrismKind,
  filterModelsForComposer,
  isModelAllowed,
  isPrismModel,
  normalizeExcludedModels,
  normalizeExcludedVendors,
  normalizeModelId,
  underlyingVendorId,
} from './routerExclusions';
import {
  classifyModelCatalog,
  classifyOneModel,
  filterCatalogForAuto,
  routeTurn,
} from './modelRouter';

const PRISM_CATALOG = [
  'augment/claude-sonnet-5-5',
  'augment/gpt-6-luna',
  'augment/gpt-6-2-sol',
  'augment/gemini-4-neon',
  'augment/grok-4-7',
  'butler_a',
  'butler_b',
];

const PRISM_LABELS: Record<string, string> = {
  butler_a: 'Prism (Claude)',
  butler_b: 'Prism (GPT)',
};

test('normalizeModelId strips augment/ and lowercases', () => {
  assert.equal(normalizeModelId('augment/gpt-6-luna'), 'gpt-6-luna');
  assert.equal(normalizeModelId('GPT-6-Luna'), 'gpt-6-luna');
  assert.equal(normalizeModelId('  augment/Claude-Sonnet-5-5 '), 'claude-sonnet-5-5');
});

test('Prism detection maps butler_a/b and labels onto underlying vendors', () => {
  assert.equal(isPrismModel('butler_a', 'Prism (Claude)'), true);
  assert.equal(isPrismModel('butler_b', 'Prism (GPT)'), true);
  assert.equal(detectPrismKind('butler_a'), 'claude');
  assert.equal(detectPrismKind('butler_b', 'Prism (GPT)'), 'gpt');
  assert.equal(underlyingVendorId('butler_a', 'Prism (Claude)'), 'anthropic');
  assert.equal(underlyingVendorId('butler_b', 'Prism (GPT)'), 'openai');

  const a = classifyOneModel('butler_a', 'Prism (Claude)');
  const b = classifyOneModel('butler_b', 'Prism (GPT)');
  assert.equal(a.isPrism, true);
  assert.equal(a.isInternal, true);
  assert.equal(a.vendor, 'anthropic');
  assert.equal(b.vendor, 'openai');
});

test('disabling anthropic excludes claude-* and Prism (Claude) / butler_a', () => {
  const catalog = classifyModelCatalog(PRISM_CATALOG, PRISM_LABELS);
  const excl = { excludedVendors: ['anthropic'] };

  const auto = filterCatalogForAuto(catalog, excl);
  assert.ok(auto.every((m) => m.vendor !== 'anthropic'));
  assert.ok(!auto.some((m) => m.id === 'butler_a'));
  assert.ok(!auto.some((m) => /claude/i.test(m.id)));

  // Composer keeps Prism visible unless Prism/Anthropic excluded — Anthropic drops butler_a.
  const composer = filterModelsForComposer(catalog, excl);
  assert.ok(!composer.some((m) => m.id === 'butler_a'));
  assert.ok(!composer.some((m) => m.id === 'augment/claude-sonnet-5-5'));
  assert.ok(composer.some((m) => m.id === 'butler_b'), 'Prism GPT stays when only anthropic excluded');
  assert.ok(composer.some((m) => m.id === 'augment/gpt-6-luna'));
});

test('disabling openai excludes gpt-* and Prism (GPT) / butler_b', () => {
  const catalog = classifyModelCatalog(PRISM_CATALOG, PRISM_LABELS);
  const excl = { excludedVendors: ['openai'] };
  const composer = filterModelsForComposer(catalog, excl);
  assert.ok(!composer.some((m) => m.id === 'butler_b'));
  assert.ok(!composer.some((m) => /gpt/i.test(m.id)));
  assert.ok(composer.some((m) => m.id === 'butler_a'));
  assert.ok(composer.some((m) => m.id === 'augment/claude-sonnet-5-5'));
});

test('disabling prism excludes both Prism entries', () => {
  const catalog = classifyModelCatalog(PRISM_CATALOG, PRISM_LABELS);
  assert.equal(catalogHasPrism(catalog), true);
  const excl = { excludedVendors: ['prism'] };
  const composer = filterModelsForComposer(catalog, excl);
  assert.ok(!composer.some((m) => m.id === 'butler_a'));
  assert.ok(!composer.some((m) => m.id === 'butler_b'));
  assert.ok(composer.some((m) => m.id === 'augment/claude-sonnet-5-5'));
  assert.ok(composer.some((m) => m.id === 'augment/gpt-6-luna'));
});

test('Auto never routes to Prism / butler even when includeInternal is off (default)', () => {
  const catalog = classifyModelCatalog(PRISM_CATALOG, PRISM_LABELS);
  const routed = routeTurn({
    profile: 'auto:regular',
    promptText: 'Implement a medium coding change with unit tests',
    attachedFileCount: 1,
    hasImages: false,
    turnIndex: 0,
    catalog,
  });
  assert.ok(routed.resolvedModelId);
  assert.ok(!/butler_|prism/i.test(routed.resolvedModelId));
  assert.equal(isModelAllowed(classifyOneModel('butler_a', 'Prism (Claude)'), {}, { forAuto: true }), false);
});

test('canonical model exclusion breaks stickiness and hides from composer', () => {
  const catalog = classifyModelCatalog(PRISM_CATALOG, PRISM_LABELS);
  const first = routeTurn({
    profile: 'auto:regular',
    promptText: 'Write a small helper to parse ISO dates with a unit test',
    attachedFileCount: 0,
    hasImages: false,
    turnIndex: 0,
    catalog,
  });
  assert.ok(first.resolvedModelId);

  const excluded = normalizeExcludedModels([
    first.resolvedModelId,
    `augment/${normalizeModelId(first.resolvedModelId)}`,
  ]);
  // Also cover gpt-6-luna form explicitly.
  const lunaExcluded = normalizeExcludedModels(['augment/gpt-6-luna', 'gpt-6-luna']);
  assert.deepEqual(lunaExcluded, ['gpt-6-luna']);

  const stickyBlocked = routeTurn({
    profile: 'auto:regular',
    promptText: 'looks good, now tweak line 3',
    attachedFileCount: 0,
    hasImages: false,
    turnIndex: 1,
    previousRoutedModelId: first.resolvedModelId,
    previousRoutedProfile: 'auto:regular',
    catalog,
    stickinessEnabled: true,
    exclusions: { excludedModels: excluded },
  });
  assert.equal(stickyBlocked.stickyReused, false);
  assert.notEqual(
    normalizeModelId(stickyBlocked.resolvedModelId),
    normalizeModelId(first.resolvedModelId),
  );

  const composer = filterModelsForComposer(catalog, { excludedModels: lunaExcluded });
  assert.ok(!composer.some((m) => normalizeModelId(m.id) === 'gpt-6-luna'));
});

test('normalizeExcludedVendors accepts prism aliases and sorts', () => {
  assert.deepEqual(normalizeExcludedVendors(['OpenAI', 'anthropic', 'prism']), [
    'anthropic',
    'openai',
    'prism',
  ]);
  assert.deepEqual(normalizeExcludedVendors(['Augment Prism']), ['prism']);
});

test('settings:sync helper keeps modelExclusionDropdownOpen and pending lists', () => {
  const ui = createModelExclusionUiState();
  ui.dropdownOpen = true;
  ui.scrollTop = 42;
  ui.pendingModels = normalizeExcludedModels(['gpt-6-luna', 'claude-sonnet-5-5']);

  // Stale host snapshot missing the second click — keep pending optimistic list.
  const stale = applySettingsSyncExclusions(ui, {
    routerExcludedModels: ['gpt-6-luna'],
    routerExcludedVendors: [],
  });
  assert.equal(stale.dropdownOpen, true);
  assert.equal(stale.scrollTop, 42);
  assert.deepEqual(stale.routerExcludedModels, ['claude-sonnet-5-5', 'gpt-6-luna']);
  assert.ok(ui.pendingModels);

  // Host catches up — clear pending.
  const caught = applySettingsSyncExclusions(ui, {
    routerExcludedModels: ['claude-sonnet-5-5', 'gpt-6-luna'],
    routerExcludedVendors: ['anthropic'],
  });
  assert.equal(ui.pendingModels, null);
  assert.deepEqual(caught.routerExcludedModels, ['claude-sonnet-5-5', 'gpt-6-luna']);
  assert.equal(caught.dropdownOpen, true);
});
