#!/usr/bin/env node
/**
 * Lightweight ACP agent for transport recovery tests.
 * Modes (MOCK_ACP_MODE): ok | CRASH_ONCE | CRASH_ALWAYS | CRASH_MID | EXIT_AFTER_TURN
 */
import fs from 'node:fs';
import readline from 'node:readline';
import { randomUUID } from 'node:crypto';

const logPath = process.env.MOCK_ACP_LOG;
const mode = process.env.MOCK_ACP_MODE || 'ok';
const statePath = process.env.MOCK_ACP_STATE;

function log(line) {
  if (logPath) fs.appendFileSync(logPath, `${line}\n`);
}

function readState() {
  if (!statePath) return { prompts: 0, crashes: 0 };
  try {
    return JSON.parse(fs.readFileSync(statePath, 'utf8'));
  } catch {
    return { prompts: 0, crashes: 0 };
  }
}

function writeState(state) {
  if (statePath) fs.writeFileSync(statePath, JSON.stringify(state));
}

function send(msg) {
  process.stdout.write(`${JSON.stringify(msg)}\n`);
}

log(`spawn pid=${process.pid} mode=${mode}`);

const rl = readline.createInterface({ input: process.stdin });
rl.on('line', (line) => {
  if (!line.trim()) return;
  let msg;
  try {
    msg = JSON.parse(line);
  } catch {
    return;
  }
  log(`recv ${msg.method || 'response'}`);
  if (msg.method === 'initialize') {
    send({
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        protocolVersion: 1,
        agentCapabilities: { loadSession: true, sessionCapabilities: { resume: {}, list: {}, close: {} } },
        agentInfo: { name: 'mock-auggie', version: '1.2.3-mock' },
      },
    });
    return;
  }
  if (msg.method === 'session/new' || msg.method === 'session/load' || msg.method === 'session/resume') {
    const sessionId = msg.params?.sessionId || randomUUID();
    send({
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        sessionId,
        configOptions: [
          { id: 'model', category: 'model', currentValue: 'claude-sonnet-4-5', name: 'Model' },
        ],
      },
    });
    return;
  }
  if (msg.method === 'session/prompt') {
    const state = readState();
    state.prompts += 1;
    writeState(state);
    const text = JSON.stringify(msg.params || {});
    log(`prompt ${text}`);
    if (mode === 'CRASH_ALWAYS' || (mode === 'CRASH_ONCE' && state.crashes < 1)) {
      state.crashes += 1;
      writeState(state);
      process.stderr.write('mock crash before output\n');
      process.exit(17);
    }
    send({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: msg.params?.sessionId,
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: mode === 'CRASH_MID' ? 'partial ' : 'mock-ok' },
        },
      },
    });
    if (mode === 'CRASH_MID') {
      process.stderr.write('mock crash mid-turn\n');
      process.exit(19);
    }
    send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } });
    if (mode === 'EXIT_AFTER_TURN') {
      setTimeout(() => process.exit(0), 20);
    }
    return;
  }
  if (msg.id != null) {
    send({ jsonrpc: '2.0', id: msg.id, result: {} });
  }
});
