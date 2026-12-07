import assert from 'node:assert/strict';
import test from 'node:test';
import {
  extractDetailFromApprovalTitle,
  formatApprovalDisplay,
  formatBashHeadline,
  hasUnsafeShellMeta,
  parseMcpToolId,
  parseToolNameFromApprovalTitle,
  stripApprovalEcho,
} from './approvalDisplay';

test('stripApprovalEcho removes synthetic requires-approval wrappers', () => {
  assert.equal(
    stripApprovalEcho('⚠️ Tool "bash" requires approval:\nls -la'),
    'ls -la',
  );
  assert.equal(stripApprovalEcho('Tool "read" requires approval:'), '');
});

test('bash with pipes/redirects/subshells always falls back to Run terminal command', () => {
  assert.equal(hasUnsafeShellMeta('ls > out.txt'), true);
  assert.equal(hasUnsafeShellMeta('ls | wc -l'), true);
  assert.equal(hasUnsafeShellMeta('echo $(pwd)'), true);
  assert.equal(hasUnsafeShellMeta('ls && rm -rf foo'), false); // meta via unsafe segment, not SHELL_META
  assert.equal(formatBashHeadline('ls > out.txt'), 'Run terminal command');
  assert.equal(formatBashHeadline('ls && rm -rf foo'), 'Run terminal command');
  assert.equal(formatBashHeadline('ls | head'), 'Run terminal command');
  assert.equal(formatBashHeadline('echo `whoami`'), 'Run terminal command');
  // Live bug: friendly "List workspace files" must NOT win when ; | > are present.
  const chained =
    'ls -la && find . -name "*.ts" 2>/dev/null; git status --short | head -20';
  assert.equal(hasUnsafeShellMeta(chained), true);
  assert.equal(formatBashHeadline(chained), 'Run terminal command');
  assert.equal(
    formatApprovalDisplay({
      kind: 'bash',
      toolName: 'bash',
      command: chained,
      title: 'Tool request',
    }).headline,
    'Run terminal command',
  );
});

test('safe bash segments get friendly headlines; mixed chains fall back', () => {
  assert.equal(formatBashHeadline('ls -la'), 'Check current folder & list files');
  assert.equal(formatBashHeadline('pwd && ls'), 'Check current folder & list files');
  assert.equal(formatBashHeadline('git status'), 'Check git status/diff');
  assert.equal(formatBashHeadline('git diff && git log'), 'Check git status/diff');
  assert.equal(formatBashHeadline('npm test'), 'Run tests');
  assert.equal(formatBashHeadline('uv run pytest'), 'Run tests');
  assert.equal(formatBashHeadline('ls && git status'), 'Run terminal command');
  assert.equal(formatBashHeadline('curl https://example.com'), 'Run terminal command');
});

test('file ops highlight .augment and outside-workspace paths', () => {
  const root = '/workspace/proj';
  assert.equal(
    formatApprovalDisplay({
      kind: 'read',
      toolName: 'read_file',
      path: 'src/main.ts',
      workspaceRoot: root,
    }).headline,
    'Read workspace file (src/main.ts)',
  );
  assert.equal(
    formatApprovalDisplay({
      kind: 'edit',
      toolName: 'str_replace',
      path: '.augment/settings.local.json',
      workspaceRoot: root,
    }).headline,
    'Edit Augment config (.augment/settings.local.json)',
  );
  const outside = formatApprovalDisplay({
    kind: 'edit',
    toolName: 'write',
    path: '/tmp/outside.txt',
    workspaceRoot: root,
  }).headline;
  assert.match(outside, /^Edit file outside workspace \(.+outside\.txt\)$/);
  assert.equal(
    formatApprovalDisplay({
      kind: 'ls',
      toolName: 'list_dir',
      path: 'src',
      workspaceRoot: root,
    }).headline,
    'List workspace files (src)',
  );
});

test('MCP tools show tool (server) with JSON body', () => {
  const display = formatApprovalDisplay({
    kind: 'execute',
    toolName: 'execute-tool',
    rawInput: {
      tool_name: 'query',
      server: 'postgres',
      arguments: { sql: 'select 1' },
    },
  });
  assert.equal(display.headline, 'Run MCP tool: postgres · query');
  assert.match(display.body, /sql: select 1/);
  assert.deepEqual(parseMcpToolId('list_tables_sqlite'), {
    tool: 'list_tables',
    server: 'sqlite',
  });
});

test('headline never duplicates requires approval echo in body/header', () => {
  const display = formatApprovalDisplay({
    toolName: 'bash',
    title: '⚠️ Tool "bash" requires approval:',
    command: 'ls -la',
    detail: '⚠️ Tool "bash" requires approval:\nls -la',
  });
  assert.equal(display.headline, 'Check current folder & list files');
  assert.equal(display.body, 'ls -la');
  assert.ok(!/requires approval/i.test(display.headline));
  assert.ok(!/requires approval/i.test(display.body));
});

test('never leaves approval body blank for non-standard locations/content/_meta', () => {
  const display = formatApprovalDisplay({
    kind: 'mystery',
    locations: [{ path: 'notes/todo.md' }],
    content: [{ type: 'text', text: 'touching notes' }],
    meta: { api_key: 'abc123secret', hint: 'user-initiated' },
  });
  assert.ok(display.body.trim().length > 0);
  assert.match(display.body, /todo\.md|touching notes|mystery|hint/i);
  assert.ok(!/abc123secret/.test(display.body));
});

test('Auggie 1.2.x title Tool "read" requires approval parses to Read file (never Tool request unknown)', () => {
  const title = '⚠️ Tool "read" requires approval:\n\nAllow?';
  assert.equal(parseToolNameFromApprovalTitle(title), 'read');
  assert.equal(extractDetailFromApprovalTitle(title), undefined);

  const display = formatApprovalDisplay({ title });
  assert.equal(display.headline, 'Read file');
  assert.match(display.body, /tool "read"/i);
  assert.match(display.body, /no target path included by CLI/i);
  assert.notEqual(display.headline, 'Tool request');
  assert.ok(!/unknown/i.test(display.headline));
});

test('pathless edit/write in Strict notes CLI omitted the target path', () => {
  const display = formatApprovalDisplay({
    title: '⚠️ Tool "edit" requires approval:\n\nAllow?',
    kind: 'edit',
    toolName: 'edit',
  });
  assert.match(display.headline, /edit/i);
  assert.equal(
    display.body,
    'Auggie CLI 1.2.3 did not include the target file path in this permission request',
  );
});

test('extracts command/path text between requires approval: and Allow?', () => {
  assert.equal(
    extractDetailFromApprovalTitle(
      '⚠️ Tool "bash" requires approval:\nls -la && pwd\n\nAllow?',
    ),
    'ls -la && pwd',
  );
  assert.equal(
    extractDetailFromApprovalTitle(
      'Tool "read" requires approval:\nsrc/main.ts\nAllow?',
    ),
    'src/main.ts',
  );

  const bash = formatApprovalDisplay({
    title: '⚠️ Tool "bash" requires approval:\npwd\n\nAllow?',
  });
  assert.equal(bash.headline, 'Check current folder & list files');
  assert.equal(bash.body, 'pwd');
});
