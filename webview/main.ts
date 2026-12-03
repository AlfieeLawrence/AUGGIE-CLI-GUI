import { marked } from 'marked';
import type {
  CatalogModelInfo,
  HostToWebviewMessage,
  ThreadSummary,
  WebviewToHostMessage,
} from '../src/types';

declare function acquireVsCodeApi(): {
  postMessage(msg: WebviewToHostMessage): void;
  getState(): unknown;
  setState(state: unknown): void;
};

const vscode = acquireVsCodeApi();

marked.setOptions({ gfm: true, breaks: true });

interface StepState {
  callId: string;
  status: string;
  label: string;
  command?: string;
  path?: string;
}

interface ReviewFile {
  path: string;
  status: string;
}

interface SessionSummary {
  id: string;
  title: string;
  updatedAt: string;
}

interface McpServer {
  name: string;
  status: string;
}

const state = {
  running: false,
  activeModel: '',
  mode: 'auto' as 'manual' | 'auto',
  manualModel: '',
  contextPct: undefined as number | undefined,
  cost: undefined as string | undefined,
  routeReason: undefined as string | undefined,
  steps: new Map<string, StepState>(),
  stepsOpen: true,
  review: [] as ReviewFile[],
  sessions: [] as SessionSummary[],
  threads: [] as ThreadSummary[],
  activeSessionId: undefined as string | undefined,
  activeThreadId: undefined as string | undefined,
  models: [] as CatalogModelInfo[],
  defaultModelId: undefined as string | undefined,
  mcp: [] as McpServer[],
  historyOpen: false,
  mcpOpen: false,
  streamPlain: '',
  streamTurnId: '',
  fileResults: [] as string[],
  suggestOpen: false,
};

const app = document.getElementById('app')!;

function post(msg: WebviewToHostMessage): void {
  vscode.postMessage(msg);
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) {
    node.className = className;
  }
  if (text != null) {
    node.textContent = text;
  }
  return node;
}

// ── Layout ───────────────────────────────────────────────────────────────────

const header = el('div', 'header');
header.appendChild(el('h1', '', 'Auggie'));
const btnHistory = el('button', 'icon-btn', '◷') as HTMLButtonElement;
btnHistory.title = 'Sessions';
btnHistory.addEventListener('click', () => {
  state.historyOpen = !state.historyOpen;
  state.mcpOpen = false;
  renderDrawers();
  if (state.historyOpen) {
    post({ type: 'session:action', op: 'list' });
  }
});
const btnMcp = el('button', 'icon-btn', '⌁') as HTMLButtonElement;
btnMcp.title = 'MCP';
btnMcp.addEventListener('click', () => {
  state.mcpOpen = !state.mcpOpen;
  state.historyOpen = false;
  renderDrawers();
  if (state.mcpOpen) {
    post({ type: 'mcp:action', op: 'refresh' });
  }
});
const btnNew = el('button', 'text-btn', 'New') as HTMLButtonElement;
btnNew.type = 'button';
btnNew.title = 'New Task';
btnNew.addEventListener('click', (event) => {
  event.preventDefault();
  event.stopPropagation();
  try {
    clearTranscript();
    state.steps.clear();
    renderSteps();
    state.review = [];
    if (reviewDock) {
      reviewDock.classList.add('hidden');
      reviewDock.innerHTML = '';
    }
  } catch {
    // still post to host
  }
  post({ type: 'session:action', op: 'new' });
});
header.append(btnHistory, btnMcp, btnNew);

const strip = el('div', 'strip');
const chipModel = el('span', 'chip', 'model');
const chipCtx = el('span', 'chip', 'ctx —');
const chipCost = el('span', 'chip', 'cost —');
const chipRoute = el('span', 'chip');
chipRoute.style.display = 'none';
const btnCompact = el('button', 'text-btn', '/compact') as HTMLButtonElement;
btnCompact.title = 'Compact context';
btnCompact.addEventListener('click', () => post({ type: 'session:action', op: 'compact' }));
strip.append(chipModel, chipCtx, chipCost, chipRoute, btnCompact);

const historyDrawer = el('div', 'history-drawer');
const mcpDrawer = el('div', 'mcp-drawer');
const bannerHost = el('div');
const transcript = el('div', 'transcript');
const stepsHost = el('div', 'steps');
const reviewDock = el('div', 'review-dock hidden');

const composer = el('div', 'composer');
const composerTop = el('div', 'composer-top');
const modeSelect = el('select') as HTMLSelectElement;
modeSelect.innerHTML = `<option value="auto">Auto</option><option value="manual">Manual</option>`;
modeSelect.value = state.mode;
modeSelect.addEventListener('change', () => {
  state.mode = modeSelect.value as 'manual' | 'auto';
  modelSelect.disabled = state.mode === 'auto';
});
const modelSelect = el('select') as HTMLSelectElement;
modelSelect.disabled = state.mode === 'auto';
modelSelect.addEventListener('change', () => {
  state.manualModel = modelSelect.value;
});
composerTop.append(el('label', '', 'Mode'), modeSelect, el('label', '', 'Model'), modelSelect);
renderModelOptions();

function renderModelOptions(): void {
  const previous = modelSelect.value || state.manualModel;
  modelSelect.innerHTML = '';
  if (!state.models.length) {
    const opt = el('option', '', 'Loading models…') as HTMLOptionElement;
    opt.value = '';
    opt.disabled = true;
    modelSelect.appendChild(opt);
    return;
  }
  for (const model of state.models) {
    const opt = el('option', '', model.label || model.id) as HTMLOptionElement;
    opt.value = model.id;
    modelSelect.appendChild(opt);
  }
  const preferred =
    (previous && state.models.some((m) => m.id === previous) && previous) ||
    state.defaultModelId ||
    state.models[0]?.id ||
    '';
  modelSelect.value = preferred;
  state.manualModel = preferred;
}

const inputWrap = el('div', 'composer-input-wrap');
const textarea = el('textarea') as HTMLTextAreaElement;
textarea.placeholder = 'Message Auggie…  (@file to attach)';
textarea.rows = 3;
const suggest = el('div', 'suggest');
inputWrap.append(textarea, suggest);

const composerBottom = el('div', 'composer-bottom');
const meterHint = el('span', '', '');
meterHint.style.fontSize = '11px';
meterHint.style.opacity = '0.75';
const spacer = el('span', 'spacer');
const sendBtn = el('button', 'primary-btn', 'Send') as HTMLButtonElement;
sendBtn.addEventListener('click', onSendOrStop);
composerBottom.append(meterHint, spacer, sendBtn);
composer.append(composerTop, inputWrap, composerBottom);

app.append(header, strip, historyDrawer, mcpDrawer, bannerHost, transcript, stepsHost, reviewDock, composer);

let assistantEl: HTMLDivElement | null = null;
let mdTimer: number | undefined;

textarea.addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && !event.shiftKey) {
    event.preventDefault();
    if (!state.running) {
      onSendOrStop();
    }
  }
});

textarea.addEventListener('input', () => {
  const value = textarea.value;
  const at = value.lastIndexOf('@');
  if (at >= 0) {
    const partial = value.slice(at + 1);
    if (!/\s/.test(partial)) {
      post({ type: 'files:search', query: partial });
      return;
    }
  }
  closeSuggest();
});

function onSendOrStop(): void {
  if (state.running) {
    post({ type: 'turn:stop' });
    return;
  }
  const text = textarea.value.trim();
  if (!text) {
    return;
  }
  const attachedFiles = extractAtFiles(text);
  appendMessage('user', text);
  textarea.value = '';
  closeSuggest();
  state.streamPlain = '';
  state.streamTurnId = '';
  assistantEl = null;
  state.steps.clear();
  renderSteps();
  post({
    type: 'turn:send',
    text,
    attachedFiles,
    mode: state.mode,
    manualModel: state.mode === 'manual' ? modelSelect.value : undefined,
  });
}

function extractAtFiles(text: string): string[] {
  const files: string[] = [];
  const re = /@([^\s]+)/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(text))) {
    files.push(match[1]);
  }
  return files;
}

function appendMessage(role: 'user' | 'assistant', text: string): HTMLDivElement {
  const node = el('div', `msg ${role}`) as HTMLDivElement;
  if (role === 'assistant') {
    const md = el('div', 'md');
    md.textContent = text;
    node.appendChild(md);
  } else {
    node.textContent = text;
  }
  transcript.appendChild(node);
  transcript.scrollTop = transcript.scrollHeight;
  return node;
}

function ensureAssistant(): HTMLDivElement {
  if (!assistantEl) {
    assistantEl = appendMessage('assistant', '');
  }
  return assistantEl;
}

function paintStream(plain: boolean): void {
  const node = ensureAssistant();
  const md = node.querySelector('.md') as HTMLDivElement;
  if (plain) {
    md.textContent = state.streamPlain;
  } else {
    md.innerHTML = marked.parse(state.streamPlain, { async: false }) as string;
  }
  transcript.scrollTop = transcript.scrollHeight;
}

function scheduleMarkdown(): void {
  if (mdTimer != null) {
    return;
  }
  mdTimer = window.setTimeout(() => {
    mdTimer = undefined;
    paintStream(false);
  }, 120);
}

function renderStrip(): void {
  chipModel.textContent = state.activeModel || 'model';
  chipCtx.textContent =
    state.contextPct != null ? `ctx ${state.contextPct}%` : 'ctx —';
  chipCtx.classList.toggle('warn', (state.contextPct ?? 0) >= 55);
  chipCost.textContent = state.cost ? `cost ${state.cost}` : 'cost —';
  if (state.routeReason) {
    chipRoute.style.display = '';
    chipRoute.textContent = state.routeReason;
  } else {
    chipRoute.style.display = 'none';
  }
  meterHint.textContent =
    (state.contextPct ?? 0) >= 55 ? 'Context high — consider /compact' : '';
  sendBtn.textContent = state.running ? '■ Stop' : 'Send';
  sendBtn.classList.toggle('stop', state.running);
}

function renderSteps(): void {
  stepsHost.innerHTML = '';
  if (state.steps.size === 0) {
    return;
  }
  const toggle = el('button', 'steps-toggle text-btn', state.stepsOpen ? 'Hide steps' : 'Show steps');
  toggle.addEventListener('click', () => {
    state.stepsOpen = !state.stepsOpen;
    stepsHost.classList.toggle('collapsed', !state.stepsOpen);
    toggle.textContent = state.stepsOpen ? 'Hide steps' : 'Show steps';
  });
  stepsHost.classList.toggle('collapsed', !state.stepsOpen);
  stepsHost.appendChild(toggle);
  const body = el('div', 'step-body');
  for (const step of state.steps.values()) {
    const row = el('div', `step ${step.status}`);
    if (step.command) {
      row.classList.add('clickable');
      row.title = 'Focus Auggie terminal';
      row.addEventListener('click', () => post({ type: 'terminal:focus' }));
    }
    row.appendChild(el('span', 'status'));
    const label = el('span', '', step.label);
    row.appendChild(label);
    if (step.status === 'pending_approval') {
      const actions = el('div', 'step-actions');
      const allow = el('button', 'text-btn', 'Allow') as HTMLButtonElement;
      const deny = el('button', 'text-btn', 'Deny') as HTMLButtonElement;
      allow.addEventListener('click', (e) => {
        e.stopPropagation();
        post({ type: 'tool:approve', callId: step.callId, decision: 'allow' });
      });
      deny.addEventListener('click', (e) => {
        e.stopPropagation();
        post({ type: 'tool:approve', callId: step.callId, decision: 'deny' });
      });
      actions.append(allow, deny);
      row.appendChild(actions);
    }
    body.appendChild(row);
  }
  stepsHost.appendChild(body);
}

function renderReview(): void {
  reviewDock.innerHTML = '';
  if (!state.review.length) {
    reviewDock.classList.add('hidden');
    return;
  }
  reviewDock.classList.remove('hidden');
  const head = el('div', 'review-head');
  head.appendChild(el('span', '', `${state.review.length} changed`));
  const undo = el('button', 'text-btn', 'Undo') as HTMLButtonElement;
  const keep = el('button', 'primary-btn', 'Keep') as HTMLButtonElement;
  undo.addEventListener('click', () => post({ type: 'review:action', op: 'undo' }));
  keep.addEventListener('click', () => post({ type: 'review:action', op: 'keep' }));
  head.append(undo, keep);
  const body = el('div', 'review-body');
  for (const file of state.review) {
    const row = el('div', 'review-row');
    row.appendChild(el('span', 'badge', file.status));
    row.appendChild(el('span', 'path', file.path));
    row.addEventListener('click', () =>
      post({ type: 'review:action', op: 'diff', paths: [file.path] }),
    );
    body.appendChild(row);
  }
  reviewDock.append(head, body);
}

function renderDrawers(): void {
  historyDrawer.classList.toggle('open', state.historyOpen);
  mcpDrawer.classList.toggle('open', state.mcpOpen);
  historyDrawer.innerHTML = '';
  mcpDrawer.innerHTML = '';

  if (state.historyOpen) {
    // Prefer UI thread index (always available); native sessions are supplemental.
    const threads = state.threads;
    if (!threads.length && !state.sessions.length) {
      historyDrawer.appendChild(el('div', 'mcp-empty', 'No saved threads in this workspace yet.'));
    }
    for (const thread of threads) {
      const row = el(
        'div',
        `session-row${thread.id === state.activeThreadId ? ' active' : ''}`,
      );
      row.appendChild(el('span', '', thread.title || thread.id.slice(0, 8)));
      row.appendChild(el('span', 'meta', new Date(thread.updatedAt).toLocaleString()));
      row.addEventListener('click', () => {
        paintThread(thread);
        post({ type: 'session:action', op: 'resume', sessionId: thread.id });
        state.historyOpen = false;
        renderDrawers();
      });
      if (thread.nativeSessionId) {
        const fork = el('button', 'text-btn', 'Fork') as HTMLButtonElement;
        fork.addEventListener('click', (e) => {
          e.stopPropagation();
          post({ type: 'session:action', op: 'fork', sessionId: thread.nativeSessionId });
        });
        row.appendChild(fork);
      }
      historyDrawer.appendChild(row);
    }
    if (state.sessions.length) {
      historyDrawer.appendChild(el('div', 'mcp-empty', 'Native Auggie sessions'));
      for (const session of state.sessions) {
        const row = el(
          'div',
          `session-row${session.id === state.activeSessionId ? ' active' : ''}`,
        );
        row.appendChild(el('span', '', session.title || session.id.slice(0, 8)));
        row.appendChild(el('span', 'meta', new Date(session.updatedAt).toLocaleString()));
        row.addEventListener('click', () => {
          post({ type: 'session:action', op: 'resume', sessionId: session.id });
          state.historyOpen = false;
          renderDrawers();
        });
        historyDrawer.appendChild(row);
      }
    }
  }

  if (state.mcpOpen) {
    const actions = el('div', 'composer-top');
    const openCfg = el('button', 'text-btn', 'Open MCP Config') as HTMLButtonElement;
    const reload = el('button', 'text-btn', 'Reload Session') as HTMLButtonElement;
    openCfg.addEventListener('click', () => post({ type: 'mcp:action', op: 'openConfig' }));
    reload.addEventListener('click', () => post({ type: 'mcp:action', op: 'reloadSession' }));
    actions.append(openCfg, reload);
    mcpDrawer.appendChild(actions);
    if (!state.mcp.length) {
      mcpDrawer.appendChild(
        el(
          'div',
          'mcp-empty',
          'No MCP servers configured. Add servers in ~/.augment/settings.json, then Reload Session.',
        ),
      );
    } else {
      for (const server of state.mcp) {
        const row = el('div', 'mcp-row');
        row.appendChild(el('span', '', server.name));
        row.appendChild(el('span', 'meta', server.status));
        mcpDrawer.appendChild(row);
      }
    }
  }
}

function showBanner(message: string): void {
  bannerHost.innerHTML = '';
  const banner = el('div', 'banner', message);
  bannerHost.appendChild(banner);
}

function clearTranscript(): void {
  transcript.innerHTML = '';
  assistantEl = null;
  state.streamPlain = '';
  state.streamTurnId = '';
}

function paintThread(thread: ThreadSummary): void {
  state.activeThreadId = thread.id;
  clearTranscript();
  state.steps.clear();
  renderSteps();
  for (const message of thread.messages) {
    appendMessage(message.role, message.text);
  }
}

function closeSuggest(): void {
  state.suggestOpen = false;
  suggest.classList.remove('open');
  suggest.innerHTML = '';
}

function renderSuggest(files: string[]): void {
  state.fileResults = files;
  suggest.innerHTML = '';
  if (!files.length) {
    closeSuggest();
    return;
  }
  state.suggestOpen = true;
  suggest.classList.add('open');
  for (const file of files.slice(0, 20)) {
    const item = el('div', 'suggest-item', file);
    item.addEventListener('click', () => {
      const value = textarea.value;
      const at = value.lastIndexOf('@');
      if (at >= 0) {
        textarea.value = `${value.slice(0, at)}@${file} `;
      }
      closeSuggest();
      textarea.focus();
    });
    suggest.appendChild(item);
  }
}

// ── Host messages ────────────────────────────────────────────────────────────

window.addEventListener('message', (event: MessageEvent<HostToWebviewMessage>) => {
  const msg = event.data;
  switch (msg.type) {
    case 'stream:chunk':
      if (msg.turnId !== state.streamTurnId) {
        state.streamTurnId = msg.turnId;
        state.streamPlain = '';
        assistantEl = null;
      }
      state.streamPlain += msg.delta;
      paintStream(true);
      scheduleMarkdown();
      break;
    case 'step:update':
      state.steps.set(msg.callId, {
        callId: msg.callId,
        status: msg.status,
        label: msg.label,
        command: msg.command,
        path: msg.path,
      });
      renderSteps();
      break;
    case 'turn:state':
      state.running = msg.status === 'running';
      state.activeModel = msg.activeModel;
      state.routeReason = msg.routeReason;
      state.contextPct = msg.contextPct;
      state.cost = msg.cost;
      renderStrip();
      if (msg.status === 'idle' && state.streamPlain) {
        paintStream(false);
      }
      break;
    case 'review:files':
      state.review = msg.files;
      renderReview();
      break;
    case 'sessions:list':
      state.sessions = msg.sessions;
      state.activeSessionId = msg.activeSessionId;
      renderDrawers();
      break;
    case 'threads:list': {
      const previousThreadId = state.activeThreadId;
      state.threads = msg.threads;
      state.activeThreadId = msg.activeThreadId;
      renderDrawers();
      if (msg.activeThreadId) {
        const active = msg.threads.find((t) => t.id === msg.activeThreadId);
        if (active && !state.running) {
          if (msg.activeThreadId !== previousThreadId || transcript.childElementCount === 0) {
            paintThread(active);
          }
        }
      } else {
        clearTranscript();
      }
      break;
    }
    case 'thread:show':
      state.activeThreadId = msg.thread.id;
      if (!state.threads.some((t) => t.id === msg.thread.id)) {
        state.threads = [msg.thread, ...state.threads];
      }
      paintThread(msg.thread);
      renderDrawers();
      break;
    case 'models:catalog':
      state.models = msg.models;
      state.defaultModelId = msg.defaultModelId;
      renderModelOptions();
      break;
    case 'mcp:status':
      state.mcp = msg.servers;
      renderDrawers();
      break;
    case 'files:results':
      renderSuggest(msg.files);
      break;
    case 'error:banner':
      showBanner(msg.message);
      break;
    default:
      break;
  }
});

renderStrip();
renderReview();
post({ type: 'session:action', op: 'list' });
post({ type: 'mcp:action', op: 'refresh' });
