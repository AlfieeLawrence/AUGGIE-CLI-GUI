import assert from 'node:assert/strict';
import test from 'node:test';
import {
  extractMcpToolIdentity,
  formatMcpApprovalBody,
  formatMcpApprovalHeadline,
  formatMcpStepPill,
  formatMcpStepPrimary,
  matchesMcpSessionAllow,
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
