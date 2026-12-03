#!/usr/bin/env node
/**
 * Spike: does native Auggie 1.x session resume restore agent context?
 *
 *   npm run spike:session-resume
 *
 * Uses print-mode turns to create a session, then resumes with `--session <id>`.
 * Exit codes:
 *   0 = PASS (token restored)
 *   1 = FAIL (resume did not restore context)
 *   2 = parse/infra error
 *   3 = no session created
 *   4 = SKIP / inconclusive (auth, quota, timeout)
 */
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

function resolveAuggie() {
  const appData = process.env.APPDATA;
  if (appData) {
    const mjs = join(appData, 'npm', 'node_modules', '@augmentcode', 'auggie', 'auggie-v2.mjs');
    if (existsSync(mjs)) {
      return { command: process.execPath, argsPrefix: [mjs] };
    }
  }
  const home = homedir();
  for (const candidate of [
    join(home, '.npm-global', 'lib', 'node_modules', '@augmentcode', 'auggie', 'auggie-v2.mjs'),
    '/opt/homebrew/lib/node_modules/@augmentcode/auggie/auggie-v2.mjs',
    '/usr/local/lib/node_modules/@augmentcode/auggie/auggie-v2.mjs',
  ]) {
    if (existsSync(candidate)) {
      return { command: process.execPath, argsPrefix: [candidate] };
    }
  }
  return { command: 'auggie', argsPrefix: [] };
}

function run(args, { cwd, timeoutMs = 60_000 } = {}) {
  const { command, argsPrefix } = resolveAuggie();
  return new Promise((resolve) => {
    const child = spawn(command, [...argsPrefix, ...args], {
      cwd: cwd || process.cwd(),
      env: process.env,
      windowsHide: true,
      shell: false,
    });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      child.kill();
      resolve({ code: null, stdout, stderr: stderr + '\n[timeout]' });
    }, timeoutMs);
    child.stdout?.on('data', (c) => {
      stdout += c.toString();
    });
    child.stderr?.on('data', (c) => {
      stderr += c.toString();
    });
    child.on('error', (err) => {
      clearTimeout(timer);
      resolve({ code: 1, stdout, stderr: err.message });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
  });
}

function stripBom(s) {
  return s.replace(/^\uFEFF/, '');
}

function combined(result) {
  return `${result.stdout || ''}\n${result.stderr || ''}`;
}

function isQuotaOrAuth(text) {
  return /run out of usage|upgrade|unauthorized|not authenticated|login|401|403/i.test(text);
}

const marker = `SPIKE_TOKEN_${Date.now()}`;
const cwd = process.cwd();

console.log('Auggie session-resume spike');
console.log('cwd:', cwd);

const ver = await run(['--version'], { cwd, timeoutMs: 15_000 });
const versionLine = (ver.stdout || ver.stderr).trim().split(/\r?\n/)[0] || 'unknown';
console.log('version:\n' + (ver.stdout || ver.stderr).trim());

const common = [
  '--print',
  '--no-cloud',
  '--workspace-root',
  cwd,
  '--no-tools', // keep the spike cheap / fast
];

const turn1 = await run(
  [...common, `Remember this exact token for the next message and reply with only OK: ${marker}`],
  { cwd, timeoutMs: 45_000 },
);
console.log('\n--- turn 1 exit', turn1.code);
console.log((turn1.stdout || '').slice(0, 500));
if (turn1.stderr) {
  console.log('stderr:', turn1.stderr.slice(0, 500));
}

const turn1Text = combined(turn1);
if (turn1.code === null || /\[timeout\]/.test(turn1Text)) {
  console.log('\n=== RESULT ===');
  console.log('SKIP: turn 1 timed out. Treat native resume as unverified; UI thread index is required.');
  console.log(JSON.stringify({ auggieVersion: versionLine, restored: null, reason: 'timeout' }, null, 2));
  process.exit(4);
}
if (isQuotaOrAuth(turn1Text)) {
  console.log('\n=== RESULT ===');
  console.log(
    'SKIP: account auth/quota blocked the spike. Native resume remains unverified on this machine; UI thread index is required for non-blank sidebar history.',
  );
  console.log(JSON.stringify({ auggieVersion: versionLine, restored: null, reason: 'quota_or_auth' }, null, 2));
  process.exit(4);
}

const listed = await run(['session', 'list', '--json', '-n', '5'], { cwd, timeoutMs: 20_000 });
let sessions = [];
try {
  sessions = JSON.parse(stripBom(listed.stdout || '[]'));
} catch (err) {
  console.error('Failed to parse session list:', listed.stdout, listed.stderr, err);
  process.exit(2);
}

if (!Array.isArray(sessions) || sessions.length === 0) {
  console.error('FAIL: no sessions returned after turn 1');
  console.log(JSON.stringify({ auggieVersion: versionLine, restored: false, reason: 'no_session' }, null, 2));
  process.exit(3);
}

const sessionId = String(sessions[0].sessionId || '');
console.log('\nnative sessionId:', sessionId);

const turn2 = await run(
  [
    ...common,
    '--session',
    sessionId,
    'Reply with ONLY the exact SPIKE_TOKEN I asked you to remember. No other words.',
  ],
  { cwd, timeoutMs: 45_000 },
);

console.log('\n--- turn 2 exit', turn2.code);
const reply = (turn2.stdout || '').trim();
console.log(reply.slice(0, 800));
if (turn2.stderr) {
  console.log('stderr:', turn2.stderr.slice(0, 400));
}

const turn2Text = combined(turn2);
if (turn2.code === null || /\[timeout\]/.test(turn2Text) || isQuotaOrAuth(turn2Text)) {
  console.log('\n=== RESULT ===');
  console.log('SKIP: turn 2 inconclusive (timeout/quota/auth). UI thread index remains mandatory.');
  console.log(JSON.stringify({ auggieVersion: versionLine, sessionId, restored: null, reason: 'turn2_inconclusive' }, null, 2));
  process.exit(4);
}

const restored = reply.includes(marker);
console.log('\n=== RESULT ===');
console.log(
  restored
    ? 'PASS: native --session resume restored agent context (token found in reply).'
    : 'FAIL: native --session resume did NOT clearly restore context. Rely on UI thread index for sidebar history; treat agent context resume as best-effort on this CLI build.',
);
console.log(JSON.stringify({ auggieVersion: versionLine, sessionId, restored, marker }, null, 2));
process.exit(restored ? 0 : 1);
