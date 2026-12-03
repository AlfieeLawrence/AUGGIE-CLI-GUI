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

type VsCodeApi = ReturnType<typeof acquireVsCodeApi>;

const vscode: VsCodeApi =
  (window as unknown as { __auggieVscode?: VsCodeApi }).__auggieVscode ?? acquireVsCodeApi();

try {
  marked.setOptions({ gfm: true, breaks: true });
} catch {
  // ignore
}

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

interface McpServer {
  name: string;
  status: string;
}

const state = {
  running: false,
  activeModel: '',
  mode: 'manual' as 'manual' | 'auto',
  manualModel: '',
  contextPct: undefined as number | undefined,
  cost: undefined as string | undefined,
  routeReason: undefined as string | undefined,
  steps: new Map<string, StepState>(),
  stepsOpen: true,
  review: [] as ReviewFile[],
  threads: [] as ThreadSummary[],
  activeThreadId: undefined as string | undefined,
  models: [] as CatalogModelInfo[],
  defaultModelId: undefined as string | undefined,
  mcp: [] as McpServer[],
  historyOpen: false,
  mcpOpen: false,
  streamPlain: '',
  streamTurnId: '',
};

const app = document.getElementById('app')!;
const chromeEl = document.querySelector('.chrome') as HTMLElement | null;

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

function modelLabel(id: string): string {
  return state.models.find((m) => m.id === id)?.label || id || 'Model';
}

function relativeTime(iso: string): string {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) {
    return '';
  }
  const delta = Date.now() - t;
  const mins = Math.round(delta / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.round(hours / 24);
  if (days < 14) return `${days}d ago`;
  return new Date(t).toLocaleDateString();
}

// ── Chrome actions (icons only — title comes from the VS Code view) ───────────

if (chromeEl) {
  chromeEl.innerHTML = '';
  const btnHistory = el('button', 'icon-btn', '◷') as HTMLButtonElement;
  btnHistory.type = 'button';
  btnHistory.title = 'Chat history';
  btnHistory.id = 'chrome-history';
  const btnMcp = el('button', 'icon-btn', '⌁') as HTMLButtonElement;
  btnMcp.type = 'button';
  btnMcp.title = 'MCP servers';
  btnMcp.id = 'chrome-mcp';
  const meta = el('span', 'chrome-meta');
  meta.id = 'chrome-meta';
  const spacer = el('span', 'chrome-spacer');
  const btnNew = el('button', 'icon-btn', '+') as HTMLButtonElement;
  btnNew.type = 'button';
  btnNew.title = 'New chat';
  btnNew.id = 'chrome-new';
  const btnReload = el('button', 'icon-btn', '↻') as HTMLButtonElement;
  btnReload.type = 'button';
  btnReload.title = 'Reload session';
  btnReload.id = 'chrome-reload';
  chromeEl.append(btnHistory, btnMcp, meta, spacer, btnNew, btnReload);

  btnHistory.addEventListener('click', () => {
    state.historyOpen = !state.historyOpen;
    state.mcpOpen = false;
    renderPanels();
    if (state.historyOpen) {
      post({ type: 'session:action', op: 'list' });
    }
  });
  btnMcp.addEventListener('click', () => {
    state.mcpOpen = !state.mcpOpen;
    state.historyOpen = false;
    renderPanels();
    if (state.mcpOpen) {
      post({ type: 'mcp:action', op: 'refresh' });
    }
  });
  btnNew.addEventListener('click', () => {
    state.historyOpen = false;
    state.mcpOpen = false;
    renderPanels();
    clearTranscript();
    showEmptyState();
    post({ type: 'session:action', op: 'new' });
  });
  btnReload.addEventListener('click', () => {
    post({ type: 'mcp:action', op: 'reloadSession' });
  });
}

// ── App body ─────────────────────────────────────────────────────────────────

const historyPanel = el('div', 'panel');
historyPanel.id = 'history-panel';
const mcpPanel = el('div', 'panel');
mcpPanel.id = 'mcp-panel';
const bannerHost = el('div');
const transcript = el('div', 'transcript');
const stepsHost = el('div', 'steps');
const reviewDock = el('div', 'review-dock hidden');
const emptyState = el('div', 'empty-state');
emptyState.innerHTML = `<strong>How can I help?</strong>Ask about your code, request an edit, or start a task.`;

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
  renderChromeMeta();
});
const chipCtx = el('span', 'chip', 'ctx —');
const chipCost = el('span', 'chip', 'cost —');
const btnCompact = el('button', 'text-btn', 'Compact') as HTMLButtonElement;
btnCompact.type = 'button';
btnCompact.title = 'Compact context';
btnCompact.addEventListener('click', () => post({ type: 'session:action', op: 'compact' }));
composerTop.append(
  el('label', '', 'Mode'),
  modeSelect,
  el('label', '', 'Model'),
  modelSelect,
  chipCtx,
  chipCost,
  btnCompact,
);

const inputWrap = el('div', 'composer-input-wrap');
const textarea = el('textarea') as HTMLTextAreaElement;
textarea.placeholder = 'Ask about your code, request an edit, or run a task…';
textarea.rows = 3;
const suggest = el('div', 'suggest');
inputWrap.append(textarea, suggest);

const composerBottom = el('div', 'composer-bottom');
const meterHint = el('span', '', '');
meterHint.style.fontSize = '11px';
meterHint.style.opacity = '0.75';
const sendBtn = el('button', 'primary-btn', 'Send') as HTMLButtonElement;
sendBtn.type = 'button';
sendBtn.addEventListener('click', onSendOrStop);
composerBottom.append(meterHint, el('span', 'spacer'), sendBtn);
composer.append(composerTop, inputWrap, composerBottom);

app.append(historyPanel, mcpPanel, bannerHost, transcript, stepsHost, reviewDock, composer);
showEmptyState();
renderModelOptions();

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
  hideEmptyState();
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

function showEmptyState(): void {
  if (!transcript.contains(emptyState) && transcript.childElementCount === 0) {
    transcript.appendChild(emptyState);
  }
}

function hideEmptyState(): void {
  emptyState.remove();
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
  hideEmptyState();
  if (!thread.messages.length) {
    showEmptyState();
  } else {
    for (const message of thread.messages) {
      appendMessage(message.role, message.text);
    }
  }
  renderChromeMeta();
  renderPanels();
}

function appendMessage(role: 'user' | 'assistant', text: string): HTMLDivElement {
  hideEmptyState();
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
    try {
      md.innerHTML = marked.parse(state.streamPlain, { async: false }) as string;
    } catch {
      md.textContent = state.streamPlain;
    }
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
  renderChromeMeta();
}

function renderChromeMeta(): void {
  const meta = document.getElementById('chrome-meta');
  if (!meta) {
    return;
  }
  const title =
    state.threads.find((t) => t.id === state.activeThreadId)?.title ||
    'New chat';
  meta.textContent = title;
  meta.title = `${title} · ${modelLabel(state.activeModel || state.manualModel)}`;
}

function renderStrip(): void {
  chipCtx.textContent = state.contextPct != null ? `ctx ${state.contextPct}%` : 'ctx —';
  chipCtx.classList.toggle('warn', (state.contextPct ?? 0) >= 55);
  chipCost.textContent = state.cost ? `${state.cost}` : 'cost —';
  meterHint.textContent =
    (state.contextPct ?? 0) >= 55 ? 'Context high — Compact recommended' : '';
  sendBtn.textContent = state.running ? 'Stop' : 'Send';
  sendBtn.classList.toggle('stop', state.running);
  renderChromeMeta();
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
    row.appendChild(el('span', '', step.label));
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

function renderPanels(): void {
  const historyBtn = document.getElementById('chrome-history');
  const mcpBtn = document.getElementById('chrome-mcp');
  historyBtn?.classList.toggle('active', state.historyOpen);
  mcpBtn?.classList.toggle('active', state.mcpOpen);

  historyPanel.classList.toggle('open', state.historyOpen);
  mcpPanel.classList.toggle('open', state.mcpOpen);
  historyPanel.innerHTML = '';
  mcpPanel.innerHTML = '';

  if (state.historyOpen) {
    const head = el('div', 'panel-head', 'Chats');
    historyPanel.appendChild(head);
    if (!state.threads.length) {
      historyPanel.appendChild(
        el('div', 'panel-empty', 'No chats yet. Send a message or click + to start one.'),
      );
    }
    for (const thread of state.threads) {
      const item = el(
        'button',
        `history-item${thread.id === state.activeThreadId ? ' active' : ''}`,
      ) as HTMLButtonElement;
      item.type = 'button';
      item.appendChild(el('span', 'history-title', thread.title || 'New chat'));
      item.appendChild(el('span', 'history-time', relativeTime(thread.updatedAt)));
      const count = thread.messages.length;
      item.appendChild(
        el(
          'span',
          'history-sub',
          count ? `${count} message${count === 1 ? '' : 's'}` : 'Empty chat',
        ),
      );
      item.addEventListener('click', () => {
        paintThread(thread);
        state.historyOpen = false;
        renderPanels();
        post({ type: 'session:action', op: 'resume', sessionId: thread.id });
      });
      historyPanel.appendChild(item);
    }
  }

  if (state.mcpOpen) {
    const head = el('div', 'panel-head', 'MCP');
    mcpPanel.appendChild(head);
    const actions = el('div', 'mcp-actions');
    const openCfg = el('button', 'text-btn', 'Open config') as HTMLButtonElement;
    const reload = el('button', 'text-btn', 'Reload') as HTMLButtonElement;
    openCfg.addEventListener('click', () => post({ type: 'mcp:action', op: 'openConfig' }));
    reload.addEventListener('click', () => post({ type: 'mcp:action', op: 'reloadSession' }));
    actions.append(openCfg, reload);
    mcpPanel.appendChild(actions);
    if (!state.mcp.length) {
      mcpPanel.appendChild(
        el(
          'div',
          'panel-empty',
          'No MCP servers configured yet. Add them in ~/.augment/settings.json, then Reload.',
        ),
      );
    } else {
      for (const server of state.mcp) {
        const row = el('div', 'mcp-row');
        row.appendChild(el('span', '', server.name));
        row.appendChild(el('span', '', server.status));
        mcpPanel.appendChild(row);
      }
    }
  }
}

function showBanner(message: string, soft = false): void {
  bannerHost.innerHTML = '';
  // Soft notices for expected 1.x resume fallbacks — don't look like hard failures.
  const softNotice =
    soft ||
    /native session resume failed|ui history is unchanged|started a fresh acp session/i.test(
      message,
    );
  const banner = el('div', softNotice ? 'banner soft' : 'banner');
  banner.appendChild(el('span', '', message));
  const dismiss = el('button', '', '✕') as HTMLButtonElement;
  dismiss.type = 'button';
  dismiss.addEventListener('click', () => {
    bannerHost.innerHTML = '';
  });
  banner.appendChild(dismiss);
  bannerHost.appendChild(banner);
}

function closeSuggest(): void {
  suggest.classList.remove('open');
  suggest.innerHTML = '';
}

function renderSuggest(files: string[]): void {
  suggest.innerHTML = '';
  if (!files.length) {
    closeSuggest();
    return;
  }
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

window.addEventListener('message', (event: MessageEvent<HostToWebviewMessage>) => {
  const msg = event.data;
  switch (msg.type) {
    case 'stream:chunk':
      hideEmptyState();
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
      // Native sessions are optional metadata; UI threads own visible history.
      break;
    case 'threads:list': {
      const previous = state.activeThreadId;
      state.threads = msg.threads;
      state.activeThreadId = msg.activeThreadId;
      renderPanels();
      renderChromeMeta();
      if (msg.activeThreadId) {
        const active = msg.threads.find((t) => t.id === msg.activeThreadId);
        if (active && !state.running) {
          if (msg.activeThreadId !== previous || transcript.childElementCount === 0 || transcript.contains(emptyState)) {
            paintThread(active);
          }
        }
      }
      break;
    }
    case 'thread:show':
      if (!state.threads.some((t) => t.id === msg.thread.id)) {
        state.threads = [msg.thread, ...state.threads];
      } else {
        state.threads = state.threads.map((t) => (t.id === msg.thread.id ? msg.thread : t));
      }
      paintThread(msg.thread);
      break;
    case 'models:catalog':
      state.models = msg.models;
      state.defaultModelId = msg.defaultModelId;
      renderModelOptions();
      break;
    case 'mcp:status':
      state.mcp = msg.servers;
      renderPanels();
      break;
    case 'files:results':
      renderSuggest(msg.files);
      break;
    case 'error:banner':
      showBanner(msg.message, !msg.recoverable ? false : undefined);
      break;
    default:
      break;
  }
});

renderStrip();
renderReview();
post({ type: 'session:action', op: 'list' });
