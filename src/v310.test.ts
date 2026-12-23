import assert from 'node:assert/strict';
import * as fs from 'fs';
import * as path from 'path';
import test, { describe } from 'node:test';
import {
  describeActivityStep,
  formatActivityDuration,
  formatActivitySummary,
  formatWorkingStatus,
  turnDiffTotals,
  visibleActivitySteps,
} from './turnActivity';
import { formatStepRows } from './stepRowFormat';
import { summarizeSteps, upsertStep, type StepSummary } from './stepSummary';
import { splitNarrationAroundTools } from './sessionHistory';

const root = path.resolve(__dirname, '..');
const read = (file: string) => fs.readFileSync(path.join(root, file), 'utf8');

function step(partial: Partial<StepSummary> & { callId: string }): StepSummary {
  return {
    kind: 'other',
    label: partial.callId,
    status: 'done',
    ...partial,
  } as StepSummary;
}

describe('v3.1.0 turn activity model', () => {
  test('visibleActivitySteps drops Evaluating echoes, approval echoes, and pending approvals', () => {
    const steps = [
      step({ callId: 'e1', label: 'Evaluating Edit file', kind: 'other', status: 'running' }),
      step({ callId: 'e2', label: 'Evaluating', kind: 'other' }),
      step({ callId: 'a1', label: '⚠️ Tool "bash" requires approval:', kind: 'command', command: 'ls' }),
      step({ callId: 'p1', label: 'Write file', status: 'pending_approval' }),
      step({ callId: 'r1', label: 'Read src/a.ts', kind: 'read', path: 'src/a.ts' }),
    ];
    const visible = visibleActivitySteps(steps);
    assert.deepEqual(
      visible.map((s) => s.callId),
      ['r1'],
    );
    // summarizeSteps agrees — no orphan "Evaluating" noise in collapsed summaries.
    assert.equal(summarizeSteps(steps), 'Read 1 file');
  });

  test('tool_call + tool_call_update under one callId stay a single step entry', () => {
    const steps = new Map<string, StepSummary>();
    upsertStep(steps, step({ callId: 'c1', kind: 'command', label: 'Ran npm test', command: 'npm test', status: 'running' }));
    upsertStep(steps, step({ callId: 'c1', kind: 'command', label: 'Ran npm test', command: 'npm test', status: 'done' }));
    assert.equal(steps.size, 1);
    assert.equal(steps.get('c1')?.status, 'done');
    const rows = formatStepRows([...steps.values()]);
    const ran = rows.filter((r) => r.verb === 'Ran');
    assert.equal(ran.length, 1);
    assert.equal(ran[0]?.status, 'done');
  });

  test('consecutive duplicate command rows for one invocation merge into a single Ran row', () => {
    const rows = formatStepRows([
      step({ callId: 't1', kind: 'command', label: 'Ran ls', command: 'ls -la', status: 'running' }),
      step({ callId: 't2', kind: 'command', label: 'Ran ls', command: 'ls -la', status: 'done' }),
      step({ callId: 't3', kind: 'command', label: 'Ran pwd', command: 'pwd', status: 'done' }),
    ]);
    const ran = rows.filter((r) => r.verb === 'Ran');
    assert.equal(ran.length, 2);
    assert.equal(ran[0]?.status, 'done');
    assert.equal(ran[1]?.pill, 'pwd');
  });

  test('turnDiffTotals reports file count and +/- only for edit steps with diffCounts', () => {
    const totals = turnDiffTotals([
      step({ callId: 'e1', kind: 'edit', path: 'a.css', diffCounts: { additions: 590, deletions: 4 } }),
      step({ callId: 'e2', kind: 'edit', path: 'a.css', diffCounts: { additions: 3, deletions: 0 } }),
      step({ callId: 'c1', kind: 'command', command: 'ls' }),
    ]);
    assert.deepEqual(totals, { fileCount: 1, additions: 593, deletions: 4, hasDiff: true });
    assert.equal(turnDiffTotals([step({ callId: 'x', kind: 'read', path: 'a' })]).hasDiff, false);
  });

  test('formatActivitySummary renders Completed N steps in <dur> +A -D and failed suffix', () => {
    assert.equal(
      formatActivitySummary({ stepCount: 18, durationMs: 102_000, additions: 593, deletions: 4 }),
      'Completed 18 steps in 1m 42s  +593 -4',
    );
    assert.equal(formatActivitySummary({ stepCount: 1, durationMs: 42_000 }), 'Completed 1 step in 42s');
    assert.equal(formatActivitySummary({ stepCount: 3, failed: true }), 'Completed 3 steps  · failed');
    assert.equal(formatActivityDuration(undefined), '');
    assert.equal(formatActivityDuration(65_000), '1m 5s');
  });

  test('describeActivityStep / formatWorkingStatus produce the live Working header', () => {
    const running = step({
      callId: 'c1',
      kind: 'command',
      label: 'Ran npm run build',
      command: 'npm run build',
      status: 'running',
    });
    assert.equal(describeActivityStep(running), 'Ran npm run build');
    assert.equal(formatWorkingStatus({ steps: [running], elapsedMs: 12_000 }), 'Working · Ran npm run build · 12s');
    assert.equal(formatWorkingStatus({ steps: [], elapsedMs: 3_000 }), 'Working · 3s');
  });
});

describe('v3.1.0 narration split (session history)', () => {
  test('text around tool calls splits into notes + final answer', () => {
    const split = splitNarrationAroundTools([
      { type: 'text', text: 'Let me inspect the file first.' },
      { type: 'toolCall', id: 'tc1', name: 'read', input: { path: 'a.ts' } },
      { type: 'text', text: 'Here is the answer.' },
    ]);
    assert.equal(split.finalText, 'Here is the answer.');
    assert.deepEqual(split.notes, [{ text: 'Let me inspect the file first.', beforeCallId: 'tc1' }]);
  });

  test('multiple tool calls produce ordered notes each bound to the following call', () => {
    const split = splitNarrationAroundTools([
      { type: 'text', text: 'First I will read.' },
      { type: 'toolCall', id: 'tc1', name: 'read' },
      { type: 'text', text: 'Now I will edit.' },
      { type: 'toolCall', id: 'tc2', name: 'edit' },
      { type: 'text', text: 'Done.' },
    ]);
    assert.equal(split.finalText, 'Done.');
    assert.deepEqual(split.notes, [
      { text: 'First I will read.', beforeCallId: 'tc1' },
      { text: 'Now I will edit.', beforeCallId: 'tc2' },
    ]);
  });

  test('text-only entries keep everything as the final answer', () => {
    const split = splitNarrationAroundTools([{ type: 'text', text: 'Just an answer.' }]);
    assert.equal(split.finalText, 'Just an answer.');
    assert.equal(split.notes.length, 0);
  });
});

describe('v3.1.0 activity block wiring', () => {
  test('webview seals pre-tool narration into liveNotes and keeps only the final segment', () => {
    const ui = read('webview/main.ts');
    assert.match(ui, /state\.liveNotes\.push\(\{[\s\S]*?beforeCallId: msg\.callId/);
    assert.match(ui, /state\.streamPlain = '';/);
    // Collapsed block auto-opens on failure or user pin, else collapses.
    assert.match(ui, /let open = Boolean\(input\.defaultOpen\) \|\| failed;/);
    assert.match(ui, /formatActivitySummary\(\{/);
    // Live header is a single quiet line with aria-expanded.
    assert.match(ui, /'activity-header'/);
    assert.match(ui, /setAttribute\('aria-expanded'/);
    assert.match(ui, /formatWorkingStatus\(\{/);
    // Mid-turn tab switch rehydrates the in-flight activity block.
    assert.match(ui, /hydrateLiveTurnFromTranscript/);
    // Files-changed link sits above the restrained footer.
    assert.match(ui, /'files-changed-link'/);
    assert.match(ui, /'assistant-footer-meta'/);
    // Copy still copies the raw final Markdown of the response.
    assert.match(ui, /'response-copy act-btn'/);
    assert.match(ui, /node\.dataset\.rawMarkdown = text/);
  });

  test('host seals narration per tool call and persists activityNotes + final segment', () => {
    const host = read('src/chatViewProvider.ts');
    assert.match(host, /ctx\.activityNotes\.push\(\{ text: ctx\.narration\.trim\(\), beforeCallId: step\.callId \}\)/);
    assert.match(host, /ctx\.narration = '';/);
    assert.match(host, /activityNotes: ctx\.activityNotes\.length \? ctx\.activityNotes : undefined/);
    assert.match(host, /ctx\.narration\.trim\(\) \|\| \(ctx\.activityNotes\.length \? '' : ctx\.assistant\)/);
  });

  test('ACP transport aliases late tool_call_update ids onto the same step row', () => {
    const transport = read('src/acpTransport.ts');
    assert.match(transport, /stepCallIdAliases/);
    assert.match(transport, /recentResolvedPermissions/);
    assert.match(transport, /resolveStepCallId\(rawCallId, command, filePath\)/);
  });

  test('activity block + footer styles exist and stay theme-native', () => {
    const css = read('webview/styles.css');
    assert.match(css, /\.activity-header\s*\{/);
    assert.match(css, /\.activity-header:focus-visible\s*\{[^}]*outline: 1px solid var\(--focus-border\)/);
    assert.match(css, /\.assistant-footer-meta\s*\{/);
    assert.match(css, /\.files-changed-link\s*\{/);
    assert.match(css, /\.turn-steps\s*\{[^}]*border-left: 1px solid var\(--vscode-editorWidget-border/);
    assert.match(css, /\.turn-steps\.collapsed \.step-body,[^{]*\.step-body \{ display: none; \}/);
  });
});
