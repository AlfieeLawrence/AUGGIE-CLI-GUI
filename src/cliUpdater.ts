import { spawn } from 'child_process';
import * as https from 'https';
import { resolveAuggiePath } from './auggiePath';
import { runAuggie } from './cli';

export const AUGGIE_NPM_PACKAGE = '@augmentcode/auggie';
export const CLI_CHECK_TTL_MS = 12 * 60 * 60 * 1000;
export const NPM_FETCH_TIMEOUT_MS = 5_000;

export type CliVersionStatus = {
  installed?: string;
  latest?: string;
  updateAvailable: boolean;
  checkFailed: boolean;
  checking?: boolean;
  /** Display for the Latest column. */
  latestLabel: string;
  checkedAt?: number;
};

export type UpgradeResult =
  | { ok: true; version: string; usedFallback: boolean }
  | { ok: false; message: string; blocked?: boolean };

type SemverParts = {
  major: number;
  minor: number;
  patch: number;
  prerelease: string[];
};

type DistTags = Record<string, string>;

type CachedCheck = {
  at: number;
  status: CliVersionStatus;
};

let cachedCheck: CachedCheck | undefined;

/** Test/reset helper. */
export function clearCliUpdateCache(): void {
  cachedCheck = undefined;
}

export function parseSemver(raw: string | undefined | null): SemverParts | undefined {
  if (!raw) return undefined;
  const cleaned = String(raw)
    .trim()
    .replace(/^v/i, '')
    .replace(/^@augmentcode\/auggie@/i, '')
    .split(/\s+/)[0];
  const match = cleaned.match(/^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/);
  if (!match) return undefined;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] ? match[4].split('.') : [],
  };
}

/** Normalize CLI version strings (`auggie 1.2.3`, `v1.2.3`, etc.). */
export function normalizeVersionString(raw: string | undefined | null): string | undefined {
  if (!raw) return undefined;
  const text = String(raw).trim();
  if (!text) return undefined;
  const fromSemver = parseSemver(text);
  if (fromSemver) {
    const core = `${fromSemver.major}.${fromSemver.minor}.${fromSemver.patch}`;
    return fromSemver.prerelease.length ? `${core}-${fromSemver.prerelease.join('.')}` : core;
  }
  const match = text.match(/(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)/);
  return match?.[1];
}

/**
 * Compare two semver strings.
 * Returns -1 if a < b, 0 if equal, 1 if a > b.
 * Invalid versions compare as equal (0) so we never recommend a bogus upgrade.
 */
export function compareSemver(a: string, b: string): number {
  const left = parseSemver(a);
  const right = parseSemver(b);
  if (!left || !right) return 0;
  if (left.major !== right.major) return left.major < right.major ? -1 : 1;
  if (left.minor !== right.minor) return left.minor < right.minor ? -1 : 1;
  if (left.patch !== right.patch) return left.patch < right.patch ? -1 : 1;

  // No prerelease > any prerelease (1.0.0 > 1.0.0-beta).
  if (!left.prerelease.length && !right.prerelease.length) return 0;
  if (!left.prerelease.length) return 1;
  if (!right.prerelease.length) return -1;

  const len = Math.max(left.prerelease.length, right.prerelease.length);
  for (let i = 0; i < len; i++) {
    const l = left.prerelease[i];
    const r = right.prerelease[i];
    if (l === undefined) return -1;
    if (r === undefined) return 1;
    const ln = /^\d+$/.test(l) ? Number(l) : NaN;
    const rn = /^\d+$/.test(r) ? Number(r) : NaN;
    if (!Number.isNaN(ln) && !Number.isNaN(rn)) {
      if (ln !== rn) return ln < rn ? -1 : 1;
      continue;
    }
    if (l !== r) return l < r ? -1 : 1;
  }
  return 0;
}

/** True only when installed is strictly older than latest (never recommend downgrade). */
export function isUpdateAvailable(installed: string, latest: string): boolean {
  return compareSemver(installed, latest) < 0;
}

export function extractVersionFromCliOutput(stdout: string, stderr = ''): string | undefined {
  const blob = `${stdout}\n${stderr}`;
  return normalizeVersionString(blob);
}

/**
 * Prefer ACP `agentInfo.version` from the last initialize handshake;
 * fall back to `auggie --version`.
 */
export async function detectInstalledVersion(options?: {
  auggiePath?: string;
  agentVersion?: string | null;
  runVersion?: () => Promise<{ stdout: string; stderr: string; code: number | null }>;
}): Promise<string | undefined> {
  const fromAgent = normalizeVersionString(options?.agentVersion);
  if (fromAgent) return fromAgent;

  if (options?.runVersion) {
    const result = await options.runVersion();
    return extractVersionFromCliOutput(result.stdout, result.stderr);
  }

  const result = await runAuggie(['--version'], {
    auggiePath: options?.auggiePath,
    timeoutMs: 15_000,
  });
  return extractVersionFromCliOutput(result.stdout, result.stderr);
}

function prereleaseChannel(version: string): string | undefined {
  const parsed = parseSemver(version);
  if (!parsed?.prerelease.length) return undefined;
  const head = parsed.prerelease[0].toLowerCase();
  if (/^\d+$/.test(head)) return 'prerelease';
  return head;
}

function pickCandidateVersion(installed: string | undefined, tags: DistTags): string | undefined {
  const latest = normalizeVersionString(tags.latest);
  if (!installed) return latest;

  const channel = prereleaseChannel(installed);
  if (!channel) return latest;

  // Prefer matching channel tag, then next/prerelease — never pick an older stable.
  const candidates = [
    normalizeVersionString(tags[channel]),
    normalizeVersionString(tags.next),
    normalizeVersionString(tags.prerelease),
    latest,
  ].filter((v): v is string => Boolean(v));

  let best: string | undefined;
  for (const candidate of candidates) {
    if (!best || compareSemver(candidate, best) > 0) {
      best = candidate;
    }
  }
  // Never recommend a downgrade from the installed prerelease.
  if (best && compareSemver(installed, best) >= 0) {
    return installed;
  }
  return best || latest;
}

export async function fetchNpmDistTags(options?: {
  timeoutMs?: number;
  fetchJson?: (url: string, timeoutMs: number) => Promise<unknown>;
}): Promise<{ tags?: DistTags; failed: boolean }> {
  const timeoutMs = options?.timeoutMs ?? NPM_FETCH_TIMEOUT_MS;
  const url = `https://registry.npmjs.org/-/package/${AUGGIE_NPM_PACKAGE}/dist-tags`;
  try {
    const fetchJson = options?.fetchJson ?? httpsGetJson;
    const body = await fetchJson(url, timeoutMs);
    if (!body || typeof body !== 'object') {
      return { failed: true };
    }
    const tags: DistTags = {};
    for (const [key, value] of Object.entries(body as Record<string, unknown>)) {
      if (typeof value === 'string' && value.trim()) {
        tags[key] = value.trim();
      }
    }
    if (!Object.keys(tags).length) {
      return { failed: true };
    }
    return { tags, failed: false };
  } catch {
    return { failed: true };
  }
}

/** Fail-silent npm registry lookup with optional in-memory cache (12h). */
export async function checkAuggieCliUpdate(options?: {
  force?: boolean;
  auggiePath?: string;
  agentVersion?: string | null;
  now?: number;
  timeoutMs?: number;
  fetchJson?: (url: string, timeoutMs: number) => Promise<unknown>;
  runVersion?: () => Promise<{ stdout: string; stderr: string; code: number | null }>;
}): Promise<CliVersionStatus> {
  const now = options?.now ?? Date.now();
  if (!options?.force && cachedCheck && now - cachedCheck.at < CLI_CHECK_TTL_MS) {
    return { ...cachedCheck.status, checkedAt: cachedCheck.at };
  }

  const installed = await detectInstalledVersion({
    auggiePath: options?.auggiePath,
    agentVersion: options?.agentVersion,
    runVersion: options?.runVersion,
  });

  const { tags, failed } = await fetchNpmDistTags({
    timeoutMs: options?.timeoutMs,
    fetchJson: options?.fetchJson,
  });

  if (failed || !tags) {
    const status: CliVersionStatus = {
      installed,
      updateAvailable: false,
      checkFailed: true,
      latestLabel: 'Offline — check failed',
      checkedAt: now,
    };
    cachedCheck = { at: now, status };
    return { ...status };
  }

  const latest = pickCandidateVersion(installed, tags);
  const updateAvailable = Boolean(
    installed && latest && isUpdateAvailable(installed, latest),
  );

  const status: CliVersionStatus = {
    installed,
    latest,
    updateAvailable,
    checkFailed: false,
    latestLabel: updateAvailable
      ? `v${latest}`
      : installed && latest
        ? 'Up to date'
        : latest
          ? `v${latest}`
          : 'Up to date',
    checkedAt: now,
  };
  cachedCheck = { at: now, status };
  return { ...status };
}

export function statusFromCache(): CliVersionStatus | undefined {
  return cachedCheck ? { ...cachedCheck.status, checkedAt: cachedCheck.at } : undefined;
}

export type RunStreamingCommand = (
  command: string,
  args: string[],
  options: { cwd?: string; onData: (chunk: string) => void },
) => Promise<{ code: number | null }>;

const TURN_BLOCK_MESSAGE =
  'Wait for the current response to finish before updating Auggie CLI';

/**
 * Run `auggie upgrade --skip-confirmation`, falling back to
 * `npm install -g @augmentcode/auggie@latest` when upgrade fails / is unsupported.
 */
export async function upgradeAuggieCli(options: {
  isTurning: () => boolean;
  auggiePath?: string;
  cwd?: string;
  targetVersion?: string;
  log: (line: string) => void;
  runStreaming?: RunStreamingCommand;
  runVersion?: () => Promise<{ stdout: string; stderr: string; code: number | null }>;
}): Promise<UpgradeResult> {
  if (options.isTurning()) {
    return { ok: false, blocked: true, message: TURN_BLOCK_MESSAGE };
  }

  const runStreaming = options.runStreaming ?? defaultRunStreaming;
  const auggieResolved = resolveAuggiePath(options.auggiePath ?? 'auggie');
  const parts = auggieResolved.trim().split(/\s+/);
  const auggieCmd = parts[0];
  const auggiePrefix = parts.slice(1);
  const cwd = options.cwd?.trim() || process.cwd();
  const target = options.targetVersion ? `@${options.targetVersion.replace(/^v/i, '')}` : '@latest';

  options.log(`$ auggie upgrade --skip-confirmation`);
  const upgrade = await runStreaming(auggieCmd, [...auggiePrefix, 'upgrade', '--skip-confirmation'], {
    cwd,
    onData: options.log,
  });

  let usedFallback = false;
  if (upgrade.code !== 0) {
    usedFallback = true;
    options.log(
      `auggie upgrade exited ${upgrade.code ?? 'null'}; falling back to npm install -g ${AUGGIE_NPM_PACKAGE}${target}`,
    );
    const npm = await runStreaming(
      process.platform === 'win32' ? 'npm.cmd' : 'npm',
      ['install', '-g', `${AUGGIE_NPM_PACKAGE}${target}`],
      { cwd, onData: options.log },
    );
    if (npm.code !== 0) {
      return {
        ok: false,
        message: `Auggie CLI update failed (npm exit ${npm.code ?? 'null'}). See Output → Auggie ACP.`,
      };
    }
  }

  const installed = await detectInstalledVersion({
    auggiePath: options.auggiePath,
    agentVersion: null,
    runVersion: options.runVersion,
  });
  if (!installed) {
    return {
      ok: false,
      message: 'Update finished but installed version could not be verified via `auggie --version`.',
    };
  }
  return { ok: true, version: installed, usedFallback };
}

function httpsGetJson(url: string, timeoutMs: number): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const req = https.get(
      url,
      {
        headers: {
          Accept: 'application/json',
          'User-Agent': 'auggie-local-chat-cli-updater',
        },
      },
      (res) => {
        if (res.statusCode && res.statusCode >= 400) {
          res.resume();
          reject(new Error(`HTTP ${res.statusCode}`));
          return;
        }
        let raw = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          raw += chunk;
          if (raw.length > 1_000_000) {
            req.destroy();
            reject(new Error('response too large'));
          }
        });
        res.on('end', () => {
          try {
            resolve(JSON.parse(raw));
          } catch (err) {
            reject(err);
          }
        });
      },
    );
    req.setTimeout(timeoutMs, () => {
      req.destroy();
      reject(new Error('timeout'));
    });
    req.on('error', reject);
  });
}

function defaultRunStreaming(
  command: string,
  args: string[],
  options: { cwd?: string; onData: (chunk: string) => void },
): Promise<{ code: number | null }> {
  return new Promise((resolve) => {
    const child = spawn(command, args, {
      cwd: options.cwd,
      env: { ...process.env },
      windowsHide: true,
      shell: false,
    });
    const forward = (buf: Buffer) => {
      const text = buf.toString();
      for (const line of text.split(/\r?\n/)) {
        if (line.length) options.onData(line);
      }
    };
    child.stdout?.on('data', forward);
    child.stderr?.on('data', forward);
    child.on('error', (err) => {
      options.onData(err.message);
      resolve({ code: 1 });
    });
    child.on('close', (code) => resolve({ code }));
  });
}
