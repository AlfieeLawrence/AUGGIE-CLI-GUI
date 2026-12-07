import assert from 'node:assert/strict';
import test from 'node:test';
import {
  SubagentTracker,
  applySubagentToolUpdate,
  createSubagentRun,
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
