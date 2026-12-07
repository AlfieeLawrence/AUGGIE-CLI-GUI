import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ALL_MODELS_EXCLUDED_ERROR,
  ONLY_500K_AUTO_ERROR,
  PRISM_ONLY_AUTO_ERROR,
  applySettingsSyncExclusions,
  catalogHasPrism,
  countAllowedAutoCandidates,
  createModelExclusionUiState,
  detectPrismKind,
  diagnoseEmptyAutoCandidates,
  filterModelsForComposer,
  isModelAllowed,
  isPrismModel,
  normalizeExcludedModels,
  normalizeExcludedVendors,
  modelsForExclusionVendor,
  normalizeExclusions,
  normalizeModelId,
  toggleModelExclusion,
  toggleVendorExclusion,
  underlyingVendorId,
  vendorExclusionProgress,
} from './routerExclusions';
import {
  classifyModelCatalog,
  classifyOneModel,
  filterCatalogForAuto,
  routeTurn,
  shortModelId,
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

test('canonical vendor↔model exclusion state machine sequence', () => {
  const catalog = classifyModelCatalog(
    [
      'augment/gpt-6-luna',
      'augment/gpt-6-1-terra',
      'augment/gpt-6-2-sol',
      'augment/claude-sonnet-5-5',
      'augment/grok-4-7',
      'augment/grok-4',
      'butler_b',
    ],
    { butler_b: 'Prism (GPT)' },
  );
  const openaiKeys = modelsForExclusionVendor(catalog, 'openai').map((m) =>
    normalizeModelId(m.id),
  );
  // OpenAI group = gpt-* (Prism GPT stays under the prism bucket).
  assert.ok(openaiKeys.includes('gpt-6-luna'));
  assert.ok(!openaiKeys.includes('butler_b'));

  // 1. Exclude vendor openai → vendors only, models cleared.
  let state = toggleVendorExclusion('openai', true, [], [], catalog);
  assert.deepEqual(state.excludedVendors, ['openai']);
  assert.deepEqual(state.excludedModels, []);

  // 2. Enable single model gpt-6-luna → vendor unlocked, siblings excluded.
  state = toggleModelExclusion(
    'gpt-6-luna',
    false,
    state.excludedVendors,
    state.excludedModels,
    catalog,
  );
  assert.deepEqual(state.excludedVendors, []);
  assert.ok(!state.excludedModels.includes('gpt-6-luna'));
  for (const k of openaiKeys) {
    if (k === 'gpt-6-luna') continue;
    assert.ok(state.excludedModels.includes(k), `expected sibling excluded: ${k}`);
  }
  const partial = vendorExclusionProgress(
    'openai',
    state.excludedVendors,
    state.excludedModels,
    catalog,
  );
  assert.equal(partial.partial, true);
  assert.equal(partial.vendorExcluded, false);

  // 3. Disable gpt-6-luna again → auto-roll-up to vendor openai.
  state = toggleModelExclusion(
    'gpt-6-luna',
    true,
    state.excludedVendors,
    state.excludedModels,
    catalog,
  );
  assert.deepEqual(state.excludedVendors, ['openai']);
  assert.deepEqual(state.excludedModels, []);

  // 4. Enable vendor openai → clears all openai model exclusions.
  state = toggleVendorExclusion(
    'openai',
    false,
    state.excludedVendors,
    ['gpt-6-luna', 'gpt-6-2-sol'],
    catalog,
  );
  assert.deepEqual(state.excludedVendors, []);
  assert.deepEqual(state.excludedModels, []);

  // 5. Manually disable every xai model → last one rolls up to vendor.
  const xaiKeys = catalog
    .filter((m) => normalizeModelId(m.id).startsWith('grok-'))
    .map((m) => normalizeModelId(m.id));
  assert.ok(xaiKeys.length >= 2);
  state = { excludedVendors: [], excludedModels: [] };
  for (let i = 0; i < xaiKeys.length; i++) {
    state = toggleModelExclusion(
      xaiKeys[i]!,
      true,
      state.excludedVendors,
      state.excludedModels,
      catalog,
    );
    if (i < xaiKeys.length - 1) {
      assert.ok(!state.excludedVendors.includes('xai'));
      assert.ok(state.excludedModels.includes(xaiKeys[i]!));
    }
  }
  assert.deepEqual(state.excludedVendors, ['xai']);
  assert.ok(!state.excludedModels.some((k) => k.startsWith('grok-')));

  // normalizeExclusions drops redundant model ids under an excluded vendor,
  // and rolls up a vendor when every one of its catalog models is listed.
  const healed = normalizeExclusions(
    ['openai'],
    ['gpt-6-luna', 'claude-sonnet-5-5'],
    catalog,
  );
  assert.ok(healed.excludedVendors.includes('openai'));
  assert.ok(!healed.excludedModels.includes('gpt-6-luna'));
  // Only anthropic model in this fixture → rolls up to vendor anthropic.
  assert.ok(healed.excludedVendors.includes('anthropic'));
  assert.ok(!healed.excludedModels.includes('claude-sonnet-5-5'));
});

test('specific blocked messages for Prism-only and 500k-only Auto pools', () => {
  const catalog = classifyModelCatalog(
    [...PRISM_CATALOG, 'augment/claude-sonnet-5-5-500k', 'augment/gpt-6-2-sol-500k'],
    {
      ...PRISM_LABELS,
      'augment/claude-sonnet-5-5-500k': 'Claude Sonnet 5.5 500k',
      'augment/gpt-6-2-sol-500k': 'GPT 6.2 Sol 500k',
    },
  );

  const prismOnly = diagnoseEmptyAutoCandidates(catalog, {
    excludedVendors: ['anthropic', 'openai', 'google', 'xai'],
  });
  assert.equal(prismOnly, PRISM_ONLY_AUTO_ERROR);

  const only500k = diagnoseEmptyAutoCandidates(catalog, {
    excludedModels: catalog
      .filter((m) => !m.isLongContext && !m.isPrism)
      .map((m) => m.id),
    includeLongContext: false,
  });
  assert.equal(only500k, ONLY_500K_AUTO_ERROR);

  const allGone = diagnoseEmptyAutoCandidates(catalog, {
    excludedVendors: ['anthropic', 'openai', 'google', 'xai', 'prism'],
  });
  assert.equal(allGone, ALL_MODELS_EXCLUDED_ERROR);
});

test('reset exclusions clears both arrays and immediately unblocks Auto', () => {
  const catalog = classifyModelCatalog(PRISM_CATALOG, PRISM_LABELS);
  const blocked = countAllowedAutoCandidates(catalog, {
    excludedVendors: ['anthropic', 'openai', 'google', 'xai', 'prism'],
    excludedModels: catalog.map((m) => m.id),
  });
  assert.equal(blocked.count, 0);
  assert.ok(blocked.reason);

  const reset = { excludedVendors: [] as string[], excludedModels: [] as string[] };
  const open = countAllowedAutoCandidates(catalog, reset);
  assert.ok(open.count > 0);
  assert.equal(open.reason, undefined);

  const routed = routeTurn({
    profile: 'auto:efficient',
    promptText: 'Implement a medium coding change with unit tests',
    attachedFileCount: 1,
    hasImages: false,
    turnIndex: 0,
    catalog,
    exclusions: reset,
  });
  assert.equal(routed.blocked, undefined);
  assert.ok(routed.resolvedModelId);
  assert.ok(!/butler_|prism/i.test(routed.resolvedModelId));
});
