import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { describe, it } from 'node:test';
import { bindChildProcessWatch, shouldNotifyChildDisconnect } from './acpChildWatch';
import {
  CTX_POPOVER_GRACE_MS,
  onCtxDismiss,
  onCtxGraceElapsed,
  onCtxHoverLeave,
  onCtxPopoverEnter,
  onCtxReadoutClick,
  onCtxReadoutEnter,
} from './ctxPopover';
import { guardTransportHandlers, type GenerationAwareHandlers } from './tabHandlers';
import { resolvePostedTurnStatus } from './turnStatePost';
import { sameFilesystemPath } from './worktreeIsolation';

const root = path.join(__dirname, '..');
const read = (rel: string) => fs.readFileSync(path.join(root, rel), 'utf8');

describe('v3.0.3 review: webview startup and typecheck', () => {
  it('declares ctxPopover before any listener uses it', () => {
    const webview = read('webview/main.ts');
    const decl = webview.indexOf("const ctxPopover = el('div', 'ctx-popover');");
    const firstUse = webview.indexOf('ctxPopover.addEventListener');
    assert.ok(decl >= 0, 'ctxPopover declaration missing');
    assert.ok(firstUse >= 0, 'ctxPopover listener missing');
    assert.ok(decl < firstUse, 'ctxPopover must be declared before addEventListener');
  });

  it('webview typechecking is wired into compile and test', () => {
    const pkg = JSON.parse(read('package.json')) as { scripts: Record<string, string> };
    assert.match(pkg.scripts.compile, /tsconfig\.webview\.json/);
    assert.match(pkg.scripts.test, /tsconfig\.webview\.json/);
    assert.match(pkg.scripts.typecheck, /tsconfig\.webview\.json/);
    const tsconfig = JSON.parse(read('tsconfig.webview.json')) as {
      compilerOptions: { lib: string[]; strict: boolean };
      include: string[];
    };
    assert.ok(tsconfig.compilerOptions.lib.includes('DOM'));
    assert.equal(tsconfig.compilerOptions.strict, true);
    assert.ok(tsconfig.include.includes('webview/main.ts'));
    const webview = read('webview/main.ts');
    assert.doesNotMatch(webview, /import type \{ LiveTaskView \} from '\.\.\/src\/types'/);
    assert.match(webview, /type LiveTaskView as LiveTaskChipView/);
    assert.match(webview, /type LiveTaskView \} from '\.\.\/src\/liveTasks'/);
  });
});

describe('v3.0.3 review: transport generation filtering', () => {
  it('stale generation callbacks never reach the tab handlers', () => {
    let current = 1;
    const seen: string[] = [];
    const handlers = guardTransportHandlers<GenerationAwareHandlers>({
      transportGeneration: 1,
      isGenerationCurrent: (gen: number) => gen === current,
      onChunk: () => seen.push('chunk'),
      onStep: () => seen.push('step'),
      onPermission: () => seen.push('permission'),
      onError: () => seen.push('error'),
      onDisconnect: () => seen.push('disconnect'),
      onUsage: () => seen.push('usage'),
      onReady: () => seen.push('ready'),
    });

    handlers.onChunk('t1', 'hello');
    handlers.onDisconnect?.({ message: 'ACP connection closed' });
    assert.deepEqual(seen, ['chunk', 'disconnect']);

    current = 2;
    handlers.onChunk('t1', 'stale');
    handlers.onStep({});
    handlers.onPermission({});
    handlers.onError('ACP connection closed', true);
    handlers.onDisconnect?.({ message: 'ACP connection closed' });
    handlers.onUsage?.({});
    handlers.onReady?.(undefined);
    assert.deepEqual(seen, ['chunk', 'disconnect']);

    const host = read('src/chatViewProvider.ts');
    const configure = host.slice(
      host.indexOf('private configureTabTransport'),
      host.indexOf('private buildTabHandlers'),
    );
    assert.match(configure, /transportGeneration: generation/);
    assert.match(configure, /guardTransportHandlers/);
    assert.doesNotMatch(host, /const current = \(\) => \{\s*const gen = handlers\.transportGeneration;/);
  });
});

describe('v3.0.3 review: watchChild idempotency and cancel', () => {
  it('exit, close, error, and connection.closed notify once', async () => {
    const proc = new EventEmitter() as EventEmitter & {
      exitCode: number | null;
      signalCode: string | null;
      stderr: EventEmitter;
    };
    proc.exitCode = 1;
    proc.signalCode = null;
    proc.stderr = new EventEmitter();
    let closedResolve: (() => void) | undefined;
    const connectionClosed = new Promise<void>((resolve) => {
      closedResolve = resolve;
    });
    const ended: Array<{ exitCode?: number | null }> = [];
    bindChildProcessWatch({
      proc,
      connectionClosed,
      isCurrent: () => true,
      onEnded: (info) => ended.push(info),
    });
    proc.emit('exit', 1, null);
    proc.emit('close', 1, null);
    proc.emit('error', new Error('boom'));
    closedResolve?.();
    await connectionClosed;
    await Promise.resolve();
    assert.equal(ended.length, 1);
    assert.equal(ended[0]?.exitCode, 1);
  });

  it('intentional Stop does not notify disconnect, including during an active turn', () => {
    assert.equal(
      shouldNotifyChildDisconnect({
        cancelRequested: true,
        suppressDisconnectNotify: true,
        holdDisconnectForRetry: false,
        sawOutput: true,
      }),
      false,
    );
    assert.equal(
      shouldNotifyChildDisconnect({
        cancelRequested: false,
        suppressDisconnectNotify: false,
        holdDisconnectForRetry: true,
        sawOutput: false,
      }),
      false,
    );
    assert.equal(
      shouldNotifyChildDisconnect({
        cancelRequested: false,
        suppressDisconnectNotify: false,
        holdDisconnectForRetry: true,
        sawOutput: true,
      }),
      true,
    );
    assert.equal(
      shouldNotifyChildDisconnect({
        cancelRequested: false,
        suppressDisconnectNotify: false,
        holdDisconnectForRetry: false,
        sawOutput: false,
      }),
      true,
    );
    const transport = read('src/acpTransport.ts');
    assert.match(transport, /shouldNotifyChildDisconnect/);
    assert.match(transport, /holdDisconnectForRetry = true/);
    const host = read('src/chatViewProvider.ts');
    assert.match(host, /this\.resetTabAfterDisconnect\(threadId\);/);
    assert.match(host, /formatDisconnectError\(info\)/);
  });
});

describe('v3.0.3 review: Stop and background turn state', () => {
  it('Stop posts idle even while the visible transport is still cancelling', () => {
    assert.equal(
      resolvePostedTurnStatus({
        requested: 'idle',
        visibleTabTurning: false,
        activeTabId: 'tab-a',
      }),
      'idle',
    );
    const host = read('src/chatViewProvider.ts');
    const post = host.slice(host.indexOf('private postTurnState('), host.indexOf('private persistActiveReview'));
    assert.doesNotMatch(post, /this\.transport\.isTurning/);
    assert.match(post, /resolvePostedTurnStatus/);
    const stop = host.slice(host.indexOf("case 'turn:stop'"), host.indexOf("case 'agent:restart'"));
    assert.ok(stop.indexOf("this.postTurnState('idle')") < stop.indexOf('tabTransport.stopAndRecycle()'));
  });

  it('a background tab draining its queue cannot mark the visible idle tab running', () => {
    assert.equal(
      resolvePostedTurnStatus({
        requested: 'running',
        visibleTabTurning: false,
        sourceTabId: 'tab-b',
        activeTabId: 'tab-a',
      }),
      'idle',
    );
    assert.equal(
      resolvePostedTurnStatus({
        requested: 'running',
        visibleTabTurning: true,
        sourceTabId: 'tab-b',
        activeTabId: 'tab-a',
      }),
      'running',
    );
    assert.equal(
      resolvePostedTurnStatus({
        requested: 'running',
        visibleTabTurning: false,
        sourceTabId: 'tab-a',
        activeTabId: 'tab-a',
      }),
      'running',
    );
    const host = read('src/chatViewProvider.ts');
    assert.match(host, /this\.postTurnState\('running', decision\.reason, threadId\);/);
  });
});

describe('v3.0.3 review: usage popover click, hover, and Compact gap', () => {
  it('click pins the popover open instead of fighting mouseenter', () => {
    let state = { open: false, pinned: false };
    state = onCtxReadoutEnter(state);
    assert.deepEqual(state, { open: true, pinned: false });
    state = onCtxReadoutClick(state);
    assert.deepEqual(state, { open: true, pinned: true });
    state = onCtxReadoutClick(state);
    assert.deepEqual(state, { open: false, pinned: false });
    const webview = read('webview/main.ts');
    assert.doesNotMatch(webview, /post\(\{ type: 'session:stats' \}\)/);
    assert.match(webview, /session:statsCard/);
  });

  it('hover-out waits a grace period so Compact stays reachable, and pin survives leave', () => {
    const open = { open: true, pinned: false };
    const leave = onCtxHoverLeave(open, false);
    assert.equal(leave.scheduleClose, true);
    assert.equal(leave.next.open, true);
    const pinnedLeave = onCtxHoverLeave({ open: true, pinned: true }, false);
    assert.equal(pinnedLeave.scheduleClose, false);
    assert.deepEqual(onCtxPopoverEnter({ open: true, pinned: false }), { open: true, pinned: false });
    assert.deepEqual(onCtxGraceElapsed(open, false), { open: false, pinned: false });
    assert.deepEqual(onCtxGraceElapsed(open, true), open);
    assert.deepEqual(onCtxDismiss({ open: true, pinned: true }), { open: false, pinned: false });
    assert.ok(CTX_POPOVER_GRACE_MS >= 150);
    const webview = read('webview/main.ts');
    assert.match(webview, /scheduleCtxClose/);
    assert.match(webview, /CTX_POPOVER_GRACE_MS/);
  });
});

describe('v3.0.3 review: sameFilesystemPath on Linux', () => {
  it('treats slash style and trailing separators as the same path', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'v303-path-'));
    assert.equal(sameFilesystemPath(dir + '/', dir), true);
    assert.equal(sameFilesystemPath(dir.replace(/\\/g, '/') + '/', dir.replace(/\//g, '\\')), true);
    const mixed = dir.replace(/\//g, '\\');
    assert.equal(sameFilesystemPath(mixed, dir), true);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

describe('v3.0.3 review: drafts, caret sync, and vendor setting', () => {
  it('host-initiated sends broadcast an empty draft:state', () => {
    const host = read('src/chatViewProvider.ts');
    assert.match(host, /private clearComposerDraftAndBroadcast/);
    assert.match(host, /this\.clearComposerDraftAndBroadcast\(requestedTab\);/);
    assert.match(host, /type: 'draft:state', tabId, text: ''/);
    assert.match(host, /retryStronger/);
  });

  it('caret-only movement and tab switches sync draft text plus caret', () => {
    const webview = read('webview/main.ts');
    assert.match(webview, /textarea\.addEventListener\('select', \(\) => saveComposerDraft\(\)\)/);
    assert.match(webview, /textarea\.addEventListener\('keyup'[\s\S]*saveComposerDraft\(\)/);
    assert.match(webview, /textarea\.addEventListener\('click'[\s\S]*saveComposerDraft\(\)/);
    assert.match(webview, /function switchComposerTab[\s\S]*saveComposerDraft\(\)/);
    assert.match(webview, /if \(msg\.selectionStart != null\)/);
    assert.match(webview, /textarea\.setSelectionRange\(msg\.selectionStart, end\)/);
  });

  it('routerExcludedVendors description lists deepseek and zhipu', () => {
    const pkg = JSON.parse(read('package.json')) as {
      contributes: { configuration: { properties: Record<string, { description?: string }> } };
    };
    const description = pkg.contributes.configuration.properties['auggieChat.routerExcludedVendors']?.description || '';
    assert.match(description, /deepseek/);
    assert.match(description, /zhipu/);
  });
});
