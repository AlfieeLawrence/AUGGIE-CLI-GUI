import {
  classifyOneModel,
  isTransientProviderError,
  type ModelVendor,
  type RouterTelemetrySnapshot,
} from './modelRouter';

/** Pure gate for safe same-turn Auto cross-vendor failover. */
export function shouldAttemptAutoFailover(input: {
  isAuto: boolean;
  hasEmittedAssistantText: boolean;
  hasExecutedMutatingTool: boolean;
  errorMessage: string;
}): boolean {
  if (!input.isAuto) return false;
  if (input.hasEmittedAssistantText) return false;
  if (input.hasExecutedMutatingTool) return false;
  return isTransientProviderError(input.errorMessage);
}

/** Vendor id to temporarily exclude when the failed model is known. */
export function failedVendorForModel(modelId: string | undefined): ModelVendor | undefined {
  const id = (modelId || '').trim();
  if (!id) return undefined;
  const vendor = classifyOneModel(id).vendor;
  return vendor === 'other' ? undefined : vendor;
}

/** Estimate attachment tokens from selected text / line count (no fake context math). */
export function estimateSelectionTokens(input: {
  selectedText: string;
  lineCount: number;
}): number {
  const chars = Math.max(0, (input.selectedText || '').length);
  const fromChars = Math.ceil(chars / 4);
  const fromLines = Math.max(0, input.lineCount | 0) * 40;
  return Math.max(fromChars, fromLines);
}

export type SelectionAttachment = {
  /** Compact chip shown in the composer attach strip. */
  chip: string;
  /** Selected line slice only (never the whole file). */
  selectedText: string;
  lineCount: number;
  estimatedTokens: number;
  startLine: number;
  endLine: number;
  fileName: string;
};

/**
 * Build a Cmd/Ctrl+L selection attachment: chip `filename:start-end` plus the
 * selected line slice (not the full file).
 */
export function buildSelectionAttachment(input: {
  filePath: string;
  startLine: number;
  endLine: number;
  selectedText: string;
}): SelectionAttachment {
  const fileName = basenamePath(input.filePath);
  const startLine = Math.max(1, Math.min(input.startLine, input.endLine));
  const endLine = Math.max(startLine, Math.max(input.startLine, input.endLine));
  const selectedText = String(input.selectedText ?? '');
  const lineCount = Math.max(1, endLine - startLine + 1);
  const chip = `${fileName}:${startLine}-${endLine}`;
  return {
    chip,
    selectedText,
    lineCount,
    estimatedTokens: estimateSelectionTokens({ selectedText, lineCount }),
    startLine,
    endLine,
    fileName,
  };
}

/** Format selection slice for inclusion in the ACP prompt (not as an @file path). */
export function formatSelectionPromptBlock(att: SelectionAttachment): string {
  const body = att.selectedText.trimEnd();
  return `\`\`\`${att.chip}\n${body}\n\`\`\``;
}

export function mergeFailoverTelemetry(
  base: RouterTelemetrySnapshot | undefined,
  failedVendor: string,
): RouterTelemetrySnapshot {
  const prior = base?.temporaryExcludedVendors ?? [];
  return {
    ...base,
    temporaryExcludedVendors: [...new Set([...prior, failedVendor])],
  };
}

function basenamePath(p: string): string {
  const norm = String(p || '').replace(/\\/g, '/');
  const parts = norm.split('/');
  return parts[parts.length - 1] || norm || 'selection';
}
