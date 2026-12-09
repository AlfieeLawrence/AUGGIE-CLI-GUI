import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildAuggieAcpArgs,
  buildReadOnlyAcpArgs,
  READ_ONLY_TOOLS,
  readOnlyToolsArg,
} from './auggieArgs';

test('buildAuggieAcpArgs: enable-tool-search, discover, rules/skills/plugins', () => {
  const args = buildAuggieAcpArgs({
    enableToolSearch: true,
    discoverWorkspaces: 'auto',
    extraRules: ['~/.augment/rules/extra.md'],
    extraSkills: ['./skills/foo'],
    pluginDirs: ['./plugins'],
  });
  assert.ok(args.includes('--no-cloud'));
  assert.ok(args.includes('--enable-tool-search'));
  assert.ok(args.includes('--discover-workspaces'));
  assert.deepEqual(
    args.slice(args.indexOf('--rule'), args.indexOf('--rule') + 2),
    ['--rule', '~/.augment/rules/extra.md'],
  );
  assert.ok(args.includes('--skill'));
  assert.ok(args.includes('--plugin-dir'));
});

test('buildAuggieAcpArgs: multi-root --add-workspace skips primary', () => {
  const args = buildAuggieAcpArgs({
    workspaceRoot: 'C:/ws/a',
    additionalWorkspaces: ['C:/ws/a', 'C:/ws/b', 'C:/ws/c'],
  });
  assert.ok(args.includes('--workspace-root'));
  const adds: string[] = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--add-workspace') adds.push(args[i + 1]!);
  }
  assert.deepEqual(adds, ['C:/ws/b', 'C:/ws/c']);
});

test('read-only --tools uses verified built-ins only', () => {
  assert.equal(readOnlyToolsArg(), 'read,grep,find,ls');
  assert.deepEqual([...READ_ONLY_TOOLS], ['read', 'grep', 'find', 'ls']);
  const args = buildReadOnlyAcpArgs({ sessionPath: '/tmp/s.jsonl' });
  assert.ok(args.includes('--tools'));
  assert.equal(args[args.indexOf('--tools') + 1], 'read,grep,find,ls');
  assert.ok(!/,bash|,edit|,write/.test(args[args.indexOf('--tools') + 1]!));
  assert.deepEqual(
    args.slice(args.indexOf('--session'), args.indexOf('--session') + 2),
    ['--session', '/tmp/s.jsonl'],
  );
});

test('buildAuggieAcpArgs: enableToolSearch defaults off', () => {
  const args = buildAuggieAcpArgs({});
  assert.ok(!args.includes('--enable-tool-search'));
});
