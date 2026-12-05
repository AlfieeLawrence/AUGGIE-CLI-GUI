import assert from 'node:assert/strict';
import test from 'node:test';

/** Mirrors webview busy-elsewhere composer gating (tabs stay clickable). */
function tabUiState(input: {
  activeThreadId: string;
  runningThreadId?: string;
  running: boolean;
  openThreadIds: string[];
}): {
  tabsClickable: string[];
  sendDisabled: boolean;
  showBusyBanner: boolean;
  stopOnActive: boolean;
} {
  const busyElsewhere = Boolean(
    input.running &&
      input.runningThreadId &&
      input.activeThreadId &&
      input.runningThreadId !== input.activeThreadId,
  );
  const stopOnActive = Boolean(
    input.running &&
      (input.runningThreadId === input.activeThreadId ||
        (!input.runningThreadId && input.running)),
  );
  return {
    // All open tabs remain clickable even while another tab streams / awaits.
    tabsClickable: [...input.openThreadIds],
    sendDisabled: busyElsewhere,
    showBusyBanner: busyElsewhere,
    stopOnActive,
  };
}

test('tabs stay clickable while another tab awaits approval / streams', () => {
  const ui = tabUiState({
    activeThreadId: 'tab-b',
    runningThreadId: 'tab-a',
    running: true,
    openThreadIds: ['tab-a', 'tab-b'],
  });
  assert.deepEqual(ui.tabsClickable, ['tab-a', 'tab-b']);
  assert.equal(ui.sendDisabled, true);
  assert.equal(ui.showBusyBanner, true);
  assert.equal(ui.stopOnActive, false);
});

test('active running tab shows Stop, not busy banner', () => {
  const ui = tabUiState({
    activeThreadId: 'tab-a',
    runningThreadId: 'tab-a',
    running: true,
    openThreadIds: ['tab-a', 'tab-b'],
  });
  assert.deepEqual(ui.tabsClickable, ['tab-a', 'tab-b']);
  assert.equal(ui.sendDisabled, false);
  assert.equal(ui.showBusyBanner, false);
  assert.equal(ui.stopOnActive, true);
});
