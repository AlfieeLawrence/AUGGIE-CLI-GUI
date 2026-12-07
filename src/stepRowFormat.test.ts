import assert from 'node:assert/strict';
import test from 'node:test';
import { formatStepRows, formatTurnRunningStatus } from './stepRowFormat';
import type { StepSummary } from './stepSummary';

function step(partial: Partial<StepSummary> & Pick<StepSummary, 'callId' | 'kind' | 'label'>): StepSummary {
  return {
    status: 'done',
    ...partial,
  };
}

test('formatStepRows condenses bash/read/edit/agent into single-line summaries', () => {
  const rows = formatStepRows([
    step({
      callId: '1',
      kind: 'command',
      label: 'list docs',
      command: 'ls docling-test/',
      status: 'done',
    }),
    step({ callId: '2', kind: 'read', label: 'a.ts', path: 'src/a.ts' }),
    step({ callId: '3', kind: 'read', label: 'b.ts', path: 'src/b.ts' }),
    step({
      callId: '4',
      kind: 'edit',
      label: 'a.ts',
      path: 'src/a.ts',
      diffCounts: { additions: 40, deletions: 0 },
    }),
    step({
      callId: '5',
      kind: 'edit',
      label: 'b.ts',
      path: 'src/b.ts',
      diffCounts: { additions: 30, deletions: 0 },
    }),
    step({
      callId: '6',
      kind: 'agent',
      label: 'Agent (explore)',
      subagent: {
        agentType: 'explore',
        runStatus: 'running',
        latestLine: 'Scanning packages…',
      },
      status: 'running',
    }),
  ]);

  assert.equal(rows.length, 4);
  assert.equal(rows[0]?.kind, 'command');
  assert.equal(rows[0]?.verb, 'Ran');
  assert.equal(rows[0]?.pill, 'ls docling-test/');
  assert.ok(!/\n/.test(rows[0]?.primary || ''));

  assert.equal(rows[1]?.kind, 'read');
  assert.equal(rows[1]?.verb, 'Read');
  assert.equal(rows[1]?.primary, '2 files');
  assert.equal(rows[1]?.paths?.length, 2);

  assert.equal(rows[2]?.kind, 'edit');
  assert.equal(rows[2]?.verb, 'Edited');
  assert.equal(rows[2]?.primary, '2 files');
  assert.equal(rows[2]?.statsAdd, 70);
  assert.equal(rows[2]?.statsDel, 0);

  assert.equal(rows[3]?.kind, 'agent');
  assert.equal(rows[3]?.verb, 'Agent');
  assert.match(rows[3]?.primary || '', /Scanning/);

  // No bulky multi-line blocks — each row is a single-line summary.
  for (const row of rows) {
    assert.ok(!row.primary.includes('\n'));
  }
});

test('formatTurnRunningStatus disappears when idle', () => {
  assert.equal(formatTurnRunningStatus({ running: false, elapsedMs: 12000 }), undefined);
  assert.equal(
    formatTurnRunningStatus({ running: true, elapsedMs: 12000, activeLabel: 'Running' }),
    'Running · 12s',
  );
});
