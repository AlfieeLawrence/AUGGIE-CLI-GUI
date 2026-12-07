import assert from 'node:assert/strict';
import test, { beforeEach } from 'node:test';
import {
  clearSessionTelemetryCaches,
  formatContextLabel,
  formatTokenCount,
  parseJsonlSessionUsage,
  parseSessionStatsText,
  resolveSessionTelemetry,
  seedModelContextWindows,
  tokensFromUsage,
} from './sessionTelemetry';
import { parseAcpUsageFields } from './usageParse';
import { canonicalizeFsPath } from './pathCanonical';
import * as os from 'os';
import * as path from 'path';

beforeEach(() => {
  clearSessionTelemetryCaches();
});

test('jsonl usage uses last assistant turn only; compaction resets; cost sums', () => {
  const jsonl = [
    JSON.stringify({
      type: 'message',
      message: {
        role: 'assistant',
        usage: { totalTokens: 1000, cost: { total: 0.01 } },
      },
    }),
    JSON.stringify({ type: 'compaction' }),
    JSON.stringify({
      type: 'message',
      message: {
        role: 'assistant',
        model: 'gpt-5',
        usage: {
          input: 100,
          output: 50,
          cacheRead: 50,
          cacheWrite: 0,
          cost: { total: 0.02 },
        },
      },
    }),
    JSON.stringify({
      type: 'message',
      message: {
        role: 'assistant',
        usage: { totalTokens: 400, cost: { total: 0.03 } },
      },
    }),
  ].join('\n');

  const parsed = parseJsonlSessionUsage(jsonl, { contextWindow: 200_000 });
  assert.equal(parsed.used, 400);
  assert.equal(parsed.size, 200_000);
  assert.equal(parsed.contextPct, 0.2);
  assert.equal(parsed.costSum, 0.05);
  assert.ok(parsed.cost?.startsWith('$'));
});

test('auggie session stats text + model windows + ACP precedence', async () => {
  seedModelContextWindows([{ id: 'claude-opus', contextWindow: 1_000_000 }]);
  assert.equal(formatTokenCount(18_400), '18.4k');
  assert.equal(formatContextLabel(18_400, 1_000_000, 1.8), '18.4k / 1M (1.8%)');
  assert.equal(parseSessionStatsText('Total cost: $0.0412'), '$0.0412');

  const acp = parseAcpUsageFields({
    sessionUpdate: 'usage_update',
    used: 2000,
    size: 100_000,
    cost: 0.04,
  });
  const telem = await resolveSessionTelemetry({
    acp,
    sessionId: 'sess-1',
    modelId: 'claude-opus',
    findJsonl: () => undefined,
    fetchStats: async () => '$9.99',
  });
  assert.equal(telem.source, 'acp');
  assert.equal(telem.contextPct, 2);
  assert.equal(telem.cost, '$0.0400');

  assert.equal(
    tokensFromUsage({ input: 10, output: 5, cacheRead: 2, cacheWrite: 1 }),
    18,
  );
});

test('canonicalizeFsPath handles ~/ , relative, and file://', () => {
  const home = os.homedir();
  const viaHome = canonicalizeFsPath('~/notes/a.ts', process.cwd(), home);
  assert.equal(viaHome, path.resolve(home, 'notes', 'a.ts'));

  const cwd = path.join(home, 'proj');
  const viaRel = canonicalizeFsPath('../outside.ts', cwd, home);
  assert.equal(viaRel, path.resolve(cwd, '..', 'outside.ts'));

  const fileUri =
    process.platform === 'win32'
      ? `file:///${home.replace(/\\/g, '/')}/notes/b.ts`
      : `file://${home}/notes/b.ts`;
  const viaUri = canonicalizeFsPath(fileUri, cwd, home);
  assert.equal(viaUri, path.resolve(home, 'notes', 'b.ts'));
});
