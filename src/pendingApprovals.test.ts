import assert from 'node:assert/strict';
import test from 'node:test';
import {
  PendingApprovalsStore,
  rejectAllPendingPermissionWaiters,
  shouldKeepStepsExpanded,
} from './pendingApprovals';
import type { PendingApproval } from './types';

function sampleApproval(requestId: string): PendingApproval {
  return {
    requestId,
    callId: requestId,
    label: 'bash',
    detail: 'Run:\nls -la',
    command: 'ls -la',
    toolName: 'bash',
    allowBroad: true,
  };
}

test('pendingApprovals stay visible independent of step collapse state', () => {
  const store = new PendingApprovalsStore();
  store.upsert(sampleApproval('req-1'));
  assert.equal(store.size, 1);
  assert.equal(store.list()[0]?.command, 'ls -la');

  // Collapsing the steps summary must not hide or clear the approval dock source.
  const collapsed = false;
  assert.equal(
    shouldKeepStepsExpanded({ turnRunning: true, pendingApprovalCount: store.size }),
    true,
  );
  assert.equal(
    shouldKeepStepsExpanded({ turnRunning: false, pendingApprovalCount: store.size }),
    true,
  );
  assert.equal(collapsed || store.size > 0, true);
  assert.ok(store.has('req-1'));
});

test('shouldKeepStepsExpanded only relaxes after turn finishes with no approvals', () => {
  assert.equal(
    shouldKeepStepsExpanded({ turnRunning: false, pendingApprovalCount: 0 }),
    false,
  );
  assert.equal(
    shouldKeepStepsExpanded({ turnRunning: true, pendingApprovalCount: 0 }),
    true,
  );
});

test('Stop/Reload rejectAllPendingPermissionWaiters settles every waiter as cancelled', async () => {
  const pending = new Map<string, { resolve: (optionId: string | null) => void }>();
  const settled: Array<string | null> = [];
  const resolvedIds: string[] = [];

  const p1 = new Promise<string | null>((resolve) => {
    pending.set('call-a', {
      resolve: (v) => {
        settled.push(v);
        resolve(v);
      },
    });
  });
  const p2 = new Promise<string | null>((resolve) => {
    pending.set('call-b', {
      resolve: (v) => {
        settled.push(v);
        resolve(v);
      },
    });
  });

  rejectAllPendingPermissionWaiters(pending, (id) => resolvedIds.push(id));

  assert.deepEqual(await Promise.all([p1, p2]), [null, null]);
  assert.deepEqual(settled, [null, null]);
  assert.deepEqual(resolvedIds.sort(), ['call-a', 'call-b']);
  assert.equal(pending.size, 0);
});

test('PendingApprovalsStore resolve/clear remove prompts without depending on steps', () => {
  const store = new PendingApprovalsStore();
  store.upsert(sampleApproval('a'));
  store.upsert(sampleApproval('b'));
  assert.equal(store.resolve('a'), true);
  assert.equal(store.size, 1);
  store.clear();
  assert.equal(store.size, 0);
  assert.equal(store.list().length, 0);
});
