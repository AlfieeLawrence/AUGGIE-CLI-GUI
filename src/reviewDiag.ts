import { baselineContentHash, countTextLines } from './beforeBaseline';
import { computeDiffHunks } from './diffHunks';

type ReviewDiagSink = (event: string, detail: Record<string, unknown>) => void;

let sink: ReviewDiagSink | undefined;

/** Wire to `acpLog` from extension host; tests leave this unset. */
export function bindReviewDiagLogger(fn: ReviewDiagSink | undefined): void {
  sink = fn;
}

/** Low-noise one-line ACP log for Keep / Undo / recompute / provide. */
export function logReviewBaselineEvent(opts: {
  event: 'keep' | 'undo' | 'recompute' | 'provide';
  file: string;
  baselineText: string | null | undefined;
  liveText: string | null | undefined;
}): void {
  if (!sink) {
    return;
  }
  const baseline = opts.baselineText ?? '';
  const live = opts.liveText ?? '';
  const pendingHunkCount =
    opts.baselineText == null && opts.liveText == null
      ? 0
      : computeDiffHunks(baseline, live).length;
  sink('review.baseline', {
    event: opts.event,
    file: opts.file,
    baselineHash: baselineContentHash(opts.baselineText),
    baselineLines: countTextLines(opts.baselineText),
    liveHash: baselineContentHash(opts.liveText),
    liveLines: countTextLines(opts.liveText),
    pendingHunkCount,
  });
}
