import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import {
  completeActiveTask,
  createLiveTaskLedger,
  hydrateLiveTasksForTab,
  isBackgroundAgentLaunch,
  linkTerminalId,
  noteBackgroundAgent,
  noteShellToolCall,
  noteTerminalCreate,
  snapshotLiveTasks,
  sweepDeadTasks,
} from './liveTasks';
import { attachChildProcessLifecycle, isChildProcessLive } from './processLifecycle';

function fakeProc(live: boolean) {
  return {
    exitCode: live ? null : 0,
    signalCode: live ? null : null,
    killed: !live,
  };
}

test('tool_call and terminal/create share one ActiveTask and SIGPIPE exit removes it', () => {
  const ledger = createLiveTaskLedger();
  const toolCallId = 'tool-shell-1';
  const terminalId = 'acp-term-xyz';
  const command = 'rg pattern | head -40';

  noteShellToolCall(ledger, {
    tabId: 'tab-a',
    toolCallId,
    command,
  });
  assert.equal(ledger.activeTasks.size, 1);

  const proc = {
    exitCode: null as number | null,
    signalCode: null as NodeJS.Signals | null,
    killed: false,
  };
  noteTerminalCreate(ledger, {
    tabId: 'tab-a',
    terminalId,
    command,
    proc,
  });
  assert.equal(ledger.activeTasks.size, 1);
  const merged = [...ledger.activeTasks.values()][0];
  assert.equal(merged.toolCallId, toolCallId);
  assert.equal(merged.terminalId, terminalId);
  assert.equal(ledger.terminalToTaskId.get(terminalId), merged.id);
  assert.equal(isChildProcessLive(proc), true);

  const child = new EventEmitter() as EventEmitter & {
    exitCode: number | null;
    signalCode: NodeJS.Signals | null;
    killed: boolean;
  };
  child.exitCode = null;
  child.signalCode = null;
  child.killed = false;
  let exitInfo: { code: number | null; signal: NodeJS.Signals | null } | undefined;
  attachChildProcessLifecycle(child, (info) => {
    exitInfo = info;
    proc.exitCode = info.code;
    proc.signalCode = info.signal;
    completeActiveTask(ledger, terminalId);
  });
  child.emit('exit', null, 'SIGPIPE');
  child.emit('close', null, 'SIGPIPE');

  assert.deepEqual(exitInfo, { code: null, signal: 'SIGPIPE' });
  assert.equal(ledger.activeTasks.size, 0);
  assert.equal(ledger.terminalToTaskId.size, 0);
});

test('tool_call_update terminalId link still yields one ActiveTask', () => {
  const ledger = createLiveTaskLedger();
  noteShellToolCall(ledger, { tabId: 't1', toolCallId: 'call-1', command: 'npm test' });
  noteTerminalCreate(ledger, {
    tabId: 't1',
    terminalId: 'acp-term-1',
    command: 'other-unrelated',
    proc: fakeProc(true),
  });
  assert.equal(ledger.activeTasks.size, 2);
  linkTerminalId(ledger, 'call-1', 'acp-term-1');
  assert.equal(ledger.activeTasks.size, 1);
  const task = [...ledger.activeTasks.values()][0];
  assert.equal(task.toolCallId, 'call-1');
  assert.equal(task.terminalId, 'acp-term-1');
});

test('background sub-agents never enter activeTasks', () => {
  const ledger = createLiveTaskLedger();
  assert.equal(
    isBackgroundAgentLaunch({ output: 'Agent started in background', kind: 'agent' }),
    true,
  );
  const task = noteShellToolCall(ledger, {
    tabId: 't1',
    toolCallId: 'agent-1',
    command: 'delegate',
    kind: 'agent',
    output: 'Agent started in background',
  });
  assert.equal(task, undefined);
  assert.equal(ledger.activeTasks.size, 0);
  assert.equal(ledger.backgroundAgents.size, 1);
  noteBackgroundAgent(ledger, { id: 'agent-1', tabId: 't1', label: 'reviewer' });
  assert.equal(ledger.activeTasks.size, 0);
});

test('end_turn / cancel sweep removes orphaned activeTasks whose process is dead', () => {
  const ledger = createLiveTaskLedger();
  noteShellToolCall(ledger, { tabId: 't1', toolCallId: 'call-live', command: 'sleep 30' });
  noteTerminalCreate(ledger, {
    tabId: 't1',
    terminalId: 'acp-live',
    command: 'sleep 30',
    proc: fakeProc(true),
  });
  noteShellToolCall(ledger, { tabId: 't1', toolCallId: 'call-orphan', command: 'echo done' });

  const afterEndTurn = sweepDeadTasks(ledger, (task) => isChildProcessLive(task.proc ?? null));
  assert.equal(afterEndTurn.length, 1);
  assert.equal(ledger.activeTasks.size, 1);
  const remaining = [...ledger.activeTasks.values()][0];
  assert.equal(remaining.terminalId, 'acp-live');

  const snap = snapshotLiveTasks(ledger, 't1');
  assert.equal(snap.visible, true);

  remaining.proc = fakeProc(false);
  sweepDeadTasks(ledger, (task) => isChildProcessLive(task.proc ?? null));
  const idle = snapshotLiveTasks(ledger, 't1');
  assert.equal(idle.visible, false);
  assert.equal(idle.tasks.length, 0);
  assert.equal(idle.keepExpanded, false);
});

test('cancel sweep hides the live bar when no process remains alive', () => {
  const ledger = createLiveTaskLedger();
  noteTerminalCreate(ledger, {
    tabId: 't1',
    terminalId: 'acp-dead',
    command: 'rg x | head -40',
    proc: { exitCode: null, signalCode: 'SIGPIPE', killed: false },
  });
  sweepDeadTasks(ledger);
  const snap = snapshotLiveTasks(ledger, 't1');
  assert.equal(snap.visible, false);
});

test('switching tabs hydrates the live bar strictly from the active tabId', () => {
  const ledgerA = createLiveTaskLedger();
  noteTerminalCreate(ledgerA, {
    tabId: 'tab-a',
    terminalId: 'acp-a',
    command: 'npm test',
    proc: fakeProc(true),
  });
  const snapA = snapshotLiveTasks(ledgerA, 'tab-a');
  assert.equal(hydrateLiveTasksForTab('tab-a', snapA).visible, true);

  const switched = hydrateLiveTasksForTab('tab-b', snapA);
  assert.equal(switched.tabId, 'tab-b');
  assert.equal(switched.visible, false);
  assert.deepEqual(switched.tasks, []);

  const ledgerB = createLiveTaskLedger();
  const snapB = snapshotLiveTasks(ledgerB, 'tab-b');
  const hydratedB = hydrateLiveTasksForTab('tab-b', snapB);
  assert.equal(hydratedB.visible, false);
  assert.equal(hydratedB.tabId, 'tab-b');
});
