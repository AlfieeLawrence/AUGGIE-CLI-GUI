import type { StepStatus } from './types';

export type StepKind = 'command' | 'read' | 'edit' | 'other' | 'agent';

export interface StepDiffCounts {
  additions?: number;
  deletions?: number;
}

/** Compact subagent outline metadata for the step rail (display-only). */
export interface StepSubagentMeta {
  agentType: string;
  runStatus: 'running' | 'completed' | 'failed';
  latestLine?: string;
  /** Parsed background-agent description (never the boilerplate footer). */
  description?: string;
  stepCount?: number;
  elapsedMs?: number;
  durationMs?: number;
  startedAt?: number;
  backgroundAgentId?: string;
  outputFile?: string;
}

/**
 * Lightweight display-only step snapshot (never sent to Auggie).
 * Persist only these fields — never stdout/stderr or file payloads.
 */
export interface StepSummary {
  callId: string;
  kind: StepKind;
  label: string;
  status: StepStatus;
  command?: string;
  path?: string;
  /** Canonical tool id when known (MCP rule name, bash, …). */
  toolName?: string;
  /** Compact args / MCP target pill (never full stdout). */
  argsPreview?: string;
  /** ACP/tool terminal id for clickable command replay. */
  terminalId?: string;
  /** Persist Open in Terminal after TTY/auth fast-fail (or live stall). */
  needsInteractiveTerminal?: boolean;
  diffCounts?: StepDiffCounts;
  /** Present when this step is an ACP subagent (`agent` / Task) invocation. */
  subagent?: StepSubagentMeta;
  /** Capped inline diff for completed edit/write rows. */
  diffPreview?: import('./inlinePreview').InlineDiffPreview;
  /** Local image files returned by a tool, shown as thumbnails. */
  imagePaths?: string[];
}

const MAX_LABEL_CHARS = 240;
const MAX_COMMAND_CHARS = 500;
const MAX_PATH_CHARS = 500;

function clip(value: string | undefined, max: number): string | undefined {
  if (value == null) {
    return undefined;
  }
  const trimmed = value.trim();
  if (!trimmed) {
    return undefined;
  }
  // Prefer first line for commands/labels so multiline dumps never land in storage.
  const firstLine = trimmed.split(/\r?\n/, 1)[0] ?? trimmed;
  return firstLine.length > max ? `${firstLine.slice(0, max - 1)}…` : firstLine;
}

/** Strip anything beyond the lightweight contract before threadStore / workspaceState. */
export function sanitizeStepSummary(input: {
  callId: string;
  status: StepStatus;
  label?: string;
  command?: string;
  path?: string;
  toolName?: string;
  argsPreview?: string;
  terminalId?: string;
  needsInteractiveTerminal?: boolean;
  kind?: StepKind;
  diffCounts?: StepDiffCounts;
  additions?: number;
  deletions?: number;
  subagent?: StepSubagentMeta;
  diffPreview?: import('./inlinePreview').InlineDiffPreview;
  imagePaths?: string[];
}): StepSummary {
  const command = clip(input.command, MAX_COMMAND_CHARS);
  const path = clip(input.path, MAX_PATH_CHARS);
  const toolName = clip(input.toolName, 120);
  const argsPreview = clip(input.argsPreview, 160);
  const terminalId = clip(input.terminalId, 120);
  const kind =
    input.kind === 'agent'
      ? 'agent'
      : input.kind ??
        classifyStepKind({
          command,
          path,
          title: input.label,
          toolName: undefined,
        });
  const additions = input.diffCounts?.additions ?? input.additions;
  const deletions = input.diffCounts?.deletions ?? input.deletions;
  const diffCounts =
    kind === 'edit' &&
    ((typeof additions === 'number' && Number.isFinite(additions)) ||
      (typeof deletions === 'number' && Number.isFinite(deletions)))
      ? {
          ...(typeof additions === 'number' && Number.isFinite(additions)
            ? { additions }
            : {}),
          ...(typeof deletions === 'number' && Number.isFinite(deletions)
            ? { deletions }
            : {}),
        }
      : undefined;

  const subagent =
    input.subagent && typeof input.subagent === 'object'
      ? {
          agentType: String(input.subagent.agentType || 'general-purpose').slice(0, 80),
          runStatus: input.subagent.runStatus,
          ...(input.subagent.latestLine
            ? { latestLine: clip(input.subagent.latestLine, 120) }
            : {}),
          ...(typeof input.subagent.stepCount === 'number'
            ? { stepCount: input.subagent.stepCount }
            : {}),
          ...(typeof input.subagent.elapsedMs === 'number'
            ? { elapsedMs: input.subagent.elapsedMs }
            : {}),
          ...(typeof input.subagent.durationMs === 'number'
            ? { durationMs: input.subagent.durationMs }
            : {}),
          ...(input.subagent.description
            ? { description: clip(input.subagent.description, 160) }
            : {}),
          ...(typeof input.subagent.startedAt === 'number'
            ? { startedAt: input.subagent.startedAt }
            : {}),
          ...(input.subagent.backgroundAgentId
            ? { backgroundAgentId: String(input.subagent.backgroundAgentId).slice(0, 120) }
            : {}),
          ...(input.subagent.outputFile
            ? { outputFile: String(input.subagent.outputFile).slice(0, 500) }
            : {}),
        }
      : undefined;

  return {
    callId: String(input.callId),
    kind: input.kind === 'agent' || subagent ? 'agent' : kind,
    label: clip(input.label, MAX_LABEL_CHARS) || command || path || 'Tool',
    status: input.status,
    ...(command ? { command } : {}),
    ...(path ? { path } : {}),
    ...(toolName ? { toolName } : {}),
    ...(argsPreview ? { argsPreview } : {}),
    ...(terminalId ? { terminalId } : {}),
    ...(input.needsInteractiveTerminal ? { needsInteractiveTerminal: true } : {}),
    ...(diffCounts && Object.keys(diffCounts).length ? { diffCounts } : {}),
    ...(subagent ? { subagent } : {}),
    ...(input.diffPreview?.lines?.length
      ? {
          diffPreview: {
            path: String(input.diffPreview.path || '').slice(0, 500),
            lines: input.diffPreview.lines.slice(0, 40).map((line) => ({
              kind: line.kind,
              text: String(line.text).slice(0, 400),
            })),
            truncated: Boolean(input.diffPreview.truncated),
            totalLines: input.diffPreview.totalLines,
          },
        }
      : {}),
    ...(input.imagePaths?.length
      ? { imagePaths: input.imagePaths.slice(0, 4).map((item) => String(item).slice(0, 1000)) }
      : {}),
  };
}

export function sanitizeSteps(steps: Iterable<StepSummary>): StepSummary[] {
  return [...steps].map((s) => sanitizeStepSummary(s));
}

/** Synthetic ACP/UI echoes like `⚠️ Tool "bash" requires approval:` — not real file reads. */
export function isSyntheticApprovalEcho(text: string | undefined): boolean {
  if (!text?.trim()) {
    return false;
  }
  return /requires\s+approval/i.test(text) || /⚠️\s*tool\s+"/i.test(text);
}

/**
 * Classify a tool call for the Steps feed.
 * Reads/searches are not edit cards; bash/commands are command cards.
 */
export function classifyStepKind(input: {
  kind?: string;
  toolName?: string;
  title?: string;
  command?: string;
  path?: string;
  label?: string;
}): StepKind {
  // Never classify approval prompts/echoes as Read (titles may embed shell like `find`).
  if (
    isSyntheticApprovalEcho(input.title) ||
    isSyntheticApprovalEcho(input.label) ||
    isSyntheticApprovalEcho(input.toolName)
  ) {
    return input.command?.trim() ? 'command' : 'other';
  }
  if (input.command?.trim()) {
    return 'command';
  }
  const kind = (input.kind ?? '').trim().toLowerCase();
  const toolName = (input.toolName ?? '').trim().toLowerCase();
  const title = (input.title ?? '').trim().toLowerCase();
  const blob = `${kind} ${toolName} ${title}`;

  if (
    toolName === 'agent' ||
    toolName === 'task' ||
    /^agent\b/.test(title) ||
    kind === 'agent' ||
    /\bsubagent\b/.test(blob)
  ) {
    return 'agent';
  }

  if (/bash|terminal|shell|launch-process|launch_process/.test(blob) || toolName === 'bash') {
    return 'command';
  }
  if (
    /^(edit|write|delete|create|move|rename)$/i.test(kind) ||
    /\b(edit|write|create[_-]?file|delete[_-]?file|apply[_-]?patch|str[_-]?replace)\b/i.test(
      toolName,
    ) ||
    /\b(edit|write|create|delete|remove|rename|move|patch|update)\b.*\b(file|folder|directory)\b/i.test(
      blob,
    )
  ) {
    return 'edit';
  }
  // Match read tools on kind/toolName only — not free-form titles that embed shell (`find`).
  if (
    /^(read|search|view|grep|glob|list|browse)$/i.test(kind) ||
    /^(read|read_file|view|search|grep|glob|list_dir|list-dir|cat|inspect)$/i.test(toolName)
  ) {
    return 'read';
  }
  // Path-only with no mutation signal → treat as read (never +? -? edit card).
  if (input.path && !input.command) {
    return 'read';
  }
  return 'other';
}

/** Normalize step paths so "Edited N files" matches unique Change Review keys. */
function stepPathKey(step: StepSummary): string {
  return (step.path || step.label || step.callId || '')
    .trim()
    .replace(/\\/g, '/')
    .toLowerCase();
}

/** Cursor-style collapsed summary, e.g. `Ran 4 commands · Read 2 files`. */
export function summarizeSteps(steps: StepSummary[]): string {
  let commands = 0;
  const editPaths = new Set<string>();
  const readPaths = new Set<string>();
  let other = 0;

  for (const step of steps) {
    if (
      isSyntheticApprovalEcho(step.label) ||
      isSyntheticApprovalEcho(step.command) ||
      step.status === 'pending_approval'
    ) {
      continue;
    }
    const kind = step.kind ?? classifyStepKind(step);
    // Transient "Evaluating …" echoes are display noise, not real tools.
    if (kind === 'other' && /^evaluating\b/i.test(String(step.label || '').trim())) {
      continue;
    }
    if (kind === 'command') {
      commands += 1;
    } else if (kind === 'edit') {
      editPaths.add(stepPathKey(step));
    } else if (kind === 'read') {
      readPaths.add(stepPathKey(step));
    } else if (kind === 'agent') {
      other += 1;
    } else {
      other += 1;
    }
  }

  const parts: string[] = [];
  if (commands) {
    parts.push(commands === 1 ? 'Ran 1 command' : `Ran ${commands} commands`);
  }
  if (readPaths.size) {
    parts.push(readPaths.size === 1 ? 'Read 1 file' : `Read ${readPaths.size} files`);
  }
  if (editPaths.size) {
    parts.push(
      editPaths.size === 1 ? 'Edited 1 file' : `Edited ${editPaths.size} files`,
    );
  }
  if (other) {
    parts.push(other === 1 ? '1 tool' : `${other} tools`);
  }
  return parts.join(' · ');
}

/**
 * Upsert by callId. If a pending_approval card exists for the same command/path
 * under a different callId, drop it so Allow/Deny never leaves a stuck duplicate.
 */
export function upsertStep(
  steps: Map<string, StepSummary>,
  next: StepSummary,
): Map<string, StepSummary> {
  const sanitized = sanitizeStepSummary(next);
  const commandKey = sanitized.command?.trim();
  const pathKey = sanitized.path?.replace(/\\/g, '/');
  for (const [id, existing] of [...steps.entries()]) {
    if (id === sanitized.callId) {
      continue;
    }
    if (existing.status !== 'pending_approval') {
      continue;
    }
    const sameCommand =
      Boolean(commandKey) && existing.command?.trim() === commandKey;
    const samePath =
      Boolean(pathKey) && existing.path?.replace(/\\/g, '/') === pathKey;
    if (sameCommand || samePath) {
      steps.delete(id);
    }
  }

  const prev = steps.get(sanitized.callId);
  // Prefer richer MCP/command labels over generic execute-tool echoes on update.
  const nextLabel = preferRicherStepLabel(prev?.label, sanitized.label);
  steps.set(
    sanitized.callId,
    sanitizeStepSummary({
      callId: sanitized.callId,
      status: sanitized.status,
      label: nextLabel || prev?.label || 'Tool',
      command: sanitized.command ?? prev?.command,
      path: sanitized.path ?? prev?.path,
      kind: sanitized.kind ?? prev?.kind,
      toolName: sanitized.toolName ?? prev?.toolName,
      argsPreview: sanitized.argsPreview ?? prev?.argsPreview,
      terminalId: sanitized.terminalId ?? prev?.terminalId,
      needsInteractiveTerminal:
        Boolean(sanitized.needsInteractiveTerminal) ||
        Boolean(prev?.needsInteractiveTerminal),
      diffCounts: sanitized.diffCounts ?? prev?.diffCounts,
      subagent: sanitized.subagent ?? prev?.subagent,
      diffPreview: sanitized.diffPreview ?? prev?.diffPreview,
      imagePaths: sanitized.imagePaths ?? prev?.imagePaths,
    }),
  );
  return steps;
}

function preferRicherStepLabel(
  prev: string | undefined,
  next: string | undefined,
): string | undefined {
  const a = prev?.trim();
  const b = next?.trim();
  if (!b) return a;
  if (!a) return b;
  const generic = (s: string) =>
    /^(tool|execute-tool|bash|shell)$/i.test(s) ||
    /^run mcp tool:\s*execute[-_ ]?tool$/i.test(s) ||
    /^MCP\s*[·•]?\s*tool$/i.test(s);
  if (generic(b) && !generic(a)) return a;
  if (/^MCP\b/i.test(b) && /^Ran\b|^bash\b/i.test(a) && a.length < b.length) return b;
  return b;
}
