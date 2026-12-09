import assert from 'node:assert/strict';
import test from 'node:test';
import { enqueueWhileStreaming } from './queueState';
import {
  applyQueueSnapshot,
  createTabSessionState,
  shouldHibernateTab,
  tabAttachmentDir,
  tabScopedLogPaths,
  touchActivity,
} from './tabSession';

test('independent queues and explicitlyAllowedPaths per tab', () => {
  let a = createTabSessionState({ tabId: 't1', workspaceRoot: '/a', title: 'Alpha' });
  let b = createTabSessionState({ tabId: 't2', workspaceRoot: '/b', title: 'Beta' });
  a.explicitlyAllowedPaths.add('/a/file.sql');
  b = applyQueueSnapshot(
    b,
    enqueueWhileStreaming({ items: b.pendingQueue, paused: b.queuePaused }, {
      id: 'q1',
      text: 'hi',
    }),
  );
  b = applyQueueSnapshot(
    b,
    enqueueWhileStreaming({ items: b.pendingQueue, paused: b.queuePaused }, {
      id: 'q2',
      text: 'again',
    }),
  );
  assert.equal(a.pendingQueue.length, 0);
  assert.equal(b.pendingQueue.length, 2);
  assert.ok(a.explicitlyAllowedPaths.has('/a/file.sql'));
  assert.equal(b.explicitlyAllowedPaths.size, 0);
  assert.ok(tabAttachmentDir('t1').includes('auggie-attachments'));
  const logs = tabScopedLogPaths('/storage', 't1', 'sess-1');
  assert.ok(logs.eventsCsv.includes('sess-1'));
  assert.ok(logs.stateMd.endsWith('state.md'));
});

test('idle hibernation respects active/threshold/disable', () => {
  let s = createTabSessionState({ tabId: 't1', workspaceRoot: '/a' });
  s = { ...s, everSpawned: true, lastActivityAt: Date.now() - 20 * 60_000 };
  assert.equal(
    shouldHibernateTab({ state: s, isActive: false, idleHibernateMinutes: 15 }),
    true,
  );
  assert.equal(
    shouldHibernateTab({ state: s, isActive: true, idleHibernateMinutes: 15 }),
    false,
  );
  assert.equal(
    shouldHibernateTab({ state: s, isActive: false, idleHibernateMinutes: 0 }),
    false,
  );
  s = touchActivity(s);
  assert.equal(
    shouldHibernateTab({ state: s, isActive: false, idleHibernateMinutes: 15 }),
    false,
  );
});
