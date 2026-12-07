import assert from 'node:assert/strict';
import test, { beforeEach } from 'node:test';
import {
  clearSessionTelemetryCaches,
  findSessionJsonlPath,
  formatContextLabel,
  formatContextPct,
  formatSessionStatsCost,
  formatSessionTotalsLabel,
  formatTokenCount,
  getLearnedMaxContextByModel,
  parseJsonlSessionUsage,
  resolveSessionTelemetry,
  tokensFromUsage,
} from './sessionTelemetry';
import { parseAcpUsageFields } from './usageParse';
import { canonicalizeFsPath } from './pathCanonical';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

beforeEach(() => {
  clearSessionTelemetryCaches();
});

test('Auggie 1.2.3 jsonl: totalTokens + detailedContextUsage → 1.8% / 1.0M, breakdown, cost null', () => {
  const uuid = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
  const jsonl = [
    JSON.stringify({ type: 'session', version: 3, id: uuid }),
    JSON.stringify({
      type: 'message',
      message: {
        role: 'assistant',
        model: 'claude-opus-5-5',
        usage: {
          input: 5_800,
          output: 3_000,
          cacheRead: 83_000,
          cacheWrite: 86_000,
          totalTokens: 17_572,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
        },
        detailedContextUsage: {
          systemPromptTokens: 1_200,
          toolDefinitionsTokens: 4_500,
          chatHistoryTokens: 8_000,
          toolResultTokens: 2_100,
          assistantResponseTokens: 1_500,
          currentMessageTokens: 272,
          maxContextTokens: 1_000_000,
        },
      },
    }),
  ].join('\n');

  const parsed = parseJsonlSessionUsage(jsonl);
  assert.equal(parsed.used, 17_572);
  assert.equal(parsed.size, 1_000_000);
  assert.equal(parsed.contextPct, 1.8);
  assert.equal(formatContextPct(parsed.contextPct!), '1.8');
  assert.equal(formatTokenCount(parsed.size!), '1.0M');
  assert.equal(formatContextLabel(parsed.used, parsed.size, parsed.contextPct), '17.6k / 1.0M (1.8%)');
  assert.deepEqual(parsed.breakdown, {
    systemPromptTokens: 1_200,
    toolDefinitionsTokens: 4_500,
    chatHistoryTokens: 8_000,
    toolResultTokens: 2_100,
    assistantResponseTokens: 1_500,
    currentMessageTokens: 272,
  });
  assert.deepEqual(parsed.sessionTotals, {
    input: 5_800,
    output: 3_000,
    cacheRead: 83_000,
    cacheWrite: 86_000,
  });
  assert.equal(
    formatSessionTotalsLabel(parsed.sessionTotals),
    '↑5.8k (R 83k · W 86k) ↓3.0k',
  );
  // cost.total === 0 → no displayable cost (never mislabeled as cr)
  assert.equal(parsed.cost, undefined);
  assert.equal(parsed.costSum, undefined);
  // detailedContextUsage.maxContextTokens populates the learned map for Auto guards.
  assert.equal(getLearnedMaxContextByModel().get('claude-opus-5-5'), 1_000_000);
});

test('sessions-v2/--workspace--/<uuid>.jsonl resolve + null credits → no bogus cr', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'auggie-sessions-v2-243-'));
  const prev = process.env.AUGMENT_CACHE_DIR;
  process.env.AUGMENT_CACHE_DIR = root;
  try {
    clearSessionTelemetryCaches();
    const uuid = 'dddddddd-dddd-dddd-dddd-dddddddddddd';
    const nest = path.join(root, 'sessions-v2', '--workspace--');
    fs.mkdirSync(nest, { recursive: true });
    const jsonl = path.join(nest, `${uuid}.jsonl`);
    fs.writeFileSync(
      jsonl,
      [
        JSON.stringify({ type: 'session', id: uuid }),
        JSON.stringify({
          type: 'message',
          message: {
            role: 'assistant',
            usage: {
              totalTokens: 17_572,
              input: 5_800,
              output: 3_000,
              cacheRead: 83_000,
              cacheWrite: 86_000,
              cost: { total: 0 },
            },
            detailedContextUsage: {
              systemPromptTokens: 1_200,
              toolDefinitionsTokens: 4_500,
              chatHistoryTokens: 8_000,
              toolResultTokens: 2_100,
              assistantResponseTokens: 1_500,
              currentMessageTokens: 272,
              maxContextTokens: 1_000_000,
            },
          },
        }),
      ].join('\n'),
    );

    assert.equal(findSessionJsonlPath(uuid), jsonl);

    const telem = await resolveSessionTelemetry({
      sessionId: uuid,
      fetchStats: async () => undefined, // creditsUsed: null
    });
    assert.equal(telem.jsonlPathFound, jsonl);
    assert.equal(telem.contextUsed, 17_572);
    assert.equal(telem.contextSize, 1_000_000);
    assert.equal(telem.contextPct, 1.8);
    assert.equal(telem.cost, undefined);
    assert.ok(telem.breakdown);
    assert.equal(telem.breakdown?.systemPromptTokens, 1_200);
    assert.deepEqual(telem.sessionTotals, {
      input: 5_800,
      output: 3_000,
      cacheRead: 83_000,
      cacheWrite: 86_000,
    });
  } finally {
    if (prev === undefined) delete process.env.AUGMENT_CACHE_DIR;
    else process.env.AUGMENT_CACHE_DIR = prev;
    fs.rmSync(root, { recursive: true, force: true });
    clearSessionTelemetryCaches();
  }
});

test('session stats --json: creditsUsed null → no cr; creditsUsed 42 → 42 cr', () => {
  assert.equal(
    formatSessionStatsCost({
      sessionId: 'x',
      messageCount: 1,
      toolCount: 0,
      usageUnit: 'unknown',
      creditsUsed: null,
      parentCreditsUsed: null,
      subAgentCreditsUsed: null,
    }),
    undefined,
  );
  assert.equal(
    formatSessionStatsCost({
      sessionId: 'x',
      usageUnit: 'credits',
      creditsUsed: 42,
    }),
    '42 cr',
  );
  // Never invent credits from unrelated numeric fields / plain text.
  assert.equal(
    formatSessionStatsCost({
      usageUnit: 'unknown',
      creditsUsed: null,
      messageCount: 94_023,
      toolCount: 12,
    }),
    undefined,
  );
});

test('jsonl usage uses last assistant turn only; compaction resets; positive cost sums', () => {
  const jsonl = [
    JSON.stringify({
      type: 'message',
      message: {
        role: 'assistant',
        usage: {
          totalTokens: 1000,
          input: 400,
          output: 100,
          cacheRead: 300,
          cacheWrite: 200,
          cost: { total: 0.01 },
        },
        detailedContextUsage: { maxContextTokens: 200_000 },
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
          totalTokens: 200,
          cost: { total: 0.02 },
        },
        detailedContextUsage: { maxContextTokens: 200_000 },
      },
    }),
    JSON.stringify({
      type: 'message',
      message: {
        role: 'assistant',
        usage: {
          totalTokens: 400,
          input: 200,
          output: 100,
          cacheRead: 50,
          cacheWrite: 50,
          cost: { total: 0.03 },
        },
        detailedContextUsage: { maxContextTokens: 200_000 },
      },
    }),
  ].join('\n');

  const parsed = parseJsonlSessionUsage(jsonl);
  assert.equal(parsed.used, 400);
  assert.equal(parsed.size, 200_000);
  assert.equal(parsed.contextPct, 0.2);
  assert.equal(parsed.costSum, 0.06);
  assert.ok(parsed.cost?.startsWith('$'));
  // Session totals include pre-compaction turn.
  assert.equal(parsed.sessionTotals?.input, 400 + 100 + 200);
  assert.equal(parsed.sessionTotals?.output, 100 + 50 + 100);
});

test('findSessionJsonlPath matches nested filename or first-line session header', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'auggie-telem-'));
  const prev = process.env.AUGMENT_CACHE_DIR;
  process.env.AUGMENT_CACHE_DIR = root;
  try {
    clearSessionTelemetryCaches();
    const nest = path.join(root, 'sessions', 'pi', 'deep');
    fs.mkdirSync(nest, { recursive: true });
    const uuid = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
    const byName = path.join(nest, `chat-${uuid}.jsonl`);
    fs.writeFileSync(byName, `${JSON.stringify({ type: 'session', id: uuid })}\n`);
    assert.equal(findSessionJsonlPath(uuid, { homeDir: os.homedir() }), byName);

    clearSessionTelemetryCaches();
    const byHeader = path.join(nest, 'opaque-name.jsonl');
    const headerId = 'ffffffff-1111-2222-3333-444444444444';
    fs.writeFileSync(
      byHeader,
      `${JSON.stringify({ type: 'session', sessionId: headerId })}\n${JSON.stringify({
        type: 'message',
        message: { role: 'assistant', usage: { totalTokens: 10 } },
      })}\n`,
    );
    const now = Date.now() / 1000;
    fs.utimesSync(byHeader, now, now);
    assert.equal(findSessionJsonlPath(headerId, { homeDir: os.homedir() }), byHeader);
  } finally {
    if (prev === undefined) delete process.env.AUGMENT_CACHE_DIR;
    else process.env.AUGMENT_CACHE_DIR = prev;
    fs.rmSync(root, { recursive: true, force: true });
    clearSessionTelemetryCaches();
  }
});

test('ACP usage_update still takes priority when present', async () => {
  assert.equal(formatTokenCount(18_400), '18.4k');
  assert.equal(formatContextLabel(18_400, 1_000_000, 1.8), '18.4k / 1.0M (1.8%)');
  assert.equal(formatContextPct(18.4), '18');
  assert.equal(formatContextPct(9.96), '10.0'); // rounds to 10.0 then <10? 9.96→10.0 which is NOT <10 for format after round... 
  // formatContextPct(9.96): Math.round(9.96*10)/10 = 10.0, but check is pct < 10 before rounding.
  // 9.96 < 10 → toFixed(1) of 10.0 = "10.0". Acceptable.
  assert.equal(formatContextPct(9.96), '10.0');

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
    fetchStats: async () => '999 cr',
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
