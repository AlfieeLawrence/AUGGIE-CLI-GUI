/**
 * Pure live status-line formatter for the composer footer.
 */

export interface LiveStatusStep {
  status?: string;
  label?: string;
  command?: string;
  toolName?: string;
  argsPreview?: string;
  kind?: string;
}

const GENERIC_LABEL =
  /^(?:run\s+terminal\s+command|run\s+mcp\s+tool(?::\s*tool)?|tool|running|bash|shell)$/i;

function oneLine(s: string, max = 96): string {
  const line = String(s || '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!line) return '';
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}

/** Prefer real shell command or MCP server/tool over generic ACP titles. */
export function formatLiveActivityLabel(step: LiveStatusStep | undefined): string {
  if (!step) return 'Running';
  const cmd = oneLine(step.command || '', 80);
  if (cmd) return `$ ${cmd}`;

  const label = oneLine(step.label || '', 96);
  if (label && !GENERIC_LABEL.test(label)) {
    return label;
  }

  const tool = oneLine(step.toolName || '', 64);
  const args = oneLine(step.argsPreview || '', 40);
  if (tool && !GENERIC_LABEL.test(tool)) {
    return args ? `${tool} · ${args}` : tool;
  }
  if (step.kind === 'agent') return 'Agent';
  if (label) return label;
  return 'Running';
}

export function formatTurnRunningStatusLine(input: {
  running: boolean;
  elapsedMs: number;
  step?: LiveStatusStep;
  activeLabel?: string;
}): string | undefined {
  if (!input.running) return undefined;
  const sec = Math.max(0, Math.round(input.elapsedMs / 1000));
  const label =
    formatLiveActivityLabel(input.step) ||
    oneLine(input.activeLabel || '', 96) ||
    'Running';
  return `${label} · ${sec}s`;
}
