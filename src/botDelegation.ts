/**
 * Bot-to-bot handoff & 1-hop delegation guardrails. Pure logic — the host
 * supplies bot configs, workspace gating, and the actual dispatch.
 *
 * Hard rule: maxHops = 1. A delegated run (hopDepth >= 1) can NEVER delegate
 * again — recursive bot-to-bot loops are impossible by construction.
 */

import type { BotConfig } from './botRegistry';
import { normalizeWorkspacePath } from './botRegistry';
import { stripDelegationDirectives } from './botDelegationDirective';

export const BOT_DELEGATION_MAX_HOPS = 1;

/**
 * Max consecutive delegation-result auto-returns into one thread without a
 * human send. Stops autopilot A↔B ping-pong; a real user message resets it.
 */
export const BOT_DELEGATION_RETURN_MAX = 4;

/** `@bot:<name> <task>` — leading mention that delegates to another bot. */
export const BOT_MENTION_RE = /^@bot:([^\s]+)\s*([\s\S]*)$/i;

export interface DelegationCheck {
  ok: boolean;
  reason?: string;
}

export function parseBotMention(text: string | undefined): { botName: string; task: string } | undefined {
  const m = String(text || '').trim().match(BOT_MENTION_RE);
  if (!m) return undefined;
  const botName = String(m[1] || '').trim();
  if (!botName) return undefined;
  return { botName, task: String(m[2] || '').trim() };
}

/**
 * May `caller` (a tab, possibly itself a bot at `callerHopDepth`) delegate to
 * `target`? User-initiated handoffs are always allowed; bot-initiated
 * delegation requires allowDelegation on BOTH ends and hopDepth budget.
 */
export function canDelegate(input: {
  callerIsBot: boolean;
  callerAllowDelegation?: boolean;
  callerHopDepth: number;
  target?: Pick<BotConfig, 'id' | 'name' | 'allowDelegation'>;
  targetEnabled?: boolean;
  maxHops?: number;
}): DelegationCheck {
  const maxHops = input.maxHops ?? BOT_DELEGATION_MAX_HOPS;
  if (!input.target) return { ok: false, reason: 'Unknown bot' };
  if (input.targetEnabled === false) return { ok: false, reason: 'Delegation is disabled' };
  if (input.callerIsBot) {
    if (input.callerAllowDelegation === false) {
      return { ok: false, reason: 'This bot does not allow delegation' };
    }
    if (input.target.allowDelegation === false) {
      return { ok: false, reason: `Bot “${input.target.name}” does not accept delegation` };
    }
    if (input.callerHopDepth >= maxHops) {
      return {
        ok: false,
        reason: `Delegation depth limit reached (max ${maxHops} hop) — bot-to-bot chains cannot recurse`,
      };
    }
  }
  return { ok: true };
}

/** Resolve a bot by id or case-insensitive name within the registry list. */
export function findBotByNameOrId<T extends Pick<BotConfig, 'id' | 'name'>>(
  bots: readonly T[],
  query: string,
): T | undefined {
  const q = String(query || '').trim().toLowerCase();
  if (!q) return undefined;
  return (
    bots.find((b) => b.id.toLowerCase() === q) ??
    bots.find((b) => b.name.toLowerCase() === q) ??
    bots.find((b) => b.name.toLowerCase().includes(q))
  );
}

export interface HandoffContext {
  /** Display name of the handing-off bot, or the chat title for user chats. */
  fromName?: string;
  /** Last assistant reply (clipped by caller). */
  summary?: string;
  /** Workspace-relative paths of files changed so far. */
  changedFiles?: string[];
  /** Worktree slug/branch when the source tab is isolated. */
  worktree?: string;
}

/** Clip a handoff summary to a single readable line block. */
export function clipHandoffSummary(text: string | undefined, max = 1200): string {
  const flat = stripDelegationDirectives(text).replace(/\s+$/g, '');
  if (flat.length <= max) return flat.trim();
  return `${flat.slice(0, max - 1).trimEnd()}…`;
}

/**
 * Pre-populate the handoff composer message. The user can edit before send —
 * the bot receives exactly what is dispatched (no hidden mutation).
 */
export function buildHandoffMessage(target: Pick<BotConfig, 'name'>, ctx: HandoffContext): string {
  const lines: string[] = [];
  if (ctx.fromName) lines.push(`Handoff from ${ctx.fromName}:`);
  else lines.push('Handoff from chat:');
  const summary = clipHandoffSummary(ctx.summary);
  if (summary) lines.push('', summary);
  if (ctx.changedFiles?.length) {
    lines.push('', `Changed files: ${ctx.changedFiles.slice(0, 20).join(', ')}${ctx.changedFiles.length > 20 ? ` +${ctx.changedFiles.length - 20} more` : ''}`);
  }
  if (ctx.worktree) lines.push('', `Worktree: ${ctx.worktree}`);
  lines.push('', `Please continue from here as ${target.name}.`);
  return lines.join('\n');
}

export {
  parseDelegationDirective,
  stripDelegationDirectives,
} from './botDelegationDirective';
export type { DelegationDirective } from './botDelegationDirective';

/** Bots eligible for a handoff/delegation pick in the current workspace. */
export function eligibleDelegationTargets<T extends BotConfig>(
  bots: readonly T[],
  workspaceRoot: string | undefined,
  isAllowedInWorkspace: (bot: T) => boolean,
): T[] {
  const root = normalizeWorkspacePath(workspaceRoot);
  return bots.filter((bot) => {
    if (!isAllowedInWorkspace(bot)) return false;
    if (bot.scope === 'workspaces' && root) {
      const allowed = (bot.allowedWorkspaces ?? []).map(normalizeWorkspacePath);
      if (allowed.length && !allowed.includes(root)) return false;
    }
    return true;
  });
}
