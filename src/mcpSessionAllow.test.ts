import assert from 'node:assert/strict';
import test from 'node:test';
import {
  extractMcpToolIdentity,
  matchesMcpSessionAllow,
} from './mcpToolFormatter';
import { shouldAutoAllowPermission } from './permissions';

test('Allow similar (session) auto-approves matching MCP calls only', () => {
  const nav = extractMcpToolIdentity({
    tool_name: 'browser_navigate',
    server: 'playwright',
    arguments: { url: 'https://example.com' },
  })!;
  const click = extractMcpToolIdentity({
    tool_name: 'browser_click',
    server: 'playwright',
    arguments: { selector: 'button' },
  })!;
  const gmail = extractMcpToolIdentity({
    tool_name: 'search',
    server: 'gmail',
    arguments: { query: 'hello' },
  })!;

  // Simulate "Allow similar (session)" → playwright:*
  const sessionAllowed = new Set<string>([nav.sessionKey, nav.ruleName]);

  assert.equal(
    shouldAutoAllowPermission({
      preset: 'assisted',
      kind: 'execute',
      toolName: click.ruleName,
      title: 'Tool "execute-tool" requires approval:',
      sessionAllowed,
      mcpSessionMatch: (set) => matchesMcpSessionAllow(set, click),
    }),
    'allow_once',
  );

  assert.equal(
    shouldAutoAllowPermission({
      preset: 'assisted',
      kind: 'execute',
      toolName: gmail.ruleName,
      title: 'Tool "execute-tool" requires approval:',
      sessionAllowed,
      mcpSessionMatch: (set) => matchesMcpSessionAllow(set, gmail),
    }),
    undefined,
  );
});
