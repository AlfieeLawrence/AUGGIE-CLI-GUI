/**
 * Lightweight stall / interactive-stdin heuristics for headless ChildProcess
 * shells (no node-pty). Pure — unit-testable.
 *
 * Case A — live stall while process still running (prompt / silence).
 * Case B — fast-fail TTY/auth exit: non-zero exit + TTY failure text.
 */

export const INTERACTIVE_PROMPT_RE =
  /(?:^|\n)\s*(?:Password|Enter\s+passphrase|passphrase\s+for\s+key|\[y\/N\]|\(yes\/no\)|Press\s+ENTER|MFA|SSO|Verification\s+code|Authenticate|Enter\s+code)\s*[:>]?\s*$/im;

export const INTERACTIVE_CLI_RE =
  /\b(?:ssh|scp|sudo|aws\s+sso|psql|terraform\s+apply|gh\s+auth|glab\s+auth)\b/i;

/** Combined stdout/stderr patterns that mean "rerun in a real TTY". */
export const TTY_FAILURE_RE =
  /a terminal is required to read the password|no tty present|no askpass program specified|the input device is not a TTY|not a tty|cannot open \/dev\/tty|(?:\/dev\/tty[^\n]{0,120})?no such device or address|no such device or address[^\n]{0,120}\/dev\/tty|host key verification failed|terminal prompts disabled|interactive authentication required|aws sso login|token has expired|error loading sso token/i;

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

/** Feed stdout/stderr text; clears stall when new output arrives (unless prompt). */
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
  if (state.lastOutputAt === state.startedAt || now - state.lastOutputAt >= STALL_SILENCE_MS) {
    return { ...state, stalledOnInput: true };
  }
  return state;
}

export function clearStall(state: StallTrackerState): StallTrackerState {
  return { ...state, stalledOnInput: false };
}

export function outputNeedsInteractiveTerminal(output: string): boolean {
  return TTY_FAILURE_RE.test(output || '');
}

/**
 * Case B: non-zero exit + TTY/auth failure text → keep Open in Terminal after exit.
 * Normal pytest / command-not-found failures must return false.
 */
export function shouldMarkNeedsInteractiveTerminal(input: {
  exitCode: number | null | undefined;
  output: string;
}): boolean {
  const code = input.exitCode;
  if (code == null || code === 0) return false;
  return outputNeedsInteractiveTerminal(input.output);
}
