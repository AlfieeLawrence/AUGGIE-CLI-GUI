import assert from 'node:assert/strict';
import * as fs from 'fs';
import * as path from 'path';
import test, { describe } from 'node:test';
import { ViewBridge } from './viewBridge';
import { createTabSessionState } from './tabSession';
import { parsePlanUpdate, PlanEntryStore, planSummary } from './planEntries';
import { buildInlineDiff, findToolImages, INLINE_DIFF_MAX_LINES } from './inlinePreview';
import {
  agentStatus,
  backgroundNotificationText,
  modeBadge,
  normalizeBackgroundNotifyMode,
  shouldNotifyBackgroundEvent,
} from './backgroundNotifications';
import { formatStepRows } from './stepRowFormat';
import {
  filterRailAgents,
  filterRecentSessions,
  formatChangedFilesSummary,
  formatRelativeTime,
  groupRailAgents,
  moveRailFocus,
  railRowMeta,
  selectRecentSessions,
  subagentOpenTarget,
  type RailAgent,
} from './agentsRail';
import { mergeHasConflicts, mergeWorktreeGuard, removeWorktreeAndRecover, removeWorktreeGuard } from './worktreeIsolation';

function railAgent(partial: Partial<RailAgent> & { id: string }): RailAgent {
  return {
    title: partial.id,
    status: 'Idle',
    badge: 'I+',
    active: false,
    subagents: [],
    ...partial,
  };
}

describe('v3.0.0 shared view bridge', () => {
  test('sidebar and full-screen panel receive the same messages over one tab session set', () => {
    const sessions = new Map([
      ['tab-1', createTabSessionState({ tabId: 'tab-1', workspaceRoot: '/repo', sessionId: 'session-1' })],
      ['tab-2', createTabSessionState({ tabId: 'tab-2', workspaceRoot: '/repo', sessionId: 'session-2' })],
    ]);
    let spawnedProcesses = sessions.size;
    const bridge = new ViewBridge<{ postMessage(message: unknown): void }>();
    const sidebar: unknown[] = [];
    const panel: unknown[] = [];
    bridge.attach('sidebar', { postMessage: (message) => sidebar.push(message) });

    // Opening the full-screen panel subscribes to the existing sessions.
    bridge.attach('panel', { postMessage: (message) => panel.push(message) });
    assert.equal(spawnedProcesses, 2);
    assert.equal(bridge.size, 2);

    const list = { type: 'threads:list', activeThreadId: 'tab-1', openThreadIds: [...sessions.keys()] };
    const chunk = { type: 'stream:chunk', turnId: 't1', delta: 'hello', threadId: 'tab-1' };
    bridge.post(list);
    bridge.post(chunk);
    assert.deepEqual(sidebar, [list, chunk]);
    assert.deepEqual(panel, [list, chunk]);

    sessions.get('tab-2')!.isTurning = true;
    assert.equal(sessions.get('tab-1')!.sessionId, 'session-1');
    assert.equal(sessions.get('tab-2')!.sessionId, 'session-2');
    assert.equal(spawnedProcesses, sessions.size);

    bridge.postTo('panel', { type: 'view:layout', mode: 'panel' });
    assert.equal(sidebar.length, 2);
    assert.equal(panel.length, 3);

    bridge.detach('panel');
    bridge.post({ type: 'turn:state' });
    assert.equal(panel.length, 3);
    assert.equal(sidebar.length, 3);
    assert.deepEqual(bridge.ids(), ['sidebar']);
  });
});

describe('v3.0.0 ACP plan entries', () => {
  test('parses native plan updates and keeps each tab isolated', () => {
    const entries = parsePlanUpdate({
      sessionUpdate: 'plan',
      entries: [
        { content: 'Inspect code', priority: 'high', status: 'completed' },
        { content: 'Implement change', priority: 'medium', status: 'in_progress' },
        { content: 'Run tests', status: 'pending' },
        { content: 'Broken step', status: 'failed' },
      ],
    });
    assert.ok(entries);
    assert.equal(entries.length, 4);
    assert.equal(entries[0]!.status, 'completed');
    assert.equal(entries[1]!.status, 'in_progress');
    assert.equal(entries[3]!.status, 'failed');
    assert.equal(parsePlanUpdate({ sessionUpdate: 'agent_message_chunk' }), undefined);

    const summary = planSummary(entries);
    assert.equal(summary.label, 'Plan · 1 / 4 completed');
    assert.equal(summary.current, 'Implement change');

    const store = new PlanEntryStore();
    store.set('tab-1', entries);
    store.set('tab-3', [{ id: 'x', content: 'Plan tab step', status: 'pending' }]);
    assert.equal(store.get('tab-1').length, 4);
    assert.equal(store.get('tab-2').length, 0);
    assert.deepEqual(store.get('tab-3').map((entry) => entry.content), ['Plan tab step']);
    store.get('tab-1')[0]!.content = 'mutated copy';
    assert.equal(store.get('tab-1')[0]!.content, 'Inspect code');
    store.set('tab-1', []);
    assert.equal(store.get('tab-1').length, 0);
    assert.equal(store.get('tab-3').length, 1);
  });
});

describe('v3.0.0 inline previews', () => {
  test('inline diff is capped at 40 lines and marks truncation', () => {
    const oldText = Array.from({ length: 60 }, (_, i) => `old line ${i}`).join('\n');
    const newText = Array.from({ length: 60 }, (_, i) => `new line ${i}`).join('\n');
    const preview = buildInlineDiff('src/app.ts', oldText, newText);
    assert.equal(INLINE_DIFF_MAX_LINES, 40);
    assert.equal(preview.lines.length, 40);
    assert.equal(preview.truncated, true);
    assert.equal(preview.totalLines, 120);
    assert.ok(preview.lines.some((line) => line.kind === 'del'));

    const small = buildInlineDiff('a.txt', 'one\ntwo\n', 'one\nthree\n');
    assert.equal(small.truncated, false);
    assert.deepEqual(small.lines, [
      { kind: 'del', text: 'two' },
      { kind: 'add', text: 'three' },
    ]);

    const rows = formatStepRows([
      { callId: 'edit-1', kind: 'edit', label: 'src/app.ts', path: 'src/app.ts', status: 'done', diffPreview: small },
    ]);
    assert.equal(rows[0]!.diffPreview?.path, 'a.txt');
  });

  test('finds image payloads and screenshot paths in tool results', () => {
    const images = findToolImages(
      [{ type: 'content', content: { type: 'image', data: 'iVBORw0KGgo=', mimeType: 'image/png' } }],
      'Saved screenshot to /tmp/playwright/shot.png',
    );
    assert.equal(images[0]!.data, 'iVBORw0KGgo=');
    assert.ok(images.some((image) => image.filePath === '/tmp/playwright/shot.png'));
  });
});

describe('v3.0.0 background notifications', () => {
  const base = { backgroundTab: true, windowUnfocused: false, viewHidden: false };

  test('off, approvals, and all gate background events', () => {
    assert.equal(normalizeBackgroundNotifyMode(undefined), 'approvals');
    assert.equal(normalizeBackgroundNotifyMode('all'), 'all');
    assert.equal(normalizeBackgroundNotifyMode('approvals', false), 'off');

    assert.equal(shouldNotifyBackgroundEvent({ ...base, mode: 'off', kind: 'approval' }), false);
    assert.equal(shouldNotifyBackgroundEvent({ ...base, mode: 'off', kind: 'finished', durationMs: 60_000 }), false);

    assert.equal(shouldNotifyBackgroundEvent({ ...base, mode: 'approvals', kind: 'approval' }), true);
    assert.equal(shouldNotifyBackgroundEvent({ ...base, mode: 'approvals', kind: 'finished', durationMs: 60_000 }), false);

    assert.equal(shouldNotifyBackgroundEvent({ ...base, mode: 'all', kind: 'approval' }), true);
    assert.equal(shouldNotifyBackgroundEvent({ ...base, mode: 'all', kind: 'finished', durationMs: 16_000 }), true);
    assert.equal(shouldNotifyBackgroundEvent({ ...base, mode: 'all', kind: 'finished', durationMs: 10_000 }), false);

    assert.equal(
      shouldNotifyBackgroundEvent({
        mode: 'all',
        kind: 'approval',
        backgroundTab: false,
        windowUnfocused: false,
        viewHidden: false,
      }),
      false,
    );
    assert.equal(
      shouldNotifyBackgroundEvent({
        mode: 'all',
        kind: 'finished',
        backgroundTab: false,
        windowUnfocused: true,
        viewHidden: false,
        durationMs: 20_000,
      }),
      true,
    );

    assert.equal(backgroundNotificationText('approval', 'Worktree feature'), 'Auggie: "Worktree feature" needs permission');
    assert.equal(backgroundNotificationText('finished', 'Worktree feature'), 'Auggie: "Worktree feature" finished');
  });

  test('agent rail status and mode badges', () => {
    assert.equal(agentStatus({ approval: true, streaming: true }), 'Needs Approval');
    assert.equal(agentStatus({ streaming: true }), 'Streaming');
    assert.equal(agentStatus({ backgroundAgents: 1 }), 'Sub-Agent Running');
    assert.equal(agentStatus({ hibernated: true }), 'Hibernated');
    assert.equal(agentStatus({}), 'Idle');
    assert.equal(modeBadge({ permissionMode: 'assisted' }), 'A');
    assert.equal(modeBadge({ permissionMode: 'interactive_plus' }), 'I+');
    assert.equal(modeBadge({ permissionMode: 'autopilot', readOnly: true }), 'RO');
    assert.equal(modeBadge({ permissionMode: 'autopilot', planMode: true }), 'Plan');
  });

  test('manifest registers the Agents Panel, quick switch, and notification setting', () => {
    const pkg = JSON.parse(fs.readFileSync(path.resolve('package.json'), 'utf8'));
    const commands = pkg.contributes.commands.map((command: { command: string; title: string }) => command);
    assert.ok(commands.some((command: { command: string; title: string }) => command.command === 'auggieChat.openAgentsPanel' && command.title === 'Auggie: Open Full-Screen Agents Panel'));
    assert.ok(commands.some((command: { command: string }) => command.command === 'auggieChat.quickSwitchAgent'));
    const setting = pkg.contributes.configuration.properties['auggie.notifyOnBackgroundEvents'];
    assert.equal(setting.default, 'approvals');
    assert.deepEqual(setting.enum, ['off', 'approvals', 'all']);
    assert.equal(pkg.version, '3.4.1');
    const css = fs.readFileSync(path.resolve('webview', 'styles.css'), 'utf8');
    assert.ok(css.includes('@media (min-width: 720px)'));
    assert.ok(/\.plan-strip-list\s*\{[^}]*max-height:\s*160px;[^}]*overflow-y:\s*auto;/.test(css));
  });
});

describe('v3.0.0 agents rail', () => {
  test('clicking a nested sub-agent opens that sub-agent live output on the parent tab', () => {
    const runs = [
      { subagentId: 'call-1', background: { agentId: 'bg-1' } },
      { subagentId: 'call-2', background: { agentId: 'bg-2' } },
    ];
    assert.equal(subagentOpenTarget('bg-2', runs), 'call-2');
    assert.equal(subagentOpenTarget('call-1', runs), 'call-1');
    assert.equal(subagentOpenTarget('bg-new', runs), 'bg-new');

    const webview = fs.readFileSync(path.resolve('webview', 'main.ts'), 'utf8');
    assert.ok(webview.includes("post({ type: 'agents:openSubagent', tabId: agent.id, agentId: sub.id });"));
    assert.ok(webview.includes("post({ type: 'subscribeSubagentOutput', tabId: state.activeThreadId, agentId });"));
    assert.ok(webview.includes('openSubagentDrawer(target);'));
    const host = fs.readFileSync(path.resolve('src', 'chatViewProvider.ts'), 'utf8');
    assert.ok(host.includes("type: 'subagent:open',"));
    assert.ok(host.includes('await this.resumeThreadOrSession(tabId);'));
  });

  test('groups agents as Pinned, Needs attention, Running, then Idle', () => {
    const agents = [
      railAgent({ id: 'idle', status: 'Idle' }),
      railAgent({ id: 'run', status: 'Streaming' }),
      railAgent({ id: 'approval', status: 'Needs Approval' }),
      railAgent({ id: 'ask', status: 'Idle', elicitation: true }),
      railAgent({ id: 'pin', status: 'Streaming', pinned: true }),
      railAgent({ id: 'sleep', status: 'Hibernated' }),
      railAgent({ id: 'sub', status: 'Sub-Agent Running' }),
    ];
    const groups = groupRailAgents(agents, [{ id: 's1', title: 'Old session', updatedAt: '2026-12-01T00:00:00Z' }]);
    assert.deepEqual(groups.map((group) => group.id), ['pinned', 'attention', 'running', 'idle', 'recent']);
    assert.deepEqual(groups[0]!.agents.map((a) => a.id), ['pin']);
    assert.deepEqual(groups[1]!.agents.map((a) => a.id), ['approval', 'ask']);
    assert.deepEqual(groups[2]!.agents.map((a) => a.id), ['run', 'sub']);
    assert.deepEqual(groups[3]!.agents.map((a) => a.id), ['idle', 'sleep']);
    assert.equal(groups[4]!.recent.length, 1);
    assert.deepEqual(groupRailAgents([railAgent({ id: 'only' })]).map((group) => group.id), ['idle']);
  });

  test('filters by name, status, worktree, and model', () => {
    const agents = [
      railAgent({ id: 'a', title: 'Worktree feature', status: 'Streaming', worktree: 'feature', model: 'claude-opus' }),
      railAgent({ id: 'b', title: 'Primary checkout', status: 'Needs Approval', model: 'gpt-6' }),
      railAgent({ id: 'c', title: 'Plan tab', status: 'Idle' }),
    ];
    assert.deepEqual(filterRailAgents(agents, 'worktree').map((a) => a.id), ['a']);
    assert.deepEqual(filterRailAgents(agents, 'feature').map((a) => a.id), ['a']);
    assert.deepEqual(filterRailAgents(agents, 'GPT').map((a) => a.id), ['b']);
    assert.deepEqual(filterRailAgents(agents, '', 'attention').map((a) => a.id), ['b']);
    assert.deepEqual(filterRailAgents(agents, '', 'running').map((a) => a.id), ['a', 'b']);
    assert.equal(filterRailAgents(agents, 'missing').length, 0);
    const recent = [{ id: 'r', title: 'Refactor parser', updatedAt: '' }];
    assert.equal(filterRecentSessions(recent, 'parser').length, 1);
    assert.equal(filterRecentSessions(recent, '', 'running').length, 0);
  });

  test('recent sessions exclude open sessions and keep the newest ten', () => {
    const sessions = Array.from({ length: 14 }, (_, i) => ({
      id: `s${i}`,
      title: `Session ${i}`,
      updatedAt: new Date(Date.UTC(2026, 11, 1 + i)).toISOString(),
    }));
    const picked = selectRecentSessions(sessions, ['s13', 's12']);
    assert.equal(picked.length, 10);
    assert.equal(picked[0]!.id, 's11');
    assert.ok(!picked.some((session) => session.id === 's13' || session.id === 's12'));
  });

  test('row metadata shows changed files and relative or elapsed time', () => {
    const now = Date.UTC(2026, 11, 20, 12, 0, 0);
    assert.equal(formatChangedFilesSummary(3, 42, 8), '3 files · +42/-8');
    assert.equal(formatChangedFilesSummary(1, 2, 0), '1 file · +2/-0');
    assert.equal(formatChangedFilesSummary(0, 0, 0), '');
    assert.equal(formatRelativeTime(now - 2 * 60_000, now), '2m ago');
    assert.equal(formatRelativeTime(now - 3 * 3_600_000, now), '3h ago');

    const idle = railRowMeta(
      railAgent({
        id: 'x',
        worktree: 'feature',
        model: 'augment/claude-opus',
        cost: '4 cr',
        changedFiles: 3,
        additions: 42,
        deletions: 8,
        lastActivityAt: now - 2 * 60_000,
      }),
      now,
    );
    assert.deepEqual(idle, ['feature', 'claude-opus 4 cr', '3 files · +42/-8', '2m ago']);

    const running = railRowMeta(railAgent({ id: 'y', status: 'Streaming', startedAt: now - 42_000 }), now);
    assert.deepEqual(running, ['42s']);
    assert.equal(moveRailFocus(0, 1, 3), 1);
    assert.equal(moveRailFocus(2, 1, 3), 2);
    assert.equal(moveRailFocus(-1, -1, 3), 2);
  });
});

describe('v3.0.0 worktree lifecycle guards', () => {
  test('merge refuses when the primary checkout is dirty', () => {
    const base = { branch: 'feature', worktreePath: '/repo/.worktrees/feature', primaryRoot: '/repo', verified: true };
    const dirty = mergeWorktreeGuard({ ...base, primaryStatus: ' M src/app.ts\n' });
    assert.equal(dirty.ok, false);
    assert.match((dirty as { reason: string }).reason, /uncommitted changes/);
    assert.deepEqual(mergeWorktreeGuard({ ...base, primaryStatus: '' }), { ok: true });
    assert.equal(mergeWorktreeGuard({ ...base, primaryStatus: '', verified: false }).ok, false);
    assert.equal(mergeWorktreeGuard({ ...base, primaryStatus: '', branch: '' }).ok, false);
    assert.equal(mergeWorktreeGuard({ ...base, primaryStatus: '', worktreePath: '/repo' }).ok, false);
    assert.equal(mergeHasConflicts({ code: 1, stdout: 'CONFLICT (content): Merge conflict in src/app.ts', stderr: '' }), true);
    assert.equal(mergeHasConflicts({ code: 1, stdout: '', stderr: 'fatal: not something we can merge' }), false);
  });

  test('removing a worktree with uncommitted changes requires confirmation', () => {
    const base = { worktreePath: '/repo/.worktrees/feature', primaryRoot: '/repo', verified: true };
    const blocked = removeWorktreeGuard({ ...base, worktreeStatus: '?? notes.txt\n', confirmedDirty: false });
    assert.equal(blocked.ok, false);
    assert.equal((blocked as { needsConfirmation: boolean }).needsConfirmation, true);
    assert.deepEqual(
      removeWorktreeGuard({ ...base, worktreeStatus: '?? notes.txt\n', confirmedDirty: true }),
      { ok: true, force: true },
    );
    assert.deepEqual(removeWorktreeGuard({ ...base, worktreeStatus: '', confirmedDirty: false }), { ok: true, force: false });
    assert.equal(removeWorktreeGuard({ ...base, worktreeStatus: '', confirmedDirty: false, worktreePath: '/repo' }).ok, false);

    const host = fs.readFileSync(path.resolve('src', 'chatViewProvider.ts'), 'utf8');
    assert.ok(host.includes("...(guard.force ? ['--force'] : [])"));
    assert.ok(host.includes("'Discard Changes and Remove'"));
  });

  test('a failed worktree removal stops the process first and restores the tab', async () => {
    const calls: string[] = [];
    const failure = { code: 128, stdout: '', stderr: "fatal: validation failed, cannot remove working tree: 'feature' is locked" };
    const base = {
      stopProcess: async () => { calls.push('stop'); },
      remove: async () => { calls.push('remove'); return failure; },
      hibernate: () => { calls.push('hibernate'); },
      respawn: async () => { calls.push('respawn'); },
    };

    const background = await removeWorktreeAndRecover({ ...base, isActive: false });
    assert.deepEqual(calls, ['stop', 'remove', 'hibernate']);
    assert.deepEqual(background, { removed: false, recovery: 'hibernated', error: failure.stderr });

    calls.length = 0;
    const active = await removeWorktreeAndRecover({ ...base, isActive: true });
    assert.deepEqual(calls, ['stop', 'remove', 'respawn']);
    assert.equal(active.removed, false);
    assert.equal(!active.removed && active.recovery, 'respawned');

    calls.length = 0;
    const respawnFailed = await removeWorktreeAndRecover({
      ...base,
      isActive: true,
      respawn: async () => { calls.push('respawn'); throw new Error('CLI unavailable'); },
    });
    assert.deepEqual(calls, ['stop', 'remove', 'respawn', 'hibernate']);
    assert.equal(!respawnFailed.removed && respawnFailed.recovery, 'hibernated-after-respawn-failure');
    assert.equal(!respawnFailed.removed && respawnFailed.respawnError, 'CLI unavailable');

    calls.length = 0;
    const removed = await removeWorktreeAndRecover({
      ...base,
      isActive: true,
      remove: async () => { calls.push('remove'); return { code: 0, stdout: '', stderr: '' }; },
    });
    assert.deepEqual(removed, { removed: true });
    assert.deepEqual(calls, ['stop', 'remove']);

    const host = fs.readFileSync(path.resolve('src', 'chatViewProvider.ts'), 'utf8');
    assert.ok(host.includes('removeWorktreeAndRecover({'));
    assert.ok(host.includes("stopProcess: () => this.tabSessions.shutdownTransport(tabId)"));
  });

  test('narrow sidebar styles scrollbars, tab overflow, and the short plan summary', () => {
    const css = fs.readFileSync(path.resolve('webview', 'styles.css'), 'utf8');
    assert.match(css, /scrollbar-color:\s*var\(--vscode-scrollbarSlider-background/);
    assert.match(css, /\*::-webkit-scrollbar-thumb:hover\s*\{\s*background:\s*var\(--vscode-scrollbarSlider-hoverBackground/);
    assert.match(css, /\.tab-bar\.overflow-right \.tab-overflow-right/);
    assert.match(css, /@media \(max-width: 319px\)\s*\{\s*\.plan-strip-prefix,\s*\.plan-strip-count \{ display: none; \}/);
    const ui = fs.readFileSync(path.resolve('webview', 'main.ts'), 'utf8');
    assert.ok(ui.includes("scrollIntoView({ inline: 'nearest', block: 'nearest' })"));
    assert.match(ui, /tabsRow\.addEventListener\(\s*'wheel'/);
    assert.ok(ui.includes('header.title ='));
  });
});
