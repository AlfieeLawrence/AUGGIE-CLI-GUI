import assert from 'node:assert/strict';
import test from 'node:test';
import {
  clampEffortToSelectable,
  shouldHoldWarmModel,
  stripRoutingNudge,
  WARM_CACHE_WINDOW_MS,
} from './autoRouter';

test('effort clamping uses selectable levels for glm-5-4, gpt-6-luna, gemini-3-8-flash, and claude-opus-4-8', () => {
  assert.equal(clampEffortToSelectable('medium', ['low', 'high']), 'low');
  assert.equal(clampEffortToSelectable('high', ['none', 'low', 'medium', 'high']), 'high');
  assert.equal(clampEffortToSelectable('minimal', ['none', 'low', 'high']), 'none');
  assert.equal(clampEffortToSelectable('xhigh', ['low', 'medium', 'high', 'max']), 'high');
  assert.equal(clampEffortToSelectable('max', ['dynamic']), 'dynamic');
  assert.equal(clampEffortToSelectable('high', []), undefined);

  const models: Record<string, string[]> = {
    'glm-5-4': ['none', 'low', 'high'],
    'gpt-6-luna': ['low', 'medium', 'high', 'xhigh'],
    'gemini-3-8-flash': ['low', 'high'],
    'claude-opus-4-8': ['low', 'medium', 'high', 'xhigh', 'max'],
  };
  assert.equal(clampEffortToSelectable('medium', models['glm-5-4']), 'low');
  assert.equal(clampEffortToSelectable('xhigh', models['gpt-6-luna']), 'xhigh');
  assert.equal(clampEffortToSelectable('medium', models['gemini-3-8-flash']), 'low');
  assert.equal(clampEffortToSelectable('max', models['claude-opus-4-8']), 'max');
});

test('cache-sticky hysteresis holds the warm model on a short follow-up', () => {
  const now = 1_000_000;
  assert.equal(
    shouldHoldWarmModel({
      memory: { lastModelId: 'gpt-6-luna', lastTurnAt: now - 60_000, lastEffort: 'medium' },
      now,
      promptText: 'also update the comment',
      complexity: 0,
    }),
    true,
  );
  assert.equal(
    shouldHoldWarmModel({
      memory: { lastModelId: 'gpt-6-luna', lastTurnAt: now - WARM_CACHE_WINDOW_MS - 1 },
      now,
      promptText: 'also update the comment',
      complexity: 0,
    }),
    false,
  );
  assert.equal(
    shouldHoldWarmModel({
      memory: {
        lastModelId: 'gpt-6-luna',
        lastTurnAt: now - 1000,
        recentFailures: 1,
      },
      now,
      promptText: 'again',
      complexity: 0,
    }),
    false,
  );
  assert.equal(
    shouldHoldWarmModel({
      memory: { lastModelId: 'gpt-6-luna', lastTurnAt: now - 1000, wasInterrupted: true },
      now,
      promptText: 'again',
      complexity: 0,
    }),
    false,
  );
});

test('inline nudges !fast, !deep, and !max are stripped before sending', () => {
  assert.deepEqual(stripRoutingNudge('!fast rename the variable'), {
    text: 'rename the variable',
    nudge: 'fast',
  });
  assert.deepEqual(stripRoutingNudge('!deep find the root cause'), {
    text: 'find the root cause',
    nudge: 'deep',
  });
  assert.deepEqual(stripRoutingNudge('!max redesign the module'), {
    text: 'redesign the module',
    nudge: 'max',
  });
  assert.deepEqual(stripRoutingNudge('keep !fast inside'), { text: 'keep !fast inside' });
});
