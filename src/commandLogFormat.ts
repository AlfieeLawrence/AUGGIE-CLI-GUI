import { normalizePtyText } from './ptyText';

function hhmmss(startedAt: number): string {
  const d = new Date(startedAt);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  return `${hh}:${mm}:${ss}`;
}

function formatDuration(startedAt: number, endedAt: number): string {
  const secs = Math.max(0, (endedAt - startedAt) / 1000);
  return secs < 10 ? `${secs.toFixed(2)}s` : `${secs.toFixed(1)}s`;
}

export function formatCommandHeader(
  command: string,
  startedAt: number,
  tabLabel?: string,
): string {
  const cmd = (command || '(shell)').replace(/\s+/g, ' ').trim();
  const tab = (tabLabel || '').replace(/\s+/g, ' ').trim();
  const tabPart = tab ? ` [${tab}]` : '';
  return normalizePtyText(`\n─── [${hhmmss(startedAt)}]${tabPart} $ ${cmd} ───\n`);
}

export function formatExitFooter(
  exitCode: number,
  startedAt: number,
  endedAt: number,
): string {
  const dur = formatDuration(startedAt, endedAt);
  if (exitCode === 0) {
    return normalizePtyText(`\n✓ exit 0 · ${dur}\n`);
  }
  return normalizePtyText(`\n✗ exit ${exitCode} · ${dur}\n`);
}

export function formatMcpHeader(
  server: string,
  tool: string,
  startedAt: number,
  tabLabel?: string,
): string {
  const s = (server || 'mcp').trim();
  const t = (tool || 'tool').trim();
  const tab = (tabLabel || '').replace(/\s+/g, ' ').trim();
  const tabPart = tab ? ` [${tab}]` : '';
  return normalizePtyText(`\n─── [${hhmmss(startedAt)}]${tabPart} ⚙ MCP ${s} / ${t} ───\n`);
}

/**
 * Atomic Log block: header + body chunks + footer joined so concurrent tabs
 * cannot interleave mid-line in the shared Auggie: Log feed.
 */
export function formatAtomicLogBlock(parts: string[]): string {
  return normalizePtyText(parts.filter(Boolean).join(''));
}

export function formatMcpFooter(
  ok: boolean,
  startedAt: number,
  endedAt: number,
): string {
  const dur = formatDuration(startedAt, endedAt);
  return normalizePtyText(ok ? `\n✓ ok · ${dur}\n` : `\n✗ error · ${dur}\n`);
}

/** Compact pretty-print for MCP args/results (never secrets). */
export function formatMcpPayload(value: unknown, maxChars = 4000): string {
  if (value == null) return '';
  let text: string;
  if (typeof value === 'string') {
    text = value;
  } else {
    try {
      text = JSON.stringify(value, null, 2);
    } catch {
      text = String(value);
    }
  }
  text = text.trim();
  if (!text) return '';
  if (text.length > maxChars) text = `${text.slice(0, maxChars - 1)}…`;
  return normalizePtyText(`${text}\n`);
}
