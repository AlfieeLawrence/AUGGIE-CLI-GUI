/**
 * Lightweight stall / interactive-stdin heuristics for headless ChildProcess
 * shells (no node-pty). Pure — unit-testable.
 */

export const INTERACTIVE_PROMPT_RE =
  /(?:^|\n)\s*(?:Password|Enter\s+passphrase|passphrase\s+for\s+key|\[y\/N\]|\(yes\/no\)|Press\s+ENTER|MFA|SSO|Verification\s+code|Authenticate|Enter\s+code)\s*[:>]?\s*$/im;

export const INTERACTIVE_CLI_RE =
  /\b(?:ssh|scp|sudo|aws\s+sso|psql|terraform\s+apply|gh\s+auth|glab\s+auth)\b/i;

export const STALL_SILENCE_MS = 10_000;

export interface StallTrackerState {
  stalledOnInput: boolean;
  lastOutputAt: number;
  startedAt: number;
  command: string;
  silenceArmed: boolean;
}

export function createStallTracker(command: string, now = Date.now()): StallTrackerState {
  const cmd = (command || '').trim();
  return {
    stalledOnInput: false,
    lastOutputAt: now,
    startedAt: now,
    command: cmd,
    silenceArmed: INTERACTIVE_CLI_RE.test(cmd),
  };
}

/** Feed stdout/stderr text; clears stall when new output arrives. */
export function noteStallOutput(
  state: StallTrackerState,
  chunk: string,
  now = Date.now(),
): StallTrackerState {
  const next: StallTrackerState = {
    ...state,
    lastOutputAt: now,
    stalledOnInput: false,
  };
  if (INTERACTIVE_PROMPT_RE.test(chunk || '')) {
    next.stalledOnInput = true;
  }
  return next;
}

/** Tick the silence timer; call periodically or before UI paint. */
export function tickStallSilence(
  state: StallTrackerState,
  now = Date.now(),
): StallTrackerState {
  if (state.stalledOnInput) return state;
  if (!state.silenceArmed) return state;
  if (now - state.lastOutputAt < STALL_SILENCE_MS) return state;
  // Zero output for threshold while still "running" (caller ensures process alive).
  if (state.lastOutputAt === state.startedAt || now - state.lastOutputAt >= STALL_SILENCE_MS) {
    return { ...state, stalledOnInput: true };
  }
  return state;
}

export function clearStall(state: StallTrackerState): StallTrackerState {
  return { ...state, stalledOnInput: false };
}
