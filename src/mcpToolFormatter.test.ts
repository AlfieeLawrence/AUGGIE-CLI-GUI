import assert from 'node:assert/strict';
import test from 'node:test';
import {
  extractMcpToolIdentity,
  formatMcpApprovalBody,
  formatMcpApprovalHeadline,
  formatMcpStepLabel,
  formatMcpStepPill,
  formatMcpStepPrimary,
  formatMcpToolCall,
  matchesMcpSessionAllow,
  mergeToolCallSnapshots,
} from './mcpToolFormatter';

test('extractMcpToolIdentity reads nested execute-tool rawInput', () => {
  const id = extractMcpToolIdentity(
    {
      tool_name: 'browser_navigate',
      server: 'playwright',
      arguments: { url: 'https://roxfordrecruitment.com/services.html' },
    },
    { toolName: 'execute-tool', title: 'Tool "execute-tool" requires approval:' },
  );
  assert.ok(id);
  assert.equal(id!.server, 'playwright');
  assert.equal(id!.tool, 'browser_navigate');
  assert.equal(id!.ruleName, 'browser_navigate_playwright');
  assert.equal(id!.sessionKey, 'playwright:*');
  assert.equal(id!.primaryArg?.key, 'url');
  assert.match(id!.primaryArg!.value, /roxfordrecruitment\.com/);
  assert.equal(formatMcpApprovalHeadline(id!), 'Run MCP tool: playwright · browser_navigate');
  assert.match(formatMcpApprovalBody(id!), /^url: https:\/\//);
  assert.equal(formatMcpStepPrimary(id!), 'playwright / browser_navigate');
  assert.match(formatMcpStepPill(id!) || '', /roxfordrecruitment/);
});

test('extractMcpToolIdentity handles toolName/input nesting', () => {
  const id = extractMcpToolIdentity({
    toolName: 'search',
    serverName: 'gmail',
    input: { query: 'from:boss subject:urgent' },
  });
  assert.ok(id);
  assert.equal(id!.server, 'gmail');
  assert.equal(id!.tool, 'search');
  assert.equal(id!.sessionKey, 'gmail:*');
  assert.equal(id!.primaryArg?.value, 'from:boss subject:urgent');
});

test('matchesMcpSessionAllow covers playwright:* and concrete rules', () => {
  const id = extractMcpToolIdentity({
    tool_name: 'browser_click',
    server: 'playwright',
    arguments: { selector: '#submit' },
  })!;
  assert.equal(matchesMcpSessionAllow(new Set(['playwright:*']), id), true);
  assert.equal(matchesMcpSessionAllow(new Set(['browser_click_playwright']), id), true);
  assert.equal(matchesMcpSessionAllow(new Set(['gmail:*']), id), false);
});

test('correlates stripped request_permission with cached tool_call snapshot', () => {
  const cached = {
    toolCallId: 'call-42',
    title: 'playwright:browser_navigate',
    name: 'execute-tool',
    kind: 'execute',
    rawInput: {
      server: 'playwright',
      tool: 'browser_navigate',
      arguments: { url: 'https://example.com' },
    },
  };
  const permission = {
    toolCallId: 'call-42',
    title: 'Run MCP tool: execute-tool',
    name: 'execute-tool',
    kind: 'execute',
    rawInput: {},
  };
  const merged = mergeToolCallSnapshots(cached, permission);
  const id = formatMcpToolCall(merged, {
    toolName: 'execute-tool',
    title: permission.title,
    kind: 'execute',
    mcpServers: ['playwright'],
  });
  assert.ok(id);
  assert.equal(id!.server, 'playwright');
  assert.equal(id!.tool, 'browser_navigate');
  assert.equal(id!.sessionKey, 'playwright:*');
  assert.equal(formatMcpApprovalHeadline(id!), 'Run MCP tool: playwright · browser_navigate');
  assert.match(formatMcpApprovalBody(id!), /url: https:\/\/example\.com/);
  assert.equal(formatMcpStepLabel(id!), 'MCP · playwright / browser_navigate');
});

test('skips outer execute-tool name and reads nested MCP tool/server', () => {
  const id = formatMcpToolCall(
    {
      title: 'Run MCP tool: execute-tool',
      name: 'execute-tool',
      rawInput: {
        toolName: 'execute-tool',
        arguments: {
          server: 'playwright',
          toolName: 'browser_click',
          arguments: { element: 'Active', ref: 'e12' },
        },
      },
    },
    { toolName: 'execute-tool', title: 'Run MCP tool: execute-tool' },
  );
  assert.ok(id);
  assert.equal(id!.server, 'playwright');
  assert.equal(id!.tool, 'browser_click');
  assert.equal(id!.sessionKey, 'playwright:*');
  assert.match(formatMcpApprovalBody(id!), /element: Active/);
  assert.ok(!/MCP · tool/.test(formatMcpStepLabel(id!)));
});

test('zero-arg browser_snapshot never invents args; never shows MCP · tool when server known', () => {
  const id = formatMcpToolCall(
    {
      title: 'Run MCP tool: execute-tool',
      name: 'execute-tool',
      rawInput: {
        server: 'playwright',
        tool_name: 'browser_snapshot',
        arguments: {},
      },
    },
    { toolName: 'execute-tool', mcpServers: ['playwright'] },
  );
  assert.ok(id);
  assert.equal(id!.server, 'playwright');
  assert.equal(id!.tool, 'browser_snapshot');
  assert.equal(id!.sessionKey, 'playwright:*');
  assert.equal(formatMcpApprovalBody(id!), '(no tool arguments)');
  assert.equal(formatMcpStepLabel(id!), 'MCP · playwright / browser_snapshot');
  assert.ok(!/MCP · tool\b/.test(formatMcpStepLabel(id!)));
});

test('Allow similar session key is playwright:* not generic tool', () => {
  const id = formatMcpToolCall(
    {
      rawInput: {
        tool_name: 'browser_type',
        server: 'playwright',
        arguments: { text: 'Cursor test' },
      },
    },
    { toolName: 'execute-tool' },
  );
  assert.ok(id);
  assert.equal(id!.sessionKey, 'playwright:*');
  assert.notEqual(id!.sessionKey, 'tool');
  assert.notEqual(id!.sessionKey, 'execute-tool:tool');
  assert.equal(matchesMcpSessionAllow(new Set(['playwright:*']), id!), true);
});

test('infers sole configured mcpServers key when tool payload is sparse', () => {
  const id = formatMcpToolCall(
    {
      title: 'Run MCP tool: execute-tool',
      name: 'execute-tool',
      rawInput: {},
    },
    { toolName: 'execute-tool', mcpServers: ['playwright'] },
  );
  assert.ok(id);
  assert.equal(id!.server, 'playwright');
  assert.equal(id!.sessionKey, 'playwright:*');
  assert.equal(formatMcpStepLabel(id!), 'MCP · playwright');
  assert.ok(!/MCP · tool\b/.test(formatMcpStepLabel(id!)));
});

test('parses mcp__server__tool and title server:tool forms', () => {
  const dunder = formatMcpToolCall(
    { name: 'mcp__playwright__browser_type', rawInput: { arguments: { text: 'hi' } } },
    { toolName: 'mcp__playwright__browser_type' },
  );
  assert.equal(dunder?.server, 'playwright');
  assert.equal(dunder?.tool, 'browser_type');

  const titled = formatMcpToolCall(
    { title: 'playwright/browser_navigate', rawInput: { url: 'https://demo.playwright.dev/todomvc' } },
    { toolName: 'execute-tool', title: 'playwright/browser_navigate' },
  );
  assert.equal(titled?.server, 'playwright');
  assert.equal(titled?.tool, 'browser_navigate');
  assert.match(formatMcpApprovalBody(titled!), /url: https:\/\/demo\.playwright\.dev/);
});

test('approval body caps at 3 primary argument rows', () => {
  const id = extractMcpToolIdentity({
    server: 'playwright',
    tool_name: 'browser_fill',
    arguments: {
      url: 'https://example.com',
      element: 'Active',
      text: 'Cursor test',
      ref: 'e99',
      timeout: 5000,
    },
  })!;
  const body = formatMcpApprovalBody(id);
  const lines = body.split('\n');
  assert.ok(lines.length <= 3);
  assert.match(body, /url:/);
});
