import { agentInlineLabel } from './backgroundAgent';
import { visibleActivitySteps } from './turnActivity';
import {
  classifyStepKind,
  type StepKind,
  type StepSummary,
} from './stepSummary';

export type StepRowKind = 'thinking' | 'edit' | 'read' | 'command' | 'agent' | 'other';

/** Copilot-style single-line step row (display-only). */
export interface StepRowView {
  kind: StepRowKind;
  /** Verb label: Evaluating / Edited / Read / Ran / Agent */
  verb: string;
  /** Short primary text on the same line. */
  primary: string;
  /** Optional monospace pill (e.g. truncated shell command). */
  pill?: string;
  /** Aggregate +X −Y for edit groups. */
  statsAdd?: number;
  statsDel?: number;
  /** Expandable file paths (reads/edits). */
  paths?: string[];
  /** Underlying step callIds represented by this row. */
  callIds: string[];
  /** ACP/tool terminal id for clickable command replay. */
  terminalId?: string;
  status: StepSummary['status'];
  /** Show Open in Terminal after TTY/auth failure or live stall. */
  needsInteractiveTerminal?: boolean;
  /** Subagent metadata passthrough. */
  agentType?: string;
  latestLine?: string;
  elapsedMs?: number;
  runStatus?: 'running' | 'completed' | 'failed';
  startedAt?: number;
  diffPreview?: import('./inlinePreview').InlineDiffPreview;
  imagePaths?: string[];
}

function basename(p: string): string {
  const norm = String(p || '').replace(/\\/g, '/');
  const parts = norm.split('/');
  return parts[parts.length - 1] || norm;
}

function shortCommand(cmd: string | undefined): string {
  const line = String(cmd || '')
    .trim()
    .split(/\r?\n/, 1)[0];
  if (!line) return '';
  return line.length > 48 ? `${line.slice(0, 47)}…` : line;
}

function normalizeCommandKey(step: StepSummary): string {
  return String(step.command || step.label || '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

/**
 * tool_call + tool_call_update / terminal events for one invocation can arrive
 * under different callIds — merge consecutive command rows that describe the
 * same command into a single row that reflects the furthest-along status.
 */
function mergeDuplicateCommandSteps(list: StepSummary[]): StepSummary[] {
  const out: StepSummary[] = [];
  for (const step of list) {
    const kind: StepKind = step.kind ?? classifyStepKind(step);
    const prev = out[out.length - 1];
    if (
      kind === 'command' &&
      prev &&
      (prev.kind ?? classifyStepKind(prev)) === 'command' &&
      normalizeCommandKey(prev) &&
      normalizeCommandKey(prev) === normalizeCommandKey(step)
    ) {
      const statusRank = (s: StepSummary['status']) =>
        s === 'error' ? 2 : s === 'done' ? 1 : 0;
      const keep =
        statusRank(step.status) > statusRank(prev.status) ? step : prev;
      out[out.length - 1] = {
        ...keep,
        status:
          prev.status === 'error' || step.status === 'error'
            ? 'error'
            : prev.status === 'done' || step.status === 'done'
              ? 'done'
              : 'running',
        command: keep.command ?? prev.command ?? step.command,
        terminalId: prev.terminalId ?? step.terminalId ?? keep.terminalId,
      };
      continue;
    }
    out.push(step);
  }
  return out;
}

/**
 * Condense tool steps into Copilot-style single-line rows.
 * Groups consecutive reads / edits; keeps commands and agents as individual rows.
 */
export function formatStepRows(steps: ReadonlyArray<StepSummary>): StepRowView[] {
  const list = mergeDuplicateCommandSteps(visibleActivitySteps(steps));
  const rows: StepRowView[] = [];
  let i = 0;
  while (i < list.length) {
    const step = list[i]!;
    const kind: StepKind = step.kind ?? classifyStepKind(step);

    if (kind === 'agent') {
      rows.push({
        kind: 'agent',
        verb: 'Agent',
        primary: agentInlineLabel(step),
        callIds: [step.callId],
        status: step.status,
        agentType: step.subagent?.agentType,
        latestLine: step.subagent?.latestLine,
        elapsedMs: step.subagent?.elapsedMs ?? step.subagent?.durationMs,
        runStatus: step.subagent?.runStatus,
        startedAt: step.subagent?.startedAt,
      });
      i += 1;
      continue;
    }

    if (kind === 'command') {
      const pill = shortCommand(step.command || step.label);
      rows.push({
        kind: 'command',
        verb: 'Ran',
        primary: step.label && step.label !== step.command ? step.label : pill || 'command',
        pill: pill || undefined,
        callIds: [step.callId],
        terminalId: step.terminalId || step.callId,
        status: step.status,
        needsInteractiveTerminal: Boolean(step.needsInteractiveTerminal),
      });
      i += 1;
      continue;
    }

    if (kind === 'read' || kind === 'edit') {
      const groupKind = kind;
      const group: StepSummary[] = [];
      while (i < list.length) {
        const cur = list[i]!;
        const curKind = cur.kind ?? classifyStepKind(cur);
        if (curKind !== groupKind) break;
        group.push(cur);
        i += 1;
      }
      const paths = [
        ...new Set(
          group
            .map((s) => s.path || s.label)
            .filter(Boolean)
            .map((p) => String(p)),
        ),
      ];
      let add = 0;
      let del = 0;
      let sawDiff = false;
      for (const s of group) {
        if (typeof s.diffCounts?.additions === 'number') {
          add += s.diffCounts.additions;
          sawDiff = true;
        }
        if (typeof s.diffCounts?.deletions === 'number') {
          del += s.diffCounts.deletions;
          sawDiff = true;
        }
      }
      const count = paths.length || group.length;
      const running = group.some((s) => s.status === 'running');
      const errored = group.some((s) => s.status === 'error');
      rows.push({
        kind: groupKind,
        verb: groupKind === 'edit' ? 'Edited' : 'Read',
        primary: count === 1 ? basename(paths[0] || 'file') : `${count} files`,
        paths,
        statsAdd: groupKind === 'edit' && sawDiff ? add : undefined,
        statsDel: groupKind === 'edit' && sawDiff ? del : undefined,
        callIds: group.map((s) => s.callId),
        status: errored ? 'error' : running ? 'running' : 'done',
        ...(groupKind === 'edit' && group.find((s) => s.diffPreview)?.diffPreview
          ? { diffPreview: group.find((s) => s.diffPreview)!.diffPreview }
          : {}),
        ...(group.some((s) => s.imagePaths?.length)
          ? { imagePaths: [...new Set(group.flatMap((s) => s.imagePaths ?? []))] }
          : {}),
      });
      continue;
    }

    // MCP / execute-tool — Copilot-style "MCP · server / tool" + target pill.
    // If this step also carries a shell command, prefer a single Ran row (dedupe).
    const mcpLabel = String(step.label || '');
    if (/^MCP\b/i.test(mcpLabel) || /execute[-_ ]?tool/i.test(step.toolName || '')) {
      if (step.command?.trim()) {
        const pill = shortCommand(step.command);
        rows.push({
          kind: 'command',
          verb: 'Ran',
          primary: pill || mcpLabel,
          pill: pill || undefined,
          callIds: [step.callId],
          terminalId: step.terminalId || step.callId,
          status: step.status,
          needsInteractiveTerminal: Boolean(step.needsInteractiveTerminal),
        });
        i += 1;
        continue;
      }
      const primary =
        mcpLabel.replace(/^MCP\s*[·•|\-–—]?\s*/i, '').trim() || step.toolName || 'tool';
      // Drop generic placeholder rows ("tool" / "execute-tool") — later updates
      // with the same toolCallId already merge via upsertStep.
      if (/^(tool|execute-tool)$/i.test(primary) && !step.argsPreview) {
        i += 1;
        continue;
      }
      const pill = String(step.argsPreview || '')
        .split(/\s*[·•|]\s*/)
        .pop()
        ?.trim();
      rows.push({
        kind: 'other',
        verb: 'MCP',
        primary,
        pill: pill && pill !== primary ? shortCommand(pill) : undefined,
        callIds: [step.callId],
        terminalId: step.terminalId,
        status: step.status,
        ...(step.imagePaths?.length ? { imagePaths: step.imagePaths } : {}),
      });
      i += 1;
      continue;
    }

    // Thinking / other — treat running other without path/command as Evaluating.
    if (step.status === 'running' && !step.path && !step.command) {
      rows.push({
        kind: 'thinking',
        verb: 'Evaluating',
        primary: step.label || '…',
        callIds: [step.callId],
        status: step.status,
      });
    } else {
      rows.push({
        kind: 'other',
        verb: 'Tool',
        primary: step.label || step.path || 'tool',
        pill: step.argsPreview ? shortCommand(step.argsPreview) : undefined,
        callIds: [step.callId],
        status: step.status,
        ...(step.imagePaths?.length ? { imagePaths: step.imagePaths } : {}),
      });
    }
    i += 1;
  }
  return rows;
}

/** Live status line while a turn is streaming. */
export function formatTurnRunningStatus(input: {
  running: boolean;
  elapsedMs: number;
  activeLabel?: string;
  step?: {
    status?: string;
    label?: string;
    command?: string;
    toolName?: string;
    argsPreview?: string;
    kind?: string;
  };
}): string | undefined {
  if (!input.running) return undefined;
  // Prefer real command / MCP labels when a live step is provided.
  try {
    // Lazy import pattern avoided — inline the same priority as liveStatusFormat.
    const step = input.step;
    const cmd = String(step?.command || '')
      .replace(/\s+/g, ' ')
      .trim();
    if (cmd) {
      const sec = Math.max(0, Math.round(input.elapsedMs / 1000));
      const short = cmd.length > 80 ? `${cmd.slice(0, 79)}…` : cmd;
      return `$ ${short} · ${sec}s`;
    }
    const labelRaw = String(step?.label || input.activeLabel || 'Running')
      .replace(/\s+/g, ' ')
      .trim();
    const generic =
      /^(?:run\s+terminal\s+command|run\s+mcp\s+tool(?::\s*tool)?|tool|running|bash|shell)$/i;
    let label = labelRaw;
    if (!label || generic.test(label)) {
      const tool = String(step?.toolName || '')
        .replace(/\s+/g, ' ')
        .trim();
      const args = String(step?.argsPreview || '')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 40);
      if (tool && !generic.test(tool)) {
        label = args ? `${tool} · ${args}` : tool;
      } else if (!label) {
        label = 'Running';
      }
    }
    const sec = Math.max(0, Math.round(input.elapsedMs / 1000));
    return `${label} · ${sec}s`;
  } catch {
    const sec = Math.max(0, Math.round(input.elapsedMs / 1000));
    const label = (input.activeLabel || 'Running').trim() || 'Running';
    return `${label} · ${sec}s`;
  }
}
