/**
 * Pure ordered change-hunk helpers for Auggie Change Tracker granular Keep/Undo.
 * Line indexes are 1-based (VS Code / unified-diff style).
 */

export interface DiffHunk {
  /** 1-based start line in the original (`before`) text. */
  origStart: number;
  origCount: number;
  /** 1-based start line in the modified (`after`) text. */
  modStart: number;
  modCount: number;
  origLines: string[];
  modLines: string[];
}

export class StaleHunkError extends Error {
  constructor(message = 'Hunk is stale — the document changed since this hunk was computed.') {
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

/**
 * Compute ordered change hunks between before (original) and after (modified).
 */
export function computeDiffHunks(before: string, after: string): DiffHunk[] {
  const a = splitLinesPreserve(before);
  const b = splitLinesPreserve(after);
  const ops = lcsEditScript(a, b);
  const hunks: DiffHunk[] = [];

  let i = 0;
  let j = 0;
  let idx = 0;
  while (idx < ops.length) {
    if (ops[idx] === 'eq') {
      i++;
      j++;
      idx++;
      continue;
    }
    const origStart = i + 1;
    const modStart = j + 1;
    const origLines: string[] = [];
    const modLines: string[] = [];
    while (idx < ops.length && ops[idx] !== 'eq') {
      if (ops[idx] === 'del') {
        origLines.push(a[i]!);
        i++;
      } else {
        modLines.push(b[j]!);
        j++;
      }
      idx++;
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

/** Find the hunk covering a 1-based line in the modified document. */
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

/** True when `hunk` still appears (by content + anchors) in a fresh before/after diff. */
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

/**
 * Fold one hunk's modified lines into `before` (Keep Hunk).
 * Live file is unchanged; baseline advances past this hunk.
 */
export function applyKeepHunkToBefore(before: string, hunk: DiffHunk): string {
  const lines = splitLinesPreserve(before);
  const start = Math.max(0, hunk.origStart - 1);
  const next = [
    ...lines.slice(0, start),
    ...hunk.modLines,
    ...lines.slice(start + hunk.origCount),
  ];
  return joinLines(next);
}

/**
 * Revert one hunk in the modified text back to origLines (Undo Hunk).
 */
export function applyUndoHunkToAfter(after: string, hunk: DiffHunk): string {
  const lines = splitLinesPreserve(after);
  const start = Math.max(0, hunk.modStart - 1);
  const next = [
    ...lines.slice(0, start),
    ...hunk.origLines,
    ...lines.slice(start + hunk.modCount),
  ];
  return joinLines(next);
}

/**
 * Keep selected modified lines (1-based inclusive) by folding intersecting hunk slices into before.
 */
export function applyKeepSelectedLinesToBefore(
  before: string,
  after: string,
  selStartLine: number,
  selEndLine: number,
): { before: string; touched: boolean } {
  const hunks = computeDiffHunks(before, after).filter((h) =>
    selectionIntersectsHunk(h, selStartLine, selEndLine),
  );
  if (!hunks.length) {
    return { before, touched: false };
  }
  let nextBefore = before;
  // Bottom-up so earlier origStarts remain stable as we fold.
  for (const hunk of [...hunks].sort((a, b) => b.origStart - a.origStart)) {
    const live = computeDiffHunks(nextBefore, after);
    const match = live.find(
      (h) =>
        h.modStart === hunk.modStart &&
        linesEqual(h.modLines, hunk.modLines) &&
        linesEqual(h.origLines, hunk.origLines),
    );
    if (!match) {
      throw new StaleHunkError();
    }
    const sliced = sliceHunkForSelection(match, selStartLine, selEndLine);
    nextBefore = applyKeepHunkToBefore(nextBefore, sliced);
  }
  return { before: nextBefore, touched: true };
}

/**
 * Undo selected modified lines (1-based inclusive) back toward before.
 */
export function applyUndoSelectedLinesToAfter(
  before: string,
  after: string,
  selStartLine: number,
  selEndLine: number,
): { after: string; touched: boolean } {
  const hunks = computeDiffHunks(before, after).filter((h) =>
    selectionIntersectsHunk(h, selStartLine, selEndLine),
  );
  if (!hunks.length) {
    return { after, touched: false };
  }
  let nextAfter = after;
  for (const hunk of [...hunks].sort((a, b) => b.modStart - a.modStart)) {
    const live = computeDiffHunks(before, nextAfter);
    const match = live.find(
      (h) =>
        h.origStart === hunk.origStart &&
        linesEqual(h.origLines, hunk.origLines) &&
        linesEqual(h.modLines, hunk.modLines),
    );
    if (!match) {
      throw new StaleHunkError();
    }
    const sliced = sliceHunkForSelection(match, selStartLine, selEndLine);
    nextAfter = applyUndoHunkToAfter(nextAfter, sliced);
  }
  return { after: nextAfter, touched: true };
}

function selectionIntersectsHunk(
  hunk: DiffHunk,
  selStart: number,
  selEnd: number,
): boolean {
  const start = Math.min(selStart, selEnd);
  const end = Math.max(selStart, selEnd);
  if (hunk.modCount === 0) {
    return start <= hunk.modStart && end >= hunk.modStart - 1;
  }
  const hStart = hunk.modStart;
  const hEnd = hunk.modStart + hunk.modCount - 1;
  return start <= hEnd && end >= hStart;
}

/** Narrow a hunk to the selected modified-line intersection. */
export function sliceHunkForSelection(
  hunk: DiffHunk,
  selStartLine: number,
  selEndLine: number,
): DiffHunk {
  if (hunk.modCount === 0) {
    return {
      origStart: hunk.origStart,
      origCount: hunk.origCount,
      modStart: hunk.modStart,
      modCount: 0,
      origLines: [...hunk.origLines],
      modLines: [],
    };
  }
  const start = Math.min(selStartLine, selEndLine);
  const end = Math.max(selStartLine, selEndLine);
  const hStart = hunk.modStart;
  const hEnd = hunk.modStart + hunk.modCount - 1;
  const from = Math.max(start, hStart);
  const to = Math.min(end, hEnd);
  if (from > to) {
    return {
      origStart: hunk.origStart,
      origCount: hunk.origCount,
      modStart: hunk.modStart,
      modCount: hunk.modCount,
      origLines: [...hunk.origLines],
      modLines: [...hunk.modLines],
    };
  }
  const modFrom = from - hunk.modStart;
  const modTo = to - hunk.modStart + 1;
  const modLines = hunk.modLines.slice(modFrom, modTo);

  let origLines = [...hunk.origLines];
  let origStart = hunk.origStart;
  let origCount = hunk.origCount;
  if (hunk.origCount > 0 && hunk.modCount > 0) {
    const relFrom = modFrom / hunk.modCount;
    const relTo = modTo / hunk.modCount;
    const oFrom = Math.floor(relFrom * hunk.origCount);
    const oTo = Math.max(oFrom + (modLines.length > 0 ? 1 : 0), Math.ceil(relTo * hunk.origCount));
    origLines = hunk.origLines.slice(oFrom, Math.min(hunk.origCount, oTo));
    origStart = hunk.origStart + oFrom;
    origCount = origLines.length;
  } else if (hunk.origCount === 0) {
    origLines = [];
    origCount = 0;
  }

  return {
    origStart,
    origCount,
    modStart: from,
    modCount: modLines.length,
    origLines,
    modLines,
  };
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

type DiffOp = 'eq' | 'ins' | 'del';

/** LCS-based edit script (clear and correct for review-sized files). */
function lcsEditScript(a: string[], b: string[]): DiffOp[] {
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
  const ops: DiffOp[] = [];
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
