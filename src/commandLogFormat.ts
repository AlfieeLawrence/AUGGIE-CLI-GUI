import { normalizePtyText } from './ptyText';

export function formatCommandHeader(command: string, startedAt: number): string {
  const d = new Date(startedAt);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  const cmd = (command || '(shell)').replace(/\s+/g, ' ').trim();
  return normalizePtyText(`\n─── [${hh}:${mm}:${ss}] $ ${cmd} ───\n`);
}

export function formatExitFooter(
  exitCode: number,
  startedAt: number,
  endedAt: number,
): string {
  const secs = Math.max(0, (endedAt - startedAt) / 1000);
  const dur = secs < 10 ? `${secs.toFixed(2)}s` : `${secs.toFixed(1)}s`;
  if (exitCode === 0) {
    return normalizePtyText(`\n✓ exit 0 · ${dur}\n`);
  }
  return normalizePtyText(`\n✗ exit ${exitCode} · ${dur}\n`);
}
