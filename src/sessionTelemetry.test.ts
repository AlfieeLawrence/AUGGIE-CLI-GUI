import assert from 'node:assert/strict';
import test, { beforeEach } from 'node:test';
import {
  clearSessionTelemetryCaches,
  findSessionJsonlPath,
  formatContextLabel,
  formatTokenCount,
  getCachedContextWindow,
  normalizeModelId,
  parseJsonlSessionUsage,
  parseSessionStatsText,
  resolveSessionTelemetry,
  seedModelContextWindows,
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

test('jsonl occupancy matches TUI 1.8% · 1.0M with snake_case usage keys', () => {
  // TUI: ↑5.8k(R83k W86k) ↓3.0k 1.8%/1.0M — fill uses latest turn occupancy (~18k), not cumulative.
  const used =
    tokensFromUsage({
      input_tokens: 5_800,
      output_tokens: 3_000,
      cache_read_input_tokens: 8_300,
      cache_creation_input_tokens: 900,
    }) ?? 0;
  assert.equal(used, 18_000);
  seedModelContextWindows([
    { id: 'augment/claude-haiku-5-5', name: 'Claude Haiku 5.5', contextWindow: 1_000_000 },
  ]);
  assert.equal(normalizeModelId('augment/claude-haiku-5-5'), 'claude-haiku-5-5');
  assert.equal(getCachedContextWindow('claude-haiku-5-5'), 1_000_000);
  assert.equal(getCachedContextWindow('augment/claude-haiku-5-5'), 1_000_000);

  const jsonl = [
    JSON.stringify({
      type: 'message',
      message: {
        role: 'assistant',
        model: 'augment/claude-haiku-5-5',
        usage: {
          input_tokens: 5_800,
          output_tokens: 3_000,
          cache_read_input_tokens: 8_300,
          cache_creation_input_tokens: 900,
          cost: { total: 0.01 },
        },
      },
    }),
  ].join('\n');
  const parsed = parseJsonlSessionUsage(jsonl, {
    contextWindow: getCachedContextWindow('claude-haiku-5-5'),
  });
  assert.equal(parsed.used, 18_000);
  assert.equal(parsed.size, 1_000_000);
  assert.equal(parsed.contextPct, 1.8);
  assert.equal(formatContextLabel(parsed.used, parsed.size, parsed.contextPct), '18k / 1M (1.8%)');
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
    // Touch mtime so header scan prefers this file.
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

test('findSessionJsonlPath resolves sessions-v2/--workspace--/<uuid>.jsonl and Context %', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'auggie-sessions-v2-'));
  const prev = process.env.AUGMENT_CACHE_DIR;
  process.env.AUGMENT_CACHE_DIR = root;
  try {
    clearSessionTelemetryCaches();
    seedModelContextWindows([
      { id: 'augment/claude-haiku-5-5', contextWindow: 1_000_000 },
    ]);
    const uuid = 'dddddddd-dddd-dddd-dddd-dddddddddddd';
    const nest = path.join(root, 'sessions-v2', '--C-Users-alfie-proj--');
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
            model: 'augment/claude-haiku-5-5',
            usage: {
              input: 5_800,
              output: 3_000,
              cacheRead: 8_300,
              cacheWrite: 900,
              cost: { total: 0.01 },
            },
          },
        }),
      ].join('\n'),
    );

    assert.equal(findSessionJsonlPath(uuid), jsonl);

    const telem = await resolveSessionTelemetry({
      sessionId: uuid,
      modelId: 'claude-haiku-5-5',
      fetchStats: async () => '$0.01',
    });
    assert.equal(telem.jsonlPathFound, jsonl);
    assert.equal(telem.contextUsed, 18_000);
    assert.equal(telem.contextSize, 1_000_000);
    assert.equal(telem.contextPct, 1.8);
    assert.equal(telem.cost, '$0.01');
  } finally {
    if (prev === undefined) delete process.env.AUGMENT_CACHE_DIR;
    else process.env.AUGMENT_CACHE_DIR = prev;
    fs.rmSync(root, { recursive: true, force: true });
    clearSessionTelemetryCaches();
  }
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
