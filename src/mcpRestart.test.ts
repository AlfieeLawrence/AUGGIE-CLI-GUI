import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createMcpRestartState,
  decideMcpRestart,
  markMcpConfigDirty,
  noteAutoRestart,
  noteManualUserPrompt,
  validateJsonConfig,
} from './mcpRestart';
import { buildAuggieAcpArgs } from './auggieArgs';

test('auggieArgs includes --allow-indexing by default and can omit it', () => {
  assert.ok(buildAuggieAcpArgs({}).includes('--allow-indexing'));
  assert.ok(buildAuggieAcpArgs({}).includes('--no-cloud'));
  assert.equal(buildAuggieAcpArgs({ allowIndexing: false }).includes('--allow-indexing'), false);
  assert.equal(buildAuggieAcpArgs({}).includes('--cloud'), false);
});

test('Autopilot MCP auto-restart circuit breaker stops after 1 consecutive restart', () => {
  let state = markMcpConfigDirty(createMcpRestartState());
  const first = decideMcpRestart({
    state,
    turnEnded: true,
    shellChildrenRunning: false,
    permissionMode: 'autopilot',
    autoRestartEnabled: true,
    jsonValid: true,
  });
  assert.equal(first.action, 'auto-restart');
  state = markMcpConfigDirty(noteAutoRestart(state));
  const second = decideMcpRestart({
    state,
    turnEnded: true,
    shellChildrenRunning: false,
    permissionMode: 'autopilot',
    autoRestartEnabled: true,
    jsonValid: true,
  });
  assert.equal(second.action, 'circuit-open');
  state = noteManualUserPrompt(state);
  assert.equal(state.consecutiveAutoRestarts, 0);

  const waiting = decideMcpRestart({
    state: markMcpConfigDirty(createMcpRestartState()),
    turnEnded: true,
    shellChildrenRunning: true,
    permissionMode: 'autopilot',
    autoRestartEnabled: true,
  });
  assert.equal(waiting.action, 'wait');

  const banner = decideMcpRestart({
    state: markMcpConfigDirty(createMcpRestartState()),
    turnEnded: true,
    shellChildrenRunning: false,
    permissionMode: 'interactive_plus',
    autoRestartEnabled: true,
  });
  assert.equal(banner.action, 'banner');
  assert.equal(validateJsonConfig('{').ok, false);
});
