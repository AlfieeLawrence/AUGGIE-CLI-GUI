import assert from 'node:assert/strict';
import test from 'node:test';
import {
  formatModelEffortBadge,
  resolveDefaultEffort,
  resolveDefaultModel,
  shouldSeedComposerFromSettingsDefaults,
} from './defaults';

test('resolveDefaultModel validates preferred then falls back', () => {
  const models = [
    { id: 'grok', label: 'Grok', effortLevels: ['low', 'medium'] },
    { id: 'haiku', label: 'Haiku', effortLevels: ['medium'] },
  ];
  assert.equal(resolveDefaultModel(models, 'haiku', 'grok'), 'haiku');
  assert.equal(resolveDefaultModel(models, 'missing', 'grok'), 'grok');
  assert.equal(resolveDefaultModel(models, '', undefined), 'grok');
});

test('resolveDefaultEffort respects supported levels with safe fallback', () => {
  const model = { id: 'm', label: 'M', effortLevels: ['low', 'high'] };
  assert.equal(resolveDefaultEffort(model, 'high'), 'high');
  assert.equal(resolveDefaultEffort(model, 'medium'), 'low');
  assert.equal(resolveDefaultEffort(model, ''), '');
  assert.equal(resolveDefaultEffort(undefined, 'xhigh'), 'medium');
});

test('formatModelEffortBadge', () => {
  assert.equal(formatModelEffortBadge('Opus', 'medium'), 'Opus · medium');
  assert.equal(formatModelEffortBadge('Opus', ''), 'Opus');
});

test('shouldSeedComposerFromSettingsDefaults leaves open non-draft sessions alone', () => {
  assert.equal(shouldSeedComposerFromSettingsDefaults({ messageCount: 2, isDraft: true }), false);
  assert.equal(shouldSeedComposerFromSettingsDefaults({ messageCount: 0, isDraft: true }), true);
  assert.equal(shouldSeedComposerFromSettingsDefaults({ messageCount: 0, isDraft: false }), false);
  assert.equal(shouldSeedComposerFromSettingsDefaults({ messageCount: 5, isDraft: false }), false);
});
