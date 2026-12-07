import * as vscode from 'vscode';
import { redactSecrets } from './mcpGuardrails';

/**
 * Diagnostic Output Channel for ACP lifecycle (never logs auth tokens / MCP secrets).
 */
class AcpLog {
  private channel: vscode.OutputChannel | undefined;

  private ensure(): vscode.OutputChannel {
    if (!this.channel) {
      this.channel = vscode.window.createOutputChannel('Auggie ACP');
    }
    return this.channel;
  }

  info(event: string, detail?: unknown): void {
    this.write('info', event, detail);
  }

  warn(event: string, detail?: unknown): void {
    this.write('warn', event, detail);
  }

  error(event: string, detail?: unknown): void {
    this.write('error', event, detail);
  }

  show(preserveFocus = true): void {
    this.ensure().show(preserveFocus);
  }

  /** Raw line for long-running CLI output (upgrade / npm install). */
  append(line: string): void {
    this.ensure().appendLine(line);
  }

  dispose(): void {
    this.channel?.dispose();
    this.channel = undefined;
  }

  private write(level: string, event: string, detail?: unknown): void {
    const stamp = new Date().toISOString();
    const body = detail === undefined ? '' : ` ${safeJson(detail)}`;
    this.ensure().appendLine(`[${stamp}] ${level.toUpperCase()} ${event}${body}`);
  }
}

export const acpLog = new AcpLog();

function safeJson(value: unknown): string {
  try {
    return JSON.stringify(redactSecrets(value), (_key, v) => {
      if (typeof v === 'string' && looksSecretLiteral(v)) {
        return '[redacted]';
      }
      return v;
    });
  } catch {
    return String(value);
  }
}

function looksSecretLiteral(value: string): boolean {
  return /api[_-]?key|token|authorization|password|secret|bearer\s+[a-z0-9._-]+|AUGMENT_API/i.test(
    value,
  );
}
