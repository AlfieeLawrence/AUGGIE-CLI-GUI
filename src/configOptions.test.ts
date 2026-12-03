import assert from 'node:assert/strict';
import test from 'node:test';
import { resolveConfigTargets } from './configOptions';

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
