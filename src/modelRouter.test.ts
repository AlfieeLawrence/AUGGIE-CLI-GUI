import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ALL_MODELS_EXCLUDED_ERROR,
  autoProfileLabel,
  classifyModelCatalog,
  classifyOneModel,
  clearModelLatencyStats,
  compareVersions,
  evaluateSendRouteDecision,
  filterCatalogForAuto,
  isVirtualAutoModel,
  normalizeAutoProfile,
  recordModelLatency,
  routeTurn,
  scoreTaskSignals,
  shortModelId,
  shouldAbortTurn,
  type ClassifiedModel,
} from './modelRouter';
import {
  buildSelectionAttachment,
  shouldAttemptAutoFailover,
} from './autoTurnHelpers';

/** Representative Auggie 1.2.3 ACP catalog (ids only). */
const AUGGIE_123_CATALOG = [
  'augment/claude-haiku-5-5',
  'augment/claude-sonnet-5-5',
  'augment/claude-sonnet-4-6',
  'augment/claude-opus-4-8',
  'augment/gpt-6-luna',
  'augment/gpt-6-1-terra',
  'augment/gpt-6-2-sol',
  'augment/gemini-4-flash',
  'augment/gemini-4-argon',
  'augment/gemini-4-neon',
  'augment/gemini-4-carbon',
  'augment/grok-4-7',
  'augment/claude-sonnet-5-5-500k',
  'augment/gpt-6-2-sol-500k',
  'butler_a',
  'butler_b',
];

function classified(ids: string[] = AUGGIE_123_CATALOG): ClassifiedModel[] {
  return classifyModelCatalog(ids);
}

/** Virtual Auto ids must never be written into ~/.augment/settings.json. */
function isValidNativeDefaultModel(modelId: string | undefined): boolean {
  const id = (modelId || '').trim();
  return Boolean(id) && !isVirtualAutoModel(id);
}

test('isVirtualAutoModel recognizes all Auto profiles including auto:regular', () => {
  assert.equal(isVirtualAutoModel('auto'), true);
  assert.equal(isVirtualAutoModel('auto:efficient'), true);
  assert.equal(isVirtualAutoModel('auto:regular'), true);
  assert.equal(isVirtualAutoModel('auto:max'), true);
  assert.equal(isVirtualAutoModel('augment/claude-sonnet-5-5'), false);
  assert.equal(normalizeAutoProfile('auto'), 'auto:regular');
  assert.equal(autoProfileLabel('auto:max'), 'Auto Max');
});

test('classifyModelCatalog tiers, vendors, internal, long-context, version ranking', () => {
  const cat = classified();
  const byId = Object.fromEntries(cat.map((m) => [m.id, m]));

  assert.equal(byId['augment/claude-haiku-5-5']?.tier, 1);
  assert.equal(byId['augment/claude-haiku-5-5']?.vendor, 'anthropic');
  assert.equal(byId['augment/gpt-6-luna']?.tier, 1);
  assert.equal(byId['augment/gpt-6-luna']?.vendor, 'openai');
  assert.equal(byId['augment/gemini-4-flash']?.tier, 2);
  assert.equal(byId['augment/gemini-4-neon']?.tier, 2);

  assert.equal(byId['augment/grok-4-7']?.tier, 2);
  assert.equal(byId['augment/grok-4-7']?.vendor, 'xai');
  assert.equal(byId['augment/gpt-6-1-terra']?.tier, 3);
  assert.equal(byId['augment/gemini-4-argon']?.tier, 3);
  assert.equal(byId['augment/claude-sonnet-4-6']?.tier, 3);

  assert.equal(byId['augment/claude-sonnet-5-5']?.tier, 3);
  assert.equal(byId['augment/gpt-6-2-sol']?.tier, 3);

  assert.equal(byId['augment/claude-opus-4-8']?.tier, 4);
  assert.equal(byId['augment/gemini-4-carbon']?.tier, 4);

  assert.equal(byId['butler_a']?.isInternal, true);
  assert.equal(byId['butler_b']?.isInternal, true);
  assert.equal(byId['butler_a']?.isPrism, true);
  assert.equal(byId['butler_b']?.isPrism, true);
  assert.equal(byId['butler_a']?.vendor, 'anthropic');
  assert.equal(byId['butler_b']?.vendor, 'openai');
  assert.equal(byId['augment/claude-sonnet-5-5-500k']?.isLongContext, true);

  // Newer sonnet-5 outranks sonnet-4 in version compare.
  assert.ok(
    compareVersions(
      byId['augment/claude-sonnet-5-5']!.version,
      byId['augment/claude-sonnet-4-6']!.version,
    ) > 0,
  );
});

test('filterCatalogForAuto excludes butler and -500k by default', () => {
  const eligible = filterCatalogForAuto(classified());
  assert.ok(eligible.every((m) => !m.isInternal));
  assert.ok(eligible.every((m) => !m.isLongContext));
  assert.ok(eligible.some((m) => m.id === 'augment/claude-sonnet-5-5'));
  assert.ok(!eligible.some((m) => m.id === 'butler_a'));

  const withLong = filterCatalogForAuto(classified(), { includeLongContext: true });
  assert.ok(withLong.some((m) => m.isLongContext));
});

test('scoreTaskSignals maps prompts to complexity / taskKind', () => {
  const simple = scoreTaskSignals({
    promptText: 'what is a changelog?',
    attachedFileCount: 0,
    hasImages: false,
  });
  assert.equal(simple.complexity, 'simple');
  assert.equal(simple.taskKind, 'qa');

  const debug = scoreTaskSignals({
    promptText:
      'Debug this stack trace root-cause\n```\nTraceback (most recent call last):\n  File "app.py", line 10\n```',
    attachedFileCount: 2,
    hasImages: false,
  });
  assert.ok(debug.complexity === 'complex' || debug.complexity === 'heavy');
  assert.equal(debug.taskKind, 'debug');

  const arch = scoreTaskSignals({
    promptText: 'Design the architecture for a multi-service migration with concurrency controls',
    attachedFileCount: 4,
    hasImages: false,
  });
  assert.ok(arch.complexity === 'complex' || arch.complexity === 'heavy');
  assert.equal(arch.taskKind, 'architecture');

  const multi = scoreTaskSignals({
    promptText: 'What does this screenshot show?',
    attachedFileCount: 1,
    hasImages: true,
  });
  assert.equal(multi.taskKind, 'multimodal');
});

test('routeTurn differs across auto:efficient / regular / max', () => {
  const catalog = classified();
  const simplePrompt = 'explain this typo';
  const complexPrompt =
    'Refactor the concurrency architecture and fix the race condition root-cause across these modules';

  const effSimple = routeTurn({
    profile: 'auto:efficient',
    promptText: simplePrompt,
    attachedFileCount: 0,
    hasImages: false,
    turnIndex: 0,
    catalog,
  });
  const regSimple = routeTurn({
    profile: 'auto:regular',
    promptText: simplePrompt,
    attachedFileCount: 0,
    hasImages: false,
    turnIndex: 0,
    catalog,
  });
  const maxSimple = routeTurn({
    profile: 'auto:max',
    promptText: simplePrompt,
    attachedFileCount: 0,
    hasImages: false,
    turnIndex: 0,
    catalog,
  });

  assert.ok(effSimple.tier <= 2);
  assert.ok(regSimple.tier <= 2);
  assert.ok(maxSimple.tier >= regSimple.tier);

  const effHeavy = routeTurn({
    profile: 'auto:efficient',
    promptText: complexPrompt,
    attachedFileCount: 5,
    hasImages: false,
    turnIndex: 0,
    catalog,
  });
  const regHeavy = routeTurn({
    profile: 'auto:regular',
    promptText: complexPrompt,
    attachedFileCount: 5,
    hasImages: false,
    turnIndex: 0,
    catalog,
  });
  const maxHeavy = routeTurn({
    profile: 'auto:max',
    promptText: complexPrompt,
    attachedFileCount: 5,
    hasImages: false,
    turnIndex: 0,
    catalog,
  });

  assert.equal(effHeavy.intentLane, 'deep-debug-architecture');
  assert.equal(regHeavy.intentLane, 'deep-debug-architecture');
  assert.equal(maxHeavy.intentLane, 'deep-debug-architecture');
  // Efficient deep lane may stay on Tier 1/2 (haiku / gpt-6-1-sol); Regular/Max escalate.
  assert.ok(effHeavy.tier >= 1);
  assert.ok(regHeavy.tier >= 3);
  assert.ok(maxHeavy.tier >= 3);
  assert.ok(maxHeavy.tier >= regHeavy.tier);
  assert.ok(!/butler_/i.test(effHeavy.resolvedModelId));
  assert.ok(!/-500k/i.test(regHeavy.resolvedModelId));
});

test('vendor exclusion falls back within / across tiers', () => {
  const catalog = classified();
  const prompt = 'Implement a medium coding change across two files with tests';
  const withoutAnthropic = routeTurn({
    profile: 'auto:regular',
    promptText: prompt,
    attachedFileCount: 2,
    hasImages: false,
    turnIndex: 0,
    catalog,
    exclusions: { excludedVendors: ['anthropic'] },
  });
  assert.ok(withoutAnthropic.resolvedModelId);
  assert.notEqual(classifyOneModel(withoutAnthropic.resolvedModelId).vendor, 'anthropic');

  const excludeSonnet = routeTurn({
    profile: 'auto:regular',
    promptText: prompt,
    attachedFileCount: 2,
    hasImages: false,
    turnIndex: 0,
    catalog,
    exclusions: { excludedModels: ['claude-sonnet-5-5', 'augment/claude-sonnet-5-5'] },
  });
  assert.ok(excludeSonnet.resolvedModelId);
  assert.notEqual(shortModelId(excludeSonnet.resolvedModelId), 'claude-sonnet-5-5');
});

test('excluding previous sticky model forces re-route immediately', () => {
  const catalog = classified();
  const first = routeTurn({
    profile: 'auto:regular',
    promptText: 'Implement a helper to parse ISO dates in utils.ts',
    attachedFileCount: 1,
    hasImages: false,
    turnIndex: 0,
    catalog,
  });
  assert.ok(first.resolvedModelId);

  const blocked = routeTurn({
    profile: 'auto:regular',
    promptText: 'looks good, now tweak line 3',
    attachedFileCount: 0,
    hasImages: false,
    turnIndex: 1,
    previousRoutedModelId: first.resolvedModelId,
    previousRoutedProfile: 'auto:regular',
    catalog,
    stickinessEnabled: true,
    exclusions: { excludedModels: [first.resolvedModelId] },
  });
  assert.equal(blocked.stickyReused, false);
  assert.notEqual(blocked.resolvedModelId, first.resolvedModelId);
});

test('cache-aware stickiness reuses previous model on short follow-ups', () => {
  const catalog = classified();
  const first = routeTurn({
    profile: 'auto:regular',
    promptText: 'Implement a helper to parse ISO dates in utils.ts',
    attachedFileCount: 1,
    hasImages: false,
    turnIndex: 0,
    catalog,
  });
  assert.ok(first.resolvedModelId);
  assert.equal(first.stickyReused, false);

  const sticky = routeTurn({
    profile: 'auto:regular',
    promptText: 'looks good, now tweak line 3',
    attachedFileCount: 0,
    hasImages: false,
    turnIndex: 1,
    previousRoutedModelId: first.resolvedModelId,
    previousRoutedProfile: 'auto:regular',
    catalog,
    stickinessEnabled: true,
  });
  assert.equal(sticky.stickyReused, true);
  assert.equal(sticky.resolvedModelId, first.resolvedModelId);

  const escalate = routeTurn({
    profile: 'auto:regular',
    promptText:
      'Actually debug the production race condition and redesign the concurrency architecture root-cause',
    attachedFileCount: 4,
    hasImages: false,
    turnIndex: 2,
    previousRoutedModelId: first.resolvedModelId,
    previousRoutedProfile: 'auto:regular',
    catalog,
    stickinessEnabled: true,
  });
  assert.equal(escalate.stickyReused, false);
  assert.ok(
    escalate.complexity === 'complex' || escalate.complexity === 'heavy',
    escalate.complexity,
  );
});

test('switching Auto profile mid-session bypasses stickiness and re-routes fresh', () => {
  const catalog = classified();
  const first = routeTurn({
    profile: 'auto:efficient',
    promptText: 'Write a small Python function to parse ISO dates with a unit test',
    attachedFileCount: 0,
    hasImages: false,
    turnIndex: 0,
    catalog,
  });
  assert.equal(first.stickyReused, false);
  assert.ok(first.tier <= 2, `efficient tier=${first.tier}`);

  const afterProfileChange = routeTurn({
    profile: 'auto:regular',
    promptText: 'looks good, now tweak line 3',
    attachedFileCount: 0,
    hasImages: false,
    turnIndex: 1,
    previousRoutedModelId: first.resolvedModelId,
    previousRoutedProfile: 'auto:efficient',
    catalog,
    stickinessEnabled: true,
  });
  assert.equal(afterProfileChange.stickyReused, false);
  assert.ok(!/sticky/i.test(afterProfileChange.reason));

  const toMax = routeTurn({
    profile: 'auto:max',
    promptText: 'ok continue',
    attachedFileCount: 0,
    hasImages: false,
    turnIndex: 2,
    previousRoutedModelId: afterProfileChange.resolvedModelId,
    previousRoutedProfile: 'auto:regular',
    catalog,
    stickinessEnabled: true,
  });
  assert.equal(toMax.stickyReused, false);
});

test('code-writing prompts score standard coding across Auto profiles', () => {
  const catalog = classified();
  const prompt = 'Write a small Python function to parse ISO dates with a unit test';
  const scored = scoreTaskSignals({
    promptText: prompt,
    attachedFileCount: 0,
    hasImages: false,
  });
  assert.equal(scored.taskKind, 'coding');
  assert.ok(
    scored.complexity === 'standard' ||
      scored.complexity === 'complex' ||
      scored.complexity === 'heavy',
    scored.complexity,
  );
  assert.notEqual(scored.complexity, 'simple');

  const efficient = routeTurn({
    profile: 'auto:efficient',
    promptText: prompt,
    attachedFileCount: 0,
    hasImages: false,
    turnIndex: 0,
    catalog,
    stickinessEnabled: false,
  });
  assert.equal(efficient.intentLane, 'routine-code');
  assert.ok(efficient.tier === 1 || efficient.tier === 2, `efficient tier=${efficient.tier}`);

  const regular = routeTurn({
    profile: 'auto:regular',
    promptText: prompt,
    attachedFileCount: 0,
    hasImages: false,
    turnIndex: 0,
    catalog,
    stickinessEnabled: false,
  });
  assert.equal(regular.intentLane, 'routine-code');
  // Preferred fast workhorses (e.g. gemini-4-flash) are Tier 2 on Regular.
  assert.ok(regular.tier >= 1 && regular.tier <= 3, `regular tier=${regular.tier}`);
  assert.ok(/flash|sol|grok|haiku|luna|neon/i.test(regular.resolvedModelId));

  const max = routeTurn({
    profile: 'auto:max',
    promptText: prompt,
    attachedFileCount: 0,
    hasImages: false,
    turnIndex: 0,
    catalog,
    stickinessEnabled: false,
  });
  assert.equal(max.intentLane, 'routine-code');
  assert.equal(max.tier, 3, `max tier=${max.tier}`);
});

test('empty catalog falls back without throwing when fallback is Auto-allowed', () => {
  const result = routeTurn({
    profile: 'auto:regular',
    promptText: 'hello',
    attachedFileCount: 0,
    hasImages: false,
    turnIndex: 0,
    catalog: [],
    fallbackModelId: 'augment/gpt-6-luna',
  });
  assert.equal(result.resolvedModelId, 'augment/gpt-6-luna');
  assert.equal(result.tier, 0);
  assert.equal(result.blocked, undefined);
});

test('empty catalog blocks when fallback is excluded or Prism', () => {
  const excludedFallback = routeTurn({
    profile: 'auto:efficient',
    promptText: 'hello',
    attachedFileCount: 0,
    hasImages: false,
    turnIndex: 0,
    catalog: [],
    fallbackModelId: 'augment/gpt-6-luna',
    exclusions: { excludedVendors: ['openai', 'anthropic', 'google', 'xai', 'prism'] },
  });
  assert.equal(excludedFallback.blocked, true);
  assert.equal(excludedFallback.resolvedModelId, '');
  assert.ok(!/butler_|prism/i.test(excludedFallback.resolvedModelId));

  const prismFallback = routeTurn({
    profile: 'auto:efficient',
    promptText: 'hello',
    attachedFileCount: 0,
    hasImages: false,
    turnIndex: 0,
    catalog: [],
    fallbackModelId: 'augment/butler_a',
  });
  assert.equal(prismFallback.blocked, true);
  assert.equal(prismFallback.resolvedModelId, '');
});

test('all vendors excluded never selects butler_a / Prism and blocks send', () => {
  const labels: Record<string, string> = {
    butler_a: 'Prism (Claude)',
    butler_b: 'Prism (GPT)',
  };
  // Catalog intentionally starts with Prism entries like live ACP.
  const ids = [
    'augment/butler_a',
    'augment/butler_b',
    ...AUGGIE_123_CATALOG.filter((id) => !/^butler_/i.test(id)),
  ];
  const catalog = classifyModelCatalog(ids, {
    ...labels,
    'augment/butler_a': 'Prism (Claude)',
    'augment/butler_b': 'Prism (GPT)',
  });
  assert.equal(catalog[0]?.id, 'augment/butler_a');

  const allVendors = routeTurn({
    profile: 'auto:efficient',
    promptText: 'Implement a medium coding change with unit tests',
    attachedFileCount: 1,
    hasImages: false,
    turnIndex: 0,
    catalog,
    previousRoutedModelId: 'augment/butler_a',
    exclusions: { excludedVendors: ['anthropic', 'openai', 'google', 'xai', 'prism'] },
    fallbackModelId: 'augment/butler_a',
  });
  assert.equal(allVendors.blocked, true);
  assert.equal(allVendors.resolvedModelId, '');
  assert.equal(allVendors.error, ALL_MODELS_EXCLUDED_ERROR);
  assert.ok(!/butler_|prism/i.test(allVendors.resolvedModelId));

  const allModels = routeTurn({
    profile: 'auto:efficient',
    promptText: 'Implement a medium coding change with unit tests',
    attachedFileCount: 1,
    hasImages: false,
    turnIndex: 0,
    catalog,
    exclusions: {
      excludedModels: catalog.map((m) => m.id),
    },
    fallbackModelId: catalog[0]?.id,
  });
  assert.equal(allModels.blocked, true);
  assert.equal(allModels.resolvedModelId, '');

  const gate = evaluateSendRouteDecision({
    model: allVendors.resolvedModelId,
    blocked: allVendors.blocked,
    error: allVendors.error,
    reason: allVendors.reason,
  });
  assert.equal(gate.abort, true);
  assert.equal(gate.openSettings, true);
  assert.equal(gate.allExcluded, true);
  assert.equal(shouldAbortTurn({ model: '', blocked: true, error: ALL_MODELS_EXCLUDED_ERROR }), true);

  // includeInternal must NOT resurrect Prism for Auto.
  const withInternal = filterCatalogForAuto(catalog, { includeInternal: true });
  assert.ok(!withInternal.some((m) => m.isPrism || /butler_/i.test(m.id)));
});

test('re-enabling a single vendor unblocks Auto and stays in that pool', () => {
  const catalog = classified();
  // Grok is Regular/Max-only — Efficient filters grok-4-7 out completely.
  const onlyXai = routeTurn({
    profile: 'auto:regular',
    promptText: 'Implement a medium coding change with unit tests',
    attachedFileCount: 1,
    hasImages: false,
    turnIndex: 0,
    catalog,
    exclusions: { excludedVendors: ['anthropic', 'openai', 'google', 'prism'] },
  });
  assert.equal(onlyXai.blocked, undefined);
  assert.ok(onlyXai.resolvedModelId);
  assert.equal(classifyOneModel(onlyXai.resolvedModelId).vendor, 'xai');
  assert.ok(!/butler_|prism/i.test(onlyXai.resolvedModelId));

  const efficientRejectsGrokOnly = routeTurn({
    profile: 'auto:efficient',
    promptText: 'Implement a medium coding change with unit tests',
    attachedFileCount: 1,
    hasImages: false,
    turnIndex: 0,
    catalog,
    exclusions: { excludedVendors: ['anthropic', 'openai', 'google', 'prism'] },
  });
  assert.equal(efficientRejectsGrokOnly.blocked, true);

  const onlyLuna = routeTurn({
    profile: 'auto:efficient',
    promptText: 'what is a changelog?',
    attachedFileCount: 0,
    hasImages: false,
    turnIndex: 0,
    catalog,
    exclusions: {
      excludedModels: catalog
        .map((m) => m.id)
        .filter((id) => shortModelId(id) !== 'gpt-6-luna'),
    },
  });
  assert.equal(onlyLuna.blocked, undefined);
  assert.equal(shortModelId(onlyLuna.resolvedModelId), 'gpt-6-luna');

  assert.equal(
    evaluateSendRouteDecision({ model: onlyXai.resolvedModelId }).abort,
    false,
  );
});

test('native ~/.augment defaultModel never accepts virtual auto:* ids', () => {
  assert.equal(isValidNativeDefaultModel('auto'), false);
  assert.equal(isValidNativeDefaultModel('auto:efficient'), false);
  assert.equal(isValidNativeDefaultModel('auto:regular'), false);
  assert.equal(isValidNativeDefaultModel('auto:max'), false);
  assert.equal(isValidNativeDefaultModel('augment/claude-sonnet-5-5'), true);
  assert.equal(isValidNativeDefaultModel(''), false);
});

test('fast-lane intent routing across Auto Efficient / Regular / Max', () => {
  const catalog = classifyModelCatalog([
    ...AUGGIE_123_CATALOG,
    'augment/gpt-6-1-sol',
    'augment/gpt-6-sol',
    'augment/claude-opus-4-7',
  ]);

  const docsEff = routeTurn({
    profile: 'auto:efficient',
    promptText: 'Rewrite the README.md documentation and summarize the changelog',
    attachedFileCount: 1,
    hasImages: false,
    turnIndex: 0,
    catalog,
    stickinessEnabled: false,
  });
  assert.equal(docsEff.intentLane, 'docs-prose');
  assert.match(docsEff.reason, /Fast lane \(docs-prose\)/);
  assert.ok(/haiku|luna/i.test(docsEff.resolvedModelId));
  assert.ok(!/grok/i.test(docsEff.resolvedModelId), docsEff.resolvedModelId);

  const docsReg = routeTurn({
    profile: 'auto:regular',
    promptText: 'Format these docs and rewrite the proposal.md comments',
    attachedFileCount: 0,
    hasImages: false,
    turnIndex: 0,
    catalog,
    stickinessEnabled: false,
  });
  assert.equal(docsReg.intentLane, 'docs-prose');
  assert.ok(/haiku|flash|luna|grok/i.test(docsReg.resolvedModelId));

  const docsMax = routeTurn({
    profile: 'auto:max',
    promptText: 'Write documentation for the API in docs/guide.md',
    attachedFileCount: 1,
    hasImages: false,
    turnIndex: 0,
    catalog,
    stickinessEnabled: false,
  });
  assert.equal(docsMax.intentLane, 'docs-prose');
  assert.ok(/sonnet-5/i.test(docsMax.resolvedModelId));

  const mockReg = routeTurn({
    profile: 'auto:regular',
    promptText: 'Generate mock data fixtures and sample CSV seed rows for tests',
    attachedFileCount: 0,
    hasImages: false,
    turnIndex: 0,
    catalog,
    stickinessEnabled: false,
  });
  assert.equal(mockReg.intentLane, 'mock-fixtures');
  assert.match(mockReg.reason, /High-throughput generation/);
  assert.ok(/flash|sol/i.test(mockReg.resolvedModelId));

  const mockEff = routeTurn({
    profile: 'auto:efficient',
    promptText: 'Create dummy fixtures / faker sample JSON',
    attachedFileCount: 0,
    hasImages: false,
    turnIndex: 0,
    catalog,
    stickinessEnabled: false,
  });
  assert.equal(mockEff.intentLane, 'mock-fixtures');
  assert.ok(/haiku|luna/i.test(mockEff.resolvedModelId));

  const mockMax = routeTurn({
    profile: 'auto:max',
    promptText: 'Generate scaffolding and messy document fixtures',
    attachedFileCount: 0,
    hasImages: false,
    turnIndex: 0,
    catalog,
    stickinessEnabled: false,
  });
  assert.equal(mockMax.intentLane, 'mock-fixtures');
  assert.ok(/sol|sonnet/i.test(mockMax.resolvedModelId));

  const routineReg = routeTurn({
    profile: 'auto:regular',
    promptText: 'Write a SQL query and a unit test for the users endpoint',
    attachedFileCount: 1,
    hasImages: false,
    turnIndex: 0,
    catalog,
    stickinessEnabled: false,
  });
  assert.equal(routineReg.intentLane, 'routine-code');
  assert.match(routineReg.reason, /Balanced implementation/);

  const routineEff = routeTurn({
    profile: 'auto:efficient',
    promptText: 'Fix this small function implementation',
    attachedFileCount: 1,
    hasImages: false,
    turnIndex: 0,
    catalog,
    stickinessEnabled: false,
  });
  assert.equal(routineEff.intentLane, 'routine-code');
  assert.ok(/haiku|luna/i.test(routineEff.resolvedModelId));

  const deepReg = routeTurn({
    profile: 'auto:regular',
    promptText:
      'Root cause the race condition across our multi-service pipeline and propose architecture trade-offs.\nTraceback (most recent call last):\n  File "app.py", line 12',
    attachedFileCount: 4,
    hasImages: false,
    turnIndex: 0,
    catalog,
    stickinessEnabled: false,
  });
  assert.equal(deepReg.intentLane, 'deep-debug-architecture');
  assert.match(deepReg.reason, /Deep analysis/);
  assert.ok(/sonnet|sol/i.test(deepReg.resolvedModelId));

  const deepMax = routeTurn({
    profile: 'auto:max',
    promptText: 'Security audit and migration plan for distributed concurrency bugs',
    attachedFileCount: 3,
    hasImages: false,
    turnIndex: 0,
    catalog,
    stickinessEnabled: false,
  });
  assert.equal(deepMax.intentLane, 'deep-debug-architecture');
  assert.ok(/opus|sol/i.test(deepMax.resolvedModelId));

  // Exclusions still honored inside a fast lane.
  const excluded = routeTurn({
    profile: 'auto:regular',
    promptText: 'Rewrite the README documentation',
    attachedFileCount: 0,
    hasImages: false,
    turnIndex: 0,
    catalog,
    stickinessEnabled: false,
    exclusions: { excludedVendors: ['anthropic', 'google'] },
  });
  assert.equal(excluded.intentLane, 'docs-prose');
  assert.ok(!/claude|gemini/i.test(excluded.resolvedModelId));
  assert.ok(/luna|gpt|grok|sol/i.test(excluded.resolvedModelId));
});

test('1.2.3 catalog exact tier map covers flash/neon/argon/carbon/terra/opus-4-8', () => {
  const ids = [
    'augment/gemini-4-flash',
    'augment/gemini-4-neon',
    'augment/gemini-4-argon',
    'augment/gemini-4-carbon',
    'augment/gpt-6-1-terra',
    'augment/claude-opus-4-8',
  ];
  const expected: Record<string, number> = {
    'augment/gemini-4-flash': 2,
    'augment/gemini-4-neon': 2,
    'augment/gemini-4-argon': 3,
    'augment/gemini-4-carbon': 4,
    'augment/gpt-6-1-terra': 3,
    'augment/claude-opus-4-8': 4,
  };
  for (const id of ids) {
    assert.equal(classifyOneModel(id).tier, expected[id], id);
  }
  assert.equal(classifyOneModel('butler_a').isPrism, true);
  assert.ok(!filterCatalogForAuto(classifyModelCatalog(['butler_a', 'butler_b'])).length);
});

test('Cache-TTL stickiness holds at 2 minutes with 40k cache and releases at 6 minutes', () => {
  const catalog = classified();
  const prev = 'augment/gemini-4-flash';
  const midPrompt =
    'ok continue with that tweak please and keep going a bit more detail on the same approach without changing lanes or models yet';
  assert.ok(midPrompt.length > 120 && midPrompt.length < 350, String(midPrompt.length));

  const sticky = routeTurn({
    profile: 'auto:regular',
    promptText: midPrompt,
    attachedFileCount: 0,
    hasImages: false,
    turnIndex: 1,
    previousRoutedModelId: prev,
    previousRoutedProfile: 'auto:regular',
    catalog,
    stickinessEnabled: true,
    telemetry: {
      cachedTokens: 40_000,
      lastAssistantTimestampMs: Date.now() - 2 * 60_000,
    },
  });
  assert.equal(sticky.stickyReused, true);
  assert.equal(sticky.resolvedModelId, prev);

  const released = routeTurn({
    profile: 'auto:regular',
    promptText: midPrompt,
    attachedFileCount: 0,
    hasImages: false,
    turnIndex: 1,
    previousRoutedModelId: prev,
    previousRoutedProfile: 'auto:regular',
    catalog,
    stickinessEnabled: true,
    telemetry: {
      cachedTokens: 40_000,
      lastAssistantTimestampMs: Date.now() - 6 * 60_000,
    },
  });
  assert.equal(released.stickyReused, false);
});

test('Haiku 100k cliff and ratio-based context-window guard', () => {
  const catalog = classifyModelCatalog([
    'augment/claude-haiku-5-5',
    'augment/gemini-4-flash',
    'augment/gpt-6-1-sol',
    'augment/gpt-6-luna',
    'augment/claude-sonnet-5-5',
  ]);

  const cliff = routeTurn({
    profile: 'auto:efficient',
    promptText: 'quick note',
    attachedFileCount: 0,
    hasImages: false,
    turnIndex: 0,
    catalog,
    stickinessEnabled: false,
    telemetry: { totalTokens: 96_000 },
  });
  assert.ok(!/haiku/i.test(cliff.resolvedModelId), cliff.resolvedModelId);
  // Efficient stays on cheap Luna when Haiku is cliff-filtered; Flash/Sol only if Luna missing.
  assert.ok(/luna|flash|sol/i.test(cliff.resolvedModelId), cliff.resolvedModelId);

  const overflow = routeTurn({
    profile: 'auto:regular',
    promptText: 'continue analysis',
    attachedFileCount: 0,
    hasImages: false,
    turnIndex: 0,
    catalog,
    stickinessEnabled: false,
    telemetry: {
      totalTokens: 270_000,
      estimatedAttachmentTokens: 5_000,
      learnedMaxContextByModel: {
        'claude-sonnet-5-5': 200_000,
        'gpt-6-luna': 304_800,
        'gemini-4-flash': 1_000_000,
        'gpt-6-1-sol': 1_000_000,
        'claude-haiku-5-5': 1_000_000,
      },
    },
  });
  // 275k >= 0.85 * 200k and >= 0.85 * 304.8k → only 1M windows remain (haiku cliffed).
  assert.ok(!/sonnet|luna/i.test(overflow.resolvedModelId));
  assert.ok(/flash|sol/i.test(overflow.resolvedModelId));
});

test('correction escalation tags (escalated) and disables downward stickiness', () => {
  const catalog = classified();
  const escalated = routeTurn({
    profile: 'auto:regular',
    promptText: 'No, that is wrong — still failing, try again',
    attachedFileCount: 0,
    hasImages: false,
    turnIndex: 1,
    previousRoutedModelId: 'augment/claude-haiku-5-5',
    previousRoutedProfile: 'auto:regular',
    catalog,
    stickinessEnabled: true,
    telemetry: { previousTier: 1 },
  });
  assert.equal(escalated.escalated, true);
  assert.ok(escalated.tier >= 2, `tier=${escalated.tier}`);
  assert.match(escalated.reason, /\(escalated\)/);
  assert.equal(escalated.stickyReused, false);
});

test('rolling latency EMA tie-breaker prefers faster error-free model', () => {
  clearModelLatencyStats();
  const catalog = classifyModelCatalog([
    'augment/gemini-4-flash',
    'augment/gpt-6-1-sol',
  ]);
  recordModelLatency('augment/gemini-4-flash', { latencyMs: 4_000 });
  recordModelLatency('augment/gpt-6-1-sol', { latencyMs: 900 });

  const picked = routeTurn({
    profile: 'auto:regular',
    promptText: 'Generate mock data fixtures and sample CSV seed rows',
    attachedFileCount: 0,
    hasImages: false,
    turnIndex: 0,
    catalog,
    stickinessEnabled: false,
  });
  assert.equal(picked.intentLane, 'mock-fixtures');
  assert.match(picked.resolvedModelId, /gpt-6-1-sol/);
  clearModelLatencyStats();
});

test('Cmd+L selection attachment uses compact chip and selected slice sizing', () => {
  const att = buildSelectionAttachment({
    filePath: 'C:/repo/src/modelRouter.ts',
    startLine: 10,
    endLine: 14,
    selectedText: 'one\ntwo\nthree\nfour\nfive',
  });
  assert.equal(att.chip, 'modelRouter.ts:10-14');
  assert.equal(att.lineCount, 5);
  assert.equal(att.selectedText.split('\n').length, 5);
  assert.ok(att.estimatedTokens >= 5);
  assert.ok(!att.selectedText.includes('whole-file'));
});

test('safe Auto failover gate requires zero assistant text and zero mutations', () => {
  assert.equal(
    shouldAttemptAutoFailover({
      isAuto: true,
      hasEmittedAssistantText: false,
      hasExecutedMutatingTool: false,
      errorMessage: '429 rate limit from upstream provider',
    }),
    true,
  );
  assert.equal(
    shouldAttemptAutoFailover({
      isAuto: true,
      hasEmittedAssistantText: false,
      hasExecutedMutatingTool: true,
      errorMessage: '429 rate limit',
    }),
    false,
  );
  assert.equal(
    shouldAttemptAutoFailover({
      isAuto: true,
      hasEmittedAssistantText: true,
      hasExecutedMutatingTool: false,
      errorMessage: 'timeout',
    }),
    false,
  );
});

test('Auto Efficient routes short follow-ups to cheap Luna/Haiku, never Grok 4.7', () => {
  const catalog = classified();
  for (const prompt of ['again', 'and again', 'ok check that', 'thanks', 'yes']) {
    const routed = routeTurn({
      profile: 'auto:efficient',
      promptText: prompt,
      attachedFileCount: 0,
      hasImages: false,
      turnIndex: 1,
      catalog,
      stickinessEnabled: false,
      previousRoutedModelId: 'augment/grok-4-7',
      previousRoutedProfile: 'auto:efficient',
    });
    assert.ok(
      /luna|haiku/i.test(routed.resolvedModelId),
      `${prompt} → ${routed.resolvedModelId}`,
    );
    assert.ok(!/grok/i.test(routed.resolvedModelId), `${prompt} must not use Grok`);
    assert.equal(routed.tier, 1, `${prompt} tier=${routed.tier}`);
  }

  const routine = routeTurn({
    profile: 'auto:efficient',
    promptText: 'rename this variable to camelCase',
    attachedFileCount: 0,
    hasImages: false,
    turnIndex: 0,
    catalog,
    stickinessEnabled: false,
  });
  assert.ok(/luna|haiku/i.test(routine.resolvedModelId), routine.resolvedModelId);
  assert.ok(!/grok/i.test(routine.resolvedModelId));
});
