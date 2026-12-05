import assert from 'node:assert/strict';
import test from 'node:test';
import { shouldSkipSessionResume } from './sessionBind';

/**
 * Pure assertion used before every session/prompt: the live ACP session must
 * match the target thread (or be unbound for a draft → fresh session).
 */
function assertSessionBinding(input: {
  runtimeAcpSessionId: string | undefined;
  targetThreadAcpSessionId: string | undefined;
}): 'ok' | 'need-resume' | 'need-fresh' {
  const wanted = input.targetThreadAcpSessionId?.trim() || undefined;
  const current = input.runtimeAcpSessionId?.trim() || undefined;
  if (wanted) {
    return current === wanted ? 'ok' : 'need-resume';
  }
  return current ? 'need-fresh' : 'ok';
}

test('cross-session binding: matching ids allow prompt', () => {
  assert.equal(
    assertSessionBinding({
      runtimeAcpSessionId: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
      targetThreadAcpSessionId: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
    }),
    'ok',
  );
});

test('cross-session binding: mismatch requires resume before prompt', () => {
  assert.equal(
    assertSessionBinding({
      runtimeAcpSessionId: '11111111-1111-1111-1111-111111111111',
      targetThreadAcpSessionId: '22222222-2222-2222-2222-222222222222',
    }),
    'need-resume',
  );
});

test('cross-session binding: draft/unbound must not reuse another session', () => {
  assert.equal(
    assertSessionBinding({
      runtimeAcpSessionId: '11111111-1111-1111-1111-111111111111',
      targetThreadAcpSessionId: undefined,
    }),
    'need-fresh',
  );
  assert.equal(
    assertSessionBinding({
      runtimeAcpSessionId: undefined,
      targetThreadAcpSessionId: undefined,
    }),
    'ok',
  );
});

test('setSessionBinding skips redundant session/resume when already bound', () => {
  const id = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
  assert.equal(
    shouldSkipSessionResume({
      runtimeAcpSessionId: id,
      targetSessionId: id,
      hasClient: true,
    }),
    true,
  );
  assert.equal(
    shouldSkipSessionResume({
      runtimeAcpSessionId: id,
      targetSessionId: 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',
      hasClient: true,
    }),
    false,
  );
  assert.equal(
    shouldSkipSessionResume({
      runtimeAcpSessionId: id,
      targetSessionId: id,
      forkFrom: id,
      hasClient: true,
    }),
    false,
  );
  assert.equal(
    shouldSkipSessionResume({
      runtimeAcpSessionId: id,
      targetSessionId: id,
      hasClient: false,
    }),
    false,
  );
});
