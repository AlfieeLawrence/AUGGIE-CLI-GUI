import assert from 'node:assert/strict';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import test, { describe } from 'node:test';
import { matchWorktree, parseWorktreeList, sameFilesystemPath, worktreePermissionMode } from './worktreeIsolation';
import { cleanupTabAttachments, stageDroppedPath, stagePastedImage } from './attachmentStaging';
import { buildAuggieAcpArgs, readOnlyToolsArg } from './auggieArgs';
import { planRestartSessionId, requestPlanRestart, shouldRunPendingPlanRestart } from './planRestart';
import { approvePlan, enterPlanMode } from './planBuild';
import { createTabSessionState } from './tabSession';

describe('v2.8.2 unnamed worktrees', () => {
  test('unnamed /worktree matches the single new entry from the before/after diff', () => {
    const primary = path.join(os.tmpdir(), 'v282-primary');
    const created = path.join(os.tmpdir(), 'v282-auto-generated');
    const before = parseWorktreeList(`worktree ${primary}\nbranch refs/heads/main\n`);
    const after = parseWorktreeList(
      `worktree ${primary}\nbranch refs/heads/main\n\nworktree ${created}${path.sep}\nbranch refs/heads/auggie-auto\n`,
    );
    const match = matchWorktree({ before, after, slug: '', primaryRoot: primary });
    assert.equal(match?.branch, 'auggie-auto');
    assert.equal(worktreePermissionMode('autopilot', match === undefined), 'autopilot');
  });

  test('unnamed /worktree fails closed when no unique new worktree appears', () => {
    const primary = path.join(os.tmpdir(), 'v282-primary');
    const before = parseWorktreeList(`worktree ${primary}\nbranch refs/heads/main\n`);
    const none = matchWorktree({ before, after: before, slug: '', primaryRoot: primary });
    assert.equal(none, undefined);
    assert.equal(worktreePermissionMode('autopilot', true), 'assisted');

    const ambiguous = parseWorktreeList(
      `worktree ${primary}\nbranch refs/heads/main\n\nworktree ${path.join(os.tmpdir(), 'v282-a')}\nbranch refs/heads/a\n\nworktree ${path.join(os.tmpdir(), 'v282-b')}\nbranch refs/heads/b\n`,
    );
    assert.equal(matchWorktree({ before, after: ambiguous, slug: '', primaryRoot: primary }), undefined);
  });

  test('path comparison ignores trailing separators and slash style', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'v282-path-'));
    assert.equal(sameFilesystemPath(dir + '/', dir), true);
    assert.equal(sameFilesystemPath(dir.replace(/\\/g, '/') + '/', dir.replace(/\//g, '\\')), true);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

describe('v2.8.2 dropped file names', () => {
  test('repeated byte-staged drops and pastes named screenshot.png get distinct files', () => {
    const tabId = `v282-${Date.now()}`;
    const paths = new Set<string>();
    const payload = Buffer.from('screenshot-bytes').toString('base64');
    for (let i = 0; i < 3; i++) {
      const droppedImage = stageDroppedPath({
        tabId,
        name: 'screenshot.png',
        mimeType: 'image/png',
        base64: payload,
      });
      const droppedFile = stageDroppedPath({
        tabId,
        name: 'screenshot.png',
        mimeType: 'application/octet-stream',
        base64: payload,
      });
      const pasted = stagePastedImage({
        tabId,
        mimeType: 'image/png',
        base64: payload,
        filename: 'screenshot.png',
      });
      for (const staged of [droppedImage, droppedFile, pasted]) {
        assert.match(path.basename(staged.filePath), /^\d+-\d+-screenshot\.png$/);
        assert.equal(fs.readFileSync(staged.filePath).toString(), 'screenshot-bytes');
        paths.add(staged.filePath);
      }
    }
    assert.equal(paths.size, 9);

    const state = createTabSessionState({ tabId, workspaceRoot: os.tmpdir() });
    for (const filePath of paths) state.explicitlyAllowedPaths.add(filePath);
    assert.equal(state.explicitlyAllowedPaths.size, 9);
    const message = { attachments: [...paths].map((filePath) => ({ path: filePath, name: path.basename(filePath) })) };
    assert.equal(JSON.stringify(message).includes(payload), false);
    cleanupTabAttachments(tabId);
  });
});

describe('v2.8.2 Plan mode rule', () => {
  const rulePath = path.resolve('resources', 'rules', 'plan-mode.md');

  test('Plan mode adds the bundled rule and read-only tools', () => {
    assert.equal(fs.existsSync(rulePath), true);
    const args = buildAuggieAcpArgs({
      planMode: true,
      planRulePath: rulePath,
      tools: readOnlyToolsArg(),
      extraRules: ['custom-rule.md'],
    });
    const ruleIndex = args.indexOf(rulePath);
    assert.ok(ruleIndex > 0);
    assert.equal(args[ruleIndex - 1], '--rule');
    assert.ok(args.includes('custom-rule.md'));
    assert.equal(args[args.indexOf('--tools') + 1], readOnlyToolsArg());
  });

  test('Approve & Build removes the Plan rule and read-only tools', () => {
    const approved = approvePlan(enterPlanMode({ planMode: false }, 'interactive_plus'));
    assert.equal(approved.state.planMode, false);
    const args = buildAuggieAcpArgs({
      planMode: approved.state.planMode,
      planRulePath: rulePath,
    });
    assert.equal(args.includes(rulePath), false);
    assert.equal(args.includes('--tools'), false);
    assert.equal(approved.prompt, 'Approved — implement the plan above.');
  });

  test('pending Plan restart keeps the existing sessionId', () => {
    const state: { pendingPlanRestart?: boolean; sessionId?: string } = { sessionId: 'session-existing' };
    assert.equal(requestPlanRestart(state, true), true);
    assert.equal(
      shouldRunPendingPlanRestart({
        pendingPlanRestart: state.pendingPlanRestart,
        turnActive: false,
        childProcessesRunning: false,
      }),
      true,
    );
    assert.equal(planRestartSessionId(state.sessionId, undefined), 'session-existing');
    assert.equal(planRestartSessionId(undefined, 'session-option'), 'session-option');
  });
});
