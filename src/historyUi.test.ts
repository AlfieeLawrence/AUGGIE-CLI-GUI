import assert from 'node:assert/strict';
import test from 'node:test';
import {
  filterHistoryThreads,
  formatHistoryMeta,
  isActiveHistoryThread,
} from './historyUi';

test('filterHistoryThreads matches title and workspace path in real time', () => {
  const threads = [
    {
      id: 'a',
      title: 'scan through this repo locate…',
      messages: [{}, {}],
      workspacePath: '/Users/me/augment-test-location local',
    },
    {
      id: 'b',
      title: 'docling-test auto-check fixtures',
      messages: [{}],
      isDraft: false,
    },
    { id: 'draft', title: 'New chat', messages: [], isDraft: true },
  ];
  assert.equal(filterHistoryThreads(threads, '').length, 2);
  assert.equal(filterHistoryThreads(threads, 'docling').length, 1);
  assert.equal(filterHistoryThreads(threads, 'augment-test-location local').length, 1);
  assert.equal(filterHistoryThreads(threads, 'nope').length, 0);
});

test('formatHistoryMeta includes message count and optional ctx %', () => {
  assert.equal(formatHistoryMeta({ id: 'x', messages: new Array(52) }), '52 messages');
  assert.equal(
    formatHistoryMeta({ id: 'x', messages: new Array(52), lastContextPct: 6.6 }),
    '52 messages · 6.6% ctx',
  );
  assert.equal(isActiveHistoryThread({ id: 'a', messages: [{}] }, 'a'), true);
  assert.equal(isActiveHistoryThread({ id: 'a', messages: [{}] }, 'b'), false);
});
