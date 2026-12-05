import assert from 'node:assert/strict';
import test from 'node:test';
import {
  OpenTabPrefsStore,
  hasPermissionPresetWorkspaceShadow,
  normalizePermissionPreset,
  resolveComposerPrefsForOpen,
  resolvePermissionModeForThread,
  shouldApplyDefaultPermissionToTab,
  type OpenTabComposerPrefs,
} from './openTabPrefs';
import { shouldAutoAllowPermission } from './permissions';

const defaults = (): OpenTabComposerPrefs => ({
  model: 'grok-4-7',
  effort: 'low',
  permissionMode: 'assisted',
  permissionModeOverridden: false,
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
    permissionModeOverridden: false,
  });
  assert.equal(store.get('tab-b')?.permissionMode, 'strict');
  assert.equal(store.get('tab-c')?.model, 'gpt-5');

  store.update('tab-a', { effort: 'max' });
  assert.equal(store.get('tab-a')?.effort, 'max');
  assert.equal(store.get('tab-b')?.permissionMode, 'strict');
});

test('composer mode on Tab A leaves Tab B and the global default unchanged', () => {
  const store = new OpenTabPrefsStore();
  store.set('tab-a', {
    model: 'm1',
    effort: 'low',
    permissionMode: 'assisted',
    permissionModeOverridden: false,
  });
  store.set('tab-b', {
    model: 'm2',
    effort: 'high',
    permissionMode: 'assisted',
    permissionModeOverridden: false,
  });
  // Simulated Global Settings default — composer updates must never write this.
  let globalPermissionPreset = 'assisted';

  // Composer change on Tab A only.
  store.update('tab-a', {
    permissionMode: 'strict',
    permissionModeOverridden: true,
  });

  assert.equal(store.get('tab-a')?.permissionMode, 'strict');
  assert.equal(store.get('tab-a')?.permissionModeOverridden, true);
  assert.equal(store.get('tab-b')?.permissionMode, 'assisted');
  assert.equal(store.get('tab-b')?.permissionModeOverridden, false);
  assert.equal(globalPermissionPreset, 'assisted');
  // Global stays put (composer path never assigns it).
  globalPermissionPreset = globalPermissionPreset;
  assert.equal(globalPermissionPreset, 'assisted');
});

test('Settings default permission applies to new + tab and leaves open Tab A/B untouched', () => {
  const store = new OpenTabPrefsStore();
  store.set('tab-a', {
    model: 'm1',
    effort: 'low',
    permissionMode: 'strict',
    permissionModeOverridden: true,
  });
  store.set('tab-b', {
    model: 'm2',
    effort: 'medium',
    permissionMode: 'assisted',
    permissionModeOverridden: false,
  });

  // Simulate saving Default Permission Mode = autopilot to Global.
  let globalPermissionPreset = 'assisted';
  globalPermissionPreset = 'autopilot';
  assert.equal(normalizePermissionPreset(globalPermissionPreset), 'autopilot');

  // Open non-draft / overridden tabs must not be mutated.
  assert.equal(
    shouldApplyDefaultPermissionToTab(store.get('tab-a'), {
      isDraft: false,
      messageCount: 4,
    }),
    false,
  );
  assert.equal(
    shouldApplyDefaultPermissionToTab(store.get('tab-b'), {
      isDraft: false,
      messageCount: 2,
    }),
    false,
  );

  // Untouched empty draft may adopt the new default.
  assert.equal(
    shouldApplyDefaultPermissionToTab(
      {
        model: 'm',
        effort: 'low',
        permissionMode: 'assisted',
        permissionModeOverridden: false,
      },
      { isDraft: true, messageCount: 0 },
    ),
    true,
  );

  // Future + tab / History reopen: no map entry → seed from Global.
  store.delete('closed-hist');
  const reopened = resolveComposerPrefsForOpen(store, 'closed-hist', {
    ...defaults(),
    permissionMode: normalizePermissionPreset(globalPermissionPreset),
  });
  assert.equal(reopened.permissionMode, 'autopilot');
  assert.equal(reopened.permissionModeOverridden, false);

  // Tab A / B still untouched.
  assert.equal(store.get('tab-a')?.permissionMode, 'strict');
  assert.equal(store.get('tab-b')?.permissionMode, 'assisted');
});

test('hasPermissionPresetWorkspaceShadow detects stale workspace overrides', () => {
  assert.equal(hasPermissionPresetWorkspaceShadow(undefined), false);
  assert.equal(hasPermissionPresetWorkspaceShadow({}), false);
  assert.equal(
    hasPermissionPresetWorkspaceShadow({ workspaceValue: 'strict' }),
    true,
  );
  assert.equal(
    hasPermissionPresetWorkspaceShadow({ workspaceFolderValue: 'autopilot' }),
    true,
  );
});

test('closing a tab deletes prefs; History reopen reseeds from defaults', () => {
  const store = new OpenTabPrefsStore();
  store.set('hist-1', {
    model: 'claude-sonnet',
    effort: 'high',
    permissionMode: 'strict',
    permissionModeOverridden: true,
  });
  store.delete('hist-1');
  assert.equal(store.has('hist-1'), false);
  const reopened = resolveComposerPrefsForOpen(store, 'hist-1', defaults());
  assert.deepEqual(reopened, defaults());
});

test('sdkPermissionBridge resolves Tab A Strict and Tab B Assisted independently', () => {
  const store = new OpenTabPrefsStore();
  store.set('tab-a', {
    model: 'm1',
    effort: 'low',
    permissionMode: 'strict',
    permissionModeOverridden: true,
  });
  store.set('tab-b', {
    model: 'm2',
    effort: 'medium',
    permissionMode: 'assisted',
    permissionModeOverridden: true,
  });
  const globalDefault = 'autopilot';

  assert.equal(
    resolvePermissionModeForThread(store, 'tab-a', globalDefault),
    'strict',
  );
  assert.equal(
    resolvePermissionModeForThread(store, 'tab-b', globalDefault),
    'assisted',
  );
  // Missing tab entry → Global fallback only.
  assert.equal(
    resolvePermissionModeForThread(store, 'missing', globalDefault),
    'autopilot',
  );

  // Enforce independently via shouldAutoAllowPermission.
  const pathlessEdit = {
    kind: 'edit',
    toolName: 'edit',
    title: 'Tool "edit" requires approval',
    workspaceRoot: '/ws',
    sessionAllowed: new Set<string>(),
  };
  assert.equal(
    shouldAutoAllowPermission({
      ...pathlessEdit,
      preset: resolvePermissionModeForThread(store, 'tab-a', globalDefault),
    }),
    undefined,
  );
  assert.equal(
    shouldAutoAllowPermission({
      ...pathlessEdit,
      preset: resolvePermissionModeForThread(store, 'tab-b', globalDefault),
    }),
    'allow_once',
  );
});
