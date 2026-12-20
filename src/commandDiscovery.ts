/**
 * Discovery and expansion for custom slash commands and installed skills.
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

export interface DiscoveredCommand {
  name: string;
  description: string;
  argumentHint?: string;
  model?: string;
  body: string;
  filePath: string;
  kind: 'command' | 'skill';
}

export function parseCommandFrontmatter(raw: string): {
  body: string;
  description?: string;
  argumentHint?: string;
  model?: string;
  name?: string;
} {
  const match = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (!match) return { body: raw };
  const data: Record<string, string> = {};
  for (const line of match[1]!.split(/\r?\n/)) {
    const m = line.match(/^([A-Za-z0-9_-]+)\s*:\s*(.*)$/);
    if (!m) continue;
    data[m[1]!] = m[2]!.trim().replace(/^['"]|['"]$/g, '');
  }
  return {
    body: match[2]!,
    description: data.description,
    argumentHint: data['argument-hint'] || data.argumentHint,
    model: data.model,
    name: data.name,
  };
}

function walkCommands(dir: string, namespace: string, out: DiscoveredCommand[]): void {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkCommands(full, namespace ? `${namespace}:${entry.name}` : entry.name, out);
      continue;
    }
    if (!entry.isFile() || !/\.md$/i.test(entry.name)) continue;
    const base = entry.name.replace(/\.md$/i, '');
    const name = namespace ? `${namespace}:${base}` : base;
    let raw = '';
    try {
      raw = fs.readFileSync(full, 'utf8');
    } catch {
      continue;
    }
    const fm = parseCommandFrontmatter(raw);
    out.push({
      name,
      description: fm.description || 'Custom command',
      argumentHint: fm.argumentHint,
      model: fm.model,
      body: fm.body.trim(),
      filePath: full,
      kind: 'command',
    });
  }
}

function scanSkillRoot(root: string, out: DiscoveredCommand[]): void {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const skillMd = path.join(root, entry.name, 'SKILL.md');
    if (!fs.existsSync(skillMd)) continue;
    let raw = '';
    try {
      raw = fs.readFileSync(skillMd, 'utf8');
    } catch {
      continue;
    }
    const fm = parseCommandFrontmatter(raw);
    const name = fm.name || entry.name;
    out.push({
      name: `skill:${name}`,
      description: fm.description || 'Skill',
      argumentHint: fm.argumentHint,
      model: fm.model,
      body: fm.body.trim(),
      filePath: skillMd,
      kind: 'skill',
    });
  }
}

export function discoverCommandsFromDisk(workspaceRoot?: string, homeDir = os.homedir()): DiscoveredCommand[] {
  const out: DiscoveredCommand[] = [];
  const commandRoots = [
    workspaceRoot ? path.join(workspaceRoot, '.augment', 'commands') : '',
    path.join(homeDir, '.augment', 'commands'),
    workspaceRoot ? path.join(workspaceRoot, '.claude', 'commands') : '',
  ].filter(Boolean);
  for (const dir of commandRoots) walkCommands(dir, '', out);
  const skillRoots = [
    workspaceRoot ? path.join(workspaceRoot, '.augment', 'skills') : '',
    path.join(homeDir, '.augment', 'skills'),
    workspaceRoot ? path.join(workspaceRoot, '.agents', 'skills') : '',
  ].filter(Boolean);
  for (const dir of skillRoots) scanSkillRoot(dir, out);
  const seen = new Set<string>();
  return out.filter((cmd) => {
    const key = cmd.name.toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function commandWatchDirectories(workspaceRoot?: string, homeDir = os.homedir()): string[] {
  return [
    workspaceRoot ? path.join(workspaceRoot, '.augment', 'commands') : '',
    path.join(homeDir, '.augment', 'commands'),
    workspaceRoot ? path.join(workspaceRoot, '.claude', 'commands') : '',
    workspaceRoot ? path.join(workspaceRoot, '.augment', 'skills') : '',
    path.join(homeDir, '.augment', 'skills'),
    workspaceRoot ? path.join(workspaceRoot, '.agents', 'skills') : '',
  ].filter(Boolean);
}

/** Expand a selected custom command or skill invocation. */
export function expandDiscoveredInvocation(
  text: string,
  commands: readonly DiscoveredCommand[],
): { text: string; model?: string; matched: boolean } {
  const match = text.trim().match(/^\/([A-Za-z0-9_.:-]+)(?:\s+([\s\S]*))?$/);
  if (!match) return { text, matched: false };
  const name = match[1]!.toLowerCase();
  const args = (match[2] || '').trim();
  const command = commands.find((item) => item.name.toLowerCase() === name);
  if (!command) return { text, matched: false };
  if (command.kind === 'skill') {
    const reference = args ? `/${command.name} ${args}` : `/${command.name}`;
    return { text: reference, model: command.model, matched: true };
  }
  let body = command.body;
  if (body.includes('$ARGUMENTS')) {
    body = body.split('$ARGUMENTS').join(args);
  } else if (args) {
    body = `${body}\n\n${args}`;
  }
  return { text: body.trim(), model: command.model, matched: true };
}

/** One-turn model override. The caller restores Auto after this turn. */
export function oneTurnModelOverride(
  frontmatterModel: string | undefined,
  availableModelIds: readonly string[],
): string | undefined {
  const wanted = frontmatterModel?.trim();
  if (!wanted) return undefined;
  const bare = wanted.replace(/^augment\//i, '').toLowerCase();
  return availableModelIds.find((id) => id.replace(/^augment\//i, '').toLowerCase() === bare) ?? wanted;
}
