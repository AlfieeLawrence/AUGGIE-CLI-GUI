import { parseJsonlEntries, selectActiveBranch, type JsonlEntry } from './sessionHistory';

function userText(entry: JsonlEntry): string | undefined {
  if (entry.type !== 'message') return undefined;
  const payload =
    entry.raw.message && typeof entry.raw.message === 'object'
      ? (entry.raw.message as Record<string, unknown>)
      : entry.raw;
  if (String(payload.role ?? entry.raw.role ?? '').toLowerCase() !== 'user') return undefined;
  const content = payload.content;
  if (typeof content === 'string') return content.trim();
  if (!Array.isArray(content)) return undefined;
  return content
    .filter((block): block is Record<string, unknown> => Boolean(block) && typeof block === 'object')
    .filter((block) => String(block.type || '').toLowerCase() === 'text')
    .map((block) => String(block.text ?? block.content ?? ''))
    .filter(Boolean)
    .join('\n\n')
    .trim();
}

/**
 * Copy a native session up to, but not including, the selected user message.
 * The returned JSONL can be passed to `auggie --fork <file>`.
 * Returns undefined when the message cannot be located or has no earlier state.
 */
export function truncateSessionBeforeUserMessage(
  jsonlText: string,
  text: string,
  userIndex?: number,
): string | undefined {
  const lines = jsonlText.split(/\r?\n/);
  const entries = parseJsonlEntries(jsonlText);
  const { branch } = selectActiveBranch(entries);
  const users = branch.filter((entry) => userText(entry) !== undefined);
  let target: JsonlEntry | undefined;
  if (userIndex !== undefined && users[userIndex] && userText(users[userIndex]!) === text.trim()) {
    target = users[userIndex];
  } else {
    const wanted = text.trim();
    const matches = users.filter((entry) => userText(entry) === wanted);
    target = matches.length === 1 ? matches[0] : matches[matches.length - 1];
  }
  if (!target) return undefined;

  const rawLines: Array<{ line: string; id?: string; type: string }> = [];
  for (const line of lines) {
    if (!line.trim()) continue;
    try {
      const raw = JSON.parse(line) as Record<string, unknown>;
      rawLines.push({
        line,
        id: raw.id != null ? String(raw.id) : undefined,
        type: String(raw.type ?? raw.event ?? '').toLowerCase(),
      });
    } catch {
      rawLines.push({ line, type: '' });
    }
  }
  const cut = rawLines.findIndex((item) => target?.id && item.id === target.id);
  if (cut < 0) return undefined;

  const branchIds = new Set(branch.filter((entry) => entry.id).map((entry) => entry.id!));
  const targetPosition = branch.findIndex((entry) => entry.id === target?.id);
  const priorBranchIds = new Set(
    branch.slice(0, Math.max(0, targetPosition)).filter((entry) => entry.id).map((entry) => entry.id!),
  );
  const kept = rawLines.slice(0, cut).filter((item) => {
    if (item.type === 'session' || !item.id) return true;
    if (!branchIds.has(item.id)) return false;
    return priorBranchIds.has(item.id);
  });
  if (!kept.some((item) => item.id && priorBranchIds.has(item.id))) return undefined;
  return `${kept.map((item) => item.line).join('\n')}\n`;
}
