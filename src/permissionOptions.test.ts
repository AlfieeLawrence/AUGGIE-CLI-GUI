import assert from 'node:assert/strict';
import test from 'node:test';
import { pickPermissionOptionIds } from './permissionOptions';

test('Deny maps via reject kind or deny-like name, never a second allow_once', () => {
  const normal = pickPermissionOptionIds([
    { optionId: 'a1', name: 'Allow once', kind: 'allow_once' },
    { optionId: 'd1', name: 'Deny', kind: 'reject_once' },
  ]);
  assert.equal(normal.allowOnceId, 'a1');
  assert.equal(normal.denyId, 'd1');

  // Auggie 1.2.x quirk: both options labeled allow_once — pick Deny by name.
  const mislabeled = pickPermissionOptionIds([
    { optionId: 'a1', name: 'Allow once', kind: 'allow_once' },
    { optionId: 'd1', name: 'Deny', kind: 'allow_once' },
  ]);
  assert.equal(mislabeled.allowOnceId, 'a1');
  assert.equal(mislabeled.denyId, 'd1');

  // Auggie 1.2.3: Yes/No both kind allow_once — Deny must select "No".
  const yesNo = pickPermissionOptionIds([
    { optionId: '0', name: 'Yes', kind: 'allow_once' },
    { optionId: '1', name: 'No', kind: 'allow_once' },
  ]);
  assert.equal(yesNo.allowOnceId, '0');
  assert.equal(yesNo.denyId, '1');

  // Two allow_once with allow-like names → no denyId (caller must cancel).
  const bothAllow = pickPermissionOptionIds([
    { optionId: 'a1', name: 'Allow once', kind: 'allow_once' },
    { optionId: 'a2', name: 'Allow once', kind: 'allow_once' },
  ]);
  assert.equal(bothAllow.allowOnceId, 'a1');
  assert.equal(bothAllow.denyId, undefined);
});
