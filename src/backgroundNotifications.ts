export type BackgroundNotifyMode = 'off' | 'approvals' | 'all';
export type BackgroundEventKind = 'approval' | 'finished';

export function normalizeBackgroundNotifyMode(value: unknown, legacyEnabled?: boolean): BackgroundNotifyMode {
  if (legacyEnabled === false) return 'off';
  if (value === 'off' || value === 'approvals' || value === 'all') return value;
  return 'approvals';
}

export function shouldNotifyBackgroundEvent(input: {
  mode: BackgroundNotifyMode;
  kind: BackgroundEventKind;
  /** The event belongs to a tab that is not the visible tab. */
  backgroundTab: boolean;
  /** VS Code window is not focused. */
  windowUnfocused: boolean;
  /** Chat view is hidden. */
  viewHidden: boolean;
  durationMs?: number;
}): boolean {
  if (input.mode === 'off') return false;
  const background = input.backgroundTab || input.windowUnfocused || input.viewHidden;
  if (!background) return false;
  if (input.kind === 'approval') return true;
  if (input.mode !== 'all') return false;
  return (input.durationMs ?? 0) > 15_000;
}

export function backgroundNotificationText(kind: BackgroundEventKind, title: string): string {
  const name = (title || 'Chat').trim() || 'Chat';
  return kind === 'approval' ? `Auggie: "${name}" needs permission` : `Auggie: "${name}" finished`;
}

export type AgentStatus = 'Streaming' | 'Needs Approval' | 'Sub-Agent Running' | 'Hibernated' | 'Idle';

export function agentStatus(input: {
  streaming?: boolean;
  approval?: boolean;
  backgroundAgents?: number;
  hibernated?: boolean;
}): AgentStatus {
  if (input.approval) return 'Needs Approval';
  if (input.streaming) return 'Streaming';
  if ((input.backgroundAgents ?? 0) > 0) return 'Sub-Agent Running';
  if (input.hibernated) return 'Hibernated';
  return 'Idle';
}

export function modeBadge(input: {
  permissionMode?: string;
  readOnly?: boolean;
  planMode?: boolean;
}): string {
  if (input.planMode) return 'Plan';
  if (input.readOnly) return 'RO';
  switch (input.permissionMode) {
    case 'assisted':
      return 'A';
    case 'interactive_plus':
      return 'I+';
    case 'autopilot':
      return 'AP';
    case 'strict':
      return 'S';
    default:
      return 'I+';
  }
}
