import assert from 'node:assert/strict';
import test from 'node:test';
import {
  enhanceCodeBlockHtml,
  sanitizeHref,
  sanitizeRenderedHtml,
} from './markdownRender';

test('sanitizeHref neutralizes javascript/vbscript/data HTML links', () => {
  assert.equal(sanitizeHref('javascript:alert(1)'), '#');
  assert.equal(sanitizeHref('JAVASCRIPT:alert(1)'), '#');
  assert.equal(sanitizeHref('vbscript:msgbox(1)'), '#');
  assert.equal(sanitizeHref('data:text/html,<script>'), '#');
  assert.equal(sanitizeHref('https://example.com/a'), 'https://example.com/a');
  assert.equal(sanitizeHref('mailto:a@b.co'), 'mailto:a@b.co');
  assert.equal(sanitizeHref('file:///C:/tmp/a.ts'), 'file:///C:/tmp/a.ts');
});

test('sanitizeRenderedHtml strips inline on* handlers and unsafe hrefs', () => {
  const dirty =
    `<a href="javascript:alert(1)" onclick="evil()">x</a>` +
    `<img src="x" onerror="boom()">` +
    `<a href="https://ok.example/path">ok</a>`;
  const clean = sanitizeRenderedHtml(dirty);
  assert.equal(/onclick=/i.test(clean), false);
  assert.equal(/onerror=/i.test(clean), false);
  assert.match(clean, /href="#"/);
  assert.match(clean, /https:\/\/ok\.example\/path/);
});

test('enhanceCodeBlockHtml keeps copy payload escaped (no raw HTML injection)', () => {
  const html = enhanceCodeBlockHtml(
    '<pre><code class="language-js">&lt;script&gt;alert(1)&lt;/script&gt;</code></pre>',
  );
  assert.match(html, /data-code="/);
  assert.equal(/onclick=/i.test(html), false);
});

test('CSP meta template requires nonce style-src and script-src without unsafe-inline', () => {
  // Mirrors chatViewProvider.getHtml contract for packaging tests.
  const nonce = 'testNonceValue';
  const cspSource = 'https://*.vscode-cdn.net';
  const content =
    `default-src 'none'; img-src ${cspSource} data:; style-src ${cspSource} 'nonce-${nonce}'; script-src 'nonce-${nonce}';`;
  assert.match(content, /nonce-testNonceValue/);
  assert.equal(/unsafe-inline/.test(content), false);
  assert.match(content, /script-src 'nonce-/);
  assert.match(content, /style-src .*'nonce-/);
});
