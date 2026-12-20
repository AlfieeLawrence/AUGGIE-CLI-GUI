/** Formatters for @problems, @git, @terminal, and @url context chips. */

export interface DiagnosticInput {
  file: string;
  line: number;
  severity: 'error' | 'warning' | 'info' | 'hint';
  message: string;
}

export function formatProblemsContext(items: readonly DiagnosticInput[], limit = 40): string {
  const rank = { error: 0, warning: 1, info: 2, hint: 3 };
  const sorted = [...items].sort((a, b) => rank[a.severity] - rank[b.severity] || a.file.localeCompare(b.file) || a.line - b.line);
  const shown = sorted.slice(0, limit);
  if (!shown.length) return '@problems\nNo problems reported.';
  const lines = shown.map((item) => {
    const message = item.message.replace(/\s+/g, ' ').trim();
    return `${item.file}:${item.line}:${item.severity}: ${message}`;
  });
  if (sorted.length > shown.length) lines.push(`… ${sorted.length - shown.length} more`);
  return `@problems\n${lines.join('\n')}`;
}

export function formatGitContext(input: {
  status: string;
  diffStat: string;
  log?: string;
  logOnly?: boolean;
}): string {
  if (input.logOnly) {
    return `@git:log\n${input.log?.trim() || 'No commits.'}`;
  }
  const status = input.status.replace(/\s+$/, '');
  const parts = ['@git', 'Status:', status.trim() ? status : '(clean)'];
  if (input.diffStat.trim()) parts.push('Diff summary:', input.diffStat.replace(/\s+$/, ''));
  return parts.join('\n');
}

export function formatTerminalContext(output: string, limit = 6000): string {
  const text = output.trim();
  if (!text) return '@terminal\nNo recent terminal output.';
  const tail = text.length > limit ? text.slice(text.length - limit) : text;
  return `@terminal\n${tail}`;
}

export function formatUrlContext(url: string): string | undefined {
  const value = url.trim();
  if (!/^https?:\/\/\S+$/i.test(value)) return undefined;
  return `@url ${value}`;
}

export function extractContextTokens(text: string): string[] {
  const found = new Set<string>();
  for (const match of text.matchAll(/(^|\s)@(problems|git:log|git|terminal|url)(?=\s|$|:)/g)) {
    found.add(match[2]!);
  }
  return [...found];
}
