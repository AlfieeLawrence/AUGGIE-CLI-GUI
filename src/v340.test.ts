import assert from 'node:assert/strict';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import test, { describe } from 'node:test';
import {
  BotRegistry,
  loadBotTemplates,
  parseBotConfig,
  serializeBotConfig,
  type BotConfig,
} from './botRegistry';
import {
  parseDelegationDirective,
  stripDelegationDirectives,
} from './botDelegationDirective';
import { filterHistoryThreads } from './historyUi';
import { botAccessBlockReason } from './permissionPolicy';

const root = path.resolve(__dirname, '..');
const read = (file: string) => fs.readFileSync(path.join(root, file), 'utf8');

function tmpHome(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'bot340-home-'));
}

function baseBot(overrides: Partial<BotConfig> = {}): BotConfig {
  return {
    id: 'test-bot',
    name: 'Test Bot',
    scope: 'global',
    access: 'full_workspace',
    defaultMode: 'interactive_plus',
    notifyOnComplete: true,
    allowDelegation: true,
    ...overrides,
  };
}

describe('v3.4.0 — bot self-delegation directive', () => {
  test('parseDelegationDirective reads bot:/task: kv fence', () => {
    const text = [
      'I found the flaky test. Handing the DB side to the analyst.',
      '',
      '```bot-delegate',
      'bot: Data Analyst',
      'task: Query the orders table for the last 24h and summarize anomalies.',
      '```',
      '',
      'Done on my end.',
    ].join('\n');
    const d = parseDelegationDirective(text);
    assert.ok(d);
    assert.equal(d!.botName, 'Data Analyst');
    assert.match(d!.task, /orders table/);
  });

  test('parseDelegationDirective falls back to first-line name', () => {
    const text = '```bot-delegate\nSecurity Bot\nCheck src/auth for token leaks.\n```';
    const d = parseDelegationDirective(text);
    assert.ok(d);
    assert.equal(d!.botName, 'Security Bot');
    assert.match(d!.task, /token leaks/);
  });

  test('parseDelegationDirective returns undefined without a fence', () => {
    assert.equal(parseDelegationDirective('just a normal reply'), undefined);
    assert.equal(parseDelegationDirective(''), undefined);
    assert.equal(parseDelegationDirective(undefined), undefined);
    // other fences must not match
    assert.equal(parseDelegationDirective('```json\n{"a":1}\n```'), undefined);
  });

  test('stripDelegationDirectives removes the fence but keeps prose', () => {
    const text = 'Before.\n\n```bot-delegate\nbot: X\ntask: Y\n```\n\nAfter.';
    const stripped = stripDelegationDirectives(text);
    assert.ok(!stripped.includes('bot-delegate'));
    assert.match(stripped, /Before\./);
    assert.match(stripped, /After\./);
  });
});

describe('v3.4.0 — BotConfig.skills', () => {
  test('parseBotConfig round-trips skills', () => {
    const bot = baseBot({ skills: ['code-review', 'docs-writer'] });
    const json = serializeBotConfig(bot);
    const parsed = parseBotConfig(JSON.parse(json));
    assert.ok(parsed);
    assert.deepEqual(parsed!.skills, ['code-review', 'docs-writer']);
  });

  test('parseBotConfig drops empty/invalid skills entries', () => {
    const parsed = parseBotConfig({
      id: 'b',
      name: 'B',
      skills: ['ok', '', 42, '  ', 'also-ok'],
    });
    assert.ok(parsed);
    // normalizeStringList coerces scalars to strings and drops blanks
    assert.deepEqual(parsed!.skills, ['ok', '42', 'also-ok']);
  });

  test('serializeBotConfig omits skills when empty', () => {
    const json = serializeBotConfig(baseBot());
    assert.ok(!json.includes('skills'));
  });

  test('createFromTemplate inherits template skills and allows override', () => {
    const home = tmpHome();
    const registry = new BotRegistry({ homeDir: home });
    const templates = loadBotTemplates(path.join(root, 'resources', 'bots', 'templates.json'));
    assert.ok(templates.length > 0);
    const withSkills = {
      ...templates[0]!,
      skills: ['template-skill'],
    };
    const bot = registry.createFromTemplate(withSkills, { name: 'Skilled Bot' });
    assert.deepEqual(bot.skills, ['template-skill']);
    const overridden = registry.createFromTemplate(withSkills, {
      name: 'Other Bot',
      skills: ['override-skill'],
    });
    assert.deepEqual(overridden.skills, ['override-skill']);
  });
});

describe('v3.4.0 — read_only bots vs MCP tools', () => {
  const policy = { access: 'read_only' as const };

  test('blocks remote/untrusted MCP tools for read_only bots', () => {
    const blocked = botAccessBlockReason({
      policy,
      kind: 'mcp',
      toolName: 'mcp__github__create_issue',
      title: 'Create issue',
      mcpServer: 'github',
      mcpTool: 'create_issue',
    });
    assert.ok(blocked);
    assert.match(blocked!, /read-only/);
  });

  test('blocks mutating local MCP tools for read_only bots', () => {
    const blocked = botAccessBlockReason({
      policy,
      kind: 'mcp',
      toolName: 'execute_sql_local',
      title: 'Run SQL',
      mcpServer: 'db_local',
      mcpTool: 'execute_sql_local',
      rawInput: { sql: 'DELETE FROM users' },
    });
    assert.ok(blocked);
  });

  test('allows proven read-only local MCP tools for read_only bots', () => {
    assert.equal(
      botAccessBlockReason({
        policy,
        kind: 'mcp',
        toolName: 'search_objects_local',
        title: 'Search schema',
        mcpServer: 'db_local',
        mcpTool: 'search_objects_local',
      }),
      undefined,
    );
    assert.equal(
      botAccessBlockReason({
        policy,
        kind: 'mcp',
        toolName: 'execute_sql_local',
        title: 'Run SQL',
        mcpServer: 'db_local',
        mcpTool: 'execute_sql_local',
        rawInput: { sql: 'SELECT * FROM users LIMIT 10' },
      }),
      undefined,
    );
  });
});

describe('v3.4.0 — history bot badge & filter', () => {
  const threads = [
    {
      id: 't1',
      title: 'Audit the diff',
      updatedAt: '2025-12-01T00:00:00Z',
      messages: [{ role: 'user', text: 'hi' }],
      botId: 'security-bot',
      botName: 'Security Bot',
    },
    {
      id: 't2',
      title: 'Fix login loop',
      updatedAt: '2025-12-01T00:00:00Z',
      messages: [{ role: 'user', text: 'hi' }],
    },
  ];

  test('filterHistoryThreads matches bot name and bot:<id>', () => {
    assert.equal(filterHistoryThreads(threads, 'security').length, 1);
    assert.equal(filterHistoryThreads(threads, 'bot:security-bot').length, 1);
    assert.equal(filterHistoryThreads(threads, 'login').length, 1);
    assert.equal(filterHistoryThreads(threads, '').length, 2);
  });
});

describe('v3.4.0 — wiring assertions', () => {
  test('webview strips delegation fences before markdown render', () => {
    const src = read('webview/main.ts');
    assert.ok(src.includes('stripDelegationDirectives'));
    assert.ok(src.includes('botDelegationDirective'));
  });

  test('provider generates delegation rule + parses directive after turns', () => {
    const src = read('src/chatViewProvider.ts');
    assert.ok(src.includes('botDelegationRulePath'));
    assert.ok(src.includes('maybeOfferBotDelegation'));
    assert.ok(src.includes('parseDelegationDirective'));
  });

  test('bot profile header + tinted glyphs exist in webview', () => {
    const src = read('webview/main.ts');
    assert.ok(src.includes('renderBotProfile'));
    assert.ok(src.includes('botGlyphEl'));
    assert.ok(src.includes('--bot-hue'));
    const css = read('webview/styles.css');
    assert.ok(css.includes('.bot-profile'));
    assert.ok(css.includes('.transcript.bot-thread'));
  });

  test('delegation results return to the calling bot, streak-capped', () => {
    const src = read('src/chatViewProvider.ts');
    assert.ok(src.includes('delegationReturnTo'));
    assert.ok(src.includes('maybeReturnDelegationResult'));
    assert.ok(src.includes('BOT_DELEGATION_RETURN_MAX'));
    assert.ok(src.includes('delegationInternal'));
    const state = read('src/tabSession.ts');
    assert.ok(state.includes('delegationReturnStreak'));
    const del = read('src/botDelegation.ts');
    assert.ok(del.includes('BOT_DELEGATION_RETURN_MAX'));
  });
});
