import * as vscode from 'vscode';

/**
 * Diagnostic Output Channel for ACP lifecycle (never logs auth tokens).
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
    return JSON.stringify(value, (_key, v) => {
      if (typeof v === 'string' && looksSecret(v)) {
        return '[redacted]';
      }
      return v;
    });
  } catch {
    return String(value);
  }
}

function looksSecret(value: string): boolean {
  return /api[_-]?key|token|authorization|password|secret|AUGMENT_API/i.test(value);
}
