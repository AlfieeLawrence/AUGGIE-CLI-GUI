import assert from 'node:assert/strict';
import test from 'node:test';
import {
  SUBAGENT_ASSISTED_TOOL_HINT,
  SubagentTracker,
  applySubagentToolUpdate,
  createSubagentRun,
  extractReadableSubagentText,
  formatSubagentOutlineLabel,
  isSubagentToolCall,
  reconstructSubagentRunsFromJsonl,
} from './subagentTracker';

test('tracks live agent tool_call through streaming updates to completion', () => {
  assert.equal(
    isSubagentToolCall({
      name: 'agent',
      rawInput: { subagent_type: 'explore', prompt: 'Find the bug' },
    }),
    true,
  );

  const tracker = new SubagentTracker();
  const started = tracker.upsertFromToolCall({
    toolCallId: 'tc-agent-1',
    name: 'agent',
    title: 'agent',
    rawInput: {
      subagent_type: 'explore',
      prompt: 'Scan src for race conditions',
    },
    status: 'in_progress',
    now: 1_000,
  });
  assert.ok(started);
  assert.equal(started!.agentType, 'explore');
  assert.equal(started!.delegatedPrompt, 'Scan src for race conditions');
  assert.equal(started!.status, 'running');

  const mid = tracker.upsertFromToolCall({
    toolCallId: 'tc-agent-1',
    name: 'agent',
    status: 'in_progress',
    content: [{ type: 'text', text: 'Reading src/acpTransport.ts\nRan bash ls' }],
    now: 4_000,
  });
  assert.ok(mid);
  assert.equal(mid!.status, 'running');
  assert.ok(mid!.subSteps.length >= 1);
  assert.ok(mid!.outputMarkdown.includes('Reading'));

  const outline = formatSubagentOutlineLabel(mid!, 5_000);
  assert.equal(outline.running, true);
  assert.match(outline.text, /^Agent \(explore\) · /);
  assert.match(outline.text, / · \d+s$/);

  const done = tracker.upsertFromToolCall({
    toolCallId: 'tc-agent-1',
    name: 'agent',
    status: 'completed',
    rawOutput: '## Report\nNo races found.',
    now: 9_000,
  });
  assert.ok(done);
  assert.equal(done!.status, 'completed');
  assert.equal(done!.completedAt, 9_000);
  const doneLabel = formatSubagentOutlineLabel(done!, 9_000);
  assert.equal(doneLabel.running, false);
  assert.equal(doneLabel.tooltip, 'Click to inspect subagent history');
  assert.match(doneLabel.text, /Agent \(explore\) · .+ · \d+s/);
});

test('reconstructs historical SubagentRun records from jsonl agent toolCall + toolResult', () => {
  const jsonl = [
    JSON.stringify({ type: 'session', id: 'sess' }),
    JSON.stringify({
      type: 'message',
      id: 'a1',
      parentId: null,
      timestamp: '2026-12-07T12:00:00.000Z',
      message: {
        role: 'assistant',
        content: [
          { type: 'text', text: 'Delegating…' },
          {
            type: 'toolCall',
            id: 'agent-hist-1',
            name: 'agent',
            input: {
              subagent_type: 'general-purpose',
              prompt: 'Summarize the auth flow',
            },
          },
        ],
      },
    }),
    JSON.stringify({
      type: 'message',
      id: 'tr1',
      parentId: 'a1',
      timestamp: '2026-12-07T12:00:08.000Z',
      message: {
        role: 'toolResult',
        toolCallId: 'agent-hist-1',
        content: [{ type: 'text', text: 'Auth uses JWT + refresh tokens.' }],
      },
    }),
  ].join('\n');

  const runs = reconstructSubagentRunsFromJsonl(jsonl);
  assert.equal(runs.length, 1);
  assert.equal(runs[0]!.subagentId, 'agent-hist-1');
  assert.equal(runs[0]!.agentType, 'general-purpose');
  assert.equal(runs[0]!.delegatedPrompt, 'Summarize the auth flow');
  assert.equal(runs[0]!.status, 'completed');
  assert.match(runs[0]!.outputMarkdown, /JWT/);
});

test('applySubagentToolUpdate refreshes live outline latestLine', () => {
  let run = createSubagentRun({
    subagentId: 'x',
    rawInput: { agent: 'plan', task: 'Draft plan' },
    now: 0,
  });
  assert.equal(run.agentType, 'plan');
  run = applySubagentToolUpdate(run, {
    content: 'Step 1: outline modules',
    now: 1000,
  });
  assert.equal(run.latestLine, 'Step 1: outline modules');
  const label = formatSubagentOutlineLabel(run, 1500);
  assert.match(label.text, /outline modules/);
});

test('extractReadableSubagentText handles nested ACP content/diff/session/rawOutput without [object Object]', () => {
  const nested = extractReadableSubagentText([
    { type: 'content', content: { type: 'text', text: 'Reading src/foo.ts' } },
    { type: 'text', text: 'Ran bash ls' },
    { type: 'diff', path: 'src/foo.ts', oldText: 'a', newText: 'b' },
    { type: 'session', sessionId: 'sess-1' },
    { type: 'content', content: { nested: true } }, // unknown → JSON, never [object Object]
  ]);
  assert.ok(nested.texts.some((t) => /Reading src\/foo\.ts/.test(t)));
  assert.ok(nested.texts.some((t) => /Ran bash ls/.test(t)));
  assert.ok(nested.steps.some((s) => s.kind === 'edit' && /Edited foo\.ts/.test(s.label)));
  assert.ok(!nested.texts.some((t) => /session/i.test(t) && /sess-1/.test(t)));
  const blob = [...nested.texts, nested.markdown, ...nested.steps.map((s) => s.label)].join('\n');
  assert.ok(!blob.includes('[object Object]'));

  const raw = extractReadableSubagentText({
    output: { type: 'text', text: '## Report\n- item one' },
    result: { summary: 'All clear' },
  });
  assert.match(raw.markdown, /Report/);
  assert.ok(!raw.markdown.includes('[object Object]'));
});

test('tool_call_update.content snapshots replace cleanly without duplicate stream lines', () => {
  let run = createSubagentRun({
    subagentId: 'stream-1',
    rawInput: { subagent_type: 'explore', prompt: 'Probe' },
    now: 0,
  });
  run = applySubagentToolUpdate(run, {
    content: [{ type: 'text', text: 'Reading a.ts' }],
    now: 100,
  });
  run = applySubagentToolUpdate(run, {
    content: [
      { type: 'text', text: 'Reading a.ts' },
      { type: 'text', text: 'Reading b.ts' },
    ],
    now: 200,
  });
  run = applySubagentToolUpdate(run, {
    content: [
      { type: 'text', text: 'Reading a.ts' },
      { type: 'text', text: 'Reading b.ts' },
      { type: 'text', text: '## Done' },
    ],
    now: 300,
  });
  // Snapshot replace — each line appears once, not tripled by streaming ticks.
  const readingA = run.streamLines.filter((l) => l === 'Reading a.ts');
  assert.equal(readingA.length, 1);
  assert.equal(run.streamLines.filter((l) => l === 'Reading b.ts').length, 1);
  assert.match(run.outputMarkdown, /## Done/);
  assert.equal((run.outputMarkdown.match(/Reading a\.ts/g) || []).length, 1);
  assert.ok(!run.outputMarkdown.includes('[object Object]'));
});

test('Assisted write/shell denial sets subagent permission hint', () => {
  let run = createSubagentRun({
    subagentId: 'deny-1',
    rawInput: { subagent_type: 'explore', prompt: 'Write files' },
    now: 0,
  });
  run = applySubagentToolUpdate(run, {
    status: 'failed',
    rawOutput: {
      text: 'edit tool permission denied in Assisted ask-user mode; cannot prompt over ACP',
    },
    now: 50,
  });
  assert.equal(run.permissionHint, SUBAGENT_ASSISTED_TOOL_HINT);
  assert.match(run.latestLine || '', /Autopilot or allow rules/);
});
