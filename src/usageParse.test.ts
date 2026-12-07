import assert from 'node:assert/strict';
import test from 'node:test';
import { parseAcpUsageFields, parseSessionFileUsage } from './usageParse';

test('parseAcpUsageFields maps standard usage_update used/size/cost into Context % + Cost', () => {
  const parsed = parseAcpUsageFields({
    sessionUpdate: 'usage_update',
    used: 32_000,
    size: 200_000,
    cost: 0.0123,
  });
  assert.equal(parsed.used, 32_000);
  assert.equal(parsed.size, 200_000);
  assert.equal(parsed.contextPct, 16);
  assert.equal(parsed.cost, '$0.0123');
});

test('parseAcpUsageFields accepts nested usage / _meta without inventing numbers', () => {
  const parsed = parseAcpUsageFields({
    usage: { used: 50, size: 100 },
    _meta: { cost: '$1.50' },
  });
  assert.equal(parsed.contextPct, 50);
  assert.equal(parsed.cost, '$1.50');

  const empty = parseAcpUsageFields({ sessionUpdate: 'usage_update' });
  assert.equal(empty.contextPct, undefined);
  assert.equal(empty.cost, undefined);
});

test('parseSessionFileUsage reads native recorded fields only', () => {
  const parsed = parseSessionFileUsage({
    contextUsed: 10_000,
    contextWindow: 100_000,
    creditsUsed: 3,
  });
  assert.equal(parsed?.contextPct, 10);
  assert.equal(parsed?.cost, '3 cr');

  assert.equal(parseSessionFileUsage({ title: 'no usage here' }), undefined);
});
