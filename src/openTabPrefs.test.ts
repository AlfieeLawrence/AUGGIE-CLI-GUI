import assert from 'node:assert/strict';
import test from 'node:test';
import {
  OpenTabPrefsStore,
  resolveComposerPrefsForOpen,
  type OpenTabComposerPrefs,
} from './openTabPrefs';

const defaults = (): OpenTabComposerPrefs => ({
  model: 'grok-4-7',
  effort: 'low',
  permissionMode: 'assisted',
});

test('three open tabs keep independent model/effort/permissionMode', () => {
  const store = new OpenTabPrefsStore();
  store.set('tab-a', { model: 'grok-4-7', effort: 'low', permissionMode: 'assisted' });
  store.set('tab-b', { model: 'claude-sonnet', effort: 'high', permissionMode: 'strict' });
  store.set('tab-c', { model: 'gpt-5', effort: 'medium', permissionMode: 'autopilot' });

  assert.deepEqual(store.get('tab-a'), {
    model: 'grok-4-7',
    effort: 'low',
    permissionMode: 'assisted',
  });
  assert.deepEqual(store.get('tab-b'), {
    model: 'claude-sonnet',
    effort: 'high',
    permissionMode: 'strict',
  });
  assert.deepEqual(store.get('tab-c'), {
    model: 'gpt-5',
    effort: 'medium',
    permissionMode: 'autopilot',
  });

  // Switching tabs (read other entries) must not overwrite siblings.
  store.update('tab-a', { effort: 'max' });
  assert.equal(store.get('tab-a')?.effort, 'max');
  assert.equal(store.get('tab-b')?.permissionMode, 'strict');
  assert.equal(store.get('tab-c')?.model, 'gpt-5');
});

test('closing a tab deletes prefs; History reopen reseeds from defaults', () => {
  const store = new OpenTabPrefsStore();
  store.set('hist-1', {
    model: 'claude-sonnet',
    effort: 'high',
    permissionMode: 'strict',
  });
  assert.equal(store.has('hist-1'), true);

  // Close tab → drop map entry.
  store.delete('hist-1');
  assert.equal(store.has('hist-1'), false);

  // Reopen from History / new draft → seed current defaults, not the old Strict/high pick.
  const reopened = resolveComposerPrefsForOpen(store, 'hist-1', defaults());
  assert.deepEqual(reopened, defaults());
  assert.equal(store.get('hist-1')?.permissionMode, 'assisted');
  assert.equal(store.get('hist-1')?.effort, 'low');
});
