import assert from 'node:assert/strict';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import test, { describe } from 'node:test';
import {
  SpendLedgerStore,
  buildSpendView,
  emptySpendLedger,
  monthKeyFor,
  parseSpendLedger,
  recordTurnSpend,
  sessionSpendUsd,
  workspaceKeyFor,
} from './spendLedger';
import {
  changedFilesAfterRewind,
  pruneTurnCheckpoints,
  recordTurnCheckpoints,
  restoreCheckpointedFiles,
  rewindRestorePlan,
  turnKeysFromMessages,
  type TurnCheckpoints,
} from './turnRewind';
import type { ChangedFileRecord } from './changeMonitor';

const root = path.resolve(__dirname, '..');
const read = (file: string) => fs.readFileSync(path.join(root, file), 'utf8');

function tmpLedgerPath(): string {
  return path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'spend-')), 'spend-ledger.json');
}

describe('v3.2.0 spend ledger', () => {
  test('records per-session cost + monthly rollups and persists across reload', () => {
    const file = tmpLedgerPath();
    const store = new SpendLedgerStore(file);
    store.recordTurn({
      sessionId: 'sess-1',
      workspaceKey: '/ws/a',
      estimatedUsd: 0.5,
      inputTokens: 1000,
      cachedInputTokens: 200,
      outputTokens: 300,
    });
    store.recordTurn({
      sessionId: 'sess-1',
      workspaceKey: '/ws/a',
      estimatedUsd: 0.25,
      inputTokens: 500,
      cachedInputTokens: 0,
      outputTokens: 100,
    });
    store.recordTurn({
      sessionId: 'sess-2',
      workspaceKey: '/ws/b',
      estimatedUsd: 1.0,
      outputTokens: 50,
    });

    // Simulated reload: brand-new store over the same file sees everything.
    const reloaded = new SpendLedgerStore(file);
    const ledger = reloaded.load();
    assert.equal(sessionSpendUsd(ledger, 'sess-1'), 0.75);
    assert.equal(sessionSpendUsd(ledger, 'sess-2'), 1.0);
    const month = ledger.months[monthKeyFor()];
    assert.ok(month);
    assert.equal(month.totalUsd, 1.75);
    assert.equal(month.turns, 3);
    assert.equal(month.byWorkspace['/ws/a'].estimatedUsd, 0.75);
    assert.equal(month.byWorkspace['/ws/b'].estimatedUsd, 1.0);
  });

  test('monthly bucket rolls over on the 1st of a new YYYY-MM', () => {
    const ledger = emptySpendLedger();
    recordTurnSpend(ledger, {
      sessionId: 's',
      workspaceKey: '/ws',
      estimatedUsd: 2,
      at: new Date(2025, 0, 31, 23, 59),
    });
    recordTurnSpend(ledger, {
      sessionId: 's',
      workspaceKey: '/ws',
      estimatedUsd: 3,
      at: new Date(2025, 1, 1, 0, 1),
    });
    assert.equal(ledger.months['2025-01'].totalUsd, 2);
    assert.equal(ledger.months['2025-02'].totalUsd, 3);
    // Session total still accumulates across the boundary.
    assert.equal(sessionSpendUsd(ledger, 's'), 5);
  });

  test('forked sessions start at $0 and never double-count parent spend', () => {
    const ledger = emptySpendLedger();
    recordTurnSpend(ledger, { sessionId: 'parent', workspaceKey: '/ws', estimatedUsd: 4 });
    recordTurnSpend(ledger, { sessionId: 'parent', workspaceKey: '/ws', estimatedUsd: 1 });
    // Fork = brand-new sessionId → its own row begins empty.
    assert.equal(sessionSpendUsd(ledger, 'fork-1'), undefined);
    recordTurnSpend(ledger, { sessionId: 'fork-1', workspaceKey: '/ws', estimatedUsd: 0.5 });
    assert.equal(sessionSpendUsd(ledger, 'fork-1'), 0.5);
    // Month total counts each turn exactly once (5 parent + 0.5 fork).
    assert.equal(ledger.months[monthKeyFor()].totalUsd, 5.5);
  });

  test('buildSpendView exposes month + workspace + last-month payload', () => {
    const ledger = emptySpendLedger();
    const now = new Date(2025, 5, 15);
    recordTurnSpend(ledger, {
      sessionId: 's',
      workspaceKey: workspaceKeyFor('/ws/a'),
      estimatedUsd: 2,
      at: now,
    });
    recordTurnSpend(ledger, {
      sessionId: 's',
      workspaceKey: workspaceKeyFor('/ws/b'),
      estimatedUsd: 1,
      at: now,
    });
    const view = buildSpendView(ledger, {
      workspaceKey: workspaceKeyFor('/ws/a'),
      now,
    });
    assert.equal(view.monthKey, '2025-06');
    assert.equal(view.totalUsd, 3);
    assert.equal(view.workspaceUsd, 2);
    assert.match(view.resetsLabel, /^Resets 1st /);
  });

  test('resetMonths clears buckets but keeps session rows', () => {
    const file = tmpLedgerPath();
    const store = new SpendLedgerStore(file);
    store.recordTurn({ sessionId: 's', workspaceKey: '/ws', estimatedUsd: 1 });
    store.resetMonths();
    const ledger = store.load();
    assert.equal(Object.keys(ledger.months).length, 0);
    assert.equal(sessionSpendUsd(ledger, 's'), 1);
  });

  test('parseSpendLedger tolerates corrupt/missing shapes', () => {
    assert.deepEqual(parseSpendLedger(null).sessions, {});
    assert.deepEqual(parseSpendLedger('junk').months, {});
    const parsed = parseSpendLedger({
      sessions: { a: { estimatedUsd: 'x', turns: 2 } },
      months: { '2025-01': { totalUsd: 1, byWorkspace: { w: { estimatedUsd: 1 } } } },
    });
    assert.equal(parsed.sessions.a?.estimatedUsd, 0);
    assert.equal(parsed.sessions.a?.turns, 2);
    assert.equal(parsed.months['2025-01'].byWorkspace.w?.turns, 0);
  });
});

describe('v3.2.0 Edit & Rewind checkpoints', () => {
  test('turnKeysFromMessages returns ordered unique user turnIds', () => {
    const keys = turnKeysFromMessages([
      { role: 'user', turnId: 't1' },
      { role: 'assistant', turnId: 't1' },
      { role: 'user', turnId: 't2' },
      { role: 'user', turnId: 't2' },
      { role: 'user' },
      { role: 'user', turnId: 't3' },
    ]);
    assert.deepEqual(keys, ['t1', 't2', 't3']);
  });

  test('rewindRestorePlan restores pre-target state from the earliest truncated turn', () => {
    let cp: TurnCheckpoints = new Map();
    cp = recordTurnCheckpoints(cp, 't1', [{ path: 'a.ts', before: 'A1' }]);
    cp = recordTurnCheckpoints(cp, 't2', [
      { path: 'a.ts', before: 'A2' },
      { path: 'b.ts', before: null },
    ]);
    cp = recordTurnCheckpoints(cp, 't3', [{ path: 'c.ts', before: null }]);
    const plan = rewindRestorePlan(cp, ['t1', 't2', 't3'], 't2');
    // a.ts → pre-t2 content (A2 is t2's before = state after t1); b.ts + c.ts
    // created inside truncated turns → delete.
    assert.equal(plan.get('a.ts'), 'A2');
    assert.equal(plan.get('b.ts'), null);
    assert.equal(plan.get('c.ts'), null);
    // Rewind to t1: a.ts goes back to A1.
    const plan1 = rewindRestorePlan(cp, ['t1', 't2', 't3'], 't1');
    assert.equal(plan1.get('a.ts'), 'A1');
    assert.equal(plan1.get('b.ts'), null);
    assert.equal(plan1.get('c.ts'), null);
  });

  test('pruneTurnCheckpoints drops turns >= target, keeps earlier', () => {
    let cp: TurnCheckpoints = new Map();
    cp = recordTurnCheckpoints(cp, 't1', [{ path: 'a', before: '1' }]);
    cp = recordTurnCheckpoints(cp, 't2', [{ path: 'b', before: '2' }]);
    cp = recordTurnCheckpoints(cp, 't3', [{ path: 'c', before: '3' }]);
    const pruned = pruneTurnCheckpoints(cp, ['t1', 't2', 't3'], 't2');
    assert.deepEqual([...pruned.keys()], ['t1']);
  });

  test('restoreCheckpointedFiles writes content, deletes created files, collects failures', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rewind-'));
    const files = new Map<string, string>();
    const memFs = {
      exists: (abs: string) => files.has(abs),
      write: (abs: string, content: string) => void files.set(abs, content),
      unlink: (abs: string) => void files.delete(abs),
      mkdirp: () => undefined,
    };
    const kept = path.join(dir, 'keep.ts');
    const created = path.join(dir, 'new.ts');
    files.set(kept, 'edited');
    files.set(created, 'brand new');
    const plan = new Map<string, string | null>([
      [kept, 'original'],
      [created, null],
    ]);
    const result = restoreCheckpointedFiles(plan, (k) => k, memFs);
    assert.equal(result.restored, 1);
    assert.equal(result.deleted, 1);
    assert.equal(files.get(kept), 'original');
    assert.equal(files.has(created), false);
  });

  test('changedFilesAfterRewind refreshes after-content and drops net-zero entries', () => {
    const changed = new Map<string, ChangedFileRecord>();
    const rec = (before: string | null, createdThisTurn = false): ChangedFileRecord =>
      ({
        path: 'x',
        before,
        after: 'edited',
        status: createdThisTurn ? 'added' : 'modified',
        additions: 1,
        deletions: 0,
        createdThisTurn,
      }) as ChangedFileRecord;
    changed.set('same', rec('same'));
    changed.set('diff', rec('before'));
    changed.set('gone', rec(null, true));
    const next = changedFilesAfterRewind(
      changed,
      (key) => (key === 'gone' ? null : key === 'same' ? 'same' : 'restored'),
      () => true,
    );
    // 'same' restored to baseline → dropped; 'diff' kept with new after; 'gone' still exists → kept.
    assert.equal(next.has('same'), false);
    assert.equal(next.get('diff')?.after, 'restored');
    assert.equal(next.has('gone'), true);
  });
});

describe('v3.2.0 wiring', () => {
  test('chatViewProvider wires spend ledger + rewind handlers', () => {
    const src = read('src/chatViewProvider.ts');
    assert.match(src, /spend-ledger\.json/);
    assert.match(src, /recordTurn\(\{[\s\S]*?sessionId: nativeId/);
    assert.match(src, /exportTurnBaselines/);
    assert.match(src, /recordTurnCheckpoints/);
    assert.match(src, /case 'rewind:request'/);
    assert.match(src, /case 'rewind:confirm'/);
    assert.match(src, /truncateSessionBeforeUserMessage/);
    assert.match(src, /restoreCheckpointedFiles/);
    assert.match(src, /spend: this\.spendLedger\.view/);
    assert.match(src, /case 'resetSpend'/);
    assert.match(src, /hydrateSpendCostForTab/);
  });

  test('webview has gear icon, rewind card, spend card, and unified action buttons', () => {
    const ui = read('webview/main.ts');
    const css = read('webview/styles.css');
    // Gear: 8 teeth path + ring circles, no radiating-line sun.
    assert.match(ui, /r="4"\/><circle cx="8" cy="8" r="1\.6"/);
    assert.doesNotMatch(ui, /M8 2\.4v1\.6M8 12v1\.6/);
    // Rewind flow messages + inline card.
    assert.match(ui, /type: 'rewind:request'/);
    assert.match(ui, /type: 'rewind:confirm'/);
    assert.match(ui, /type: 'rewind:cancel'/);
    assert.match(ui, /rewind-card/);
    assert.match(ui, /Save & Rewind/);
    // User bubble actions: Copy / Edit & Rewind / Fork.
    assert.match(ui, /Edit & Rewind/);
    assert.match(ui, /Fork to new tab/);
    assert.match(css, /:focus-within \.msg-actions/);
    // Assistant footer unified buttons.
    assert.match(ui, /'response-copy act-btn'/);
    assert.match(ui, /'retry-stronger act-btn'/);
    // Spend card + live updates.
    assert.match(ui, /case 'spend:state'/);
    assert.match(ui, /Estimated Spend/);
    assert.match(ui, /spend-reset/);
    // CSS hooks.
    assert.match(css, /\.update-dot[\s\S]*?6px/);
    assert.match(css, /box-shadow: 0 0 0 1\.5px var\(--vscode-sideBar-background/);
    assert.match(css, /\.rewind-card/);
    assert.match(css, /\.spend-card/);
    assert.match(css, /\.act-btn/);
  });
});
