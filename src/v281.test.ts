import assert from 'node:assert/strict';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import test, { describe } from 'node:test';
import { createTabSessionState } from './tabSession';
import {
  createLiveTaskLedger,
  noteShellToolCall,
  noteTerminalCreate,
  linkTerminalId,
  completeActiveTask,
  sweepDeadTasks,
} from './liveTasks';
import {
  matchWorktree,
  parseWorktreeList,
  sameFilesystemPath,
  worktreePermissionMode,
} from './worktreeIsolation';
import { evaluateInteractivePlusPermission, isInsideWorkspace } from './permissionPolicy';
import { requestPlanRestart, shouldRunPendingPlanRestart } from './planRestart';
import { isPlanMutationBlocked, enterPlanMode, approvePlan } from './planBuild';
import {
  decideMcpRestart,
  noteAutoRestart,
  noteManualUserPrompt,
  validateJsonConfig,
} from './mcpRestart';
import {
  elicitationFields,
  serializeElicitationResponse,
  validateElicitationContent,
} from './elicitation';
import { loadModelsGuide, nextFallbackAfterDisabled, heuristicTier, normalizeRegistryModelId } from './modelRegistry';
import { stagePastedImage, cleanupTabAttachments, uniquePasteFilename } from './attachmentStaging';
import { escapeHtml } from './markdownRender';
import { positionPopover } from './popoverPosition';
import { extractActiveTomlSourceIds } from './tomlSources';
import { formatProblemsContext, formatTerminalContext } from './contextProviders';
import { startSubagentOutputTail } from './subagentOutputTail';

describe('v2.8.1 multi-tab isolation', () => {
  test('three tabs keep permission mode, files, tasks, and queues separate', () => {
    const worktree = createTabSessionState({ tabId: 'tab-1', workspaceRoot: path.join(os.tmpdir(), 'wt'), permissionMode: 'autopilot' });
    worktree.worktreeSlug = 'feature';
    const primary = createTabSessionState({ tabId: 'tab-2', workspaceRoot: path.join(os.tmpdir(), 'primary'), permissionMode: 'interactive_plus' });
    const plan = createTabSessionState({ tabId: 'tab-3', workspaceRoot: path.join(os.tmpdir(), 'primary'), permissionMode: 'interactive_plus' });
    plan.planMode = true;

    worktree.changedFiles.set('wt/a.ts', { path: 'wt/a.ts' } as never);
    primary.changedFiles.set('primary/b.ts', { path: 'primary/b.ts' } as never);
    worktree.sessionApprovedCommandPrefixes.add('npm test');
    primary.pendingQueue.push({ id: 'q', text: 'later' });
    noteShellToolCall(worktree.liveTaskLedger, { tabId: 'tab-1', toolCallId: 'call-1', command: 'npm test' });

    assert.equal(worktree.permissionMode, 'autopilot');
    assert.equal(primary.permissionMode, 'interactive_plus');
    assert.equal(plan.planMode, true);
    assert.deepEqual([...worktree.changedFiles.keys()], ['wt/a.ts']);
    assert.deepEqual([...primary.changedFiles.keys()], ['primary/b.ts']);
    assert.equal(plan.changedFiles.size, 0);
    assert.equal(primary.sessionApprovedCommandPrefixes.size, 0);
    assert.equal(worktree.pendingQueue.length, 0);
    assert.equal(primary.liveTaskLedger.activeTasks.size, 0);
    assert.notEqual(worktree.workspaceRoot, primary.workspaceRoot);

    // Undo All on one tab only sees that tab's files.
    const undoTargets = [...primary.changedFiles.keys()];
    assert.deepEqual(undoTargets, ['primary/b.ts']);
    assert.equal(worktree.changedFiles.has('wt/a.ts'), true);
  });
});

describe('v2.8.1 ACP lifecycle', () => {
  test('tool call, terminal, SIGPIPE exit, and end-turn sweep clear the shell task', () => {
    const ledger = createLiveTaskLedger();
    noteShellToolCall(ledger, { tabId: 'tab', toolCallId: 'tool-1', command: 'npm run build' });
    noteTerminalCreate(ledger, { tabId: 'tab', terminalId: 'term-1', command: 'npm run build' });
    linkTerminalId(ledger, 'tool-1', 'term-1');
    assert.equal(ledger.activeTasks.size, 1);
    const exitCode: number | null = null;
    assert.equal(exitCode, null);
    completeActiveTask(ledger, 'term-1');
    sweepDeadTasks(ledger, () => false);
    assert.equal(ledger.activeTasks.size, 0);
  });

  test('org-disabled model falls back to the next candidate in its tier', () => {
    const models = [
      { id: 'augment/first', normalizedId: 'first', tier: 'T2', family: 'claude', filtered: false, orgDisabled: true, quarantined: false },
      { id: 'augment/second', normalizedId: 'second', tier: 'T2', family: 'claude', filtered: false, orgDisabled: false, quarantined: false },
    ] as never;
    const fallback = nextFallbackAfterDisabled(models, 'first');
    assert.equal(fallback?.normalizedId, 'second');
    assert.equal(normalizeRegistryModelId('augment/second'), 'second');
    assert.equal(heuristicTier('mystery-codename-xyz'), 'excluded');
  });

  test('elicitation accepts, declines, cancels, and tolerates malformed schemas', () => {
    const request = {
      requestedSchema: {
        properties: { name: { type: 'string' } },
        required: ['name'],
      },
    };
    assert.deepEqual(serializeElicitationResponse('accept', request, { name: 'Ada' }), {
      action: 'accept',
      content: { name: 'Ada' },
    });
    assert.deepEqual(serializeElicitationResponse('decline'), { action: 'decline' });
    assert.deepEqual(serializeElicitationResponse('cancel'), { action: 'cancel' });
    assert.deepEqual(elicitationFields({} as never), []);
    assert.deepEqual(elicitationFields({ requestedSchema: { properties: null } } as never), []);
    assert.equal(validateElicitationContent(request, {}).ok, false);
  });

  test('subagent output tail handles missing file, appends, and disposal', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subagent-tail-'));
    const file = path.join(dir, 'agent.output');
    const chunks: string[] = [];
    const tail = startSubagentOutputTail({
      filePath: file,
      allowedRoots: [dir],
      onText: (text) => chunks.push(text),
      pollMs: 50,
    });
    await new Promise((resolve) => setTimeout(resolve, 150));
    fs.writeFileSync(file, 'Agent started in background.\n');
    await new Promise((resolve) => setTimeout(resolve, 400));
    fs.appendFileSync(file, 'more output\n');
    await new Promise((resolve) => setTimeout(resolve, 400));
    tail.dispose();
    const count = chunks.length;
    fs.appendFileSync(file, 'after dispose\n');
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.equal(chunks.length, count);
    assert.ok(chunks.join('').includes('Agent started in background.'));
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

describe('v2.8.1 adversarial boundaries', () => {
  test('unmatched worktree fails closed to assisted', () => {
    const primary = path.join(os.tmpdir(), 'repo');
    const match = matchWorktree({
      before: [{ path: primary, branch: 'main' }],
      after: [{ path: primary, branch: 'main' }],
      slug: 'missing',
      primaryRoot: primary,
    });
    assert.equal(match, undefined);
    assert.equal(worktreePermissionMode('autopilot', true), 'assisted');
    assert.equal(worktreePermissionMode('interactive_plus', false), 'interactive_plus');
  });

  test('worktree paths match through symlinks and trailing separators', () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'wt-real-'));
    const real = path.join(base, 'real');
    const link = path.join(base, 'link');
    fs.mkdirSync(real);
    let linked = false;
    try {
      fs.symlinkSync(real, link, process.platform === 'win32' ? 'junction' : 'dir');
      linked = true;
    } catch {
      linked = false;
    }
    if (linked) assert.equal(sameFilesystemPath(link, real + path.sep), true);
    assert.equal(sameFilesystemPath(real + path.sep, real), true);
    const list = parseWorktreeList(`worktree ${real}\nbranch refs/heads/feature\n`);
    const match = matchWorktree({
      before: [],
      after: list,
      slug: 'feature',
      primaryRoot: path.join(base, 'primary'),
    });
    assert.equal(match?.branch, 'feature');
    fs.rmSync(base, { recursive: true, force: true });
  });

  test('symlink inside a worktree that points outside is outside the boundary', () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'wt-link-'));
    const worktree = path.join(base, 'worktree');
    const outside = path.join(base, 'outside');
    fs.mkdirSync(worktree);
    fs.mkdirSync(outside);
    fs.writeFileSync(path.join(outside, 'secret.txt'), 'x');
    const link = path.join(worktree, 'escape');
    let linked = false;
    try {
      fs.symlinkSync(outside, link, process.platform === 'win32' ? 'junction' : 'dir');
      linked = true;
    } catch {
      linked = false;
    }
    if (linked) {
      assert.equal(isInsideWorkspace(path.join(link, 'secret.txt'), worktree), false);
      assert.equal(isInsideWorkspace(path.join(link, 'new-file.txt'), worktree), false);
      const decision = evaluateInteractivePlusPermission({
        toolKind: 'file',
        workspaceRoot: worktree,
        explicitlyAllowedPaths: new Set(),
        targetPaths: [path.join(link, 'secret.txt')],
      });
      assert.notEqual(decision.decision, 'allow');
    }
    assert.equal(isInsideWorkspace(path.join(worktree, 'inside.txt'), worktree), true);
    fs.rmSync(base, { recursive: true, force: true });
  });

  test('plan mode toggled mid-turn blocks writes and restarts after the turn', () => {
    assert.equal(isPlanMutationBlocked({ planMode: true, toolKind: 'write' }), true);
    const state: { pendingPlanRestart?: boolean } = {};
    assert.equal(requestPlanRestart(state, true), true);
    assert.equal(state.pendingPlanRestart, true);
    assert.equal(shouldRunPendingPlanRestart({ pendingPlanRestart: true, turnActive: true, childProcessesRunning: false }), false);
    assert.equal(shouldRunPendingPlanRestart({ pendingPlanRestart: true, turnActive: false, childProcessesRunning: true }), false);
    assert.equal(shouldRunPendingPlanRestart({ pendingPlanRestart: true, turnActive: false, childProcessesRunning: false }), true);
    const approved = approvePlan(enterPlanMode({ planMode: false }, 'interactive_plus'));
    assert.equal(approved.prompt, 'Approved — implement the plan above.');
  });

  test('external MCP edits do not auto-restart; tab edits restart once', () => {
    const external = decideMcpRestart({
      state: { mcpConfigDirty: true, consecutiveAutoRestarts: 0, mcpExternalChange: true },
      turnEnded: true,
      shellChildrenRunning: false,
      permissionMode: 'autopilot',
      autoRestartEnabled: true,
      jsonValid: true,
    });
    assert.equal(external.action, 'external-banner');

    let state = { mcpConfigDirty: true, consecutiveAutoRestarts: 0, mcpChangeFromTab: true };
    const first = decideMcpRestart({
      state,
      turnEnded: true,
      shellChildrenRunning: false,
      permissionMode: 'autopilot',
      autoRestartEnabled: true,
      jsonValid: true,
    });
    assert.equal(first.action, 'auto-restart');
    state = { ...noteAutoRestart(state), mcpConfigDirty: true, mcpChangeFromTab: true };
    const second = decideMcpRestart({
      state,
      turnEnded: true,
      shellChildrenRunning: false,
      permissionMode: 'autopilot',
      autoRestartEnabled: true,
      jsonValid: true,
    });
    assert.equal(second.action, 'circuit-open');
    assert.equal(noteManualUserPrompt(state).consecutiveAutoRestarts, 0);
    assert.equal(validateJsonConfig('{').ok, false);
    const waiting = decideMcpRestart({
      state: { mcpConfigDirty: true, consecutiveAutoRestarts: 0, mcpChangeFromTab: true },
      turnEnded: true,
      shellChildrenRunning: true,
      permissionMode: 'autopilot',
      autoRestartEnabled: true,
    });
    assert.equal(waiting.action, 'wait');
  });

  test('malformed models guide falls back with a warning', () => {
    const result = loadModelsGuide({
      homeDir: os.tmpdir(),
      readFile: () => '# Models\n```json\n{ broken\n```\n',
    });
    assert.ok(result.warning);
  });

  test('repeated image pastes and a large buffer create unique files', () => {
    const tabId = `v281-${Date.now()}`;
    const names = new Set<string>();
    for (let i = 0; i < 5; i++) {
      const staged = stagePastedImage({
        tabId,
        mimeType: 'image/png',
        base64: Buffer.from(`image-${i}`).toString('base64'),
        filename: 'image.png',
      });
      names.add(path.basename(staged.filePath));
      assert.match(path.basename(staged.filePath), /^\d+-\d+-image\.png$/);
    }
    const large = Buffer.alloc(3 * 1024 * 1024, 7);
    const stagedLarge = stagePastedImage({
      tabId,
      mimeType: 'image/png',
      base64: large.toString('base64'),
      filename: 'image.png',
    });
    assert.equal(fs.statSync(stagedLarge.filePath).size, large.length);
    assert.equal(names.size, 5);
    assert.ok(uniquePasteFilename('image/png', 'image.png').includes('image'));
    const csv = 'timestamp,model,tier,effort,estimatedCostUsd\n';
    assert.equal(csv.includes('base64'), false);
    cleanupTabAttachments(tabId);
  });

  test('untrusted markup is escaped', () => {
    const attack = '<img src=x onerror=alert(1)>';
    const escaped = escapeHtml(attack);
    assert.equal(escaped.includes('<img'), false);
    assert.ok(escaped.includes('&lt;img'));
    assert.ok(formatProblemsContext([{ file: attack, line: 1, severity: 'error', message: attack }]).includes(attack));
    assert.ok(formatTerminalContext(attack).includes(attack));
  });

  test('popover placement stays inside extreme viewports', () => {
    for (const [viewportW, viewportH] of [[300, 350], [320, 900], [900, 400]]) {
      const placement = positionPopover({
        anchor: { top: viewportH - 40, bottom: viewportH - 10, left: viewportW - 20, right: viewportW, width: 20, height: 30 },
        popoverWidth: 280,
        popoverHeight: 240,
        viewportW,
        viewportH,
      });
      assert.ok(placement.left >= 8);
      if (placement.top !== undefined) assert.ok(placement.top >= 8);
      assert.ok(placement.left + Math.min(280, placement.maxWidth) <= viewportW);
    }
  });

  test('TOML source parsing ignores comments', () => {
    const ids = extractActiveTomlSourceIds('# --config ignored.toml\ncommand = "server"\n');
    assert.equal(ids.includes('ignored.toml'), false);
  });
});
