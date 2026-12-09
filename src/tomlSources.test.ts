import assert from 'node:assert/strict';
import test from 'node:test';
import { extractActiveTomlSourceIds, formatMcpStatusLabel } from './tomlSources';

test('extractActiveTomlSourceIds skips comments and non-source tables', () => {
  const toml = `
# id = "ignored"
[[servers]]
id = "not-a-source"

[[sources]]
id = "postgres"
# id = "commented-out"
name = "Local PG"

[[sources]]
id = "playwright"
`;
  assert.deepEqual(extractActiveTomlSourceIds(toml), ['postgres', 'playwright']);
});

test('formatMcpStatusLabel marks local sources', () => {
  assert.equal(
    formatMcpStatusLabel({
      serverNames: ['postgres', 'playwright'],
      sourceIds: ['postgres'],
    }),
    'MCP: postgres(local), playwright',
  );
});
