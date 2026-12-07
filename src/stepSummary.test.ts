import assert from 'node:assert/strict';
import test from 'node:test';
import {
  classifyStepKind,
  isSyntheticApprovalEcho,
  sanitizeStepSummary,
  summarizeSteps,
  upsertStep,
  type StepSummary,
} from './stepSummary';

test('classifyStepKind distinguishes command / read / edit', () => {
  assert.equal(classifyStepKind({ command: 'ls -la' }), 'command');
  assert.equal(
    classifyStepKind({ kind: 'read', toolName: 'read_file', path: 'app.py' }),
    'read',
  );
  assert.equal(
    classifyStepKind({ kind: 'edit', toolName: 'str_replace', path: 'README.md' }),
    'edit',
  );
  assert.equal(classifyStepKind({ path: 'src/a.ts' }), 'read');
});

test('never classifies "requires approval" echoes as Read (even when title embeds find)', () => {
  const title = '⚠️ Tool "bash" requires approval:\nls -la && find . -name "*.ts"';
  assert.equal(isSyntheticApprovalEcho(title), true);
  assert.notEqual(
    classifyStepKind({
      title,
      toolName: 'bash',
      label: title,
    }),
    'read',
  );
  assert.equal(
    classifyStepKind({
      title,
      toolName: 'bash',
      command: 'ls -la && find . -name "*.ts"',
    }),
    'command',
  );
});

test('summarizeSteps ignores synthetic requires-approval rows so Read counts stay honest', () => {
  const text = summarizeSteps([
    {
      callId: 'echo',
      kind: 'read',
      label: '⚠️ Tool "bash" requires approval:',
      status: 'pending_approval',
    },
    {
      callId: 'cmd',
      kind: 'command',
      label: 'ls -la',
      status: 'running',
      command: 'ls -la',
    },
    {
      callId: 'read',
      kind: 'read',
      label: 'src/main.ts',
      status: 'done',
      path: 'src/main.ts',
    },
  ]);
  assert.equal(text, 'Ran 1 command · Read 1 file');
  assert.ok(!/Read 2/.test(text));
});

test('sanitizeStepSummary keeps only lightweight fields and clips dumps', () => {
  const hugeStdout = `echo hi\n${'x'.repeat(2000)}`;
  const step = sanitizeStepSummary({
    callId: 'c1',
    status: 'done',
    label: `Tool "bash" requires approval:\n${hugeStdout}`,
    command: hugeStdout,
    path: '/tmp/out.txt',
    kind: 'command',
    additions: 9,
    ...({ output: hugeStdout } as object),
  });
  assert.equal(step.callId, 'c1');
  assert.equal(step.kind, 'command');
  assert.equal(step.status, 'done');
  assert.ok(step.command && step.command.length <= 500);
  assert.ok(!step.command.includes('\n'));
  assert.equal((step as { output?: string }).output, undefined);
  // Diff counts only attach to edit steps.
  assert.equal(step.diffCounts, undefined);
  assert.deepEqual(Object.keys(step).sort(), [
    'callId',
    'command',
    'kind',
    'label',
    'path',
    'status',
  ]);
});

test('upsertStep dedupes stuck pending_approval cards by command', () => {
  const steps = new Map<string, StepSummary>();
  upsertStep(steps, {
    callId: 'perm-1',
    kind: 'command',
    label: 'npm test',
    status: 'pending_approval',
    command: 'npm test',
  });
  upsertStep(steps, {
    callId: 'tool-2',
    kind: 'command',
    label: 'npm test',
    status: 'running',
    command: 'npm test',
  });
  assert.equal(steps.size, 1);
  assert.equal(steps.get('tool-2')?.status, 'running');
  assert.equal(steps.has('perm-1'), false);
});

test('summarizeSteps dedupes repeated reads and formats Cursor-style text', () => {
  const text = summarizeSteps([
    {
      callId: '1',
      kind: 'command',
      label: 'ls',
      status: 'done',
      command: 'ls',
    },
    {
      callId: '2',
      kind: 'command',
      label: 'pwd',
      status: 'done',
      command: 'pwd',
    },
    {
      callId: '3',
      kind: 'read',
      label: 'app.py',
      status: 'done',
      path: 'app.py',
    },
    {
      callId: '4',
      kind: 'read',
      label: 'app.py',
      status: 'done',
      path: 'app.py',
    },
    {
      callId: '5',
      kind: 'edit',
      label: 'README.md',
      status: 'done',
      path: 'README.md',
      diffCounts: { additions: 1, deletions: 0 },
    },
  ]);
  assert.equal(text, 'Ran 2 commands · Read 1 file · Edited 1 file');
});

test('summarizeSteps counts unique edit paths (matches Change Review dock)', () => {
  const text = summarizeSteps([
    {
      callId: 'e1',
      kind: 'edit',
      label: 'a.md',
      status: 'done',
      path: 'docling-test/tests/a.md',
    },
    {
      callId: 'e2',
      kind: 'edit',
      label: 'a.md again',
      status: 'done',
      path: 'docling-test\\tests\\a.md',
    },
    {
      callId: 'e3',
      kind: 'edit',
      label: 'b.md',
      status: 'done',
      path: 'docling-test/tests/b.md',
    },
  ]);
  assert.equal(text, 'Edited 2 files');
});
