import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import { describe, it } from 'node:test';
import {
  formatDisconnectError,
  isCurrentTransportGeneration,
  isProcessAlive,
  shouldRetryClosedConnection,
} from './acpRecovery';
import { ComposerDraftStore } from './composerDrafts';
import { pickRegistryModel } from './autoRouter';
import {
  buildModelRegistry,
  fallbackChain,
  nextFallbackAfterDisabled,
  renderRegistryMarkdown,
} from './modelRegistry';
import { CrossVendorModelRouter } from './modelRouter';
import {
  countAllowedAutoCandidates,
  exclusionVendorForModel,
  filterModelsForAuto,
  ONLY_500K_AUTO_ERROR,
  ONLY_UNREVIEWED_AUTO_ERROR,
  underlyingVendorId,
  vendorLabel,
} from './routerExclusions';
import { cliActionButton } from './settingsUi';
import { computeMcpConfigHash } from './mcpRestart';
import { createTabSessionState } from './tabSession';
import {
  acceptQueueUpdate,
  applyTabQueueAction,
  drainTabQueue,
  visibleQueueFor,
  type QueueOwner,
  type QueueSnapshot,
} from './tabQueue';
const root = path.join(__dirname, '..');
const read = (rel: string) => fs.readFileSync(path.join(root, rel), 'utf8');

function owner(tabId: string): QueueOwner {
  return { tabId, pendingQueue: [], queuePaused: false };
}

describe('v3.0.3 prompt queue isolation per tab', () => {
  it('Tab 2 finishing a turn never drains Tab 1 queue', () => {
    const tab1 = owner('tab-1');
    const tab2 = owner('tab-2');
    const tabs = new Map([
      ['tab-1', tab1],
      ['tab-2', tab2],
    ]);
    applyTabQueueAction(tabs, 'tab-1', { op: 'enqueue', item: { id: 'a', text: 'first queued' } });
    applyTabQueueAction(tabs, 'tab-1', { op: 'enqueue', item: { id: 'b', text: 'second queued' } });

    assert.equal(drainTabQueue(tab2), undefined);
    assert.deepEqual(tab1.pendingQueue.map((item) => item.text), ['first queued', 'second queued']);

    const queues = new Map<string, QueueSnapshot>([
      ['tab-1', { tabId: 'tab-1', items: tab1.pendingQueue, paused: false }],
      ['tab-2', { tabId: 'tab-2', items: tab2.pendingQueue, paused: false }],
    ]);
    assert.equal(visibleQueueFor(queues, 'tab-2').items.length, 0);
    assert.equal(visibleQueueFor(queues, 'tab-1').items.length, 2);
    assert.equal(acceptQueueUpdate({ tabId: 'tab-1' }, 'tab-2'), false);
    assert.equal(acceptQueueUpdate({ tabId: 'tab-2' }, 'tab-2'), true);
  });

  it('queue edits, reorders, and removals target only the specified tabId', () => {
    const tab1 = owner('tab-1');
    const tab2 = owner('tab-2');
    const tabs = new Map([
      ['tab-1', tab1],
      ['tab-2', tab2],
    ]);
    for (const id of ['tab-1', 'tab-2']) {
      applyTabQueueAction(tabs, id, { op: 'enqueue', item: { id: `${id}-1`, text: `${id} one` } });
      applyTabQueueAction(tabs, id, { op: 'enqueue', item: { id: `${id}-2`, text: `${id} two` } });
    }
    applyTabQueueAction(tabs, 'tab-2', { op: 'moveQueued', id: 'tab-2-2', direction: 'up' });
    applyTabQueueAction(tabs, 'tab-2', { op: 'editQueued', id: 'tab-2-1', text: 'edited' });
    applyTabQueueAction(tabs, 'tab-2', { op: 'removeQueued', id: 'tab-2-2' });
    assert.deepEqual(tab1.pendingQueue.map((item) => item.text), ['tab-1 one', 'tab-1 two']);
    assert.deepEqual(tab2.pendingQueue.map((item) => item.text), ['edited']);
    assert.equal(applyTabQueueAction(tabs, 'missing', { op: 'clear' }), undefined);
    assert.equal(drainTabQueue(tab1)?.text, 'tab-1 one');
    assert.equal(tab2.pendingQueue.length, 1);
  });

  it('host and webview queue messages carry tabId and the host drains the finishing tab', () => {
    const webview = read('webview/main.ts');
    const host = read('src/chatViewProvider.ts');
    const types = read('src/types.ts');
    assert.match(types, /type: 'queue:action';\s*tabId: string;/);
    assert.match(types, /type: 'queueUpdated';\s*tabId: string;/);
    assert.match(webview, /post\(\{ type: 'queue:action', tabId,/);
    assert.match(webview, /if \(!acceptQueueUpdate\(msg, state\.activeThreadId\)\) break;/);
    assert.match(host, /void this\.drainQueueForTab\(threadId\);/);
    const drain = host.slice(host.indexOf('private async drainQueueForTab'), host.indexOf('private resetTabAfterDisconnect'));
    assert.doesNotMatch(drain, /drainTabQueue\(this\.tabSessions\.getState\(this\.activeThreadId/);
  });
});

describe('v3.0.3 composer drafts per tab', () => {
  it('restores each tab draft after switching and removes it when the tab closes', () => {
    const drafts = new ComposerDraftStore();
    drafts.save('tab-1', { text: 'draft for tab one', selectionStart: 4, selectionEnd: 7 });
    assert.equal(drafts.switchTab('tab-1', { text: 'draft for tab one', selectionStart: 4 }, 'tab-2').text, '');
    drafts.save('tab-2', { text: 'draft for tab two' });
    const back = drafts.switchTab('tab-2', { text: 'draft for tab two' }, 'tab-1');
    assert.equal(back.text, 'draft for tab one');
    assert.equal(back.selectionStart, 4);
    assert.equal(drafts.switchTab('tab-1', back, 'tab-2').text, 'draft for tab two');
    assert.equal(drafts.get('new-tab').text, '');
    drafts.close('tab-1');
    assert.equal(drafts.draftsByTabId.has('tab-1'), false);
    drafts.save('tab-2', { text: 'draft for tab two' });
    drafts.clear('tab-2');
    assert.equal(drafts.get('tab-2').text, '');
  });

  it('webview switches drafts and dismisses autocomplete; host syncs drafts to both views', () => {
    const webview = read('webview/main.ts');
    const host = read('src/chatViewProvider.ts');
    assert.match(webview, /const composerDrafts = new ComposerDraftStore\(\);/);
    assert.match(webview, /switchComposerTab\(thread\.id\);/);
    assert.match(webview, /function restoreComposerDraft[\s\S]*closeSuggest\(\);/);
    assert.match(webview, /clearComposerDraft\(state\.activeThreadId\);/);
    assert.match(host, /this\.composerDrafts\.close\(threadId\);/);
    assert.match(host, /type: 'draft:state', tabId: threadId, text: '', closed: true/);
  });
});

describe('v3.0.3 footer usage readout', () => {
  it('clicking the context/cost readout opens the popover without requesting /stats', () => {
    const webview = read('webview/main.ts');
    const start = webview.indexOf("costReadout.addEventListener('click'");
    const handler = webview.slice(start, webview.indexOf('const ctxBtn', start));
    assert.doesNotMatch(handler, /session:stats/);
    assert.match(handler, /onCtxReadoutClick/);
    assert.doesNotMatch(webview, /post\(\{ type: 'session:stats' \}\)/);
  });
});

describe('v3.0.3 provider grouping', () => {
  it('deepseek-4-1-flash-1214 groups under DeepSeek', () => {
    assert.equal(underlyingVendorId('deepseek-4-1-flash-1214'), 'deepseek');
    assert.equal(underlyingVendorId('augment/deepseek-4-1-flash-1214'), 'deepseek');
    assert.equal(exclusionVendorForModel({ id: 'deepseek-4-1-flash-1214', vendor: 'google' }), 'deepseek');
    assert.equal(vendorLabel('deepseek'), 'DeepSeek');
    assert.equal(underlyingVendorId('gemini-3-8-flash'), 'google');
    assert.equal(underlyingVendorId('claude-opus-4-8'), 'anthropic');
    assert.equal(underlyingVendorId('gpt-6-luna'), 'openai');
    assert.equal(underlyingVendorId('o3-pro'), 'openai');
    assert.equal(underlyingVendorId('grok-4'), 'xai');
    assert.equal(underlyingVendorId('glm-5-4'), 'zhipu');
    assert.equal(vendorLabel(underlyingVendorId('glm-5-4')), 'Zhipu');
  });
});

describe('v3.0.3 newly discovered models', () => {
  const guide = { schemaVersion: 1 as const, models: { 'claude-opus-4-8': { tier: 'T3' as const } } };

  it('off excludes unlisted live models when a guide is loaded and lists them as unreviewed', () => {
    const models = buildModelRegistry({
      liveModels: [{ id: 'claude-opus-4-8' }, { id: 'deepseek-4-1-flash-1214' }],
      guide,
      settings: { newModelsMode: 'off' },
    });
    const fresh = models.find((model) => model.normalizedId === 'deepseek-4-1-flash-1214')!;
    assert.equal(fresh.unreviewed, true);
    assert.equal(fresh.tier, 'excluded');
    assert.equal(fresh.filtered, true);
    assert.equal(models.find((model) => model.normalizedId === 'claude-opus-4-8')!.tier, 'T3');
    const markdown = renderRegistryMarkdown({ models, guideLoaded: true });
    assert.match(markdown, /## New \/ Unreviewed \(Auto Off\)/);
    assert.match(markdown, /deepseek-4-1-flash-1214/);
    assert.match(markdown, /\/refresh-models/);
  });

  it('off keeps heuristic fallback when no guide exists', () => {
    const models = buildModelRegistry({
      liveModels: [{ id: 'claude-opus-4-8' }, { id: 'gemini-3-1-pro-preview' }],
      settings: { newModelsMode: 'off' },
    });
    assert.ok(models.every((model) => !model.unreviewed));
    assert.equal(models.find((model) => model.normalizedId === 'gemini-3-1-pro-preview')!.tier, 'T2');
  });

  it('tierOverrides opt an unlisted model in', () => {
    const models = buildModelRegistry({
      liveModels: [{ id: 'claude-opus-4-8' }, { id: 'deepseek-4-1-flash-1214' }],
      guide,
      settings: { newModelsMode: 'off', tierOverrides: { 'deepseek-4-1-flash-1214': 'T1' } },
    });
    const fresh = models.find((model) => model.normalizedId === 'deepseek-4-1-flash-1214')!;
    assert.equal(fresh.unreviewed, false);
    assert.equal(fresh.tier, 'T1');
  });

  it('heuristic classifies unlisted models and includes them in Auto', () => {
    const models = buildModelRegistry({
      liveModels: [{ id: 'claude-opus-4-8' }, { id: 'gemini-3-1-pro-preview' }],
      guide,
      settings: { newModelsMode: 'heuristic' },
    });
    const fresh = models.find((model) => model.normalizedId === 'gemini-3-1-pro-preview')!;
    assert.equal(fresh.unreviewed, false);
    assert.equal(fresh.tier, 'T2');
    assert.equal(fresh.filtered, false);
  });

  it('setting defaults to off', () => {
    const pkg = JSON.parse(read('package.json')) as {
      version: string;
      contributes: { configuration: { properties: Record<string, { default?: unknown; enum?: string[] }> } };
    };
    assert.equal(pkg.version, '3.1.0');
    const setting = pkg.contributes.configuration.properties['auggie.autoRouting.newModelsMode']!;
    assert.equal(setting.default, 'off');
    assert.deepEqual(setting.enum, ['off', 'heuristic']);
  });
});

function fakeProc(alive: boolean) {
  return {
    exitCode: alive ? null : 1,
    signalCode: null,
    killed: false,
    stdin: { destroyed: !alive },
  };
}

describe('v3.0.3 ACP connection recovery', () => {
  it('liveness follows the child process state', () => {
    assert.equal(isProcessAlive({ closed: false, hasClient: true, proc: fakeProc(true) }), true);
    assert.equal(isProcessAlive({ closed: false, hasClient: true, proc: fakeProc(false) }), false);
    assert.equal(isProcessAlive({ closed: true, hasClient: true, proc: fakeProc(true) }), false);
    assert.equal(isProcessAlive({ closed: false, hasClient: false }), false);
    assert.equal(
      isProcessAlive({ closed: false, hasClient: true, proc: { ...fakeProc(true), stdin: { destroyed: true } } }),
      false,
    );
  });

  it('sending after the process exited respawns with the same sessionId', () => {
    const transport = read('src/acpTransport.ts');
    assert.match(transport, /isAlive\(\): boolean \{\s*return isProcessAlive/);
    const send = transport.slice(transport.indexOf('async sendTurn('), transport.indexOf('cancelAllPendingPermissions(): void'));
    assert.match(send, /if \(!this\.isAlive\(\)\) \{[\s\S]*await this\.reconnect\(opts\?\.expectedSessionId\);/);
    const reconnect = transport.slice(transport.indexOf('async reconnect('), transport.indexOf('async stopDead('));
    assert.match(reconnect, /sessionId: keep/);
    assert.match(reconnect, /this\.respawn\('reconnect'\)/);
    const host = read('src/chatViewProvider.ts');
    assert.match(host, /if \(!existing\.isAlive\(\) && !existing\.isTurning\)/);
  });

  it('retry circuit breaker stops after one respawn and reports exit details', () => {
    const transport = read('src/acpTransport.ts');
    const send = transport.slice(transport.indexOf('async sendTurn('), transport.indexOf('cancelAllPendingPermissions(): void'));
    assert.match(send, /retries \+= 1;/);
    assert.match(send, /formatDisconnectError\(\{ message: failure, \.\.\.this\.exitDetails \}\)/);
    assert.match(send, /this\.handlers\?\.onDisconnect\?\.\(\{ message, \.\.\.this\.exitDetails \}\)/);
    assert.match(send, /finally \{\s*this\.turning = false;/);
    assert.equal(
      shouldRetryClosedConnection({ message: 'ACP connection closed', attempts: 1, assistantOutput: false, cancelled: false }),
      false,
    );
    const host = read('src/chatViewProvider.ts');
    assert.match(host, /private resetTabAfterDisconnect[\s\S]*this\.resetTurnState\(tabId\)[\s\S]*type: 'streamEnded', tabId/);
    assert.match(host, /this\.resetTabAfterDisconnect\(threadId\);\s*\}\s*void this\.drainQueueForTab\(threadId\);/);
  });

  it('does not retry after assistant output arrived', () => {
    assert.equal(
      shouldRetryClosedConnection({ message: 'ACP connection closed', attempts: 0, assistantOutput: true, cancelled: false }),
      false,
    );
    assert.equal(
      shouldRetryClosedConnection({ message: 'ACP connection closed', attempts: 1, assistantOutput: false, cancelled: false }),
      false,
    );
  });

  it('a stale callback from transportGeneration 1 does not affect generation 2', () => {
    const state = createTabSessionState({ tabId: 'tab-1', workspaceRoot: root });
    state.transportGeneration = 1;
    const first = state.transportGeneration;
    state.transportGeneration = 2;
    const second = state.transportGeneration;
    let cleared = false;
    const onClose = (gen: number) => {
      if (gen !== state.transportGeneration) return;
      if (!isCurrentTransportGeneration(gen, state.transportGeneration)) return;
      cleared = true;
    };
    const manager = read('src/tabSessionManager.ts');
    assert.match(manager, /state\.transportGeneration \+= 1;/);
    const transport = read('src/acpTransport.ts');
    assert.match(transport, /generation === this\.startGeneration/);
    assert.match(transport, /this\.generationIsCurrent\(\)/);
    onClose(first);
    assert.equal(cleared, false);
    onClose(second);
    assert.equal(cleared, true);
    assert.equal(createTabSessionState({ tabId: 'x', workspaceRoot: root }).transportGeneration, 0);
    const host = read('src/chatViewProvider.ts');
    assert.match(host, /guardTransportHandlers\(\{/);
    assert.match(host, /transportGeneration: generation/);
  });

  it('Stop on a tab with a dead transport returns immediately and clears streaming', () => {
    const transport = read('src/acpTransport.ts');
    const stop = transport.slice(transport.indexOf('async stop(): Promise<void>'), transport.indexOf('resolvePermission('));
    const deadCheck = stop.indexOf('if (!this.isAlive())');
    assert.ok(deadCheck >= 0 && deadCheck < stop.indexOf('this.client.cancel()'));
    assert.match(stop.slice(deadCheck, stop.indexOf('const cancelPromise')), /this\.turning = false;[\s\S]*return;/);
    const host = read('src/chatViewProvider.ts');
    const hostStop = host.slice(host.indexOf("case 'turn:stop'"), host.indexOf("case 'agent:restart'"));
    assert.ok(hostStop.indexOf("this.postTurnState('idle')") < hostStop.indexOf('tabTransport.stopAndRecycle()'));
    assert.match(hostStop, /this\.resetTabAfterDisconnect\(stopId, \{ killChildren: true \}\)/);
  });

  it('disconnect errors include the stderr tail', () => {
    assert.equal(
      formatDisconnectError({ message: 'ACP connection closed', exitCode: 2, stderrTail: 'boom' }),
      'ACP connection closed · exit code 2 · stderr: boom',
    );
  });
});

describe('v3.0.3 Include 500k in Auto', () => {
  // Three spellings: id suffix, display name, and catalog metadata.
  const catalog = [
    { id: 'claude-sonnet-5', label: 'Sonnet 5' },
    { id: 'claude-opus-4-8-500k', label: 'Opus 4.8' },
    { id: 'gpt-6-sol', label: 'GPT-6 Sol (500K)' },
    { id: 'gpt-6-terra', label: 'GPT-6 Terra', is500k: true },
  ];
  const off = {
    includeLongContext: false,
    longContextModelIds: catalog.filter((m) => m.is500k).map((m) => m.id),
  };

  it('off removes every 500k spelling from the pool and the Settings count', () => {
    assert.deepEqual(filterModelsForAuto(catalog, off).map((m) => m.id), ['claude-sonnet-5']);
    assert.equal(countAllowedAutoCandidates(catalog, off).count, 1);
    assert.equal(countAllowedAutoCandidates(catalog, { includeLongContext: true }).count, 4);
    assert.equal(countAllowedAutoCandidates(catalog.slice(1), off).reason, ONLY_500K_AUTO_ERROR);
  });

  it('manual exclusions still apply when the toggle is on', () => {
    const on = { includeLongContext: true, excludedModels: ['claude-opus-4-8-500k'] };
    assert.equal(countAllowedAutoCandidates(catalog, on).count, 3);
  });

  it('off keeps 500k out of registry chains, long-context promotion, and fallbacks', () => {
    const liveModels = [
      { id: 'claude-opus-4-8' },
      { id: 'claude-opus-5-500k' },
      { id: 'claude-opus-6', label: 'Opus 6 500K' },
      { id: 'claude-opus-7', is500k: true },
    ];
    const models = buildModelRegistry({ liveModels, settings: { include500k: false } });
    assert.deepEqual(fallbackChain(models, 'T3').map((m) => m.normalizedId), ['claude-opus-4-8']);
    assert.equal(
      pickRegistryModel({ models, tier: 'T3', contextTokens: 300_000 })!.normalizedId,
      'claude-opus-4-8',
    );
    assert.equal(nextFallbackAfterDisabled(models, 'claude-opus-4-8'), undefined);
    const on = buildModelRegistry({ liveModels, settings: { include500k: true } });
    assert.equal(fallbackChain(on, 'T3').length, 4);
  });

  it('the turn router never picks a 500k variant while off', () => {
    const router = new CrossVendorModelRouter({
      models: catalog.map((m) => ({ ...m, effortLevels: [] })),
      defaultModelId: 'gpt-6-sol',
      validate: (id: string) => id,
    } as never);
    for (const prompt of ['hi', 'refactor the whole architecture across multiple files']) {
      const decision = router.resolveBeforeTurn({
        prompt,
        attachedFiles: [],
        manualModel: 'auto:regular',
        currentModel: 'auto:regular',
        contextPercent: 90,
        turnIndex: 0,
        exclusions: off,
      });
      assert.equal(decision.model, 'claude-sonnet-5');
    }
  });

  it('settings rows stack the note under the name and disable 500k checkboxes', () => {
    const webview = read('webview/main.ts');
    const css = read('webview/styles.css');
    assert.match(webview, /cb\.disabled = longCtxOff;/);
    assert.match(webview, /text\.appendChild\(meta\)/);
    assert.match(css, /\.router-exclude-text \{[^}]*flex-direction: column;[^}]*flex: 1 1 auto;[^}]*min-width: 0;/);
    assert.doesNotMatch(css, /\.router-exclude-meta \{[^}]*width: 100%/);
  });
});

describe('v3.0.3 unreviewed models in the turn router', () => {
  it('are never Auto-routed or counted', () => {
    const catalog = [{ id: 'claude-sonnet-5' }, { id: 'gpt-9-sol' }];
    const exclusions = { unreviewedModels: ['gpt-9-sol'] };
    assert.deepEqual(filterModelsForAuto(catalog, exclusions).map((m) => m.id), ['claude-sonnet-5']);
    assert.equal(countAllowedAutoCandidates(catalog, exclusions).count, 1);
    assert.equal(
      countAllowedAutoCandidates([catalog[1]!], exclusions).reason,
      ONLY_UNREVIEWED_AUTO_ERROR,
    );
  });
});

describe('v3.0.3 single CLI action button', () => {
  it('shows one action per state', () => {
    assert.equal(cliActionButton({ updateAvailable: true, latestVersion: '1.2.0' }).label, 'Update CLI to v1.2.0');
    assert.equal(cliActionButton({ updateAvailable: true }).label, 'Update CLI');
    assert.equal(cliActionButton({ checkFailed: true }).op, 'updateCli');
    assert.equal(cliActionButton({}).op, 'checkCliUpdate');
    const webview = read('webview/main.ts');
    assert.equal((webview.match(/cliActions\.append\(actionBtn\)/g) || []).length, 1);
    assert.doesNotMatch(webview, /cli-check-btn/);
  });
});

describe('v3.0.3 background queued send isolation', () => {
  it('does not consume the visible composer selections or prefs', () => {
    const host = read('src/chatViewProvider.ts');
    assert.match(host, /threadId === this\.activeThreadId \? this\.pendingSelectionAttachments\.slice\(\) : \[\]/);
    assert.match(host, /this\.restoreActiveComposerPrefs\(threadId\);\s*this\.tabTurns\.set/);
    assert.doesNotMatch(host, /queueMicrotask\(\(\) => this\.queueDraining/);
  });
});

describe('v3.0.3 MCP restart banner hardening', () => {
  const mcpFn = () => {
    const host = read('src/chatViewProvider.ts');
    return host.slice(
      host.indexOf('private async maybeHandleMcpChange'),
      host.indexOf('private async handleSlashAction'),
    );
  };

  it('requires a real mcpServers hash change before any banner or auto-restart', () => {
    const fn = mcpFn();
    const hashGate = fn.indexOf('mcpHashChanged(this.baselineMcpHash, currentHash)');
    const decide = fn.indexOf('decideMcpRestart(');
    assert.ok(hashGate >= 0, 'maybeHandleMcpChange must verify the MCP hash');
    assert.ok(decide > hashGate, 'hash gate must precede decideMcpRestart');
    assert.match(fn, /state\.mcpConfigDirty = false;/);
  });

  it('computeMcpConfigHash ignores unrelated settings keys and command strings', () => {
    const base = { path: '/x/.augment/settings.json', kind: 'json' as const };
    const hash = (content: string) => computeMcpConfigHash([{ ...base, content }]);
    const a = hash(JSON.stringify({ mcpServers: { db: { command: 'pg' } }, theme: 'dark' }));
    const b = hash(JSON.stringify({ mcpServers: { db: { command: 'pg' } }, theme: 'light' }));
    const c = hash(
      JSON.stringify({ mcpServers: { db: { command: 'pg' }, extra: { command: 'x' } }, theme: 'dark' }),
    );
    assert.equal(a, b);
    assert.notEqual(a, c);
  });

  it('a user-interrupted turn shows only the passive banner, never Restart & Continue', () => {
    const fn = mcpFn();
    const interrupt = fn.indexOf('wasInterrupted');
    assert.ok(interrupt >= 0, 'interrupt detection missing');
    assert.match(fn, /lastStopReason === 'cancelled'/);
    const branch = fn.slice(interrupt, fn.indexOf('decideMcpRestart('));
    assert.match(branch, /message: 'MCP config changed · Restart Auggie CLI'/);
    assert.match(branch, /external: true/);
    assert.match(branch, /state\.mcpConfigDirty = false;/);
    assert.match(branch, /state\.mcpExternalChange = true;/);
    assert.match(branch, /return;/);
    assert.doesNotMatch(branch, /Restart & Continue/);
  });
});

describe('v3.0.3 ghost turn-lock fixes', () => {
  it('single resetTurnState helper backs every turn-lock clear', () => {
    const host = read('src/chatViewProvider.ts');
    assert.match(host, /private resetTurnState\(tabId: string\): void/);
    const reset = host.slice(
      host.indexOf('private resetTabAfterDisconnect'),
      host.indexOf('async ensureTabTransport'),
    );
    assert.match(reset, /this\.resetTurnState\(tabId\)/);
    const send = host.slice(host.indexOf('private async handleSend'), host.indexOf('private async runSendTurn'));
    assert.match(send, /this\.resetTurnState\(threadId\)/);
    const turn = host.slice(host.indexOf('private async runSendTurn'), host.indexOf('private async maybeFailoverAndRetry'));
    assert.match(turn, /this\.resetTurnState\(threadId\)/);
  });

  it('Stop recycles a stalled CLI after the grace window and hibernates the tab', () => {
    const transport = read('src/acpTransport.ts');
    const start = transport.indexOf('async stopAndRecycle(');
    assert.ok(start >= 0, 'stopAndRecycle missing');
    const recycle = transport.slice(start, transport.indexOf('resolvePermission(', start));
    assert.match(recycle, /this\.client\.cancel\(\)/);
    assert.match(recycle, /sleep\(1500\)/);
    assert.match(recycle, /this\.turning/);
    assert.match(recycle, /killProcessTree\(pid\)/);
    assert.match(recycle, /escalateKillProcessTree\(pid\)/);
    assert.match(recycle, /await this\.closeClient\(\)/);
    assert.doesNotMatch(recycle, /respawn\(/);
    const host = read('src/chatViewProvider.ts');
    const stopCase = host.slice(host.indexOf("case 'turn:stop'"), host.indexOf("case 'agent:restart'"));
    assert.match(stopCase, /stopAndRecycle\(\)/);
    assert.match(stopCase, /pendingStops/);
    assert.match(stopCase, /hibernate\(stopId\)/);
    assert.match(host, /await pendingStop\.catch/);
  });

  it('a spurious CLI Turn already in progress respawns and retries at most once', () => {
    const recovery = read('src/acpRecovery.ts');
    assert.match(recovery, /isTurnBusyError[\s\S]*turn already in progress/i);
    const transport = read('src/acpTransport.ts');
    const send = transport.slice(
      transport.indexOf('async sendTurn('),
      transport.indexOf('cancelAllPendingPermissions(): void'),
    );
    assert.match(send, /isTurnBusyError\(failure\)/);
    assert.match(send, /retries === 0 && !this\.turnSawOutput/);
    assert.match(send, /await this\.reconnect\(opts\?\.expectedSessionId\)/);
    assert.match(send, /await this\.ensureBoundForPrompt\(opts\?\.expectedSessionId\)/);
    assert.match(send, /retries \+= 1;/);
  });

  it('ensureTabTransport recycles a stranded transport turn lock', () => {
    const host = read('src/chatViewProvider.ts');
    const ensure = host.slice(host.indexOf('async ensureTabTransport'), host.indexOf('private pushTabAttention'));
    assert.match(ensure, /existing\.isTurning && state && !state\.isTurning/);
    assert.match(ensure, /stopDead\(\)/);
  });
});
