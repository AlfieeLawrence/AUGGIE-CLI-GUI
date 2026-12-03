import assert from 'node:assert/strict';
import test from 'node:test';
import {
  resolveConfigTargets,
  resolveSelectValue,
  selectValueMatches,
} from './configOptions';

test('resolveConfigTargets prefers category model + thought_level', () => {
  const targets = resolveConfigTargets([
    {
      configId: 'cfg-model',
      category: 'model',
      currentValue: 'grok-4.6',
      name: 'Model',
    },
    {
      configId: 'cfg-thought',
      category: 'thought_level',
      currentValue: 'medium',
      name: 'Thinking',
    },
  ]);
  assert.equal(targets.modelConfigId, 'cfg-model');
  assert.equal(targets.thoughtConfigId, 'cfg-thought');
});

test('resolveConfigTargets falls back to id/name heuristics', () => {
  const targets = resolveConfigTargets([
    { id: 'model', currentValue: 'x', name: 'Model picker' },
    { id: 'thinking_effort', currentValue: 'high', name: 'Effort' },
  ]);
  assert.equal(targets.modelConfigId, 'model');
  assert.equal(targets.thoughtConfigId, 'thinking_effort');
});

test('resolveSelectValue maps catalog ids onto advertised ACP values', () => {
  const option = {
    configId: 'model',
    category: 'model',
    options: [
      { value: 'gpt-5.3-codex', name: 'GPT 5.3 Codex' },
      { value: 'claude-opus-5.5', name: 'Claude Opus 5.5' },
    ],
  };
  assert.equal(resolveSelectValue(option, 'claude-opus-5.5'), 'claude-opus-5.5');
  assert.equal(resolveSelectValue(option, 'Claude Opus 5.5'), 'claude-opus-5.5');
  assert.equal(resolveSelectValue(option, 'anthropic/claude-opus-5.5'), 'claude-opus-5.5');
  assert.equal(resolveSelectValue(option, 'missing-model'), undefined);
});

test('selectValueMatches tolerates provider prefixes', () => {
  assert.equal(selectValueMatches('claude-opus-5.5', 'claude-opus-5.5'), true);
  assert.equal(selectValueMatches('anthropic/claude-opus-5.5', 'claude-opus-5.5'), true);
  assert.equal(selectValueMatches('grok', 'claude'), false);
});
