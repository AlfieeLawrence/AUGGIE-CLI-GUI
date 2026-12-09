import assert from 'node:assert/strict';
import test from 'node:test';
import {
  clearQueue,
  pauseQueueOnStop,
  removeQueueItem,
  shiftQueueItem,
  shouldShowQueueTray,
} from './queueState';

test('Stop pauses only when queue has items; empty queue never shows tray', () => {
  const empty = pauseQueueOnStop({ items: [], paused: false });
  assert.equal(empty.paused, false);
  assert.equal(shouldShowQueueTray(empty), false);

  const withItems = pauseQueueOnStop({
    items: [{ id: 'q1' }],
    paused: false,
  });
  assert.equal(withItems.paused, true);
  assert.equal(shouldShowQueueTray(withItems), true);
});

test('Removing the last item clears paused state', () => {
  const paused = { items: [{ id: 'q1' }, { id: 'q2' }], paused: true };
  const one = removeQueueItem(paused, 'q1');
  assert.equal(one.paused, true);
  assert.equal(one.items.length, 1);

  const none = removeQueueItem(one, 'q2');
  assert.equal(none.paused, false);
  assert.equal(shouldShowQueueTray(none), false);
  assert.deepEqual(clearQueue(), { items: [], paused: false });
});

test('Shifting the final item clears paused', () => {
  const { state, item } = shiftQueueItem({
    items: [{ id: 'only' }],
    paused: true,
  });
  assert.equal(item?.id, 'only');
  assert.equal(state.paused, false);
  assert.equal(state.items.length, 0);
});
