import assert from 'node:assert/strict';
import test from 'node:test';
import {
  advertisedAcpValue,
  buildModelRegistry,
  heuristicTier,
  nextFallbackAfterDisabled,
  normalizeRegistryModelId,
  parseModelsGuide,
  registryIdsMatch,
  expandModelsGuidePrompt,
  stripPromptFrontmatter,
} from './modelRegistry';
import * as fs from 'node:fs';
import * as path from 'node:path';

const guide = `# Models

Prose that mentions tier T0 is ignored.

\`\`\`json auggie-auto-registry
{
  "schemaVersion": 1,
  "models": {
    "augment/gpt-6-luna": {
      "tier": "T0",
      "rankInTier": 1,
      "inputPer1M": 0.2,
      "pricingVerified": true
    }
  }
}
\`\`\`
`;

test('models-guide parser reads only the tagged JSON block', () => {
  const parsed = parseModelsGuide(guide);
  assert.equal(parsed.warning, undefined);
  assert.equal(parsed.guide?.schemaVersion, 1);
  assert.equal(parsed.guide?.models['gpt-6-luna']?.tier, 'T0');
  assert.equal(parsed.guide?.models['gpt-6-luna']?.pricingVerified, true);
});

test('malformed models-guide JSON falls back with a warning', () => {
  const parsed = parseModelsGuide('```json auggie-auto-registry\n{ nope\n```');
  assert.equal(parsed.guide, undefined);
  assert.match(parsed.warning || '', /malformed/);
  const registry = buildModelRegistry({
    liveModels: [{ id: 'gpt-6-luna' }, { id: 'mystery-codename' }],
    guide: parsed.guide,
  });
  assert.equal(registry.find((m) => m.normalizedId === 'gpt-6-luna')?.tier, 'T0');
  assert.equal(registry.find((m) => m.normalizedId === 'mystery-codename')?.tier, 'excluded');
});

test('augment/ prefix normalization matches bare catalog ids and keeps advertised ACP value', () => {
  assert.equal(normalizeRegistryModelId('augment/gpt-6-luna'), 'gpt-6-luna');
  assert.equal(registryIdsMatch('augment/gpt-6-luna', 'gpt-6-luna'), true);
  assert.equal(
    advertisedAcpValue('gpt-6-luna', ['augment/gpt-6-luna', 'augment/claude-sonnet-5-5']),
    'augment/gpt-6-luna',
  );
  const registry = buildModelRegistry({
    liveModels: [{ id: 'gpt-6-luna', provider: 'augment', selectableEffortLevels: ['low', 'high'] }],
    acpValues: ['augment/gpt-6-luna'],
  });
  assert.equal(registry.length, 1);
  assert.equal(registry[0]?.acpValue, 'augment/gpt-6-luna');
  assert.deepEqual(registry[0]?.selectableEffortLevels, ['low', 'high']);
});

test('bundled refresh-models prompt strips frontmatter and fills $ARGUMENTS', () => {
  const template = fs.readFileSync(
    path.join(__dirname, '..', 'resources', 'prompts', 'update-models-guide.md'),
    'utf8',
  );
  assert.match(template, /^---/);
  assert.equal(stripPromptFrontmatter(template).startsWith('---'), false);
  const empty = expandModelsGuidePrompt(template);
  assert.equal(empty.includes('$ARGUMENTS'), false);
  assert.match(empty, /Additional notes or preferred family:\s*None/);
  assert.equal(empty.includes('description:'), false);
  const withArgs = expandModelsGuidePrompt(template, 'prefer claude');
  assert.match(withArgs, /Additional notes or preferred family:\s*prefer claude/);
});

test('orgDisabled circuit breaker steps to the next candidate in the tier', () => {
  const registry = buildModelRegistry({
    liveModels: [
      { id: 'claude-sonnet-5-5' },
      { id: 'gpt-6-1-terra' },
      { id: 'butler_a' },
      { id: 'grok-4-7' },
    ],
    orgDisabled: [{ modelId: 'augment/claude-sonnet-5-5', disabledAt: Date.now() }],
  });
  assert.equal(registry.find((m) => m.normalizedId === 'claude-sonnet-5-5')?.orgDisabled, true);
  assert.equal(heuristicTier('butler_a'), 'excluded');
  assert.equal(heuristicTier('grok-4-7'), 'excluded');
  const next = nextFallbackAfterDisabled(registry, 'augment/claude-sonnet-5-5');
  assert.equal(next?.normalizedId, 'gpt-6-1-terra');
});
