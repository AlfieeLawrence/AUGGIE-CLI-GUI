import assert from 'node:assert/strict';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import test from 'node:test';
import {
  BUILTIN_SLASH_ACTIONS,
  LOCAL_SLASH_ACTIONS,
  clearSlashCommandCaches,
  discoverSlashCommands,
  filterSlashCommands,
  isLocalSlashAction,
  mergeSlashCommands,
  parseAuggieCommandList,
  parseFrontmatter,
  parseLeadingSlashCommand,
  scanCommandMarkdownDirs,
  scanSkills,
  setAcpAvailableCommands,
} from './slashCommands';

test('built-in ACTIONS include fork/terminal/export', () => {
  const names = BUILTIN_SLASH_ACTIONS.map((c) => c.name);
  assert.deepEqual(
    names.filter((n) => ['new', 'clear', 'compact', 'fork', 'terminal', 'export'].includes(n)).sort(),
    ['clear', 'compact', 'export', 'fork', 'new', 'terminal'],
  );
});

test('mergeSlashCommands dedupes by name preferring earlier sources', () => {
  const merged = mergeSlashCommands([
    [{ id: 'a', name: 'review', description: 'gui', group: 'actions', creditTag: 'llm' }],
    [{ id: 'b', name: 'review', description: 'cli', group: 'commands', creditTag: 'llm' }],
    [{ id: 'c', name: 'skill:sql', description: 'skill', group: 'commands', creditTag: 'llm' }],
  ]);
  assert.equal(merged.length, 2);
  assert.equal(merged[0]?.description, 'gui');
  assert.equal(merged[1]?.name, 'skill:sql');
});

test('local slash actions are tagged Local and never LLM', () => {
  for (const name of LOCAL_SLASH_ACTIONS) {
    assert.equal(isLocalSlashAction(name), true);
    const builtin = BUILTIN_SLASH_ACTIONS.find((c) => c.name === name);
    const dispatchesModel = name === 'refresh-models' || name === 'update-models';
    assert.equal(builtin?.creditTag, dispatchesModel ? 'llm' : 'local');
  }
  for (const name of ['refresh-models', 'update-models']) {
    const builtin = BUILTIN_SLASH_ACTIONS.find((c) => c.name === name);
    assert.equal(
      builtin?.description,
      'Refresh ~/.augment/models-guide.md from live CLI models & official pricing',
    );
    assert.equal(builtin?.argumentHint, '[optional notes or preferred family]');
  }
  assert.equal(isLocalSlashAction('compact'), false);
  assert.equal(BUILTIN_SLASH_ACTIONS.find((c) => c.name === 'compact')?.creditTag, 'llm');
});

test('parseLeadingSlashCommand extracts local actions for host interception', () => {
  assert.deepEqual(parseLeadingSlashCommand('/new'), { name: 'new', rest: '' });
  assert.deepEqual(parseLeadingSlashCommand('/terminal'), { name: 'terminal', rest: '' });
  assert.deepEqual(parseLeadingSlashCommand('/fork extra'), { name: 'fork', rest: 'extra' });
  assert.equal(parseLeadingSlashCommand('hello'), undefined);
  // Host must intercept these before ACP:
  for (const raw of ['/new', '/clear', '/terminal', '/export', '/fork']) {
    const parsed = parseLeadingSlashCommand(raw)!;
    assert.equal(isLocalSlashAction(parsed.name), true);
  }
});

test('filterSlashCommands fuzzy-matches name and description', () => {
  const cmds = mergeSlashCommands([BUILTIN_SLASH_ACTIONS]);
  assert.ok(filterSlashCommands(cmds, '/f').some((c) => c.name === 'fork'));
  assert.ok(filterSlashCommands(cmds, 'summarize').some((c) => c.name === 'compact'));
  assert.equal(filterSlashCommands(cmds, 'zzzz-nope').length, 0);
});

test('parseFrontmatter reads description and argument-hint', () => {
  const fm = parseFrontmatter(
    `---\ndescription: Validate schema\nargument-hint: <table>\n---\nBody`,
  );
  assert.equal(fm.data.description, 'Validate schema');
  assert.equal(fm.data['argument-hint'], '<table>');
  assert.match(fm.body, /Body/);
});

test('scanCommandMarkdownDirs supports namespace:cmd + .claude commands', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'auggie-slash-'));
  try {
    const nsDir = path.join(root, '.augment', 'commands', 'db');
    fs.mkdirSync(nsDir, { recursive: true });
    fs.writeFileSync(
      path.join(nsDir, 'audit.md'),
      `---\ndescription: Audit tables\nargument-hint: name\n---\n`,
    );
    const claudeDir = path.join(root, '.claude', 'commands');
    fs.mkdirSync(claudeDir, { recursive: true });
    fs.writeFileSync(path.join(claudeDir, 'review.md'), `---\ndescription: Review checklist\n---\n`);

    const cmds = scanCommandMarkdownDirs(root, path.join(root, 'home-empty'));
    const names = cmds.map((c) => c.name).sort();
    assert.ok(names.includes('db:audit'));
    assert.ok(names.includes('review'));
    const audit = cmds.find((c) => c.name === 'db:audit');
    assert.equal(audit?.takesArgs, true);
    assert.equal(audit?.description, 'Audit tables');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('scanSkills exposes /skill:<name> from SKILL.md frontmatter', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'auggie-skills-'));
  try {
    const skillDir = path.join(root, '.augment', 'skills', 'sql-audit');
    fs.mkdirSync(skillDir, { recursive: true });
    fs.writeFileSync(
      path.join(skillDir, 'SKILL.md'),
      `---\nname: sql-audit\ndescription: Validate PostgreSQL schema\n---\n`,
    );
    const cmds = scanSkills(root, path.join(root, 'home-empty'));
    assert.equal(cmds.length, 1);
    assert.equal(cmds[0]?.name, 'skill:sql-audit');
    assert.equal(cmds[0]?.description, 'Validate PostgreSQL schema');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('discoverSlashCommands merges ACP + builtins and stays fail-silent on CLI errors', async () => {
  clearSlashCommandCaches();
  setAcpAvailableCommands([
    { name: 'custom-acp', description: 'From ACP', input: { hint: 'arg' } },
  ]);
  const cmds = await discoverSlashCommands({
    workspaceRoot: undefined,
    homeDir: path.join(os.tmpdir(), 'auggie-no-home'),
    force: true,
    run: async () => ({ code: 1, stdout: '', stderr: 'boom' }),
  });
  assert.ok(cmds.some((c) => c.name === 'fork' && c.action === 'fork'));
  const acp = cmds.find((c) => c.name === 'custom-acp');
  assert.ok(acp);
  assert.equal(acp?.takesArgs, true);
  assert.equal(acp?.group, 'commands');
});

test('parseAuggieCommandList accepts JSON and text lines', () => {
  const json = parseAuggieCommandList(
    JSON.stringify([{ name: 'review', description: 'Workspace review' }]),
  );
  assert.equal(json[0]?.name, 'review');
  const text = parseAuggieCommandList('/lint — Run linters');
  assert.equal(text[0]?.name, 'lint');
});
