import assert from 'node:assert/strict';
import test, { describe } from 'node:test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  discoverCommandsFromDisk,
  expandDiscoveredInvocation,
  oneTurnModelOverride,
  parseCommandFrontmatter,
} from './commandDiscovery';
import {
  formatGitContext,
  formatProblemsContext,
  formatTerminalContext,
  formatUrlContext,
} from './contextProviders';
import { approvePlan, enterPlanMode, isPlanMutationBlocked } from './planBuild';
import { editQueueItem, moveQueueItem } from './queueState';
import { truncateSessionBeforeUserMessage } from './sessionForkPoint';
import {
  elicitationFields,
  serializeElicitationResponse,
  validateElicitationContent,
} from './elicitation';
import { evaluateInteractivePlusPermission } from './permissionPolicy';
import { buildAuggieAcpArgs } from './auggieArgs';

function write(file: string, text: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text, 'utf8');
}

describe('v2.8.0 command discovery', () => {
  test('discovers nested commands and skills', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'auggie-cmd-'));
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'auggie-home-'));
    write(
      path.join(root, '.augment', 'commands', 'db', 'check.md'),
      '---\ndescription: Check database\nargument-hint: <table>\nmodel: gpt-test\n---\nCheck $ARGUMENTS',
    );
    write(path.join(root, '.agents', 'skills', 'review', 'SKILL.md'), '---\nname: review\ndescription: Review code\n---\nReview');
    const commands = discoverCommandsFromDisk(root, home);
    assert.ok(commands.some((cmd) => cmd.name === 'db:check' && cmd.model === 'gpt-test' && cmd.argumentHint === '<table>'));
    assert.ok(commands.some((cmd) => cmd.name === 'skill:review'));
    const expanded = expandDiscoveredInvocation('/db:check orders', commands);
    assert.strictEqual(expanded.text, 'Check orders');
    assert.strictEqual(expanded.model, 'gpt-test');
    const skill = expandDiscoveredInvocation('/skill:review src', commands);
    assert.strictEqual(skill.text, '/skill:review src');
    assert.strictEqual(oneTurnModelOverride('augment/gpt-test', ['gpt-test']), 'gpt-test');
    assert.strictEqual(parseCommandFrontmatter('---\ndescription: Hi\n---\nBody').description, 'Hi');
  });
});

describe('v2.8.0 worktree scoping', () => {
  test('passes --worktree and scopes Interactive+ to the worktree root', () => {
    assert.deepStrictEqual(
      buildAuggieAcpArgs({ acp: false, noCloud: true, worktree: 'feature' }).filter((arg, index, all) => arg === '--worktree' || all[index - 1] === '--worktree'),
      ['--worktree', 'feature'],
    );
    const worktree = path.join(os.tmpdir(), 'repo-worktrees', 'feature');
    const inside = evaluateInteractivePlusPermission({
      toolKind: 'file',
      workspaceRoot: worktree,
      explicitlyAllowedPaths: new Set(),
      targetPaths: [path.join(worktree, 'src', 'a.ts')],
    });
    const primary = evaluateInteractivePlusPermission({
      toolKind: 'file',
      workspaceRoot: worktree,
      explicitlyAllowedPaths: new Set(),
      targetPaths: [path.join(os.tmpdir(), 'repo', 'src', 'a.ts')],
    });
    assert.notStrictEqual(inside, primary);
  });
});

describe('v2.8.0 context providers', () => {
  test('formats problems, git, terminal, and url context', () => {
    const problems = formatProblemsContext([
      { file: 'a.ts', line: 3, severity: 'warning', message: 'unused' },
      { file: 'b.ts', line: 1, severity: 'error', message: 'broken' },
    ]);
    assert.ok(problems.startsWith('@problems'));
    assert.ok(problems.indexOf('b.ts:1:error: broken') < problems.indexOf('a.ts:3:warning: unused'));
    assert.ok(formatGitContext({ status: ' M a.ts', diffStat: ' a.ts | 2 +-' }).includes(' M a.ts'));
    assert.ok(formatGitContext({ status: '', diffStat: '', log: 'abc init', logOnly: true }).startsWith('@git:log'));
    assert.ok(formatTerminalContext('done').includes('done'));
    assert.strictEqual(formatUrlContext('https://example.com'), '@url https://example.com');
    assert.strictEqual(formatUrlContext('file:///tmp/a'), undefined);
  });
});

describe('v2.8.0 plan mode and queue', () => {
  test('enforces read-only planning and hands off on approval', () => {
    const entered = enterPlanMode({ planMode: false }, 'autopilot');
    assert.strictEqual(entered.planMode, true);
    assert.strictEqual(isPlanMutationBlocked({ planMode: true, toolKind: 'edit' }), true);
    assert.strictEqual(isPlanMutationBlocked({ planMode: true, toolKind: 'execute', command: 'rm -rf dist' }), true);
    assert.strictEqual(isPlanMutationBlocked({ planMode: true, toolKind: 'execute', command: 'git status' }), false);
    const approved = approvePlan(entered);
    assert.strictEqual(approved.state.planMode, false);
    assert.strictEqual(approved.permissionMode, 'autopilot');
    assert.strictEqual(approved.prompt, 'Approved — implement the plan above.');
  });

  test('edits and reorders queued prompts', () => {
    const state = {
      items: [
        { id: 'a', text: 'one' },
        { id: 'b', text: 'two' },
      ],
      paused: false,
    };
    assert.strictEqual(editQueueItem(state, 'b', 'changed').items[1]!.text, 'changed');
    assert.deepStrictEqual(moveQueueItem(state, 'b', 'up').items.map((item) => item.id), ['b', 'a']);
    assert.deepStrictEqual(moveQueueItem(state, 'a', 'up').items.map((item) => item.id), ['a', 'b']);
  });
});

describe('v2.8.0 edit and fork point', () => {
  test('keeps session history before the selected user message', () => {
    const lines = [
      { type: 'session', id: 's1' },
      { type: 'message', id: 'u1', parentId: null, message: { role: 'user', content: 'first' } },
      { type: 'message', id: 'a1', parentId: 'u1', message: { role: 'assistant', content: 'answer' } },
      { type: 'message', id: 'u2', parentId: 'a1', message: { role: 'user', content: 'second' } },
      { type: 'message', id: 'a2', parentId: 'u2', message: { role: 'assistant', content: 'later' } },
    ];
    const truncated = truncateSessionBeforeUserMessage(
      lines.map((line) => JSON.stringify(line)).join('\n'),
      'second',
      1,
    );
    assert.ok(truncated);
    assert.ok(truncated!.includes('"first"'));
    assert.ok(truncated!.includes('"answer"'));
    assert.ok(!truncated!.includes('"second"'));
    assert.ok(!truncated!.includes('"later"'));
  });
});

describe('v2.8.0 elicitation', () => {
  const request = {
    message: 'Choose',
    requestedSchema: {
      type: 'object',
      required: ['choice', 'count'],
      properties: {
        choice: { type: 'string', enum: ['a', 'b'] },
        enabled: { type: 'boolean' },
        count: { type: 'integer' },
        note: { type: 'string' },
      },
    },
  };

  test('maps fields, validates content, and serializes responses', () => {
    assert.deepStrictEqual(elicitationFields(request).map((field) => field.type), ['enum', 'boolean', 'number', 'string']);
    assert.strictEqual(validateElicitationContent(request, { choice: 'c', count: 2 }).ok, false);
    assert.strictEqual(validateElicitationContent(request, { choice: 'a' }).ok, false);
    const valid = validateElicitationContent(request, { choice: 'a', count: '3', enabled: 'true' });
    assert.strictEqual(valid.ok, true);
    assert.deepStrictEqual(serializeElicitationResponse('accept', request, { choice: 'a', count: '3', enabled: true }), {
      action: 'accept',
      content: { choice: 'a', count: 3, enabled: true },
    });
    assert.deepStrictEqual(serializeElicitationResponse('decline'), { action: 'decline' });
    assert.deepStrictEqual(serializeElicitationResponse('cancel'), { action: 'cancel' });
  });
});
