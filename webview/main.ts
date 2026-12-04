import { marked } from 'marked';
import type {
  CatalogModelInfo,
  HostToWebviewMessage,
  PermissionPreset,
  ReviewFile,
  StepKind,
  StepSummary,
  ThinkingEffort,
  ThreadSummary,
  WebviewToHostMessage,
} from '../src/types';
import { formatModelEffortBadge } from '../src/defaults';
import { classifyStepKind, summarizeSteps, upsertStep } from '../src/stepSummary';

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

interface StepState extends StepSummary {
  open?: boolean;
}

interface McpServer {
  name: string;
  status: string;
}

const ICONS = {
  history:
    '<svg viewBox="0 0 16 16"><circle cx="8" cy="8" r="6"/><path d="M8 4.5V8l2.5 1.5"/></svg>',
  mcp: '<svg viewBox="0 0 16 16"><path d="M3 8h10M8 3v10"/><circle cx="8" cy="8" r="6"/></svg>',
  plus: '<svg viewBox="0 0 16 16"><path d="M8 3v10M3 8h10"/></svg>',
  reload: '<svg viewBox="0 0 16 16"><path d="M3 8a5 5 0 0 1 8.5-3.5M13 8a5 5 0 0 1-8.5 3.5"/><path d="M11.5 2.5V4.5H9.5M4.5 13.5V11.5H6.5"/></svg>',
  at: '<svg viewBox="0 0 16 16"><circle cx="8" cy="8" r="2.2"/><path d="M10.2 8v1.1a1.6 1.6 0 0 0 3.1-.6A5.3 5.3 0 1 1 8 2.7"/></svg>',
  paperclip:
    '<svg viewBox="0 0 16 16"><path d="M6.2 9.8 9.5 6.5a1.8 1.8 0 0 1 2.5 2.5l-4.2 4.2a3 3 0 0 1-4.2-4.2l5-5a2.2 2.2 0 0 1 3.1 3.1L7.2 11.6"/></svg>',
  send: '<svg viewBox="0 0 16 16"><path d="M3 8h9M8 3.5 12.5 8 8 12.5"/></svg>',
  stop: '<svg viewBox="0 0 16 16"><rect x="4" y="4" width="8" height="8" rx="1.2"/></svg>',
  copy: '<svg viewBox="0 0 16 16"><rect x="5.5" y="5.5" width="7" height="7" rx="1"/><path d="M3.5 10.5V3.5h7"/></svg>',
  revert:
    '<svg viewBox="0 0 16 16"><path d="M4 8h7.5A2.5 2.5 0 0 0 14 5.5v0A2.5 2.5 0 0 0 11.5 3H9"/><path d="M4 8 6.5 5.5M4 8l2.5 2.5"/></svg>',
  rename: '<svg viewBox="0 0 16 16"><path d="M3 12.5 12.5 3l1.5 1.5L4.5 14H3z"/></svg>',
  trash: '<svg viewBox="0 0 16 16"><path d="M3.5 5h9M6 5V3.5h4V5M5 5.5l.5 7h5l.5-7"/></svg>',
};

const state = {
  running: false,
  activeModel: '',
  activeEffort: '' as ThinkingEffort,
  manualModel: '',
  thinkingEffort: 'medium' as ThinkingEffort,
  permissionPreset: 'assisted' as PermissionPreset,
  contextPct: undefined as number | undefined,
  cost: undefined as string | undefined,
  freshContext: false,
  /** Live steps for the in-flight turn only (keyed by callId). */
  liveSteps: new Map<string, StepSummary>() as Map<string, StepState>,
  liveStepsOpen: true,
  liveTurnId: '' as string,
  review: [] as ReviewFile[],
  reviewOpen: false,
  threads: [] as ThreadSummary[],
  activeThreadId: undefined as string | undefined,
  models: [] as CatalogModelInfo[],
  defaultModelId: undefined as string | undefined,
  mcp: [] as McpServer[],
  historyOpen: false,
  mcpOpen: false,
  ctxOpen: false,
  streamPlain: '',
  streamTurnId: '',
  streamModel: '' as string | undefined,
  streamEffort: '' as string | undefined,
  streamRouteReason: '' as string | undefined,
};

const app = document.getElementById('app')!;
const chromeEl = document.querySelector('.chrome') as HTMLElement;

function post(msg: WebviewToHostMessage): void {
  vscode.postMessage(msg);
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

function iconBtn(title: string, svg: string, id?: string): HTMLButtonElement {
  const btn = el('button', 'icon-btn') as HTMLButtonElement;
  btn.type = 'button';
  btn.title = title;
  btn.innerHTML = svg;
  if (id) btn.id = id;
  return btn;
}

function relativeTime(iso: string): string {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return '';
  const mins = Math.round((Date.now() - t) / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.round(hours / 24);
  if (days < 14) return `${days}d ago`;
  return new Date(t).toLocaleDateString();
}

function basename(p: string): string {
  const parts = p.replace(/\\/g, '/').split('/');
  return parts[parts.length - 1] || p;
}

function totalDiff(files: ReviewFile[]): { add: number; del: number } {
  return files.reduce(
    (acc, f) => ({
      add: acc.add + (f.additions ?? 0),
      del: acc.del + (f.deletions ?? 0),
    }),
    { add: 0, del: 0 },
  );
}

// ── Chrome ───────────────────────────────────────────────────────────────────

chromeEl.innerHTML = '';
const titleEl = el('div', 'chrome-title', 'New chat');
titleEl.id = 'chrome-title';
const freshPill = el('span', 'fresh-pill', 'Fresh context');
freshPill.id = 'fresh-pill';
freshPill.title = 'UI history is shown; the agent session started fresh';
const actions = el('div', 'chrome-actions');
const btnHistory = iconBtn('Chat history', ICONS.history, 'chrome-history');
const btnMcp = iconBtn('MCP servers', ICONS.mcp, 'chrome-mcp');
const btnNew = iconBtn('New chat', ICONS.plus, 'chrome-new');
const btnReload = iconBtn('Reload session', ICONS.reload, 'chrome-reload');
actions.append(btnHistory, btnMcp, btnNew, btnReload);
chromeEl.append(titleEl, freshPill, actions);

btnHistory.addEventListener('click', () => {
  state.historyOpen = !state.historyOpen;
  state.mcpOpen = false;
  state.ctxOpen = false;
  renderPanels();
  renderCtxPopover();
  if (state.historyOpen) post({ type: 'session:action', op: 'list' });
});
btnMcp.addEventListener('click', () => {
  state.mcpOpen = !state.mcpOpen;
  state.historyOpen = false;
  state.ctxOpen = false;
  renderPanels();
  renderCtxPopover();
  if (state.mcpOpen) post({ type: 'mcp:action', op: 'refresh' });
});
btnNew.addEventListener('click', () => {
  state.historyOpen = false;
  state.mcpOpen = false;
  renderPanels();
  clearTranscript();
  showEmptyState();
  state.freshContext = false;
  renderChrome();
  post({ type: 'session:action', op: 'new' });
});
btnReload.addEventListener('click', () => post({ type: 'mcp:action', op: 'reloadSession' }));

// ── App body ─────────────────────────────────────────────────────────────────

const historyPanel = el('div', 'panel');
historyPanel.id = 'history-panel';
const mcpPanel = el('div', 'panel');
mcpPanel.id = 'mcp-panel';
const bannerHost = el('div');
const transcript = el('div', 'transcript');
const reviewDock = el('div', 'review-dock hidden');
const emptyState = el('div', 'empty-state');
emptyState.innerHTML = `<strong>How can I help?</strong>Plan, build, or ask about your code. Use @ to attach files.`;

const composerWrap = el('div', 'composer-wrap');
const composerCard = el('div', 'composer-card');
const textarea = el('textarea') as HTMLTextAreaElement;
textarea.placeholder = 'Plan, Build, @ for context';
textarea.rows = 2;
textarea.addEventListener('input', () => {
  autosize();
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
textarea.addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && !event.shiftKey) {
    event.preventDefault();
    if (!state.running) onSendOrStop();
  }
});

const footer = el('div', 'composer-footer');

const modelEffort = el('div', 'model-effort');
modelEffort.title = 'Model · effort';
const modelSelect = el('select', 'pill-select model-select') as HTMLSelectElement;
modelSelect.setAttribute('aria-label', 'Model');
modelSelect.addEventListener('change', () => {
  state.manualModel = modelSelect.value;
  renderEffortOptions();
});
const effortDot = el('span', 'model-effort-dot', '·');
const effortSelect = el('select', 'pill-select effort-select') as HTMLSelectElement;
effortSelect.setAttribute('aria-label', 'Thinking effort');
effortSelect.title = 'Thinking effort';
effortSelect.addEventListener('change', () => {
  state.thinkingEffort = effortSelect.value as ThinkingEffort;
});
modelEffort.append(modelSelect, effortDot, effortSelect);

const permSelect = el('select', 'pill-select perm-select') as HTMLSelectElement;
permSelect.setAttribute('aria-label', 'Permission preset');
permSelect.title =
  'Assisted asks on bash & tools. Strict also asks on edit & write. Wired via Auggie --permission only.';
permSelect.innerHTML = `<option value="assisted">Assisted</option><option value="strict">Strict</option>`;
permSelect.value = state.permissionPreset;
permSelect.addEventListener('change', () => {
  state.permissionPreset = permSelect.value as PermissionPreset;
  post({ type: 'config:set', permissionPreset: state.permissionPreset });
});

const spacer = el('span', 'spacer');
const ctxBtn = el('button', 'ctx-ring-btn') as HTMLButtonElement;
ctxBtn.type = 'button';
ctxBtn.title = 'Context usage';
ctxBtn.addEventListener('click', (e) => {
  e.stopPropagation();
  state.ctxOpen = !state.ctxOpen;
  renderCtxPopover();
});
const attachBtn = iconBtn('Attach files', ICONS.paperclip);
attachBtn.id = 'attach-btn';
attachBtn.addEventListener('click', () => {
  post({ type: 'files:pick' });
});
const sendBtn = el('button', 'send-btn') as HTMLButtonElement;
sendBtn.type = 'button';
sendBtn.title = 'Send';
sendBtn.innerHTML = ICONS.send;
sendBtn.addEventListener('click', onSendOrStop);

const actionCluster = el('div', 'composer-actions');
actionCluster.append(ctxBtn, attachBtn, sendBtn);
footer.append(modelEffort, permSelect, spacer, actionCluster);

const ctxPopover = el('div', 'ctx-popover');
ctxPopover.id = 'ctx-popover';
const suggest = el('div', 'suggest');

composerCard.append(textarea, footer, ctxPopover, suggest);
composerWrap.appendChild(composerCard);

app.append(historyPanel, mcpPanel, bannerHost, transcript, reviewDock, composerWrap);
showEmptyState();
renderModelOptions();
renderChrome();
renderCtxRing();
renderReview();

let assistantEl: HTMLDivElement | null = null;
/** Live steps host mounted above the in-flight assistant message. */
let liveStepsHost: HTMLDivElement | null = null;
let mdTimer: number | undefined;

document.addEventListener('click', () => {
  if (state.ctxOpen) {
    state.ctxOpen = false;
    renderCtxPopover();
  }
});

function autosize(): void {
  textarea.style.height = 'auto';
  textarea.style.height = `${Math.min(160, Math.max(44, textarea.scrollHeight))}px`;
}

function onSendOrStop(): void {
  if (state.running) {
    post({ type: 'turn:stop' });
    return;
  }
  const text = textarea.value.trim();
  if (!text) return;
  hideEmptyState();
  const attachedFiles = extractAtFiles(text);
  appendUserMessage(text);
  textarea.value = '';
  autosize();
  closeSuggest();
  state.streamPlain = '';
  state.streamTurnId = '';
  assistantEl = null;
  beginLiveTurn();
  state.streamModel = modelSelect.value || state.manualModel || state.activeModel;
  state.streamEffort = state.thinkingEffort;
  state.streamRouteReason = undefined;
  post({
    type: 'turn:send',
    text,
    attachedFiles,
    manualModel: modelSelect.value || state.manualModel || undefined,
    thinkingEffort: state.thinkingEffort,
  });
}

function extractAtFiles(text: string): string[] {
  const files: string[] = [];
  const re = /@([^\s]+)/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(text))) files.push(match[1]);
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

function paintThread(thread: ThreadSummary, freshContext?: boolean): void {
  state.activeThreadId = thread.id;
  if (freshContext != null) state.freshContext = freshContext;
  clearTranscript();
  clearLiveTurn();
  if (!thread.messages.length) {
    showEmptyState();
  } else {
    hideEmptyState();
    for (const message of thread.messages) {
      if (message.role === 'user') appendUserMessage(message.text);
      else {
        appendAssistantMessage(message.text, {
          model: message.model,
          effort: message.effort,
          routeReason: message.routeReason,
          steps: message.steps,
        });
      }
    }
  }
  renderChrome();
  renderPanels();
}

function appendUserMessage(text: string): HTMLDivElement {
  hideEmptyState();
  const node = el('div', 'msg user') as HTMLDivElement;
  const body = el('div', 'user-body', text);
  const actionsRow = el('div', 'msg-actions');
  const copy = iconBtn('Copy', ICONS.copy);
  copy.addEventListener('click', async (e) => {
    e.stopPropagation();
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      // ignore
    }
  });
  const revert = iconBtn('Revert to input', ICONS.revert);
  revert.addEventListener('click', (e) => {
    e.stopPropagation();
    textarea.value = text;
    autosize();
    textarea.focus();
  });
  actionsRow.append(copy, revert);
  node.append(body, actionsRow);
  transcript.appendChild(node);
  transcript.scrollTop = transcript.scrollHeight;
  return node;
}

function modelLabelFor(id: string | undefined): string {
  if (!id) return '';
  return state.models.find((m) => m.id === id)?.label || id;
}

function setAssistantBadge(
  node: HTMLElement,
  meta?: { model?: string; effort?: string; routeReason?: string },
): void {
  let badge = node.querySelector('.msg-model-badge') as HTMLDivElement | null;
  const text = formatModelEffortBadge(modelLabelFor(meta?.model), meta?.effort);
  if (!text || text === 'Model') {
    badge?.remove();
    return;
  }
  if (!badge) {
    badge = el('div', 'msg-model-badge') as HTMLDivElement;
    node.appendChild(badge);
  }
  badge.textContent = text;
  badge.title = meta?.routeReason || text;
}

function appendAssistantMessage(
  text: string,
  meta?: {
    model?: string;
    effort?: string;
    routeReason?: string;
    steps?: StepSummary[];
  },
): HTMLDivElement {
  hideEmptyState();
  if (meta?.steps?.length) {
    transcript.appendChild(buildCollapsedSteps(meta.steps));
  }
  const node = el('div', 'msg assistant') as HTMLDivElement;
  const md = el('div', 'md');
  try {
    md.innerHTML = marked.parse(text, { async: false }) as string;
  } catch {
    md.textContent = text;
  }
  node.appendChild(md);
  setAssistantBadge(node, meta);
  transcript.appendChild(node);
  transcript.scrollTop = transcript.scrollHeight;
  return node;
}

function ensureAssistant(): HTMLDivElement {
  if (!assistantEl) {
    ensureLiveStepsHost();
    assistantEl = el('div', 'msg assistant') as HTMLDivElement;
    assistantEl.appendChild(el('div', 'md'));
    hideEmptyState();
    transcript.appendChild(assistantEl);
  }
  return assistantEl;
}

function beginLiveTurn(): void {
  state.liveSteps.clear();
  state.liveStepsOpen = true;
  state.liveTurnId = '';
  liveStepsHost?.remove();
  liveStepsHost = null;
}

function clearLiveTurn(): void {
  state.liveSteps.clear();
  state.liveTurnId = '';
  liveStepsHost?.remove();
  liveStepsHost = null;
}

function ensureLiveStepsHost(): HTMLDivElement {
  if (liveStepsHost && transcript.contains(liveStepsHost)) {
    return liveStepsHost;
  }
  liveStepsHost = el('div', 'turn-steps live') as HTMLDivElement;
  hideEmptyState();
  // Insert above the in-flight assistant bubble when present.
  if (assistantEl && transcript.contains(assistantEl)) {
    transcript.insertBefore(liveStepsHost, assistantEl);
  } else {
    transcript.appendChild(liveStepsHost);
  }
  return liveStepsHost;
}

function collapseLiveStepsIntoHistory(): void {
  if (!liveStepsHost || state.liveSteps.size === 0) {
    liveStepsHost?.remove();
    liveStepsHost = null;
    state.liveSteps.clear();
    return;
  }
  const steps = [...state.liveSteps.values()];
  const collapsed = buildCollapsedSteps(steps);
  liveStepsHost.replaceWith(collapsed);
  liveStepsHost = null;
  state.liveSteps.clear();
}

function finalizeStreamBadge(): void {
  if (!assistantEl) return;
  setAssistantBadge(assistantEl, {
    model: state.streamModel || state.activeModel,
    effort: state.streamEffort || state.activeEffort || state.thinkingEffort,
    routeReason: state.streamRouteReason,
  });
}

function paintStream(plain: boolean): void {
  const node = ensureAssistant();
  const md = node.querySelector('.md') as HTMLDivElement;
  if (plain) md.textContent = state.streamPlain;
  else {
    try {
      md.innerHTML = marked.parse(state.streamPlain, { async: false }) as string;
    } catch {
      md.textContent = state.streamPlain;
    }
  }
  transcript.scrollTop = transcript.scrollHeight;
}

function scheduleMarkdown(): void {
  if (mdTimer != null) return;
  mdTimer = window.setTimeout(() => {
    mdTimer = undefined;
    paintStream(false);
  }, 120);
}

function renderModelOptions(): void {
  const previous = modelSelect.value || state.manualModel || state.activeModel;
  modelSelect.innerHTML = '';
  if (!state.models.length) {
    const opt = el('option', '', 'Loading models…') as HTMLOptionElement;
    opt.value = '';
    opt.disabled = true;
    modelSelect.appendChild(opt);
    modelSelect.disabled = true;
    renderEffortOptions();
    return;
  }
  modelSelect.disabled = false;
  for (const model of state.models) {
    const opt = el('option', '', model.label || model.id) as HTMLOptionElement;
    opt.value = model.id;
    modelSelect.appendChild(opt);
  }
  const preferred =
    (previous && state.models.some((m) => m.id === previous) && previous) ||
    (state.activeModel && state.models.some((m) => m.id === state.activeModel) && state.activeModel) ||
    state.defaultModelId ||
    state.models[0]?.id ||
    '';
  modelSelect.value = preferred;
  state.manualModel = preferred;
  renderEffortOptions();
}

function renderEffortOptions(): void {
  const model = state.models.find((m) => m.id === modelSelect.value);
  const levels =
    model?.effortLevels?.filter(Boolean).length
      ? model.effortLevels!
      : ['low', 'medium', 'high', 'max'];
  const previous = state.thinkingEffort || state.activeEffort || 'medium';
  effortSelect.innerHTML = '';
  // Empty = account/model default when settings allow it.
  if (!levels.includes('') && previous === '') {
    const def = el('option', '', 'default') as HTMLOptionElement;
    def.value = '';
    effortSelect.appendChild(def);
  }
  for (const level of levels) {
    const opt = el('option', '', level || 'default') as HTMLOptionElement;
    opt.value = level;
    effortSelect.appendChild(opt);
  }
  const values = [...effortSelect.options].map((o) => o.value);
  const next = values.includes(previous)
    ? previous
    : values.includes('medium')
      ? 'medium'
      : values[0] || '';
  effortSelect.value = next;
  state.thinkingEffort = next as ThinkingEffort;
  permSelect.value = state.permissionPreset;
}

function renderChrome(): void {
  const title =
    state.threads.find((t) => t.id === state.activeThreadId)?.title || 'New chat';
  titleEl.textContent = title;
  titleEl.title = title;
  freshPill.classList.toggle('show', state.freshContext);
}

function renderCtxRing(): void {
  const pct = Math.max(0, Math.min(100, state.contextPct ?? 0));
  const r = 8;
  const c = 2 * Math.PI * r;
  const dash = (pct / 100) * c;
  ctxBtn.classList.toggle('warn', pct >= 55 && pct < 85);
  ctxBtn.classList.toggle('hot', pct >= 85);
  ctxBtn.innerHTML = `<svg viewBox="0 0 22 22">
    <circle class="track" cx="11" cy="11" r="${r}" />
    <circle class="value" cx="11" cy="11" r="${r}"
      stroke-dasharray="${dash} ${c}" stroke-dashoffset="0" />
  </svg>`;
  sendBtn.innerHTML = state.running ? ICONS.stop : ICONS.send;
  sendBtn.classList.toggle('stop', state.running);
  sendBtn.title = state.running ? 'Stop' : 'Send';
}

function renderCtxPopover(): void {
  ctxPopover.classList.toggle('open', state.ctxOpen);
  if (!state.ctxOpen) return;
  ctxPopover.innerHTML = '';
  const pctRow = el('div', 'row');
  pctRow.append(el('span', '', 'Context'), el('strong', '', state.contextPct != null ? `${state.contextPct}%` : '—'));
  const costRow = el('div', 'row');
  costRow.append(el('span', '', 'Cost'), el('strong', '', state.cost || '—'));
  const compact = el('button', 'primary-btn', 'Compact') as HTMLButtonElement;
  compact.type = 'button';
  compact.style.width = '100%';
  compact.style.marginTop = '6px';
  compact.addEventListener('click', (e) => {
    e.stopPropagation();
    state.ctxOpen = false;
    renderCtxPopover();
    post({ type: 'session:action', op: 'compact' });
  });
  ctxPopover.append(pctRow, costRow, compact);
}

function renderLiveSteps(): void {
  if (state.liveSteps.size === 0) {
    liveStepsHost?.remove();
    liveStepsHost = null;
    return;
  }
  const host = ensureLiveStepsHost();
  host.innerHTML = '';
  host.classList.toggle('collapsed', !state.liveStepsOpen);

  const toggle = el(
    'button',
    'steps-toggle text-btn muted',
    state.liveStepsOpen
      ? summarizeSteps([...state.liveSteps.values()]) || 'Hide steps'
      : summarizeSteps([...state.liveSteps.values()]) || 'Show steps',
  ) as HTMLButtonElement;
  toggle.type = 'button';
  toggle.addEventListener('click', () => {
    state.liveStepsOpen = !state.liveStepsOpen;
    renderLiveSteps();
  });
  host.appendChild(toggle);

  if (!state.liveStepsOpen) {
    return;
  }

  const body = el('div', 'step-body');
  for (const step of state.liveSteps.values()) {
    body.appendChild(renderStepCard(step));
  }
  host.appendChild(body);
}

function buildCollapsedSteps(steps: StepSummary[]): HTMLDivElement {
  const host = el('div', 'turn-steps collapsed-history') as HTMLDivElement;
  let open = false;
  const summaryText = summarizeSteps(steps) || `${steps.length} steps`;
  const toggle = el('button', 'steps-toggle text-btn muted', summaryText) as HTMLButtonElement;
  toggle.type = 'button';
  const body = el('div', 'step-body');
  body.hidden = true;
  for (const step of steps) {
    body.appendChild(renderStepCard({ ...step, open: false }));
  }
  toggle.addEventListener('click', () => {
    open = !open;
    body.hidden = !open;
    host.classList.toggle('open', open);
  });
  host.append(toggle, body);
  return host;
}

function renderStepCard(step: StepState): HTMLElement {
  const kind: StepKind = step.kind ?? classifyStepKind(step);
  if (kind === 'edit') {
    return renderEditCard(step);
  }
  if (kind === 'read') {
    return renderReadCard(step);
  }
  return renderToolCard(step);
}

function renderToolCard(step: StepState): HTMLElement {
  const card = el('div', `step-card ${step.status}`);
  const summary = el('button', 'step-summary') as HTMLButtonElement;
  summary.type = 'button';
  summary.appendChild(el('span', 'status-dot'));
  summary.appendChild(el('span', 'prompt', '>_'));
  const headline =
    step.command ||
    (step.path ? basename(step.path) : '') ||
    step.label ||
    'Tool';
  summary.appendChild(el('span', 'cmd', headline));
  if (step.status === 'pending_approval') {
    const actionsRow = el('div', 'step-actions');
    const allow = el('button', 'text-btn', 'Allow') as HTMLButtonElement;
    const deny = el('button', 'text-btn muted', 'Deny') as HTMLButtonElement;
    allow.type = 'button';
    deny.type = 'button';
    allow.addEventListener('click', (e) => {
      e.stopPropagation();
      // Optimistic in-place update — remove Allow? immediately.
      step.status = 'running';
      upsertStep(state.liveSteps, step);
      renderLiveSteps();
      post({ type: 'tool:approve', callId: step.callId, decision: 'allow' });
    });
    deny.addEventListener('click', (e) => {
      e.stopPropagation();
      step.status = 'done';
      step.label = `Denied · ${step.command || step.path || step.label}`;
      upsertStep(state.liveSteps, step);
      renderLiveSteps();
      post({ type: 'tool:approve', callId: step.callId, decision: 'deny' });
    });
    actionsRow.append(allow, deny);
    summary.appendChild(actionsRow);
  } else if (step.status === 'running' || step.status === 'done') {
    summary.appendChild(el('span', 'step-badge', step.status === 'done' ? 'done' : 'running'));
  }
  summary.addEventListener('click', () => {
    step.open = !step.open;
    card.classList.toggle('open', !!step.open);
    if (step.command) {
      post({ type: 'terminal:focus', callId: step.callId });
    }
  });
  const previewBits = [step.command, step.path, step.label].filter(
    (v, i, arr) => Boolean(v) && arr.indexOf(v) === i,
  );
  const preview = el('div', 'preview', previewBits.join('\n') || headline);
  card.append(summary, preview);
  if (step.open) card.classList.add('open');
  return card;
}

function renderReadCard(step: StepState): HTMLElement {
  const card = el('div', `read-card ${step.status}`);
  const summary = el('button', 'read-summary') as HTMLButtonElement;
  summary.type = 'button';
  summary.appendChild(el('span', 'status-dot muted-dot'));
  summary.appendChild(el('span', 'read-icon', '◎'));
  summary.appendChild(
    el('span', 'file', `Read ${basename(step.path || step.label)}`),
  );
  summary.addEventListener('click', () => {
    step.open = !step.open;
    card.classList.toggle('open', !!step.open);
  });
  const preview = el('div', 'preview', step.path || step.label);
  card.append(summary, preview);
  if (step.open) card.classList.add('open');
  return card;
}

function renderEditCard(step: StepState): HTMLElement {
  const card = el('div', `edit-card ${step.status}`);
  const summary = el('button', 'edit-summary') as HTMLButtonElement;
  summary.type = 'button';
  summary.appendChild(el('span', 'status-dot'));
  summary.appendChild(el('span', 'file', `Edit ${basename(step.path || step.label)}`));
  const add = step.diffCounts?.additions;
  const del = step.diffCounts?.deletions;
  // Never render +? / -? placeholders — omit counters unless known.
  if (typeof add === 'number' || typeof del === 'number') {
    const stats = el('span', 'stats');
    if (typeof add === 'number') {
      stats.appendChild(el('span', 'add', `+${add}`));
    }
    if (typeof del === 'number') {
      if (stats.childElementCount) stats.appendChild(document.createTextNode(' '));
      stats.appendChild(el('span', 'del', `-${del}`));
    }
    summary.appendChild(stats);
  }
  summary.addEventListener('click', () => {
    step.open = !step.open;
    card.classList.toggle('open', !!step.open);
  });
  const preview = el('div', 'preview', step.path || step.label);
  card.append(summary, preview);
  if (step.open) card.classList.add('open');
  return card;
}

function renderReview(): void {
  reviewDock.innerHTML = '';
  if (!state.review.length) {
    reviewDock.classList.add('hidden');
    reviewDock.classList.remove('open');
    return;
  }
  reviewDock.classList.remove('hidden');
  reviewDock.classList.toggle('open', state.reviewOpen);

  const totals = totalDiff(state.review);
  const bar = el('div', 'review-bar');
  const toggle = el(
    'button',
    'toggle',
    `${state.reviewOpen ? '∨' : '>'} ${state.review.length} File${state.review.length === 1 ? '' : 's'} (+${totals.add} −${totals.del})`,
  ) as HTMLButtonElement;
  toggle.type = 'button';
  toggle.addEventListener('click', () => {
    state.reviewOpen = !state.reviewOpen;
    renderReview();
  });
  const actionsRow = el('div', 'actions');
  const undoAll = el('button', 'text-btn muted', 'Undo All') as HTMLButtonElement;
  undoAll.type = 'button';
  undoAll.addEventListener('click', () => post({ type: 'review:action', op: 'undo' }));
  const keepAll = el('button', 'primary-btn', 'Keep All') as HTMLButtonElement;
  keepAll.type = 'button';
  keepAll.addEventListener('click', () => post({ type: 'review:action', op: 'keep' }));
  actionsRow.append(undoAll, keepAll);
  bar.append(toggle, actionsRow);

  const body = el('div', 'review-body');
  for (const file of state.review) {
    const row = el('div', 'review-row');
    const pathBtn = el('span', 'path', basename(file.path));
    pathBtn.title = file.path;
    pathBtn.addEventListener('click', () =>
      post({ type: 'review:action', op: 'diff', paths: [file.path] }),
    );
    const stats = el('span', 'stats');
    stats.innerHTML = `<span class="add">+${file.additions ?? 0}</span> <span class="del">−${file.deletions ?? 0}</span>`;
    const rowActions = el('div', 'row-actions');
    const keep = iconBtn('Keep', '✓');
    keep.addEventListener('click', () =>
      post({ type: 'review:action', op: 'keep', paths: [file.path] }),
    );
    const undo = iconBtn('Undo', '↩');
    undo.addEventListener('click', () =>
      post({ type: 'review:action', op: 'undo', paths: [file.path] }),
    );
    rowActions.append(keep, undo);
    row.append(pathBtn, stats, rowActions);
    body.appendChild(row);
  }
  reviewDock.append(bar, body);
}

function renderPanels(): void {
  btnHistory.classList.toggle('active', state.historyOpen);
  btnMcp.classList.toggle('active', state.mcpOpen);
  historyPanel.classList.toggle('open', state.historyOpen);
  mcpPanel.classList.toggle('open', state.mcpOpen);
  historyPanel.innerHTML = '';
  mcpPanel.innerHTML = '';

  if (state.historyOpen) {
    const head = el('div', 'panel-head');
    head.appendChild(el('span', '', 'Chats'));
    const close = iconBtn('Close', '✕');
    close.addEventListener('click', () => {
      state.historyOpen = false;
      renderPanels();
    });
    head.appendChild(close);
    historyPanel.appendChild(head);
    const list = el('div', 'panel-list');
    if (!state.threads.length) {
      list.appendChild(el('div', 'panel-empty', 'No chats yet. Click + to start one.'));
    }
    for (const thread of state.threads) {
      const item = el(
        'div',
        `history-item${thread.id === state.activeThreadId ? ' active' : ''}`,
      );
      item.tabIndex = 0;
      item.setAttribute('role', 'button');
      const main = el('div', 'history-main');
      main.appendChild(el('span', 'history-title', thread.title || 'New chat'));
      main.appendChild(el('span', 'history-time', relativeTime(thread.updatedAt)));
      const count = thread.messages.length;
      main.appendChild(
        el('span', 'history-sub', count ? `${count} message${count === 1 ? '' : 's'}` : 'Empty chat'),
      );
      const rowActions = el('div', 'history-actions');
      const rename = iconBtn('Rename', ICONS.rename);
      rename.addEventListener('click', (e) => {
        e.stopPropagation();
        // Host shows InputBox — webview prompt() is unsupported in VS Code.
        post({ type: 'thread:action', op: 'rename', threadId: thread.id });
      });
      const del = iconBtn('Delete', ICONS.trash);
      del.addEventListener('click', (e) => {
        e.stopPropagation();
        // Host shows modal confirm — webview confirm() is unsupported.
        post({ type: 'thread:action', op: 'delete', threadId: thread.id });
      });
      rowActions.append(rename, del);
      item.append(main, rowActions);
      const openThread = () => {
        paintThread(thread);
        state.historyOpen = false;
        renderPanels();
        post({ type: 'session:action', op: 'resume', sessionId: thread.id });
      };
      main.addEventListener('click', openThread);
      item.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          openThread();
        }
      });
      list.appendChild(item);
    }
    historyPanel.appendChild(list);
  }

  if (state.mcpOpen) {
    const head = el('div', 'panel-head');
    head.appendChild(el('span', '', 'MCP'));
    const close = iconBtn('Close', '✕');
    close.addEventListener('click', () => {
      state.mcpOpen = false;
      renderPanels();
    });
    head.appendChild(close);
    mcpPanel.appendChild(head);
    const list = el('div', 'panel-list');
    const actionsRow = el('div', 'mcp-actions');
    const openCfg = el('button', 'text-btn', 'Open config') as HTMLButtonElement;
    const reload = el('button', 'text-btn', 'Reload') as HTMLButtonElement;
    openCfg.type = 'button';
    reload.type = 'button';
    openCfg.addEventListener('click', () => post({ type: 'mcp:action', op: 'openConfig' }));
    reload.addEventListener('click', () => post({ type: 'mcp:action', op: 'reloadSession' }));
    actionsRow.append(openCfg, reload);
    list.appendChild(actionsRow);
    if (!state.mcp.length) {
      list.appendChild(
        el(
          'div',
          'panel-empty',
          'No MCP servers configured yet. Add them in ~/.augment/settings.json, then Reload.',
        ),
      );
    } else {
      for (const server of state.mcp) {
        const row = el('div', 'mcp-row');
        row.append(el('span', '', server.name), el('span', '', server.status));
        list.appendChild(row);
      }
    }
    mcpPanel.appendChild(list);
  }
}

function showBanner(message: string): void {
  bannerHost.innerHTML = '';
  const soft =
    /native session resume failed|ui history is unchanged|started a fresh acp session/i.test(
      message,
    );
  const banner = el('div', soft ? 'banner soft' : 'banner');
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

function insertAtMention(token: string): void {
  const value = textarea.value;
  const at = value.lastIndexOf('@');
  const prefix = at >= 0 ? value.slice(0, at) : value.endsWith(' ') || !value ? value : `${value} `;
  textarea.value = `${prefix}@${token} `;
  autosize();
  closeSuggest();
  textarea.focus();
}

function insertPickedFiles(files: string[]): void {
  if (!files.length) return;
  const chunk = files.map((f) => `@${f}`).join(' ');
  const v = textarea.value;
  textarea.value = v && !/\s$/.test(v) ? `${v} ${chunk} ` : `${v}${chunk} `;
  autosize();
  closeSuggest();
  textarea.focus();
}

function renderSuggest(files: string[]): void {
  // @ menu is files-only (typeahead). No Past Chats / Terminals — those violate
  // display-only threadStore / would inject non-visible context.
  suggest.innerHTML = '';
  if (!files.length) {
    closeSuggest();
    return;
  }
  suggest.classList.add('open');
  const recent = el('div', 'suggest-section');
  recent.appendChild(el('div', 'suggest-label', 'Files'));
  for (const file of files.slice(0, 20)) {
    const item = el('button', 'suggest-item') as HTMLButtonElement;
    item.type = 'button';
    item.appendChild(el('span', 'suggest-text', file));
    item.addEventListener('mousedown', (e) => {
      e.preventDefault();
      insertAtMention(file);
    });
    recent.appendChild(item);
  }
  suggest.appendChild(recent);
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
    case 'step:update': {
      if (msg.turnId && msg.turnId !== state.liveTurnId) {
        state.liveTurnId = msg.turnId;
      }
      const prev = state.liveSteps.get(msg.callId);
      upsertStep(state.liveSteps, {
        callId: msg.callId,
        status: msg.status,
        label: msg.label || prev?.label || 'Tool',
        command: msg.command ?? prev?.command,
        path: msg.path ?? prev?.path,
        kind: msg.kind ?? prev?.kind,
        diffCounts: msg.diffCounts ?? prev?.diffCounts,
      });
      const updated = state.liveSteps.get(msg.callId);
      if (updated && prev?.open) updated.open = prev.open;
      renderLiveSteps();
      break;
    }
    case 'turn:state':
      state.running = msg.status === 'running';
      state.activeModel = msg.activeModel;
      if (msg.activeEffort != null) state.activeEffort = msg.activeEffort as ThinkingEffort;
      if (msg.routeReason != null) state.streamRouteReason = msg.routeReason;
      state.contextPct = msg.contextPct;
      state.cost = msg.cost;
      if (msg.freshContext != null) state.freshContext = msg.freshContext;
      if (msg.status === 'running') {
        state.streamModel = msg.activeModel;
        state.streamEffort = msg.activeEffort || state.thinkingEffort;
      }
      renderChrome();
      renderCtxRing();
      if (msg.status === 'idle') {
        if (state.streamPlain) {
          paintStream(false);
          finalizeStreamBadge();
        }
        collapseLiveStepsIntoHistory();
      }
      break;
    case 'review:files':
      state.review = msg.files;
      if (!msg.files.length) state.reviewOpen = false;
      renderReview();
      break;
    case 'sessions:list':
      break;
    case 'threads:list': {
      const previous = state.activeThreadId;
      state.threads = msg.threads;
      state.activeThreadId = msg.activeThreadId;
      renderPanels();
      renderChrome();
      if (msg.activeThreadId) {
        const active = msg.threads.find((t) => t.id === msg.activeThreadId);
        if (
          active &&
          !state.running &&
          (msg.activeThreadId !== previous ||
            transcript.childElementCount === 0 ||
            transcript.contains(emptyState))
        ) {
          paintThread(active, state.freshContext);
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
      paintThread(msg.thread, msg.freshContext);
      break;
    case 'models:catalog':
      state.models = msg.models;
      state.defaultModelId = msg.defaultModelId;
      if (msg.thinkingEffort != null) state.thinkingEffort = msg.thinkingEffort;
      if (msg.defaultModelId) {
        state.activeModel = msg.defaultModelId;
        state.manualModel = msg.defaultModelId;
      }
      if (msg.permissionPreset) {
        state.permissionPreset = msg.permissionPreset;
        permSelect.value = msg.permissionPreset;
      }
      renderModelOptions();
      break;
    case 'mcp:status':
      state.mcp = msg.servers;
      renderPanels();
      break;
    case 'files:results':
      renderSuggest(msg.files);
      break;
    case 'files:picked':
      insertPickedFiles(msg.files);
      break;
    case 'error:banner':
      showBanner(msg.message);
      break;
    case 'feed:divider':
      appendDivider(msg.text, msg.reason);
      state.freshContext = true;
      renderChrome();
      break;
    default:
      break;
  }
});

function appendDivider(text: string, reason?: string): void {
  hideEmptyState();
  const node = el('div', 'feed-divider');
  node.title = reason || text;
  node.appendChild(el('span', '', text));
  if (reason) {
    node.appendChild(el('small', '', reason));
  }
  transcript.appendChild(node);
  transcript.scrollTop = transcript.scrollHeight;
}

renderModelOptions();
post({ type: 'session:action', op: 'list' });
