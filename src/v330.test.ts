import assert from 'node:assert/strict';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import test, { describe } from 'node:test';
import {
  BotRegistry,
  botGlobalDir,
  botWorkspaceDir,
  defaultBotIdForName,
  loadBotTemplates,
  normalizeWorkspacePath,
  parseBotConfig,
  sanitizeBotId,
  serializeBotConfig,
  type BotConfig,
  type BotTemplate,
} from './botRegistry';
import {
  BOT_DELEGATION_MAX_HOPS,
  buildHandoffMessage,
  canDelegate,
  clipHandoffSummary,
  eligibleDelegationTargets,
  findBotByNameOrId,
  parseBotMention,
} from './botDelegation';
import {
  botAccessBlockReason,
  botPatternToRegExp,
  isBotFileMutation,
  isBotShellTool,
  pathMatchesBotPatterns,
} from './permissionPolicy';
import { buildAuggieAcpArgs, readOnlyToolsArg } from './auggieArgs';

const root = path.resolve(__dirname, '..');
const read = (file: string) => fs.readFileSync(path.join(root, file), 'utf8');

function tmpHome(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'bot-home-'));
}

function tmpWorkspace(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bot-ws-'));
  fs.mkdirSync(path.join(dir, 'docs'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
  return dir;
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

describe('v3.3.0 botRegistry', () => {
  test('sanitizeBotId + defaultBotIdForName produce safe ids', () => {
    assert.equal(sanitizeBotId('My Cool Bot!'), 'my-cool-bot');
    assert.equal(sanitizeBotId('  '), '');
    assert.equal(sanitizeBotId('a'.repeat(100)).length <= 64, true);
    assert.match(defaultBotIdForName('QA Engineer'), /^[a-z0-9][a-z0-9._-]*$/);
  });

  test('parseBotConfig validates + defaults', () => {
    const parsed = parseBotConfig({ id: 'B1', name: 'Bot One', access: 'bogus', scope: 'nope' });
    assert.ok(parsed);
    assert.equal(parsed!.access, 'full_workspace');
    assert.equal(parsed!.scope, 'global');
    assert.equal(parsed!.notifyOnComplete, true);
    assert.equal(parsed!.allowDelegation, true);
    assert.equal(parseBotConfig({ name: 'no id' }), undefined);
    assert.equal(parseBotConfig(null), undefined);
  });

  test('serialize → parse round-trips', () => {
    const bot = baseBot({
      role: 'Reviewer',
      allowedPaths: ['docs/**'],
      lastSessionId: 'sess-9',
      defaultAutoTier: 'auto_max',
    });
    const reparsed = parseBotConfig(JSON.parse(serializeBotConfig(bot)));
    assert.ok(reparsed);
    assert.equal(reparsed!.lastSessionId, 'sess-9');
    assert.deepEqual(reparsed!.allowedPaths, ['docs/**']);
    assert.equal(reparsed!.defaultAutoTier, 'auto_max');
  });

  test('createFromTemplate writes bot.json + rules.md under global dir', () => {
    const home = tmpHome();
    const ws = tmpWorkspace();
    const reg = new BotRegistry({ homeDir: home, workspaceRoot: ws });
    const template: BotTemplate = {
      id: 'researcher',
      name: 'Researcher',
      role: 'Reads and briefs',
      access: 'read_only',
      defaultMode: 'interactive_plus',
      rulesMarkdown: '# Researcher\nStay factual.\n',
    };
    const bot = reg.createFromTemplate(template);
    assert.equal(bot.origin, 'global');
    assert.equal(bot.access, 'read_only');
    const dir = botGlobalDir(home);
    assert.ok(fs.existsSync(path.join(dir, bot.id, 'bot.json')));
    assert.ok(fs.existsSync(path.join(dir, bot.id, 'rules.md')));
    assert.equal(fs.readFileSync(path.join(dir, bot.id, 'rules.md'), 'utf8'), template.rulesMarkdown);
    assert.ok(reg.get(bot.id));
  });

  test('bundled templates.json loads 13 starter templates', () => {
    const templates = loadBotTemplates(path.join(root, 'resources', 'bots', 'templates.json'));
    assert.equal(templates.length, 13);
    const names = templates.map((t) => t.name);
    for (const expected of [
      'Start from Scratch',
      'Product Engineer',
      'Security Bot',
      'Technical Writer',
      'Import Existing Rules…',
    ]) {
      assert.ok(names.includes(expected), `missing template ${expected}`);
    }
    const techWriter = templates.find((t) => t.id === 'tech-writer');
    assert.equal(techWriter?.access, 'subpaths');
    assert.ok(techWriter?.allowedPaths?.length);
  });

  test('workspace bot overrides global bot on id collision', () => {
    const home = tmpHome();
    const ws = tmpWorkspace();
    const reg = new BotRegistry({ homeDir: home, workspaceRoot: ws });
    const global = reg.save(baseBot({ id: 'dup', name: 'Global Dup', role: 'global' }), '# g\n', 'global');
    assert.equal(global.origin, 'global');
    const local = reg.save(baseBot({ id: 'dup', name: 'Workspace Dup', role: 'workspace' }), '# w\n', 'workspace');
    assert.equal(local.origin, 'workspace');
    const loaded = reg.get('dup');
    assert.equal(loaded?.origin, 'workspace');
    assert.equal(loaded?.name, 'Workspace Dup');
    assert.equal(loaded?.dir, path.join(botWorkspaceDir(ws), 'dup'));
    // rules.md resolves to the workspace copy
    assert.equal(reg.rulesPathFor(loaded!), path.join(botWorkspaceDir(ws), 'dup', 'rules.md'));
  });

  test('workspace-scoped bots are gated to allowedWorkspaces', () => {
    const home = tmpHome();
    const wsA = tmpWorkspace();
    const wsB = tmpWorkspace();
    const reg = new BotRegistry({ homeDir: home, workspaceRoot: wsA });
    const bot = reg.save(
      baseBot({
        id: 'ws-only',
        name: 'WS Only',
        scope: 'workspaces',
        allowedWorkspaces: [normalizeWorkspacePath(wsA)],
      }),
      '# ws\n',
      'workspace',
    );
    assert.equal(reg.isAllowedInWorkspace(bot, wsA), true);
    assert.equal(reg.isAllowedInWorkspace(bot, wsB), false);
    // global-scope bot is allowed everywhere
    const global = reg.save(baseBot({ id: 'anywhere' }), undefined, 'global');
    assert.equal(reg.isAllowedInWorkspace(global, wsB), true);
    // workspaces scope with no allowedWorkspaces fails closed
    const empty = baseBot({ id: 'empty', scope: 'workspaces', allowedWorkspaces: [] });
    assert.equal(reg.isAllowedInWorkspace(empty, wsA), false);
  });

  test('lastSessionId persists across reload', () => {
    const home = tmpHome();
    const ws = tmpWorkspace();
    const reg = new BotRegistry({ homeDir: home, workspaceRoot: ws });
    const bot = reg.save(baseBot({ id: 'sess-bot' }), '# s\n', 'global');
    reg.setLastSessionId(bot.id, 'native-session-42');
    const reloaded = new BotRegistry({ homeDir: home, workspaceRoot: ws });
    assert.equal(reloaded.get('sess-bot')?.lastSessionId, 'native-session-42');
    reg.setLastSessionId('sess-bot', undefined);
    assert.equal(reg.get('sess-bot')?.lastSessionId, undefined);
  });

  test('corrupt bot.json is skipped, never crashes', () => {
    const home = tmpHome();
    const ws = tmpWorkspace();
    const dir = path.join(botGlobalDir(home), 'broken');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'bot.json'), '{not json', 'utf8');
    const reg = new BotRegistry({ homeDir: home, workspaceRoot: ws });
    assert.equal(reg.get('broken'), undefined);
    assert.equal(reg.list().length, 0);
  });
});

describe('v3.3.0 bot access enforcement (permissionPolicy + auggieArgs)', () => {
  test('read_only blocks file mutations and shell, allows reads', () => {
    const policy = { access: 'read_only' as const };
    const root = tmpWorkspace();
    assert.ok(
      botAccessBlockReason({
        policy,
        kind: 'edit',
        toolName: 'edit',
        title: 'Edit file',
        filePath: path.join(root, 'src', 'a.ts'),
        workspaceRoot: root,
      }),
    );
    assert.ok(
      botAccessBlockReason({
        policy,
        kind: 'bash',
        toolName: 'bash',
        title: 'Run command',
        workspaceRoot: root,
      }),
    );
    assert.equal(
      botAccessBlockReason({
        policy,
        kind: 'read',
        toolName: 'read',
        title: 'Read file',
        filePath: path.join(root, 'src', 'a.ts'),
        workspaceRoot: root,
      }),
      undefined,
    );
  });

  test('subpaths allows writes inside docs/**, rejects outside', () => {
    const root = tmpWorkspace();
    const policy = { access: 'subpaths' as const, allowedPaths: ['docs/**'] };
    assert.equal(
      botAccessBlockReason({
        policy,
        kind: 'edit',
        toolName: 'edit',
        title: 'Edit docs/guide.md',
        filePath: path.join(root, 'docs', 'guide.md'),
        workspaceRoot: root,
      }),
      undefined,
    );
    const blocked = botAccessBlockReason({
      policy,
      kind: 'edit',
      toolName: 'edit',
      title: 'Edit src/app.ts',
      filePath: path.join(root, 'src', 'app.ts'),
      workspaceRoot: root,
    });
    assert.ok(blocked);
    assert.match(blocked!, /outside the allowed paths/);
    // reads are unrestricted for subpaths bots
    assert.equal(
      botAccessBlockReason({
        policy,
        kind: 'read',
        toolName: 'read',
        title: 'Read src/app.ts',
        filePath: path.join(root, 'src', 'app.ts'),
        workspaceRoot: root,
      }),
      undefined,
    );
    // shell can't be path-verified → fail closed for subpaths bots
    assert.ok(
      botAccessBlockReason({
        policy,
        kind: 'bash',
        toolName: 'bash',
        title: 'Run npm run docs:build',
        workspaceRoot: root,
      }),
    );
  });

  test('subpaths fails closed on symlink escape outside allowed paths', () => {
    const root = tmpWorkspace();
    const outside = tmpWorkspace();
    const link = path.join(root, 'docs', 'escape.md');
    const target = path.join(outside, 'secret.md');
    fs.writeFileSync(target, 'secret', 'utf8');
    try {
      fs.symlinkSync(target, link);
    } catch {
      // Windows without symlink privilege — skip assertion gracefully
      return;
    }
    const policy = { access: 'subpaths' as const, allowedPaths: ['docs/**'] };
    // realpath resolves docs/escape.md → outside/secret.md which is outside docs/**
    const blocked = botAccessBlockReason({
      policy,
      kind: 'write',
      toolName: 'write',
      title: 'Write docs/escape.md',
      filePath: link,
      workspaceRoot: root,
    });
    assert.ok(blocked, 'symlink escape must be denied');
  });

  test('glob patterns: ** crosses separators, basename match for *.md', () => {
    assert.ok(botPatternToRegExp('docs/**').test('docs/a/b/c.md'));
    assert.ok(!botPatternToRegExp('docs/**').test('src/docs/a.md'));
    const root = tmpWorkspace();
    assert.equal(pathMatchesBotPatterns('docs/x.md', root, ['docs/**']), true);
    assert.equal(pathMatchesBotPatterns('src/x.md', root, ['docs/**']), false);
    assert.equal(pathMatchesBotPatterns('README.md', root, ['*.md']), true);
    assert.equal(pathMatchesBotPatterns('docs/guide.md', root, ['*.md']), true);
    assert.equal(pathMatchesBotPatterns('src/a.ts', root, []), false);
  });

  test('tool classifiers distinguish mutations from reads', () => {
    assert.equal(isBotFileMutation('edit', 'edit'), true);
    assert.equal(isBotFileMutation('write', 'write_file'), true);
    assert.equal(isBotFileMutation('read', 'read'), false);
    assert.equal(isBotShellTool('bash', 'bash', 'Run npm test'), true);
    assert.equal(isBotShellTool('execute', 'run_command', 'Execute'), true);
    assert.equal(isBotShellTool('read', 'read', 'Read file'), false);
  });

  test('auggieArgs injects bot rules via repeatable --rule alongside plan rule', () => {
    const args = buildAuggieAcpArgs({
      workspaceRoot: 'C:\\ws',
      extraRules: ['C:\\bots\\mybot\\rules.md'],
      planMode: true,
      planRulePath: 'C:\\ext\\resources\\rules\\plan-mode.md',
    });
    const ruleFlags = args
      .map((a, i) => (a === '--rule' ? args[i + 1] : undefined))
      .filter(Boolean);
    assert.deepEqual(ruleFlags, [
      'C:\\bots\\mybot\\rules.md',
      'C:\\ext\\resources\\rules\\plan-mode.md',
    ]);
    // worktree + read-only tools compose for worktree/read_only bots
    const wtArgs = buildAuggieAcpArgs({
      workspaceRoot: 'C:\\ws',
      worktree: 'bot-security-bot',
      tools: readOnlyToolsArg(),
    });
    assert.ok(wtArgs.includes('--worktree'));
    assert.ok(wtArgs.includes('bot-security-bot'));
    assert.ok(wtArgs.includes('--tools'));
  });
});

describe('v3.3.0 bot delegation (1-hop cap)', () => {
  const botA = { id: 'a', name: 'Bot A', allowDelegation: true };
  const botB = { id: 'b', name: 'Bot B', allowDelegation: true };
  const botC = { id: 'c', name: 'Bot C', allowDelegation: false };

  test('parseBotMention extracts @bot:<name> <task>', () => {
    assert.deepEqual(parseBotMention('@bot:researcher find the auth flow'), {
      botName: 'researcher',
      task: 'find the auth flow',
    });
    assert.deepEqual(parseBotMention('@bot:QA'), { botName: 'QA', task: '' });
    assert.equal(parseBotMention('hello @bot:x mid-text'), undefined);
    assert.equal(parseBotMention(''), undefined);
  });

  test('canDelegate: user handoffs always ok; bot callers capped at maxHops=1', () => {
    assert.equal(BOT_DELEGATION_MAX_HOPS, 1);
    // user → bot: always allowed
    assert.equal(canDelegate({ callerIsBot: false, callerHopDepth: 0, target: botA }).ok, true);
    // bot hop 0 → bot: allowed
    assert.equal(
      canDelegate({ callerIsBot: true, callerHopDepth: 0, target: botB }).ok,
      true,
    );
    // bot hop 1 → bot: REJECTED (no recursive loops)
    const blocked = canDelegate({
      callerIsBot: true,
      callerHopDepth: 1,
      target: botB,
    });
    assert.equal(blocked.ok, false);
    assert.match(blocked.reason!, /depth limit/);
    // user-initiated handoff ignores target.allowDelegation (1-click always available)
    assert.equal(
      canDelegate({ callerIsBot: false, callerHopDepth: 0, target: botC }).ok,
      true,
    );
  });

  test('canDelegate honors allowDelegation=false on bot-initiated calls', () => {
    const noDel = canDelegate({
      callerIsBot: true,
      callerAllowDelegation: false,
      callerHopDepth: 0,
      target: botB,
    });
    assert.equal(noDel.ok, false);
    assert.match(noDel.reason!, /does not allow delegation/);
    const targetNo = canDelegate({
      callerIsBot: true,
      callerHopDepth: 0,
      target: botC,
    });
    assert.equal(targetNo.ok, false);
    assert.match(targetNo.reason!, /does not accept delegation/);
    const disabled = canDelegate({
      callerIsBot: false,
      callerHopDepth: 0,
      target: botA,
      targetEnabled: false,
    });
    assert.equal(disabled.ok, false);
  });

  test('findBotByNameOrId resolves id, exact name, partial name', () => {
    const bots = [botA, botB, { id: 'sec', name: 'Security Bot' }];
    assert.equal(findBotByNameOrId(bots, 'b')?.id, 'b');
    assert.equal(findBotByNameOrId(bots, 'security bot')?.id, 'sec');
    assert.equal(findBotByNameOrId(bots, 'secur')?.id, 'sec');
    assert.equal(findBotByNameOrId(bots, 'nope'), undefined);
  });

  test('buildHandoffMessage pre-fills summary, files, worktree — editable downstream', () => {
    const msg = buildHandoffMessage(botB, {
      fromName: 'Product Engineer',
      summary: 'Implemented the retry logic in src/net.ts.',
      changedFiles: ['src/net.ts', 'src/net.test.ts'],
      worktree: 'bot-product-engineer',
    });
    assert.match(msg, /Handoff from Product Engineer:/);
    assert.match(msg, /retry logic/);
    assert.match(msg, /Changed files: src\/net\.ts, src\/net\.test\.ts/);
    assert.match(msg, /Worktree: bot-product-engineer/);
    assert.match(msg, /continue from here as Bot B/);
    // long summaries clip to one block
    const long = clipHandoffSummary('x'.repeat(5000));
    assert.ok(long.length <= 1200);
    assert.ok(long.endsWith('…'));
  });

  test('eligibleDelegationTargets filters by workspace gating', () => {
    const ws = tmpWorkspace();
    const other = tmpWorkspace();
    const bots = [
      baseBot({ id: 'g', name: 'Global' }),
      baseBot({
        id: 'w',
        name: 'WS Bot',
        scope: 'workspaces',
        allowedWorkspaces: [normalizeWorkspacePath(ws)],
      }),
    ];
    const allowAll = () => true;
    const inWs = eligibleDelegationTargets(bots, ws, allowAll);
    assert.equal(inWs.length, 2);
    const inOther = eligibleDelegationTargets(bots, other, allowAll);
    assert.deepEqual(inOther.map((b) => b.id), ['g']);
    // registry-level gate can also exclude
    const none = eligibleDelegationTargets(bots, ws, () => false);
    assert.equal(none.length, 0);
  });
});

describe('v3.3.0 wiring assertions', () => {
  const provider = read('src/chatViewProvider.ts');
  const webview = read('webview/main.ts');
  const types = read('src/types.ts');

  test('bot rules.md injected via --rule (extraRules), never prompt mutation', () => {
    assert.match(provider, /rulesPathFor\(bot\)/);
    assert.match(provider, /extraRules/);
    // bot rule appended to extraRules, not concatenated into message text
    assert.doesNotMatch(provider, /rulesMarkdown[\s\S]{0,200}handleSend/);
  });

  test('read_only bots get --tools preset + botAccess policy', () => {
    assert.match(provider, /bot\?\.access === 'read_only'/);
    assert.match(provider, /botAccess:\s*bot/);
    assert.match(read('src/acpTransport.ts'), /botAccessBlockReason/);
  });

  test('worktree bots reuse --worktree slug path', () => {
    assert.match(provider, /worktreeSlugForBot/);
    assert.match(provider, /bot-\$\{bot\.id\}/);
  });

  test('notifyOnComplete + unread badge wiring', () => {
    assert.match(provider, /maybeNotifyBotFinished/);
    assert.match(provider, /botUnreadTabs/);
    assert.match(provider, /Auggie · \$\{bot\.name\} finished/);
    assert.match(provider, /Open Chat/);
    // unread cleared when the bot tab becomes active
    assert.match(provider, /botUnreadTabs\.delete\(id\)/);
    // webview renders unread dot + bots rail section
    assert.match(webview, /bot-unread-dot/);
    assert.match(webview, /renderAgentsRail/);
    assert.match(webview, /botsRailItems/);
  });

  test('handoff + mention + /bot surfaces exist', () => {
    assert.match(webview, /bot:handoff/);
    assert.match(webview, /Hand off…/);
    assert.match(provider, /parseBotMention/);
    assert.match(provider, /openBotPicker/);
    assert.match(provider, /handleBotMention/);
    assert.match(provider, /startBotHandoff/);
    assert.match(provider, /dispatchBotHandoff/);
    assert.match(types, /'bot:open'/);
    assert.match(types, /'bot:handoffSend'/);
    assert.match(types, /BotRailItem/);
  });

  test('templates.json ships under resources/bots and is referenced by vsixignore-safe path', () => {
    assert.ok(fs.existsSync(path.join(root, 'resources', 'bots', 'templates.json')));
    assert.match(provider, /resources\/bots\/templates\.json|resources', 'bots', 'templates\.json/);
    const ignore = read('.vscodeignore');
    assert.match(ignore, /!resources\/\*\*/);
  });
});
