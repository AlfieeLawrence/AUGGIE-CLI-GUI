/**
 * Display-only Markdown helpers for the chat webview.
 * Never mutate prompts or reinject history — rendering only.
 */

export interface FencedCodeBlock {
  fenceLength: number;
  language: string;
  code: string;
  raw: string;
}

const FENCE_RE = /^(\`{3,})([^\n`]*)\n([\s\S]*?)^\1\s*$/gm;

/**
 * Extract fenced code blocks supporting 3+ backtick fences (incl. language labels).
 */
export function extractFencedCodeBlocks(markdown: string): FencedCodeBlock[] {
  const out: FencedCodeBlock[] = [];
  const text = markdown || '';
  const re = new RegExp(FENCE_RE.source, 'gm');
  let match: RegExpExecArray | null;
  while ((match = re.exec(text))) {
    const ticks = match[1] || '```';
    const language = String(match[2] || '')
      .trim()
      .split(/\s+/)[0]
      .toLowerCase();
    const code = String(match[3] || '').replace(/\n$/, '');
    out.push({
      fenceLength: ticks.length,
      language,
      code,
      raw: match[0],
    });
  }
  return out;
}

/**
 * Normalize 4+ backtick fences to triple-backtick so marked can parse them,
 * while preserving language labels and code bodies.
 */
export function normalizeFenceMarkdown(markdown: string): string {
  return (markdown || '').replace(
    /^(\`{4,})([^\n`]*)\n([\s\S]*?)^\1\s*$/gm,
    (_full, _ticks: string, lang: string, body: string) => {
      const label = String(lang || '').trim();
      const code = String(body || '').replace(/\n$/, '');
      return '```' + label + '\n' + code + '\n```';
    },
  );
}

/** Escape HTML for safe insertion into attribute/text nodes. */
export function escapeHtml(text: string): string {
  return String(text || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Allow only http(s), mailto, and safe workspace/file URIs.
 * Neutralizes javascript:/vbscript:/raw data: HTML links.
 */
export function sanitizeHref(href: string): string {
  const raw = String(href || '').trim();
  if (!raw) return '#';
  const lower = raw.toLowerCase();
  if (
    lower.startsWith('javascript:') ||
    lower.startsWith('vbscript:') ||
    lower.startsWith('data:text/html') ||
    lower.startsWith('data:application/')
  ) {
    return '#';
  }
  if (
    /^(https?:|mailto:)/i.test(raw) ||
    /^vscode-webview:/i.test(raw) ||
    /^file:/i.test(raw) ||
    raw.startsWith('#') ||
    raw.startsWith('/') ||
    raw.startsWith('./') ||
    raw.startsWith('../')
  ) {
    return raw;
  }
  // Protocol-relative or unknown schemes → neutralize.
  if (/^[a-z][a-z0-9+.-]*:/i.test(raw)) {
    return '#';
  }
  return raw;
}

/** Strip/neutralize unsafe anchors + remove inline on* handlers from Markdown HTML. */
export function sanitizeRenderedHtml(html: string): string {
  if (!html) return '';
  let out = html.replace(/\s+on[a-z]+\s*=\s*(['"]).*?\1/gi, '');
  out = out.replace(/\s+on[a-z]+\s*=\s*[^\s>]+/gi, '');
  out = out.replace(
    /<a\b([^>]*?)href\s*=\s*(["'])(.*?)\2([^>]*)>/gi,
    (_full, pre: string, quote: string, href: string, post: string) => {
      const safe = sanitizeHref(href);
      return `<a${pre}href=${quote}${escapeHtml(safe)}${quote}${post}>`;
    },
  );
  return out;
}

/**
 * Wrap marked `<table>` elements in a horizontal scroll container so
 * multi-column tables do not crush into 1-letter vertical columns.
 */
export function wrapTablesInScroll(html: string): string {
  if (!html) return '';
  // Skip tables already wrapped.
  return html.replace(
    /(<div class="table-scroll">\s*)?<table\b[\s\S]*?<\/table>(\s*<\/div>)?/gi,
    (full) => {
      if (/^<div class="table-scroll">/i.test(full.trim())) {
        return full;
      }
      const tableOnly = full.replace(/^<div class="table-scroll">\s*/i, '').replace(/\s*<\/div>$/i, '');
      return `<div class="table-scroll">${tableOnly}</div>`;
    },
  );
}

/**
 * Wrap marked `<pre><code>` blocks with a language label + Copy toolbar.
 * Operates on HTML strings (webview post-process).
 */
export function enhanceCodeBlockHtml(html: string): string {
  if (!html) {
    return '';
  }
  const withCode = html.replace(
    /<pre([^>]*)><code([^>]*)>([\s\S]*?)<\/code><\/pre>/gi,
    (_full, preAttrs: string, codeAttrs: string, body: string) => {
      const langMatch =
        /class=["'][^"']*language-([a-z0-9_+-]+)/i.exec(codeAttrs) ||
        /class=["'][^"']*language-([a-z0-9_+-]+)/i.exec(preAttrs);
      const language = (langMatch?.[1] || '').toLowerCase();
      const label = language || 'code';
      // Decode a minimal set for the copy payload attribute.
      const rawText = decodeBasicEntities(body).replace(/\n$/, '');
      const payload = escapeHtml(rawText);
      return (
        `<div class="code-block">` +
        `<div class="code-block-header">` +
        `<span class="code-lang">${escapeHtml(label)}</span>` +
        `<button type="button" class="code-copy-btn" data-code="${payload}">Copy</button>` +
        `</div>` +
        `<pre${preAttrs}><code${codeAttrs}>${body}</code></pre>` +
        `</div>`
      );
    },
  );
  return wrapTablesInScroll(withCode);
}

function decodeBasicEntities(html: string): string {
  return String(html || '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&');
}

/** Keys to include in a redacted usage probe (top-level only). */
export function topLevelKeys(value: unknown): string[] {
  if (!value || typeof value !== 'object') {
    return [];
  }
  return Object.keys(value as object).sort();
}
