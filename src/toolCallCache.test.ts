import assert from 'node:assert/strict';
import * as path from 'path';
import test from 'node:test';
import {
  formatApprovalDisplay,
  formatFallbackApprovalBody,
} from './approvalDisplay';
import { shouldAutoAllowPermission } from './permissions';
import { ToolCallCache, mergeToolCallFields } from './toolCallCache';
import { canonicalToolName } from './toolIdentity';

const WS = path.resolve('/workspace/proj');

test('sparse request_permission hydrates from prior tool_call for display + Assisted matching', () => {
  const cache = new ToolCallCache();
  cache.upsert({
    toolCallId: 'call-1',
    title: 'Edit file',
    name: 'str_replace',
    kind: 'edit',
    rawInput: { path: 'src/app.ts', old_str: 'a', new_str: 'b' },
    locations: [{ path: 'src/app.ts' }],
  });

  // Wire shape: permission only carries toolCallId.
  const merged = cache.mergeForPermission({ toolCallId: 'call-1' });
  assert.equal(merged.kind, 'edit');
  assert.equal(merged.name, 'str_replace');
  assert.deepEqual((merged.rawInput as { path: string }).path, 'src/app.ts');

  const toolName = canonicalToolName({
    kind: merged.kind,
    toolName: merged.name,
    title: merged.title,
  });
  assert.equal(toolName, 'str_replace');

  const display = formatApprovalDisplay({
    kind: merged.kind,
    toolName,
    title: merged.title,
    path: 'src/app.ts',
    argsPreview: '{\n  "path": "src/app.ts"\n}',
    locations: merged.locations,
    workspaceRoot: WS,
  });
  assert.match(display.headline, /Edit file/);
  assert.match(display.body, /src\/app\.ts/);
  assert.notEqual(display.body.trim(), '');
  assert.notEqual(display.headline, 'Tool request');

  assert.equal(
    shouldAutoAllowPermission({
      preset: 'assisted',
      kind: merged.kind!,
      toolName,
      title: merged.title!,
      filePath: 'src/app.ts',
      workspaceRoot: WS,
      sessionAllowed: new Set(),
    }),
    'allow_once',
  );
});

test('late tool_call_update merges into pending approval fields without wiping earlier data', () => {
  const cache = new ToolCallCache();
  cache.upsert({
    toolCallId: 'call-2',
    title: 'Run bash',
    name: 'bash',
    kind: 'execute',
  });

  // Sparse permission arrives first (cached from title/name only).
  let merged = cache.mergeForPermission({ toolCallId: 'call-2' });
  assert.equal(merged.name, 'bash');
  assert.equal(merged.rawInput, undefined);

  // Late update populates rawInput while approval is still pending.
  cache.upsert({
    toolCallId: 'call-2',
    rawInput: { command: 'ls -la' },
    locations: [],
  });
  merged = cache.get('call-2')!;
  assert.equal(merged.title, 'Run bash');
  assert.equal(merged.name, 'bash');
  assert.deepEqual(merged.rawInput, { command: 'ls -la' });

  // Empty patch must not wipe populated fields.
  const again = mergeToolCallFields(merged, {
    toolCallId: 'call-2',
    title: '',
    rawInput: undefined,
  });
  assert.equal(again.title, 'Run bash');
  assert.deepEqual(again.rawInput, { command: 'ls -la' });

  const display = formatApprovalDisplay({
    kind: again.kind,
    toolName: 'bash',
    title: again.title,
    command: 'ls -la',
  });
  assert.equal(display.headline, 'Check current folder & list files');
  assert.equal(display.body, 'ls -la');
});

test('fallback rendering uses locations/content/_meta when no formatter matches', () => {
  const display = formatApprovalDisplay({
    kind: 'custom-op',
    toolName: '',
    title: '',
    locations: [{ path: 'data/weird.bin', type: 'resource' }],
    content: [{ type: 'text', text: 'payload preview line' }],
    meta: { reason: 'policy', token: 'super-secret-token-value' },
  });
  assert.ok(display.body.trim().length > 0);
  assert.match(display.body, /weird\.bin|payload preview|custom-op|kind:/i);
  assert.ok(!/super-secret-token-value/.test(display.body));

  const fallback = formatFallbackApprovalBody({
    kind: 'unknown',
    locations: [{ path: '/tmp/x' }],
    content: { type: 'diff', path: 'a.ts', oldText: '1', newText: '2' },
    meta: { password: 'hunter2', note: 'ok' },
  });
  assert.match(fallback, /kind: unknown/);
  assert.match(fallback, /\/tmp\/x|a\.ts/);
  assert.match(fallback, /\[redacted\]/);
  assert.ok(!/hunter2/.test(fallback));
});

test('ToolCallCache clears on session reset', () => {
  const cache = new ToolCallCache();
  cache.upsert({ toolCallId: 'x', kind: 'read', title: 'Read' });
  assert.equal(cache.size, 1);
  cache.clear();
  assert.equal(cache.size, 0);
  assert.equal(cache.get('x'), undefined);
});
