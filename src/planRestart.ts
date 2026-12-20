export interface PlanRestartState {
  pendingPlanRestart?: boolean;
}

/** A plan toggle during a turn waits until the turn and its child processes finish. */
export function requestPlanRestart(state: PlanRestartState, turnActive: boolean): boolean {
  if (!turnActive) return false;
  state.pendingPlanRestart = true;
  return true;
}

export function shouldRunPendingPlanRestart(input: {
  pendingPlanRestart?: boolean;
  turnActive: boolean;
  childProcessesRunning: boolean;
}): boolean {
  return Boolean(input.pendingPlanRestart) && !input.turnActive && !input.childProcessesRunning;
}
