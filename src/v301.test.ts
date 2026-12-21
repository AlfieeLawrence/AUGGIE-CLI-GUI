import assert from 'node:assert/strict';
import * as fs from 'fs';
import * as path from 'path';
import test, { describe } from 'node:test';
import { CLI_OUTPUT_LIMIT_BYTES, parseCliJson, runAuggie } from './cli';
import { computeMcpConfigHash, mcpHashChanged } from './mcpRestart';
import { EMPTY_SESSION_STATS_MESSAGE, formatSessionStatsRows } from './sessionStatsCard';
import { classifyPromptComplexity, displayModelName, tierForProfile } from './autoRouter';
import { buildModelRegistry, heuristicTier, renderRegistryMarkdown } from './modelRegistry';
const root = path.resolve(__dirname, '..');
const read = (file: string) => fs.readFileSync(path.join(root, file), 'utf8');

describe('v3.0.1 cross-tab isolation', () => {
  test('terminal lifecycle stays with the tab that created the command', () => {
    const terminals = read('src/taskTerminal.ts');
    const owner = terminals.slice(
      terminals.indexOf('private tabForRecord('),
      terminals.indexOf('private emitLifecycle('),
    );
    assert.ok(owner.indexOf('this.tabByRecordId.get(id)') < owner.indexOf('tabId ||'));
    assert.match(terminals, /if \(explicit && !this\.tabByRecordId\.has\(id\)\)/);
    assert.match(terminals, /tabId: this\.tabForRecord\(rec\.terminalId, rec\.tabId\),/);
    const transport = read('src/acpTransport.ts');
    assert.match(transport, /announceCommand\(callId, command, this\.options\?\.tabTitle, this\.options\?\.tabId\)/);
    assert.match(read('src/sdkPermissionBridge.ts'), /createAcpTerminal\(\{ \.\.\.params, tabId \}\)/);
  });

  test('webview ignores feed, step, live task, and cost updates for other tabs', () => {
    const ui = read('webview/main.ts');
    assert.match(ui, /case 'stream:chunk':\s*if \(!msg\.threadId \|\| msg\.threadId !== state\.activeThreadId\) break;/);
    assert.match(ui, /case 'step:update': \{\s*if \(!msg\.threadId \|\| msg\.threadId !== state\.activeThreadId\) break;/);
    assert.match(ui, /case 'liveTask:state': \{\s*if \(!msg\.tabId \|\| msg\.tabId !== state\.activeThreadId\) break;/);
    assert.match(ui, /case 'liveTask:chunk': \{\s*if \(!msg\.tabId \|\| msg\.tabId !== state\.activeThreadId\) break;/);
    assert.match(ui, /case 'turn:state':\s*if \(!msg\.activeThreadId \|\| msg\.activeThreadId !== state\.activeThreadId\) break;/);
    assert.match(ui, /case 'session:statsCard': \{\s*if \(!msg\.tabId \|\| msg\.tabId !== state\.activeThreadId\) break;/);
  });

  test('host attributes stall updates to the command owner and keeps usage per tab', () => {
    const host = read('src/chatViewProvider.ts');
    assert.match(host, /setStallHandler\(\(info\) => \{\s*const tabId = info\.tabId;/);
    assert.match(host, /const tabId = \(event\.tabId \|\| ''\)\.trim\(\);/);
    assert.match(host, /usageByTab/);
    assert.match(host, /this\.restoreUsageForTab\(id\)/);
    assert.match(host, /this\.restoreUsageForTab\(draft\.id\)/);
  });

  test('switching to a blank tab clears live tasks, context, and cost', () => {
    const ui = read('webview/main.ts');
    const show = ui.slice(ui.indexOf('const switchingUsageTab'), ui.indexOf("post({ type: 'tab:focus'"));
    assert.match(show, /clearLiveTaskBar\(\)/);
    assert.match(show, /state\.cost = undefined/);
    assert.match(show, /state\.contextPct = undefined/);
  });
});

describe('v3.0.1 session history JSON', () => {
  test('parses session list output larger than 100 KB', () => {
    const sessions = Array.from({ length: 1200 }, (_, index) => ({
      id: `session-${index}-${'x'.repeat(60)}`,
      title: `Session ${index} ${'title '.repeat(8)}`,
    }));
    const json = JSON.stringify(sessions);
    assert.ok(Buffer.byteLength(json) > 100 * 1024);
    const parsed = parseCliJson(`Warning: update available [info]\n`.replace('[info]', '(info)') + json);
    assert.equal(parsed.ok, true);
    if (parsed.ok) assert.equal((parsed.value as unknown[]).length, 1200);
  });

  test('collects large CLI output from a spawned process', async () => {
    const script = "process.stdout.write('[' + Array.from({length: 1500}, (_, i) => JSON.stringify({id: 's' + i, title: 't'.repeat(80)})).join(',') + ']')";
    const result = await runAuggie(['-e', script], { auggiePath: 'node', timeoutMs: 20_000 });
    assert.ok(result.stdout.length > 100 * 1024);
    const parsed = parseCliJson(result.stdout);
    assert.equal(parsed.ok, true);
    if (parsed.ok) assert.equal((parsed.value as unknown[]).length, 1500);
    assert.equal(CLI_OUTPUT_LIMIT_BYTES, 32 * 1024 * 1024);
  });

  test('invalid JSON returns a concise error', () => {
    const parsed = parseCliJson('[{"id": "unterminated');
    assert.equal(parsed.ok, false);
    if (!parsed.ok) assert.match(parsed.error, /Could not read Auggie's JSON output/);
    const history = read('src/chatViewProvider.ts');
    assert.match(history, /Could not open Session History/);
  });
});

describe('v3.0.1 MCP content hash', () => {
  const file = 'C:/Users/me/.augment/settings.json';

  test('formatting and unrelated settings do not change the hash', () => {
    const a = computeMcpConfigHash([{ path: file, kind: 'json', content: '{"theme":"a","mcpServers":{"db":{"command":"x"}}}' }]);
    const b = computeMcpConfigHash([{
      path: file,
      kind: 'json',
      content: '{\n  "mcpServers": {\n    "db": { "command": "x" }\n  },\n  "theme": "b"\n}',
    }]);
    assert.equal(a, b);
    assert.equal(mcpHashChanged(a, b), false);
  });

  test('editing mcpServers changes the hash', () => {
    const a = computeMcpConfigHash([{ path: file, kind: 'json', content: '{"mcpServers":{"db":{"command":"x"}}}' }]);
    const b = computeMcpConfigHash([{ path: file, kind: 'json', content: '{"mcpServers":{"db":{"command":"y"}}}' }]);
    assert.equal(mcpHashChanged(a, b), true);
  });

  test('dismiss and restart accept the current configuration for every tab', () => {
    const host = read('src/chatViewProvider.ts');
    assert.match(host, /if \(!mcpHashChanged\(this\.baselineMcpHash, currentHash\)\)/);
    assert.match(host, /case 'mcp:restartDismiss':\s*this\.acknowledgeMcpConfig\(\);/);
    assert.match(host, /this\.baselineMcpHash = this\.currentMcpHash\(\);\s*this\.clearExternalMcpBannerState\(\);/);
    assert.match(read('webview/main.ts'), /type: 'mcp:restartDismiss'/);
  });
});

describe('v3.0.1 /stats', () => {
  test('blank tab shows the local empty-session message without calling session stats', () => {
    const host = read('src/chatViewProvider.ts');
    const fn = host.slice(host.indexOf('async showSessionStats()'), host.indexOf('async runStartupDiagnostics()'));
    assert.match(fn, /if \(!sessionId \|\| messages\.length === 0\)/);
    const guard = fn.indexOf('EMPTY_SESSION_STATS_MESSAGE');
    const call = fn.indexOf('runAuggie(args');
    assert.ok(guard >= 0 && guard < call);
    assert.match(fn, /\['session', 'stats', sessionId, '--json'\]/);
    assert.doesNotMatch(fn, /this\.activeSessionId/);
    assert.equal(
      EMPTY_SESSION_STATS_MESSAGE,
      'No messages in this tab yet — send a prompt to start tracking session stats.',
    );
  });

  test('stats JSON becomes compact rows', () => {
    const rows = formatSessionStatsRows('12345678-abcd-ef00', {
      messageCount: 3,
      toolCount: 38,
      credits: 1.5,
      createdAt: '2026-12-01T10:00:00Z',
      updatedAt: '2026-12-02T10:00:00Z',
    });
    const labels = rows.map((row) => row.label);
    assert.deepEqual(labels, ['Session ID', 'Messages', 'Tool calls', 'Credits', 'Created', 'Modified']);
    assert.equal(rows[0].value, '12345678');
    assert.equal(rows[1].value, '3');
    assert.equal(rows[2].value, '38');
  });
});

describe('v3.0.1 adaptive Auto routing', () => {
  test('"hi" on Auto Regular routes to T0', () => {
    const complexity = classifyPromptComplexity({ promptText: 'hi' });
    assert.equal(complexity, 'simple');
    assert.equal(tierForProfile('auto:regular', complexity), 'T0');
    assert.equal(tierForProfile('auto:regular', classifyPromptComplexity({ promptText: 'thanks!' })), 'T0');
    assert.equal(tierForProfile('auto:regular', classifyPromptComplexity({ promptText: 'What is the capital of France?' })), 'T0');
  });

  test('single-file edits route to T1', () => {
    assert.equal(
      tierForProfile('auto:regular', classifyPromptComplexity({ promptText: 'Fix the typo in src/cli.ts' })),
      'T1',
    );
  });

  test('complex multi-file, benchmark, and test prompts escalate to T2', () => {
    for (const prompt of [
      'Refactor the authentication flow across multiple files and update the callers',
      'Benchmark the database queries and compare the architecture options',
      'Run the large test suites and debug the failures in the stack trace',
    ]) {
      const complexity = classifyPromptComplexity({ promptText: prompt });
      assert.equal(tierForProfile('auto:regular', complexity), 'T2', prompt);
    }
    assert.equal(tierForProfile('auto:max', 'complex'), 'T3');
  });

  test('grok models are not excluded by default', () => {
    assert.notEqual(heuristicTier('grok-4'), 'excluded');
    assert.equal(heuristicTier('butler_router'), 'excluded');
    assert.equal(heuristicTier('prism-auto'), 'excluded');
    const registry = buildModelRegistry({ liveModels: [{ id: 'augment/grok-4' }] });
    assert.equal(registry[0].filtered, false);
    assert.equal(registry[0].quarantined, false);
  });

  test('/models lists tiers, exclusions, and guide status', () => {
    const markdown = renderRegistryMarkdown({
      models: buildModelRegistry({ liveModels: [{ id: 'augment/grok-4' }, { id: 'augment/gpt-6-luna' }] }),
      guideLoaded: true,
    });
    for (const heading of ['## T0', '## T1', '## T2', '## T3', '## Excluded']) assert.ok(markdown.includes(heading));
    assert.match(markdown, /models-guide\.md: loaded: ~\/\.augment\/models-guide\.md/);
    assert.match(markdown, /grok-4/);
  });

  test('displayed model names drop the augment/ prefix', () => {
    assert.equal(displayModelName('augment/gpt-6-1-terra'), 'gpt-6-1-terra');
    assert.match(read('webview/main.ts'), /replace\(\/\^augment\\\/\/i, ''\)/);
  });
});

describe('v3.0.1 assistant footer and composer styles', () => {
  test('assistant responses have a full-response Copy button beside Retry stronger', () => {
    const ui = read('webview/main.ts');
    assert.match(ui, /'response-copy', 'Copy'/);
    assert.match(ui, /navigator\.clipboard\.writeText\(text\)/);
    assert.match(ui, /type: 'clipboard:write'/);
    assert.match(ui, /'Copied ✓'/);
    assert.match(ui, /node\.dataset\.rawMarkdown = text/);
    assert.match(read('src/chatViewProvider.ts'), /vscode\.env\.clipboard\.writeText\(String\(msg\.text/);
  });

  test('composer focus and narrow footer styles are monochrome and aligned', () => {
    const css = read('webview/styles.css');
    assert.match(css, /\.composer-card textarea:focus,\s*\.composer-card textarea:focus-visible \{\s*outline: none !important;/);
    assert.match(css, /\.flat-select\.status-perm \{\s*flex: 0 0 auto;[^}]*padding-right: 18px;/s);
    assert.match(css, /\.status-strip \.status-telemetry,[^{]*\{[^}]*white-space: nowrap;/);
    assert.match(css, /\.assistant-footer \{[^}]*display: flex;/);
  });
});
