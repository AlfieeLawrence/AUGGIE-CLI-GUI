import assert from 'node:assert/strict';
import test from 'node:test';
import {
  enhanceCodeBlockHtml,
  extractFencedCodeBlocks,
  normalizeFenceMarkdown,
  wrapTablesInScroll,
} from './markdownRender';

test('extractFencedCodeBlocks handles 3- and 4-backtick fences with languages', () => {
  const md = [
    'Intro',
    '```python',
    'def hello():',
    '    return 1',
    '```',
    '',
    '````bash',
    'echo hi',
    '````',
    '',
    '```json',
    '{"a":1}',
    '```',
  ].join('\n');

  const blocks = extractFencedCodeBlocks(md);
  assert.equal(blocks.length, 3);
  assert.equal(blocks[0]?.fenceLength, 3);
  assert.equal(blocks[0]?.language, 'python');
  assert.match(blocks[0]?.code ?? '', /def hello/);
  assert.equal(blocks[1]?.fenceLength, 4);
  assert.equal(blocks[1]?.language, 'bash');
  assert.equal(blocks[1]?.code.trim(), 'echo hi');
  assert.equal(blocks[2]?.language, 'json');
});

test('normalizeFenceMarkdown collapses 4-backtick fences for marked', () => {
  const normalized = normalizeFenceMarkdown('````python\nprint(1)\n````');
  assert.match(normalized, /^```python\nprint\(1\)\n```$/m);
  const blocks = extractFencedCodeBlocks(normalized);
  assert.equal(blocks.length, 1);
  assert.equal(blocks[0]?.fenceLength, 3);
  assert.equal(blocks[0]?.code.trim(), 'print(1)');
});

test('enhanceCodeBlockHtml adds language header and copy payload', () => {
  const html =
    '<pre><code class="language-python">def x():\n    return 1\n</code></pre>';
  const out = enhanceCodeBlockHtml(html);
  assert.match(out, /class="code-block"/);
  assert.match(out, /class="code-lang">python</);
  assert.match(out, /class="code-copy-btn"/);
  assert.match(out, /data-code="def x\(\):\n    return 1/);
});

test('wrapTablesInScroll wraps markdown tables for horizontal scroll', () => {
  const table = '<table><thead><tr><th>A</th><th>B</th></tr></thead><tbody><tr><td>1</td><td>2</td></tr></tbody></table>';
  const wrapped = wrapTablesInScroll(table);
  assert.match(wrapped, /^<div class="table-scroll"><table>/);
  assert.match(wrapped, /<\/table><\/div>$/);
  // enhanceCodeBlockHtml also wraps tables.
  const viaEnhance = enhanceCodeBlockHtml(`<p>hi</p>${table}`);
  assert.match(viaEnhance, /table-scroll/);
});
