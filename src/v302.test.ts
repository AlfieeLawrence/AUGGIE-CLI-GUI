import assert from 'node:assert/strict';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import test, { describe } from 'node:test';
import { parseCliJson, pendingCliStdoutFiles, runAuggie } from './cli';
import {
  buildModelRegistry,
  guideMatchStats,
  heuristicTier,
  parseModelsGuide,
  renderRegistryMarkdown,
} from './modelRegistry';
import {
  AUGGIE_VIEW_SCHEME,
  AUTO_TIERS_VIEW_PATH,
  AuggieViewDocumentProvider,
  STARTUP_DIAGNOSTICS_VIEW_PATH,
  type ViewUri,
} from './auggieViewDocuments';

const root = path.resolve(__dirname, '..');
const read = (file: string) => fs.readFileSync(path.join(root, file), 'utf8');

function stdoutTempFiles(): string[] {
  return fs.readdirSync(os.tmpdir()).filter((name) => name.startsWith(`auggie-cli-stdout-${process.pid}-`));
}

describe('v3.0.2 CLI stdout capture through a temporary file', () => {
  test('reads more than 100 KB from a child that writes and exits immediately', async () => {
    const before = new Set(stdoutTempFiles());
    const script =
      "const rows = Array.from({length: 1800}, (_, i) => ({id: 'session-' + i, title: 'Session title '.repeat(6)}));" +
      "process.stdout.write(JSON.stringify(rows));" +
      'process.exit(0);';
    const result = await runAuggie(['-e', script], { auggiePath: 'node', timeoutMs: 20_000 });
    assert.equal(result.code, 0);
    assert.ok(Buffer.byteLength(result.stdout) > 100 * 1024, `only ${result.stdout.length} characters`);
    const parsed = parseCliJson(result.stdout);
    assert.equal(parsed.ok, true);
    if (parsed.ok) assert.equal((parsed.value as unknown[]).length, 1800);
    assert.deepEqual(pendingCliStdoutFiles(), []);
    assert.deepEqual(stdoutTempFiles().filter((name) => !before.has(name)), []);
  });

  test('stdout goes to a file descriptor and the file is removed on timeout and errors', () => {
    const cli = read('src/cli.ts');
    assert.match(cli, /os\.tmpdir\(\)/);
    assert.match(cli, /fs\.openSync\(tmpFile, 'w'\)/);
    assert.match(cli, /stdio: \['ignore', fd, 'pipe'\]/);
    assert.match(cli, /fs\.unlinkSync\(tmpFile\)/);
    assert.match(cli, /child\.on\('close'/);
  });

  test('removes the temporary file when the command cannot start', async () => {
    const before = new Set(stdoutTempFiles());
    const result = await runAuggie([], { auggiePath: 'auggie-missing-executable-for-test', timeoutMs: 5_000 });
    assert.equal(result.code, 1);
    assert.deepEqual(pendingCliStdoutFiles(), []);
    assert.deepEqual(stdoutTempFiles().filter((name) => !before.has(name)), []);
  });

  test('keeps preamble trimming and concise JSON errors', () => {
    const parsed = parseCliJson('Warning: new version\n[{"id":"a"}]');
    assert.equal(parsed.ok, true);
    const bad = parseCliJson('[{"id": "cut');
    assert.equal(bad.ok, false);
  });
});

function guideMarkdown(json: unknown): string {
  return `# Models\n\n\`\`\`json auggie-auto-registry\n${JSON.stringify(json, null, 2)}\n\`\`\`\n`;
}

describe('v3.0.2 models guide matching', () => {
  test('bare guide IDs match augment/<id> ACP models with source guide', () => {
    const parsed = parseModelsGuide(guideMarkdown({
      schemaVersion: 1,
      models: {
        'gpt-6-luna': { tier: 'T0' },
        'augment/gpt-6-1-terra': { tier: 'T1' },
        'gemini-3.1-pro-preview': { Tier: 'T2' },
      },
    }));
    assert.ok(parsed.guide);
    const registry = buildModelRegistry({
      liveModels: [
        { id: 'augment/gpt-6-luna' },
        { id: 'augment/gpt-6-1-terra' },
        { id: 'augment/gemini-3-1-pro-preview' },
      ],
      guide: parsed.guide,
    });
    for (const model of registry) assert.equal(model.source, 'guide', model.acpValue);
    assert.equal(registry.find((m) => m.normalizedId === 'gemini-3-1-pro-preview')?.tier, 'T2');
    assert.equal(registry.find((m) => m.normalizedId === 'gpt-6-luna')?.acpValue, 'augment/gpt-6-luna');
    assert.deepEqual(guideMatchStats(parsed.guide, registry), { matched: 3, unmatched: 0, guideEntries: 3 });
  });

  test('array-format guide entries and field aliases are accepted', () => {
    const parsed = parseModelsGuide(guideMarkdown({
      schemaVersion: 1,
      models: [
        { id: 'gpt-6-luna', tier: 't0', rank_in_tier: 1 },
        { modelId: 'augment/claude-opus-5-5', Tier: 'T3', input_per_1m: 5 },
      ],
    }));
    assert.ok(parsed.guide, parsed.warning);
    assert.equal(parsed.guide!.models['gpt-6-luna'].tier, 'T0');
    assert.equal(parsed.guide!.models['gpt-6-luna'].rankInTier, 1);
    assert.equal(parsed.guide!.models['claude-opus-5-5'].tier, 'T3');
    assert.equal(parsed.guide!.models['claude-opus-5-5'].inputPer1M, 5);
  });

  test('/models warns when no live model matches the guide', () => {
    const parsed = parseModelsGuide(guideMarkdown({
      schemaVersion: 1,
      models: { 'some-other-model': { tier: 'T1' } },
    }));
    const registry = buildModelRegistry({ liveModels: [{ id: 'augment/gpt-6-luna' }], guide: parsed.guide });
    const markdown = renderRegistryMarkdown({
      models: registry,
      guideLoaded: true,
      guidePath: '~/.augment/models-guide.md',
      guideMatches: guideMatchStats(parsed.guide, registry),
    });
    const thirdLine = markdown.split('\n')[2];
    assert.match(thirdLine, /warning: ~\/\.augment\/models-guide\.md loaded, but 0 live models matched/);
    assert.doesNotMatch(markdown, /loaded successfully/);
  });

  test('/models reports the guide path and match counts on line 3', () => {
    const parsed = parseModelsGuide(guideMarkdown({ schemaVersion: 1, models: { 'gpt-6-luna': { tier: 'T0' } } }));
    const registry = buildModelRegistry({
      liveModels: [{ id: 'augment/gpt-6-luna' }, { id: 'augment/gpt-6-1-terra' }],
      guide: parsed.guide,
    });
    const markdown = renderRegistryMarkdown({
      models: registry,
      guideLoaded: true,
      guidePath: '~/.augment/models-guide.md',
      guideMatches: guideMatchStats(parsed.guide, registry),
    });
    assert.equal(markdown.split('\n')[2], 'models-guide.md: loaded: ~/.augment/models-guide.md (1 matched, 1 unmatched)');
    assert.match(markdown, /\/open-config/);
    assert.match(markdown, /\/refresh-models/);
  });

  test('gemini-3-1-pro-preview is T2 under heuristics', () => {
    assert.equal(heuristicTier('gemini-3-1-pro-preview'), 'T2');
    assert.equal(heuristicTier('augment/gemini-3-1-pro-preview'), 'T2');
    assert.equal(heuristicTier('kimi-k3p1-pro'), 'T2');
    for (const id of ['gpt-6-luna', 'claude-haiku-5-5', 'gemini-3-8-flash', 'gemini-4-carbon', 'gemini-4-neon', 'gemini-helium']) {
      assert.equal(heuristicTier(id), 'T0', id);
    }
  });

  test('refresh prompt uses the registry schema and does not exclude grok', () => {
    const prompt = read('resources/prompts/update-models-guide.md');
    assert.ok(prompt.includes('```json auggie-auto-registry'));
    assert.match(prompt, /bare model ID/);
    assert.doesNotMatch(prompt, /`grok-\*`, and unrecognized/);
    assert.match(prompt, /do not exclude them by name/);
  });
});

class FakeEmitter<T> {
  private listeners: Array<(value: T) => unknown> = [];
  readonly fired: T[] = [];
  disposed = false;
  readonly event = (listener: (value: T) => unknown) => {
    this.listeners.push(listener);
    return { dispose: () => { this.listeners = this.listeners.filter((l) => l !== listener); } };
  };
  fire(value: T): void {
    this.fired.push(value);
    this.listeners.forEach((listener) => listener(value));
  }
  dispose(): void {
    this.disposed = true;
  }
}

function fakeUri(parts: { scheme: string; path: string }): ViewUri {
  return { ...parts, toString: () => `${parts.scheme}:${parts.path}` };
}

describe('v3.0.2 read-only virtual documents', () => {
  test('/models and /diagnostics use auggie-view URIs and refresh in place', () => {
    const emitter = new FakeEmitter<ViewUri>();
    const provider = new AuggieViewDocumentProvider(emitter, fakeUri);
    const tiers = provider.setContent(AUTO_TIERS_VIEW_PATH, '# Auggie Auto Tiers\n');
    assert.equal(tiers.toString(), 'auggie-view:/Auggie Auto Tiers.md');
    assert.equal(provider.provideTextDocumentContent(tiers), '# Auggie Auto Tiers\n');

    provider.setContent(AUTO_TIERS_VIEW_PATH, '# Updated\n');
    assert.equal(provider.provideTextDocumentContent(tiers), '# Updated\n');
    assert.equal(emitter.fired.length, 2);
    assert.ok(emitter.fired.every((uri) => uri.toString() === 'auggie-view:/Auggie Auto Tiers.md'));

    const diagnostics = provider.setContent(STARTUP_DIAGNOSTICS_VIEW_PATH, '{}');
    assert.equal(diagnostics.toString(), 'auggie-view:/Auggie Startup Diagnostics.json');
    assert.equal(AUGGIE_VIEW_SCHEME, 'auggie-view');

    provider.dispose();
    assert.equal(emitter.disposed, true);
    assert.equal(provider.provideTextDocumentContent(tiers), '');
  });

  test('extension registers the provider and generated views avoid untitled documents', () => {
    const extension = read('src/extension.ts');
    assert.match(extension, /registerTextDocumentContentProvider\(AUGGIE_VIEW_SCHEME, viewDocuments\)/);
    const host = read('src/chatViewProvider.ts');
    assert.match(host, /await this\.openAuggieView\(AUTO_TIERS_VIEW_PATH, markdown, 'markdown'\)/);
    assert.match(host, /await this\.openAuggieView\(STARTUP_DIAGNOSTICS_VIEW_PATH, pretty, 'json'\)/);
    const inspect = host.slice(host.indexOf('async inspectAutoTiers()'), host.indexOf('async refreshModelsGuide('));
    assert.doesNotMatch(inspect, /openTextDocument\(\{ content/);
  });
});
