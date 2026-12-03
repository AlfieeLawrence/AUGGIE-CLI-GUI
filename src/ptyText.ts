/** Normalize LF → CRLF for VS Code xterm Pseudoterminal rendering. */
export function normalizePtyText(text: string): string {
  return text.replace(/\r\n/g, '\n').replace(/\n/g, '\r\n');
}
