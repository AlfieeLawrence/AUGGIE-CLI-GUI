/**
 * Browser-safe escalation button rules. The webview imports this file only —
 * session allowlist matching stays in sessionEscalation.ts (Node path).
 */
import type { PermissionPreset } from './permissions';

export type EscalationDecision =
  | 'allow_for_session'
  | 'allow_interactive_plus'
  | 'allow_autopilot';

export function escalationButtons(mode: PermissionPreset): EscalationDecision[] {
  const out: EscalationDecision[] = ['allow_for_session'];
  if (mode === 'assisted' || mode === 'strict') out.push('allow_interactive_plus');
  if (mode !== 'autopilot') out.push('allow_autopilot');
  return out;
}

/** Every inline escalation approves the current ACP prompt with allow_once. */
export function escalationResolvesWithAllowOnce(_decision: EscalationDecision): 'allow_once' {
  return 'allow_once';
}
