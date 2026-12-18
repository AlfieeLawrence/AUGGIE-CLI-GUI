import assert from 'node:assert/strict';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import test from 'node:test';
import {
  appendRing,
  collapsedTaskLabel,
  finishActiveTask,
  LiveOutputGate,
  LIVE_TASK_MAX_BYTES,
  LIVE_TASK_MAX_LINES,
  mergeTaskOutput,
  noteActiveTask,
  reduceLiveTaskChunk,
  selectLiveTask,
  stripAnsi,
  type LiveTaskView,
} from './activeTasks';
import {
  detectOutputTerminalState,
  formatAgentOutput,
  parseBackgroundAgentLaunch,
  parseSubagentResultCall,
} from './backgroundAgent';
import { shouldAutoAllowPermission } from './permissions';
import {
  escalationButtons,
  escalationResolvesWithAllowOnce,
  normalizeCommandPrefix,
  recordSessionAllow,
} from './sessionEscalation';
import { formatStepRows } from './stepRowFormat';
import {
  capInitialOutput,
  isAllowedOutputPath,
  startSubagentOutputTail,
  SUBAGENT_TAIL_MAX_LINES,
} from './subagentOutputTail';
import { SubagentTracker, applySubagentToolUpdate, createSubagentRun } from './subagentTracker';
import {
  clearTabSessionScopedAllows,
  createTabSessionState,
  hibernateTab,
} from './tabSession';

const BACKGROUND = [
  'Agent started in background.',
  'Agent ID: agent-9',
  'Description: Finish 100k Memgraph bench',
  'Output file: /tmp/tasks/agent-9.output',
  "Do not duplicate this agent's work.",
].join('\n');

test('Allow for Session is tab-scoped for commands, MCP tools, and paths', () => {
  const a = createTabSessionState({
    tabId: 'tab-a',
    workspaceRoot: '/work',
    permissionMode: 'assisted',
  });
  const b = createTabSessionState({
    tabId: 'tab-b',
    workspaceRoot: '/work',
    permissionMode: 'assisted',
  });

  assert.equal(normalizeCommandPrefix('git push origin main --force'), 'git push');
  assert.equal(normalizeCommandPrefix('cd /work && pytest tests/foo.py -q'), 'pytest');
  assert.equal(normalizeCommandPrefix('sudo git push'), undefined);
  assert.equal(normalizeCommandPrefix(`sh -c 'rm -rf /'`), undefined);
  assert.equal(normalizeCommandPrefix('bash script.sh'), undefined);

  assert.equal(
    recordSessionAllow(a, { isFile: false, isShell: true, isMcp: false, command: 'git push origin main' }),
    'git push',
  );
  assert.equal(
    recordSessionAllow(a, {
      isFile: false,
      isShell: false,
      isMcp: true,
      mcpId: 'arcadedb / query',
    }),
    'arcadedb / query',
  );
  recordSessionAllow(a, {
    isFile: true,
    isShell: false,
    isMcp: false,
    path: '/outside/notes.txt',
    cwd: '/work',
  });

  assert.equal(b.sessionApprovedCommandPrefixes.size, 0);
  assert.equal(b.sessionApprovedMcpTools.size, 0);
  assert.equal(b.explicitlyAllowedPaths.size, 0);

  const base = {
    kind: 'bash',
    toolName: 'bash',
    title: 'bash',
    workspaceRoot: '/work',
    sessionAllowed: new Set<string>(),
  };
  assert.equal(
    shouldAutoAllowPermission({
      ...base,
      preset: 'assisted',
      command: 'git push origin other',
      sessionApprovedCommandPrefixes: a.sessionApprovedCommandPrefixes,
    }),
    'allow_once',
  );
  assert.equal(
    shouldAutoAllowPermission({
      ...base,
      preset: 'assisted',
      command: 'git status',
      sessionApprovedCommandPrefixes: a.sessionApprovedCommandPrefixes,
    }),
    undefined,
  );
  assert.equal(
    shouldAutoAllowPermission({
      ...base,
      preset: 'assisted',
      command: 'git push origin other',
      sessionApprovedCommandPrefixes: b.sessionApprovedCommandPrefixes,
    }),
    undefined,
  );
  assert.equal(
    shouldAutoAllowPermission({
      ...base,
      preset: 'strict',
      kind: 'mcp',
      toolName: 'query',
      title: 'mcp query',
      mcpServer: 'arcadedb',
      mcpToolName: 'query',
      sessionApprovedMcpTools: a.sessionApprovedMcpTools,
    }),
    'allow_once',
  );
  assert.equal(
    shouldAutoAllowPermission({
      ...base,
      preset: 'strict',
      kind: 'mcp',
      toolName: 'browse',
      title: 'mcp browse',
      mcpServer: 'gmail',
      mcpToolName: 'browse',
      sessionApprovedMcpTools: a.sessionApprovedMcpTools,
    }),
    undefined,
  );
  assert.equal(
    shouldAutoAllowPermission({
      ...base,
      preset: 'strict',
      kind: 'edit',
      toolName: 'edit',
      title: 'edit',
      filePath: '/outside/notes.txt',
      explicitlyAllowedPaths: a.explicitlyAllowedPaths,
    }),
    'allow_once',
  );

  const hibernated = hibernateTab(a);
  assert.equal(hibernated.hibernated, true);
  assert.ok(hibernated.sessionApprovedCommandPrefixes.has('git push'));
  assert.ok(hibernated.sessionApprovedMcpTools.has('arcadedb / query'));

  clearTabSessionScopedAllows(a);
  assert.equal(a.sessionApprovedCommandPrefixes.size, 0);
  assert.equal(a.sessionApprovedMcpTools.size, 0);
  assert.equal(a.explicitlyAllowedPaths.size, 0);
  assert.ok(b.explicitlyAllowedPaths.size === 0);
});

test('escalation buttons follow the tab mode and resolve allow_once', () => {
  assert.deepEqual(escalationButtons('assisted'), [
    'allow_for_session',
    'allow_interactive_plus',
    'allow_autopilot',
  ]);
  assert.deepEqual(escalationButtons('strict'), [
    'allow_for_session',
    'allow_interactive_plus',
    'allow_autopilot',
  ]);
  assert.deepEqual(escalationButtons('interactive_plus'), [
    'allow_for_session',
    'allow_autopilot',
  ]);
  assert.deepEqual(escalationButtons('autopilot'), ['allow_for_session']);
  assert.equal(escalationResolvesWithAllowOnce('allow_for_session'), 'allow_once');
  assert.equal(escalationResolvesWithAllowOnce('allow_interactive_plus'), 'allow_once');
  assert.equal(escalationResolvesWithAllowOnce('allow_autopilot'), 'allow_once');

  const origin = createTabSessionState({
    tabId: 'origin',
    workspaceRoot: '/work',
    permissionMode: 'assisted',
  });
  const other = createTabSessionState({
    tabId: 'other',
    workspaceRoot: '/work',
    permissionMode: 'assisted',
  });
  origin.permissionMode = 'interactive_plus';
  assert.equal(origin.permissionMode, 'interactive_plus');
  assert.equal(other.permissionMode, 'assisted');
  origin.permissionMode = 'autopilot';
  assert.equal(
    shouldAutoAllowPermission({
      preset: origin.permissionMode,
      kind: 'bash',
      toolName: 'bash',
      title: 'bash',
      command: 'git push',
      workspaceRoot: '/work',
      sessionAllowed: new Set(),
    }),
    'allow_once',
  );
  assert.equal(other.permissionMode, 'assisted');
});

test('completing task A leaves the live bar on the newer task B', () => {
  const tasks = new Map();
  noteActiveTask(tasks, {
    id: 'a',
    kind: 'shell',
    fullCommand: 'echo A',
    startedAt: 1_000,
    workspaceRoot: '/work',
  });
  noteActiveTask(tasks, {
    id: 'b',
    kind: 'shell',
    fullCommand: 'cd /work && pytest -q',
    startedAt: 5_000,
    workspaceRoot: '/work',
  });
  assert.equal(selectLiveTask(tasks)?.task.id, 'b');
  assert.equal(selectLiveTask(tasks)?.extra, 1);
  finishActiveTask(tasks, 'a');
  const live = selectLiveTask(tasks);
  assert.equal(live?.task.id, 'b');
  assert.equal(live?.task.startedAt, 5_000);
  assert.equal(live?.task.displayLabel, 'pytest -q');
  assert.equal(live?.task.fullCommand, 'cd /work && pytest -q');
  assert.equal(live?.extra, 0);
  assert.equal(collapsedTaskLabel('cd /work && pytest -q', '/work'), 'pytest -q');
  assert.equal(collapsedTaskLabel('cd /other && pytest -q', '/work'), 'cd /other && pytest -q');
});

test('ring buffer caps lines and bytes, strips ANSI, and flushes only when expanded', () => {
  assert.equal(stripAnsi('\u001b[31mred\u001b[0m'), 'red');
  let buf = '';
  for (let i = 0; i < 300; i += 1) buf = appendRing(buf, `line ${i}\n`);
  assert.ok(buf.split('\n').length <= LIVE_TASK_MAX_LINES);
  assert.ok(buf.includes('line 299'));
  assert.equal(buf.includes('line 0\n'), false);
  const wide = appendRing('', 'x'.repeat(LIVE_TASK_MAX_BYTES + 8_000));
  assert.ok(Buffer.byteLength(wide) <= LIVE_TASK_MAX_BYTES);
  const colored = appendRing('', '\u001b[32mok\u001b[0m');
  assert.equal(colored, 'ok');
  const snap = mergeTaskOutput('hello', 'hello world', 'snapshot');
  assert.equal(snap.output, 'hello world');
  const again = mergeTaskOutput('hello world', 'hello world', 'snapshot');
  assert.equal(again.delta, '');
  const appended = mergeTaskOutput('hello', '!', 'append');
  assert.equal(appended.output, 'hello!');

  const gate = new LiveOutputGate();
  assert.equal(gate.push('k', 'hidden', { enabled: false, now: 1_000 }), undefined);
  assert.equal(gate.push('k', 'one', { enabled: true, now: 1_000 })?.text, 'one');
  assert.equal(gate.push('k', 'two', { enabled: true, now: 1_050 }), undefined);
  assert.equal(gate.push('k', 'three', { enabled: true, now: 1_100 })?.text, 'twothree');
  assert.equal(gate.push('k', 'nope', { enabled: false, now: 2_000 }), undefined);

  const tab2: LiveTaskView = {
    tabId: 'tab-2',
    id: 'task-b',
    kind: 'shell',
    fullCommand: 'echo stay',
    displayLabel: 'echo stay',
    startedAt: 1,
    extraCount: 0,
    output: 'stay',
  };
  const ignored = reduceLiveTaskChunk(tab2, 'tab-2', {
    tabId: 'tab-1',
    taskId: 'task-a',
    text: 'from tab 1',
  });
  assert.equal(ignored, tab2);
  assert.equal(ignored?.output, 'stay');
});

test('background launch stays running and uses the description', () => {
  const parsed = parseBackgroundAgentLaunch(BACKGROUND);
  assert.equal(parsed?.agentId, 'agent-9');
  assert.equal(parsed?.description, 'Finish 100k Memgraph bench');
  assert.equal(parsed?.outputFile, '/tmp/tasks/agent-9.output');

  const run = createSubagentRun({
    subagentId: 'tc-1',
    rawInput: { prompt: 'do the bench' },
    now: 5_000,
  });
  const updated = applySubagentToolUpdate(run, {
    status: 'completed',
    rawOutput: BACKGROUND,
    now: 5_000,
  });
  assert.equal(updated.status, 'running');
  assert.equal(updated.completedAt, undefined);
  assert.match(updated.latestLine || '', /Finish 100k Memgraph bench/);
  assert.doesNotMatch(updated.latestLine || '', /duplicate/i);

  const rows = formatStepRows([
    {
      callId: 'tc-1',
      kind: 'agent',
      label: "Agent (general-purpose) · Do not duplicate this agent's work. · 0s",
      status: 'running',
      subagent: {
        agentType: 'general-purpose',
        runStatus: 'running',
        latestLine: "Do not duplicate this agent's work.",
        description: updated.background?.description,
        startedAt: updated.startedAt,
      },
    },
  ]);
  assert.equal(rows[0]?.primary, 'Finish 100k Memgraph bench');
  assert.equal(rows[0]?.runStatus, 'running');

  const tracker = new SubagentTracker();
  tracker.upsertFromToolCall({
    toolCallId: 'tc-1',
    name: 'agent',
    rawInput: { description: 'Finish 100k Memgraph bench' },
    rawOutput: BACKGROUND,
    status: 'completed',
    now: 5_000,
  });
  const done = tracker.completeByBackgroundAgentId('agent-9', 'completed', 9_000);
  assert.equal(done?.status, 'completed');
  assert.equal(done?.completedAt, 9_000);
  assert.equal((done?.completedAt ?? 0) - (done?.startedAt ?? 0), 4_000);
  const again = tracker.upsertFromToolCall({
    toolCallId: 'tc-1',
    name: 'agent',
    status: 'completed',
    rawOutput: BACKGROUND,
    now: 9_500,
  });
  assert.equal(again?.status, 'completed');
  assert.equal(again?.completedAt, 9_000);

  assert.deepEqual(
    parseSubagentResultCall({
      name: 'get-subagent-result',
      rawInput: { agentId: 'agent-9' },
      status: 'completed',
    }),
    { agentId: 'agent-9', status: 'completed' },
  );
  assert.equal(detectOutputTerminalState('error while compiling\n'), undefined);
  assert.equal(detectOutputTerminalState('{"status":"completed"}'), 'completed');
});

test('subagent output tail streams appends, tolerates ENOENT, and disposes', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'auggie-tail-'));
  const filePath = path.join(dir, 'agent.output');
  const missing = path.join(dir, 'later.output');
  try {
    assert.equal(isAllowedOutputPath(filePath, [os.tmpdir()]), true);
    assert.equal(isAllowedOutputPath('/etc/passwd', [os.tmpdir()]), false);
    assert.equal(isAllowedOutputPath(dir, [os.tmpdir()]), false);

    const lines = Array.from({ length: SUBAGENT_TAIL_MAX_LINES + 40 }, (_, i) => `row ${i}`);
    const capped = capInitialOutput(lines.join('\n'));
    assert.ok(capped.split('\n').length <= SUBAGENT_TAIL_MAX_LINES);
    const formatted = formatAgentOutput(
      '{"type":"tool","name":"query","text":"select 1"}\nplain\n',
    );
    assert.match(formatted, /query: select 1/);
    assert.match(formatted, /plain/);
    assert.doesNotMatch(formatted, /\{"type"/);

    fs.writeFileSync(filePath, 'hello\n');
    const seen: string[] = [];
    const tail = startSubagentOutputTail({
      filePath,
      allowedRoots: [os.tmpdir()],
      pollMs: 40,
      onText: (text) => seen.push(text),
    });
    assert.equal(tail.accepted, true);
    assert.match(seen.join(''), /hello/);
    fs.appendFileSync(filePath, '{"type":"tool","name":"query","text":"select 1"}\n');
    await new Promise((resolve) => setTimeout(resolve, 180));
    assert.match(seen.join(''), /query: select 1/);
    const before = seen.length;
    tail.dispose();
    fs.appendFileSync(filePath, 'after dispose\n');
    await new Promise((resolve) => setTimeout(resolve, 120));
    assert.equal(seen.length, before);

    const late: string[] = [];
    const waiting = startSubagentOutputTail({
      filePath: missing,
      allowedRoots: [os.tmpdir()],
      pollMs: 40,
      onText: (text) => late.push(text),
    });
    assert.equal(waiting.accepted, true);
    assert.equal(late.length, 0);
    fs.writeFileSync(missing, '\u001b[31mready\u001b[0m\n');
    await new Promise((resolve) => setTimeout(resolve, 180));
    assert.match(late.join(''), /ready/);
    assert.doesNotMatch(late.join(''), /\u001b/);
    waiting.dispose();

    const statusFile = path.join(dir, 'status.json');
    fs.writeFileSync(statusFile, '{"status":"failed"}');
    let terminal: string | undefined;
    const statusTail = startSubagentOutputTail({
      filePath,
      allowedRoots: [os.tmpdir()],
      pollMs: 40,
      onText: () => undefined,
      onTerminal: (status) => {
        terminal = status;
      },
    });
    await new Promise((resolve) => setTimeout(resolve, 120));
    assert.equal(terminal, 'failed');
    statusTail.dispose();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
