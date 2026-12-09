/**
 * VS Code terminal-create policy for Auggie Local Chat.
 *
 * `vscode.window.createTerminal` may only be used for:
 *   1. the shared `Auggie: Log` tab (lazy, recreated if the user closed it)
 *   2. explicit user-click replay (`openCommandTerminal` / `openMcpLog`)
 *
 * ACP `terminal/create`, `tool_call`, and `tool_call_update` must never open
 * per-command tabs — they only feed the in-memory ledger + shared Log.
 */

export type TerminalCreateReason = 'shared-log' | 'command-replay-click' | 'mcp-replay-click';

export type AcpTerminalEvent =
  | 'terminal/create'
  | 'tool_call'
  | 'tool_call_update'
  | 'openCommandTerminal'
  | 'openMcpLog';

/** How many VS Code terminals ACP activity alone is allowed to create. */
export function expectedCreatesForAcpEvents(events: AcpTerminalEvent[]): {
  sharedLogCreates: number;
  replayCreates: number;
} {
  let sharedLogCreates = 0;
  let replayCreates = 0;
  let logExists = false;
  for (const event of events) {
    if (event === 'openCommandTerminal' || event === 'openMcpLog') {
      replayCreates += 1;
      continue;
    }
    // First ACP write lazily creates Auggie: Log; further events reuse it.
    if (!logExists) {
      sharedLogCreates = 1;
      logExists = true;
    }
  }
  return { sharedLogCreates, replayCreates };
}

export function isAllowedCreateTerminalReason(reason: string): reason is TerminalCreateReason {
  return reason === 'shared-log' || reason === 'command-replay-click' || reason === 'mcp-replay-click';
}
