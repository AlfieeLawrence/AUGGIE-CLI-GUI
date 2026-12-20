/**
 * Per-tab MCP config change tracking and Autopilot auto-restart circuit breaker.
 */

export interface McpRestartState {
  mcpConfigDirty: boolean;
  consecutiveAutoRestarts: number;
  invalidConfig?: string;
  /** Change came from a tab's own tool call or shell command. */
  mcpChangeFromTab?: boolean;
  /** Change came from a manual or external edit. */
  mcpExternalChange?: boolean;
}

export function createMcpRestartState(): McpRestartState {
  return { mcpConfigDirty: false, consecutiveAutoRestarts: 0 };
}

export function isMcpConfigPath(filePath: string): boolean {
  const normalized = filePath.replace(/\\/g, '/').toLowerCase();
  return (
    /(^|\/)\.augment\/settings\.json$/.test(normalized) ||
    /(^|\/)\.augment\/settings\.local\.json$/.test(normalized) ||
    /(^|\/)\.augment\/.*\.toml$/.test(normalized)
  );
}

export function isMcpCliMutation(command: string): boolean {
  return /\bauggie\s+mcp\s+(add|add-json|remove)\b/i.test(command);
}

export function markMcpConfigDirty(state: McpRestartState): McpRestartState {
  return { ...state, mcpConfigDirty: true };
}

export function validateJsonConfig(text: string): { ok: boolean; error?: string } {
  try {
    JSON.parse(text);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

export type McpRestartDecision =
  | { action: 'none' }
  | { action: 'invalid'; error: string }
  | { action: 'auto-restart' }
  | { action: 'banner' }
  | { action: 'external-banner' }
  | { action: 'circuit-open' }
  | { action: 'wait' };

export function decideMcpRestart(input: {
  state: McpRestartState;
  turnEnded: boolean;
  shellChildrenRunning: boolean;
  permissionMode: string;
  autoRestartEnabled: boolean;
  jsonValid?: boolean;
  jsonError?: string;
}): McpRestartDecision {
  if (!input.state.mcpConfigDirty) return { action: 'none' };
  if (input.state.mcpExternalChange && !input.state.mcpChangeFromTab) {
    return { action: 'external-banner' };
  }
  if (!input.turnEnded || input.shellChildrenRunning) return { action: 'wait' };
  if (input.jsonValid === false) {
    return { action: 'invalid', error: input.jsonError || 'MCP config JSON is invalid.' };
  }
  if (input.permissionMode === 'autopilot' && input.autoRestartEnabled) {
    if (input.state.consecutiveAutoRestarts >= 1) return { action: 'circuit-open' };
    return { action: 'auto-restart' };
  }
  if (input.permissionMode === 'interactive_plus' || input.permissionMode === 'assisted') {
    return { action: 'banner' };
  }
  return { action: 'banner' };
}

export function noteAutoRestart(state: McpRestartState): McpRestartState {
  return {
    ...state,
    mcpConfigDirty: false,
    consecutiveAutoRestarts: state.consecutiveAutoRestarts + 1,
  };
}

/** Circuit breaker resets only when the user sends a manual prompt. */
export function noteManualUserPrompt(state: McpRestartState): McpRestartState {
  return { ...state, consecutiveAutoRestarts: 0 };
}

export function clearMcpDirty(state: McpRestartState): McpRestartState {
  return { ...state, mcpConfigDirty: false, invalidConfig: undefined };
}
