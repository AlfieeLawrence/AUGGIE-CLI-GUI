import assert from 'node:assert/strict';
import test from 'node:test';
import {
  AUTO_EFFORT_TOOLTIP,
  applyComposerModelEffortTransition,
  normalizeStoredEffort,
  resolveComposerEffortControl,
  shouldAcceptComposerEffortUpdate,
} from './composerEffort';
import { OpenTabPrefsStore } from './openTabPrefs';

test('composer effort control is disabled with display Auto for all auto:* profiles', () => {
  for (const profile of ['auto:efficient', 'auto:regular', 'auto:max', 'auto'] as const) {
    const ui = resolveComposerEffortControl(profile, 'high');
    assert.equal(ui.disabled, true, profile);
    assert.equal(ui.display, 'Auto', profile);
    assert.equal(ui.storedEffort, 'high', profile);
    assert.equal(ui.title, AUTO_EFFORT_TOOLTIP, profile);
  }
});

test('composer effort control stays enabled for concrete models', () => {
  const ui = resolveComposerEffortControl('augment/claude-sonnet-5-5', 'high');
  assert.equal(ui.disabled, false);
  assert.equal(ui.display, 'high');
  assert.equal(ui.storedEffort, 'high');
  assert.match(ui.title, /Thinking effort/i);
});

test('Manual (high) → Auto Regular → Manual restores high without leaking auto', () => {
  const store = new OpenTabPrefsStore();
  store.set('tab-1', {
    model: 'augment/gpt-6-2-sol',
    effort: 'high',
    permissionMode: 'assisted',
  });

  // Switch to Auto Regular — effort stays high under the hood.
  const toAuto = applyComposerModelEffortTransition({
    previousModel: store.get('tab-1')!.model,
    nextModel: 'auto:regular',
    storedManualEffort: store.get('tab-1')!.effort,
    incomingEffort: 'Auto', // accidental UI label must not leak
  });
  assert.equal(toAuto.model, 'auto:regular');
  assert.equal(toAuto.effort, 'high');
  assert.equal(toAuto.ignoreEffortUpdate, true);
  assert.notEqual(toAuto.effort, 'auto' as string);
  store.update('tab-1', { model: toAuto.model, effort: toAuto.effort });

  const locked = resolveComposerEffortControl(
    store.get('tab-1')!.model,
    store.get('tab-1')!.effort,
  );
  assert.equal(locked.disabled, true);
  assert.equal(locked.display, 'Auto');
  assert.equal(locked.storedEffort, 'high');

  // Accidental effort patch while Auto is ignored.
  assert.equal(
    shouldAcceptComposerEffortUpdate('auto:regular', 'low'),
    false,
  );

  // Back to a concrete model — restore high immediately.
  const back = applyComposerModelEffortTransition({
    previousModel: 'auto:regular',
    nextModel: 'augment/gpt-6-2-sol',
    storedManualEffort: store.get('tab-1')!.effort,
    incomingEffort: 'auto',
  });
  assert.equal(back.model, 'augment/gpt-6-2-sol');
  assert.equal(back.effort, 'high');
  assert.equal(back.ignoreEffortUpdate, true);
  store.update('tab-1', { model: back.model, effort: back.effort });

  const restored = resolveComposerEffortControl(
    store.get('tab-1')!.model,
    store.get('tab-1')!.effort,
  );
  assert.equal(restored.disabled, false);
  assert.equal(restored.display, 'high');
  assert.equal(restored.storedEffort, 'high');
  assert.equal(normalizeStoredEffort('auto'), 'medium');
  assert.equal(normalizeStoredEffort('auto:max'), 'medium');
});

test('shouldAcceptComposerEffortUpdate rejects auto strings on manual tabs too', () => {
  assert.equal(shouldAcceptComposerEffortUpdate('augment/claude-sonnet-5-5', 'auto'), false);
  assert.equal(shouldAcceptComposerEffortUpdate('augment/claude-sonnet-5-5', 'high'), true);
  assert.equal(shouldAcceptComposerEffortUpdate('augment/claude-sonnet-5-5', ''), true);
});
