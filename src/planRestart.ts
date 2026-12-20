export interface PlanRestartState {
  pendingPlanRestart?: boolean;
}

/** A plan toggle during a turn waits until the turn and its child processes finish. */
export function requestPlanRestart(state: PlanRestartState, turnActive: boolean): boolean {
  if (!turnActive) return false;
  state.pendingPlanRestart = true;
  return true;
}

/** Keep the tab's existing native session when its process is recycled for Plan mode. */
export function planRestartSessionId(
  stateSessionId: string | undefined,
  optionSessionId: string | undefined,
): string | undefined {
  return stateSessionId || optionSessionId;
}

export function shouldRunPendingPlanRestart(input: {
  pendingPlanRestart?: boolean;
  turnActive: boolean;
  childProcessesRunning: boolean;
}): boolean {
  return Boolean(input.pendingPlanRestart) && !input.turnActive && !input.childProcessesRunning;
}
