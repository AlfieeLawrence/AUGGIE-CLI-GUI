/**
 * Pure ordered change helpers for Auggie Change Tracker granular Keep/Undo.
 *
 * Single-working-baseline model: Keep advances `baselineText`; Undo edits live text.
 * Already-kept lines become `equal` and are never resurrected by later Undo.
 * Line indexes are 1-based (VS Code / unified-diff style).
 */

export type DiffOpKind = 'equal' | 'insert' | 'delete';

export interface DiffOp {
  kind: DiffOpKind;
  text: string;
  /** 1-based line in baseline (equal/delete). */
  baselineLine?: number;
  /** 1-based line in live (equal/insert). */
  liveLine?: number;
}

/** Legacy hunk shape used for CodeLens placement above each change block. */
export interface DiffHunk {
  origStart: number;
  origCount: number;
  modStart: number;
  modCount: number;
  origLines: string[];
  modLines: string[];
}

export class StaleHunkError extends Error {
  constructor(message = 'That change is stale — the document changed. Try again.') {
    super(message);
    this.name = 'StaleHunkError';
  }
}

export function splitLinesPreserve(text: string): string[] {
  if (text === '') {
    return [];
  }
  const parts = text.split('\n');
  if (text.endsWith('\n')) {
    parts.pop();
  }
  return parts;
}

export function joinLines(lines: string[]): string {
  if (!lines.length) {
    return '';
  }
  return `${lines.join('\n')}\n`;
}

/** Line-level edit stream between baseline and live (`equal | insert | delete`). */
export function computeDiffOps(baseline: string, live: string): DiffOp[] {
  const a = splitLinesPreserve(baseline);
  const b = splitLinesPreserve(live);
  const raw = lcsEditScript(a, b);
  const ops: DiffOp[] = [];
  let i = 0;
  let j = 0;
  for (const kind of raw) {
    if (kind === 'eq') {
      ops.push({
        kind: 'equal',
        text: a[i]!,
        baselineLine: i + 1,
        liveLine: j + 1,
      });
      i++;
      j++;
    } else if (kind === 'del') {
      ops.push({
        kind: 'delete',
        text: a[i]!,
        baselineLine: i + 1,
      });
      i++;
    } else {
      ops.push({
        kind: 'insert',
        text: b[j]!,
        liveLine: j + 1,
      });
      j++;
    }
  }
  return ops;
}

/**
 * Compute ordered change hunks between before (baseline) and after (live).
 * Used for CodeLens placement only — actions recompute a fresh DiffOp stream.
 */
export function computeDiffHunks(before: string, after: string): DiffHunk[] {
  const ops = computeDiffOps(before, after);
  const hunks: DiffHunk[] = [];
  let idx = 0;
  while (idx < ops.length) {
    if (ops[idx]!.kind === 'equal') {
      idx++;
      continue;
    }
    const origLines: string[] = [];
    const modLines: string[] = [];
    let origStart = 0;
    let modStart = 0;
    const blockStart = idx;
    while (idx < ops.length && ops[idx]!.kind !== 'equal') {
      const op = ops[idx]!;
      if (op.kind === 'delete') {
        if (!origLines.length) {
          origStart = op.baselineLine ?? 0;
        }
        origLines.push(op.text);
      } else if (op.kind === 'insert') {
        if (!modLines.length) {
          modStart = op.liveLine ?? 0;
        }
        modLines.push(op.text);
      }
      idx++;
    }
    if (!origStart) {
      // Pure insert: anchor after the previous equal's baseline line.
      const prev = blockStart > 0 ? ops[blockStart - 1] : undefined;
      origStart = (prev?.baselineLine ?? 0) + 1;
    }
    if (!modStart) {
      const prev = blockStart > 0 ? ops[blockStart - 1] : undefined;
      modStart = (prev?.liveLine ?? 0) + 1;
    }
    hunks.push({
      origStart,
      origCount: origLines.length,
      modStart,
      modCount: modLines.length,
      origLines,
      modLines,
    });
  }
  return hunks;
}

/** Find the change block covering a 1-based line in the live document. */
export function findHunkAtModifiedLine(
  hunks: DiffHunk[],
  line: number,
): DiffHunk | undefined {
  if (line < 1) {
    return undefined;
  }
  return hunks.find((h) => {
    if (h.modCount === 0) {
      return line === h.modStart || line === h.modStart - 1;
    }
    return line >= h.modStart && line < h.modStart + h.modCount;
  });
}

/** Live-line range (1-based inclusive) for the change block at `line`, if any. */
export function changeBlockLiveRange(
  baseline: string,
  live: string,
  line: number,
): { start: number; end: number } | undefined {
  const hunk = findHunkAtModifiedLine(computeDiffHunks(baseline, live), line);
  if (!hunk) {
    return undefined;
  }
  if (hunk.modCount === 0) {
    return { start: hunk.modStart, end: hunk.modStart };
  }
  return { start: hunk.modStart, end: hunk.modStart + hunk.modCount - 1 };
}

/**
 * Keep Change at a live line: fold that entire change block into baseline.
 */
export function applyKeepChangeAtLine(
  baseline: string,
  live: string,
  line: number,
): { baseline: string; touched: boolean } {
  const range = changeBlockLiveRange(baseline, live, line);
  if (!range) {
    return { baseline, touched: false };
  }
  return applyKeepSelectedLinesToBefore(baseline, live, range.start, range.end);
}

/**
 * Undo Change at a live line: revert that entire change block in live text.
 * Equal (already-kept) lines are never modified.
 */
export function applyUndoChangeAtLine(
  baseline: string,
  live: string,
  line: number,
): { live: string; touched: boolean } {
  const range = changeBlockLiveRange(baseline, live, line);
  if (!range) {
    return { live, touched: false };
  }
  return applyUndoSelectedLinesToAfter(baseline, live, range.start, range.end);
}

/**
 * Keep selected live lines (1-based inclusive) by advancing baseline from DiffOp[].
 * Preserves all equal lines; includes inserts in range; omits paired deletes in range.
 */
export function applyKeepSelectedLinesToBefore(
  baseline: string,
  live: string,
  selStartLine: number,
  selEndLine: number,
): { baseline: string; touched: boolean } {
  const ops = computeDiffOps(baseline, live);
  const targeted = markTargetOps(ops, selStartLine, selEndLine);
  if (!targeted.some(Boolean)) {
    return { baseline, touched: false };
  }

  const next: string[] = [];
  let opIndex = 0;
  while (opIndex < ops.length) {
    const op = ops[opIndex]!;
    if (op.kind === 'equal') {
      next.push(op.text);
      opIndex++;
      continue;
    }
    // Change block: decide per paired insert/delete.
    const blockStart = opIndex;
    while (opIndex < ops.length && ops[opIndex]!.kind !== 'equal') {
      opIndex++;
    }
    const block = ops.slice(blockStart, opIndex);
    const blockTargeted = targeted.slice(blockStart, opIndex);
    appendKeepBlock(next, block, blockTargeted);
  }
  return { baseline: joinLines(next), touched: true };
}

/**
 * Undo selected live lines (1-based inclusive) by rebuilding live from DiffOp[].
 * Preserves all equal lines (kept content is untouchable); omits inserts in range;
 * restores paired deletes in range.
 */
export function applyUndoSelectedLinesToAfter(
  baseline: string,
  live: string,
  selStartLine: number,
  selEndLine: number,
): { live: string; touched: boolean } {
  const ops = computeDiffOps(baseline, live);
  const targeted = markTargetOps(ops, selStartLine, selEndLine);
  if (!targeted.some(Boolean)) {
    return { live, touched: false };
  }

  const next: string[] = [];
  let opIndex = 0;
  while (opIndex < ops.length) {
    const op = ops[opIndex]!;
    if (op.kind === 'equal') {
      // Already-kept / unchanged lines are never touched.
      next.push(op.text);
      opIndex++;
      continue;
    }
    const blockStart = opIndex;
    while (opIndex < ops.length && ops[opIndex]!.kind !== 'equal') {
      opIndex++;
    }
    const block = ops.slice(blockStart, opIndex);
    const blockTargeted = targeted.slice(blockStart, opIndex);
    appendUndoBlock(next, block, blockTargeted);
  }
  return { live: joinLines(next), touched: true };
}

/** @deprecated Prefer applyKeepChangeAtLine — kept for older call sites. */
export function applyKeepHunkToBefore(before: string, hunk: DiffHunk): string {
  const liveGuess = reconstructLiveFromHunkHint(before, hunk);
  const result = applyKeepSelectedLinesToBefore(
    before,
    liveGuess,
    hunk.modCount > 0 ? hunk.modStart : hunk.modStart,
    hunk.modCount > 0 ? hunk.modStart + hunk.modCount - 1 : hunk.modStart,
  );
  return result.baseline;
}

/** @deprecated Prefer applyUndoChangeAtLine — kept for older call sites. */
export function applyUndoHunkToAfter(after: string, hunk: DiffHunk): string {
  // Without baseline we can only splice origLines back into after at modStart.
  const lines = splitLinesPreserve(after);
  const start = Math.max(0, hunk.modStart - 1);
  const next = [
    ...lines.slice(0, start),
    ...hunk.origLines,
    ...lines.slice(start + hunk.modCount),
  ];
  return joinLines(next);
}

export function isHunkFresh(hunk: DiffHunk, before: string, after: string): boolean {
  const fresh = computeDiffHunks(before, after);
  return fresh.some(
    (h) =>
      h.origStart === hunk.origStart &&
      h.modStart === hunk.modStart &&
      h.origCount === hunk.origCount &&
      h.modCount === hunk.modCount &&
      linesEqual(h.origLines, hunk.origLines) &&
      linesEqual(h.modLines, hunk.modLines),
  );
}

export function assertHunkFresh(hunk: DiffHunk, before: string, after: string): void {
  if (!isHunkFresh(hunk, before, after)) {
    throw new StaleHunkError();
  }
}

/** Narrow helpers no longer used by the DiffOp path — retained for tests. */
export function sliceHunkForSelection(
  hunk: DiffHunk,
  selStartLine: number,
  selEndLine: number,
): DiffHunk {
  if (hunk.modCount === 0) {
    return { ...hunk, origLines: [...hunk.origLines], modLines: [] };
  }
  const start = Math.min(selStartLine, selEndLine);
  const end = Math.max(selStartLine, selEndLine);
  const hStart = hunk.modStart;
  const hEnd = hunk.modStart + hunk.modCount - 1;
  const from = Math.max(start, hStart);
  const to = Math.min(end, hEnd);
  if (from > to) {
    return {
      ...hunk,
      origLines: [...hunk.origLines],
      modLines: [...hunk.modLines],
    };
  }
  const modFrom = from - hunk.modStart;
  const modTo = to - hunk.modStart + 1;
  const modLines = hunk.modLines.slice(modFrom, modTo);
  let origLines = [...hunk.origLines];
  let origStart = hunk.origStart;
  if (hunk.origCount > 0 && hunk.modCount > 0) {
    const oFrom = Math.floor((modFrom / hunk.modCount) * hunk.origCount);
    const oTo = Math.max(
      oFrom + (modLines.length > 0 ? 1 : 0),
      Math.ceil((modTo / hunk.modCount) * hunk.origCount),
    );
    origLines = hunk.origLines.slice(oFrom, Math.min(hunk.origCount, oTo));
    origStart = hunk.origStart + oFrom;
  } else if (hunk.origCount === 0) {
    origLines = [];
  }
  return {
    origStart,
    origCount: origLines.length,
    modStart: from,
    modCount: modLines.length,
    origLines,
    modLines,
  };
}

function markTargetOps(
  ops: DiffOp[],
  selStartLine: number,
  selEndLine: number,
): boolean[] {
  const start = Math.min(selStartLine, selEndLine);
  const end = Math.max(selStartLine, selEndLine);
  const targeted = new Array<boolean>(ops.length).fill(false);

  let i = 0;
  while (i < ops.length) {
    if (ops[i]!.kind === 'equal') {
      i++;
      continue;
    }
    const blockStart = i;
    while (i < ops.length && ops[i]!.kind !== 'equal') {
      i++;
    }
    const block = ops.slice(blockStart, i);
    const inserts = block.filter((op) => op.kind === 'insert');
    const deletes = block.filter((op) => op.kind === 'delete');

    if (inserts.length) {
      // Target insert ops whose live line is in the selection; pair deletes by index.
      const selectedInsertIdx = new Set<number>();
      inserts.forEach((ins, idx) => {
        const line = ins.liveLine ?? 0;
        if (line >= start && line <= end) {
          selectedInsertIdx.add(idx);
        }
      });
      if (!selectedInsertIdx.size) {
        continue;
      }
      let insIdx = 0;
      let delIdx = 0;
      for (let j = blockStart; j < i; j++) {
        const op = ops[j]!;
        if (op.kind === 'insert') {
          if (selectedInsertIdx.has(insIdx)) {
            targeted[j] = true;
          }
          insIdx++;
        } else if (op.kind === 'delete') {
          if (selectedInsertIdx.has(delIdx)) {
            targeted[j] = true;
          }
          delIdx++;
        }
      }
      // If selection covers every insert in the block, accept all deletes too.
      if (selectedInsertIdx.size === inserts.length) {
        for (let j = blockStart; j < i; j++) {
          if (ops[j]!.kind === 'delete') {
            targeted[j] = true;
          }
        }
      }
    } else if (deletes.length) {
      // Pure deletion block: selection at the gap live line.
      const prev = blockStart > 0 ? ops[blockStart - 1] : undefined;
      const gap = (prev?.liveLine ?? 0) + 1;
      if (start <= gap && end >= gap - 1) {
        for (let j = blockStart; j < i; j++) {
          targeted[j] = true;
        }
      }
    }
  }
  return targeted;
}

function appendKeepBlock(
  next: string[],
  block: DiffOp[],
  targeted: boolean[],
): void {
  const inserts = block.filter((op) => op.kind === 'insert');
  const deletes = block.filter((op) => op.kind === 'delete');
  // Unselected deletes stay in baseline; selected deletes are omitted (accepted).
  // Selected inserts are included; unselected inserts stay pending (omitted).
  let delIdx = 0;
  let insIdx = 0;
  const targetedDel = new Set<number>();
  const targetedIns = new Set<number>();
  for (let j = 0; j < block.length; j++) {
    if (block[j]!.kind === 'delete') {
      if (targeted[j]) {
        targetedDel.add(delIdx);
      }
      delIdx++;
    } else if (block[j]!.kind === 'insert') {
      if (targeted[j]) {
        targetedIns.add(insIdx);
      }
      insIdx++;
    }
  }
  deletes.forEach((del, idx) => {
    if (!targetedDel.has(idx)) {
      next.push(del.text);
    }
  });
  inserts.forEach((ins, idx) => {
    if (targetedIns.has(idx)) {
      next.push(ins.text);
    }
  });
}

function appendUndoBlock(
  next: string[],
  block: DiffOp[],
  targeted: boolean[],
): void {
  const inserts = block.filter((op) => op.kind === 'insert');
  const deletes = block.filter((op) => op.kind === 'delete');
  let delIdx = 0;
  let insIdx = 0;
  const targetedDel = new Set<number>();
  const targetedIns = new Set<number>();
  for (let j = 0; j < block.length; j++) {
    if (block[j]!.kind === 'delete') {
      if (targeted[j]) {
        targetedDel.add(delIdx);
      }
      delIdx++;
    } else if (block[j]!.kind === 'insert') {
      if (targeted[j]) {
        targetedIns.add(insIdx);
      }
      insIdx++;
    }
  }
  // Restore targeted deletes; keep untargeted inserts; omit targeted inserts.
  deletes.forEach((del, idx) => {
    if (targetedDel.has(idx)) {
      next.push(del.text);
    }
  });
  inserts.forEach((ins, idx) => {
    if (!targetedIns.has(idx)) {
      next.push(ins.text);
    }
  });
}

function reconstructLiveFromHunkHint(before: string, hunk: DiffHunk): string {
  // Best-effort: splice modLines into before at origStart for deprecated path.
  const lines = splitLinesPreserve(before);
  const start = Math.max(0, hunk.origStart - 1);
  return joinLines([
    ...lines.slice(0, start),
    ...hunk.modLines,
    ...lines.slice(start + hunk.origCount),
  ]);
}

function linesEqual(a: string[], b: string[]): boolean {
  if (a.length !== b.length) {
    return false;
  }
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) {
      return false;
    }
  }
  return true;
}

type RawOp = 'eq' | 'ins' | 'del';

function lcsEditScript(a: string[], b: string[]): RawOp[] {
  const n = a.length;
  const m = b.length;
  const dp: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i]![j] =
        a[i] === b[j]
          ? (dp[i + 1]![j + 1] ?? 0) + 1
          : Math.max(dp[i + 1]![j] ?? 0, dp[i]![j + 1] ?? 0);
    }
  }
  const ops: RawOp[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      ops.push('eq');
      i++;
      j++;
    } else if ((dp[i + 1]![j] ?? 0) >= (dp[i]![j + 1] ?? 0)) {
      ops.push('del');
      i++;
    } else {
      ops.push('ins');
      j++;
    }
  }
  while (i < n) {
    ops.push('del');
    i++;
  }
  while (j < m) {
    ops.push('ins');
    j++;
  }
  return ops;
}
