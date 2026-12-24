/**
 * Bot self-delegation directive — leaf module with zero imports so the
 * webview bundle can strip the fence without pulling in node builtins.
 *
 * A bot ends its reply with a fenced block:
 *
 * ```bot-delegate
 * bot: <exact bot name>
 * task: <one-paragraph task with context>
 * ```
 *
 * Parsed host-side after the turn; dispatched through the same approval +
 * maxHops=1 pipeline as user handoffs. Never sent to Auggie as a tool call.
 */

export interface DelegationDirective {
  botName: string;
  task: string;
}

const DELEGATE_BLOCK_RE = /```bot-delegate\s*\r?\n([\s\S]*?)```/i;

export function parseDelegationDirective(
  text: string | undefined,
): DelegationDirective | undefined {
  const m = String(text || '').match(DELEGATE_BLOCK_RE);
  if (!m) return undefined;
  const body = m[1] || '';
  let botName = '';
  let task = '';
  const lines = body.split(/\r?\n/);
  for (const line of lines) {
    const kv = line.match(/^\s*(bot|task|name)\s*:\s*(.*)$/i);
    if (!kv) continue;
    const key = kv[1]!.toLowerCase();
    const value = kv[2]!.trim();
    if (!botName && (key === 'bot' || key === 'name')) botName = value;
    if (!task && key === 'task') task = value;
  }
  // Fallback: first non-empty line is the bot name, rest is the task.
  if (!botName) {
    const first = lines.map((l) => l.trim()).find(Boolean) || '';
    botName = first;
    task = task || lines.slice(lines.indexOf(first) + 1).join('\n').trim();
  }
  botName = botName.trim();
  task = task.trim() || botName;
  if (!botName) return undefined;
  return { botName, task };
}

/** Remove every ```bot-delegate fence so the directive never renders as chat text. */
export function stripDelegationDirectives(text: string | undefined): string {
  return String(text || '').replace(/```bot-delegate\s*\r?\n[\s\S]*?```/gi, '').trimEnd();
}
