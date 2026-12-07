import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { parseSessionFileUsage, type ParsedUsage } from './usageParse';

/**
 * Read-only probe of `~/.augment/sessions/` for native recorded usage.
 * Never estimates — only surfaces fields Auggie already wrote.
 */
export function readSessionUsageFromDisk(
  sessionId: string | undefined,
  homeDir = os.homedir(),
): ParsedUsage | undefined {
  const id = sessionId?.trim();
  if (!id) return undefined;

  const sessionsRoot = path.join(homeDir, '.augment', 'sessions');
  const candidates = [
    path.join(sessionsRoot, `${id}.json`),
    path.join(sessionsRoot, id, 'session.json'),
    path.join(sessionsRoot, id, 'meta.json'),
    path.join(sessionsRoot, id, 'stats.json'),
    path.join(sessionsRoot, id, `${id}.json`),
  ];

  for (const file of candidates) {
    try {
      if (!fs.existsSync(file) || !fs.statSync(file).isFile()) continue;
      const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as unknown;
      const parsed = parseSessionFileUsage(raw);
      if (parsed) return parsed;
    } catch {
      // ignore unreadable / non-JSON session files
    }
  }
  return undefined;
}
