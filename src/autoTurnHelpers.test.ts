import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildSelectionAttachment,
  failedVendorForModel,
  formatSelectionPromptBlock,
  mergeFailoverTelemetry,
  shouldAttemptAutoFailover,
} from './autoTurnHelpers';
import { classifyOneModel, routeTurn } from './modelRouter';

test('failover gate: retry only with zero output/mutations on transient errors', () => {
  assert.equal(
    shouldAttemptAutoFailover({
      isAuto: true,
      hasEmittedAssistantText: false,
      hasExecutedMutatingTool: false,
      errorMessage: 'ACP session/prompt failed: 429 Too Many Requests',
    }),
    true,
  );
  assert.equal(
    shouldAttemptAutoFailover({
      isAuto: true,
      hasEmittedAssistantText: false,
      hasExecutedMutatingTool: true, // file already edited
      errorMessage: '429 rate limit',
    }),
    false,
  );
});

test('safe cross-vendor failover re-routes with temporary vendor exclusion and (failover) tag', () => {
  const catalog = [
    classifyOneModel('augment/claude-haiku-5-5'),
    classifyOneModel('augment/gemini-4-flash'),
    classifyOneModel('augment/gpt-6-1-sol'),
  ];
  const failed = 'augment/claude-haiku-5-5';
  const vendor = failedVendorForModel(failed);
  assert.equal(vendor, 'anthropic');

  // Host must call set_config_option(fallback) before retry — modeled here as a
  // fresh selectAutoModel with temporaryExcludedVendors, then applying the id.
  const steps: string[] = [];
  const telem = mergeFailoverTelemetry(undefined, vendor!);
  const routed = routeTurn({
    profile: 'auto:regular',
    promptText: 'quick follow-up',
    attachedFileCount: 0,
    hasImages: false,
    turnIndex: 0,
    catalog,
    stickinessEnabled: false,
    telemetry: telem,
  });
  steps.push(`set_config_option:${routed.resolvedModelId}`);
  steps.push('session/prompt');

  assert.equal(routed.failover, true);
  assert.match(routed.reason, /\(failover\)/);
  assert.ok(!/haiku|claude/i.test(routed.resolvedModelId));
  assert.deepEqual(steps, [
    `set_config_option:${routed.resolvedModelId}`,
    'session/prompt',
  ]);
});

test('selection attachment chip + prompt block use only the selected slice', () => {
  const att = buildSelectionAttachment({
    filePath: 'src/chatViewProvider.ts',
    startLine: 100,
    endLine: 102,
    selectedText: 'line-a\nline-b\nline-c',
  });
  assert.equal(att.chip, 'chatViewProvider.ts:100-102');
  assert.equal(att.lineCount, 3);
  const block = formatSelectionPromptBlock(att);
  assert.match(block, /chatViewProvider\.ts:100-102/);
  assert.match(block, /line-a/);
  assert.ok(!block.includes('unselected'));
});
