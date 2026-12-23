import type { StepSummary } from './stepSummary';
import { classifyStepKind, isSyntheticApprovalEcho } from './stepSummary';

/**
 * Turn-activity presentation helpers (display-only).
 * Groups a turn's intermediate work — narration notes + tool steps — into one
 * collapsible block above the final assistant answer.
 */

export interface TurnActivityNote {
  id: string;
  text: string;
}

/** Persisted/live narration note — `beforeCallId` marks the step it precedes. */
export interface ActivityNoteEntry {
  text: string;
  beforeCallId?: string;
}

/** True for transient "Evaluating …" progress echoes that are not real tool steps. */
export function isEvaluatingNoiseStep(step: StepSummary): boolean {
  const kind = step.kind ?? classifyStepKind(step);
  if (kind !== 'other') return false;
  return /^evaluating\b/i.test(String(step.label || '').trim());
}

/** Steps that belong inside the activity block (approval echoes + noise removed). */
export function visibleActivitySteps(steps: ReadonlyArray<StepSummary>): StepSummary[] {
  return steps.filter(
    (s) =>
      !isSyntheticApprovalEcho(s.label) &&
      !isSyntheticApprovalEcho(s.command) &&
      s.status !== 'pending_approval' &&
      !isEvaluatingNoiseStep(s),
  );
}

export interface TurnDiffTotals {
  fileCount: number;
  additions: number;
  deletions: number;
  /** True when at least one edit step carried diffCounts. */
  hasDiff: boolean;
}

/** +X −Y totals across edit steps that carry diffCounts. */
export function turnDiffTotals(steps: ReadonlyArray<StepSummary>): TurnDiffTotals {
  const editPaths = new Set<string>();
  let additions = 0;
  let deletions = 0;
  let hasDiff = false;
  for (const step of steps) {
    const kind = step.kind ?? classifyStepKind(step);
    if (kind !== 'edit') continue;
    editPaths.add((step.path || step.label || step.callId || '').trim().toLowerCase());
    if (typeof step.diffCounts?.additions === 'number') {
      additions += Math.max(0, step.diffCounts.additions);
      hasDiff = true;
    }
    if (typeof step.diffCounts?.deletions === 'number') {
      deletions += Math.max(0, step.diffCounts.deletions);
      hasDiff = true;
    }
  }
  return { fileCount: editPaths.size, additions, deletions, hasDiff };
}

/** `1m 42s` / `42s` duration label (undefined → omitted). */
export function formatActivityDuration(ms: number | undefined): string {
  if (ms == null || !Number.isFinite(ms) || ms < 0) return '';
  const sec = Math.max(0, Math.round(ms / 1000));
  if (sec < 60) return `${sec}s`;
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return s ? `${m}m ${s}s` : `${m}m`;
}

/**
 * Collapsed summary line, e.g. `Completed 18 steps in 1m 42s  +593 -4`.
 * Falls back to `N steps` phrasing when duration/diff data is unavailable.
 */
export function formatActivitySummary(input: {
  stepCount: number;
  durationMs?: number;
  additions?: number;
  deletions?: number;
  failed?: boolean;
}): string {
  const n = Math.max(0, input.stepCount);
  const stepWord = n === 1 ? 'step' : 'steps';
  const duration = formatActivityDuration(input.durationMs);
  const base = duration
    ? `Completed ${n} ${stepWord} in ${duration}`
    : `Completed ${n} ${stepWord}`;
  const parts = [base];
  if (typeof input.additions === 'number' || typeof input.deletions === 'number') {
    parts.push(`+${input.additions ?? 0} -${input.deletions ?? 0}`);
  }
  if (input.failed) parts.push('· failed');
  return parts.join('  ');
}

/** Live header label: `Working · Ran npm test · 12s` style step description. */
export function describeActivityStep(step: StepSummary): string {
  const kind = step.kind ?? classifyStepKind(step);
  const short = (value: string | undefined, max = 48): string => {
    const line = String(value || '').replace(/\s+/g, ' ').trim();
    if (!line) return '';
    return line.length > max ? `${line.slice(0, max - 1)}…` : line;
  };
  if (kind === 'command') {
    const cmd = short(step.command || step.label || step.argsPreview);
    return cmd ? `Ran ${cmd}` : 'Ran command';
  }
  if (kind === 'edit') {
    const name = short(step.path || step.label, 60);
    return name ? `Edited ${name}` : 'Edited file';
  }
  if (kind === 'read') {
    const name = short(step.path || step.label, 60);
    return name ? `Read ${name}` : 'Read file';
  }
  if (kind === 'agent') {
    return short(step.label || 'Agent', 60) || 'Agent';
  }
  const label = short(step.label || step.toolName || step.argsPreview, 60);
  if (/^MCP\b/i.test(label)) return label;
  return label || 'Working';
}

/** Most recent still-running step description for the live `Working · …` header. */
export function currentActivityLabel(
  steps: ReadonlyArray<StepSummary>,
): string | undefined {
  const visible = visibleActivitySteps(steps);
  for (let i = visible.length - 1; i >= 0; i--) {
    const step = visible[i]!;
    if (step.status === 'running') {
      const desc = describeActivityStep(step);
      return desc === 'Working' ? undefined : desc;
    }
  }
  return undefined;
}

/** `Working · <step> · <elapsed>` for the live activity header. */
export function formatWorkingStatus(input: {
  steps: ReadonlyArray<StepSummary>;
  elapsedMs: number;
}): string {
  const sec = Math.max(0, Math.round(input.elapsedMs / 1000));
  const label = currentActivityLabel(input.steps);
  const head = label ? `Working · ${label}` : 'Working';
  return `${head} · ${sec}s`;
}
