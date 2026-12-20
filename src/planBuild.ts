/** Per-tab Plan → Build mode helpers. */

export interface PlanModeState {
  planMode: boolean;
  priorPermissionMode?: string;
}

export function enterPlanMode(state: PlanModeState, currentPermissionMode: string): PlanModeState {
  if (state.planMode) return state;
  return { planMode: true, priorPermissionMode: currentPermissionMode };
}

export function approvePlan(state: PlanModeState): {
  state: PlanModeState;
  permissionMode: string;
  prompt: string;
} {
  return {
    state: { planMode: false, priorPermissionMode: state.priorPermissionMode },
    permissionMode: state.priorPermissionMode && state.priorPermissionMode !== 'strict'
      ? state.priorPermissionMode
      : 'interactive_plus',
    prompt: 'Approved — implement the plan above.',
  };
}

export function isPlanMutationBlocked(input: {
  planMode: boolean;
  toolKind: string;
  command?: string;
}): boolean {
  if (!input.planMode) return false;
  const kind = input.toolKind.toLowerCase();
  if (kind === 'edit' || kind === 'write' || kind === 'delete' || kind === 'move') return true;
  if (/edit|write|delete|remove|create|apply|patch/.test(kind) && !/read/.test(kind)) return true;
  if (kind === 'mcp' || kind.includes('mcp') || kind.includes('execute-tool')) {
    return !/\b(read|list|get|search|find|query|status|show)\b/i.test(`${input.toolKind} ${input.command || ''}`);
  }
  if (kind === 'execute' || kind === 'shell' || kind === 'bash') {
    const command = (input.command || '').trim();
    if (!command) return true;
    return !/^(ls|dir|pwd|cat|type|head|tail|rg|grep|find|git\s+(status|diff|log|show|branch))\b/i.test(command);
  }
  return false;
}
