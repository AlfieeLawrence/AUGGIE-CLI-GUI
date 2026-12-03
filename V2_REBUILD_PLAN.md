# Auggie Local Chat V2 — Ground-Up Rebuild Plan

## 1. Objective & Core Philosophy

Build a **clean, ground-up V2** of the `auggie-local-chat` VS Code extension: a fast, lightweight, credit-efficient **Cursor/Copilot-style GUI wrapper** around the latest **Auggie CLI (`1.x`)**.

The previous version (`0.7.14+`) drifted into rebuilding an agent harness on top of an agent harness (Cosmos cloud branches, manual prompt assembly, history-reinject workarounds, custom MCP merging, and bespoke hardcoded tools). V2 strips all of that out.

**Guiding Rule:** The VS Code extension owns **only** the UI, the warm ACP transport bridge, and the workspace diff/review dock. **Auggie CLI** owns sessions, conversation history, workspace indexing, rules (`AGENTS.md` / `.augment/rules/`), skills, and MCP connections.

### Addendum (Augment 1.x docs)

1. Prefer `@augmentcode/auggie-sdk` **Agent ACP** (`Auggie.create`) over a custom stdio client; never use the bare AI SDK provider route. See `TRANSPORT.md`.
2. Native session resume is best-effort on 1.x prerelease — also keep a UI-only thread index in VS Code storage; verify with `npm run spike:session-resume`.
3. Discover models dynamically (`auggie model list --json` / SDK `listModels`); never hardcode IDs in UI/`modelRouter`.
4. `"extensionKind": ["workspace"]` so CLI/MCP run on the remote host under Remote-SSH / Dev Containers.

---

## 2. Hard Scope Boundaries (Non-Negotiable)

Do **not** implement or carry over any of the following from v0.7.14+:

1. **No Cosmos (`--cloud-agent`):** Zero cloud-agent flags, catalog fetches, or split tool-availability branches.
2. **No custom prompt assembly:** Send only the user's message and `@`-file references. Never inject `AGENTS.md`, `copilot-instructions.md`, or intent-gated capability essays from the extension.
3. **No history reinjection:** Never maintain an 8KB/32KB history buffer to replay on model switch or restart. Native Auggie sessions preserve full context across model switches and restarts.
4. **No local `transcript.md` serialization:** Do not write, parse, or clean legacy `transcript.md` files. Auggie's native session storage is the single source of truth.
5. **No MCP secret handling or JSON merging:** Never copy MCP configs, env vars, or headers into VS Code `globalStorage`. Never build a Cursor MCP collector. Auggie manages MCP natively via `~/.augment/settings.json` and workspace configs.
6. **No bespoke hardcoded tools:** Do not build `vscode_test_postgres_connection`, `vscode_browser_*`, or custom PDF export engines. Database and browser access belong in standard MCP servers configured in Auggie; session export uses `auggie --export`.

---

## 3. Target Architecture (5 Host Modules + Webview)

Scaffold a clean TypeScript VS Code extension with the following layout:

```text
auggie-local-chat-v2/
├── package.json              # VS Code extension manifest, commands, views, settings
├── tsconfig.json
├── AGENTS.md                 # Project rules enforcing Section 2 boundaries
├── src/
│   ├── extension.ts          # Activation, sidebar WebviewViewProvider, typed message bus
│   ├── acpTransport.ts       # Warm `auggie --acp` child process, JSON-RPC, streaming, approvals, Stop
│   ├── sessionService.ts     # Thin CLI wrapper: session list/stats/resume/new/fork/compact, mcp list
│   ├── modelRouter.ts        # Isolated Auto-routing layer (Phase 1 stub; Phase 2 cross-vendor rules)
│   ├── workspaceReview.ts    # Keep/Undo diff tracker, data-engineering ignore rules, @file picker
│   └── types.ts              # Shared Host <-> Webview message union & state types
└── webview/                  # Transplanted Cursor/Copilot-style UI (HTML/CSS/JS or React bundle)
```

---

## 4. Module-by-Module Specification

### 4.1 `acpTransport.ts` — Warm ACP Bridge
* **Spawn command:**
  ```bash
  auggie --acp --workspace-root <workspacePath> --enable-tool-search --allow-indexing
  ```
  *(Note: `--enable-tool-search` is mandatory by default to avoid billing full MCP tool schemas on every turn.)*
* **Process group management:** Spawn with `detached: true` (on macOS/Linux) so the extension can cleanly terminate the entire child tree.
* **Streaming:** Forward text deltas immediately to the webview as `stream:chunk`.
* **Human-readable Steps:** ACP often emits a generic tool title first (`bash` / `Tool call`) and sends `rawInput` later. Emit `step:update` whenever `toolCallUpdate` arrives so the UI updates the step label in place to the actual command or file path.
* **Tool approvals:** Surface live ACP approval requests to the webview (`Allow` / `Deny`) so SQL queries, migrations, and shell commands are reviewed before execution.
* **Bulletproof Stop:**
  1. Send ACP cancel for the active turn.
  2. Start a 2-second watchdog timer.
  3. If the turn has not exited cleanly within 2s, send `SIGTERM` to the entire process group (`process.kill(-pid, 'SIGTERM')`), escalating to `SIGKILL` after 1s, then respawn a clean warm ACP process attached to the same native session ID.
  4. Always transition UI state back to `idle`—never leave the composer stuck in "Turn already in progress."

### 4.2 `sessionService.ts` — Native Sessions & MCP Status
* **Session List:** Run `auggie session list --json` in the workspace root to populate the History/Task switcher.
* **Session Lifecycle:** Support `New Task`, `Resume` (by native session ID), `Fork`, and `/compact`.
* **Credit & Context Meter:** Poll `auggie session stats <sessionId>` after each turn to display live context usage (`%`) and real credit/cost burn in the composer bar. Show a subtle `/compact` suggestion when context exceeds 55%.
* **MCP Drawer (Read-Only + Reload):**
  * Query `auggie mcp list` to show configured/active servers.
  * **Never** display `0 servers` as "healthy"—show an explicit empty/unconfigured state.
  * Provide two actions: **Open MCP Config** (`~/.augment/settings.json`) and **Reload Session** (restarts the warm ACP process so config changes take effect).

### 4.3 `modelRouter.ts` — Isolated Cross-Vendor Auto Layer
Keep routing strictly decoupled so cross-vendor Auto (flipping between Claude/Gemini and GPT) can be plugged in later without touching `acpTransport.ts` or `webview/`.

**Core Rule:** Route **strictly before a turn starts**, never mid-stream.

```ts
export interface TurnRouteRequest {
  prompt: string;
  attachedFiles: string[];
  currentModel: string;
  selectedMode: 'manual' | 'auto';
  manualModel?: string;
  contextPercent: number;
}

export interface TurnRouteDecision {
  model: string;
  thinking?: 'low' | 'medium' | 'high' | 'max';
  reason?: string; // e.g., "Auto → Gemini 3.1 Pro"
}

export interface ModelRouter {
  resolveBeforeTurn(req: TurnRouteRequest): TurnRouteDecision;
}
```

* **Phase 1 (V2 Launch):** Implement `PassthroughModelRouter` returning `{ model: req.manualModel ?? defaultModel }`. Keep the `Auto` toggle wired in the UI and state contract, defaulting to passthrough until Phase 2 rules are added.
* **Phase 2 (Future):** Implement cross-vendor routing heuristics inside `modelRouter.ts` only. If `decision.model !== currentModel`, switch the active ACP session model once *before* sending the prompt.

### 4.4 `workspaceReview.ts` — Keep/Undo Dock & `@file` Picker
* Track workspace file edits made during a turn to power the Keep/Undo review dock and inline VS Code diff viewer.
* **Data-Engineering Ignore Defaults (baked in):**
  * `.venv/**`, `**/site-packages/**`, `**/__pycache__/**`, `.tmp*`, `**/.pytest_cache/**`
  * `*.parquet`, `*.csv`, `*.duckdb`, `*.sqlite`, `*.db`, `data/**`, `logs/**`
* **Ephemeral file filtering:** Omit files created and deleted within the same turn.
* **`@file` picker:** Provide fast workspace file search (respecting `.gitignore` + ignore defaults) for `@`-mentions in the composer.

### 4.5 `webview/` — Transplanted Cursor/Copilot-Style UI
Transplant only the clean, working UI components from the existing repo (no Cosmos tabs, no legacy transcript parsers):
* **Streaming performance:** Plain-text paint on each `stream:chunk` with coalesced Markdown rendering every ~120ms (never re-parse full Markdown per token).
* **Steps UI:** Collapsible step list showing live status and human-readable command/path labels. Clicking a shell step opens/focuses a VS Code terminal named **Auggie** (without re-running the command).
* **Review Dock:** Expandable Keep/Undo file list capped at `max-height: 50vh` with an internal scrollbar.
* **Composer Bar:** Multi-line input, `@file` autocomplete, Model/Effort picker + Auto toggle, live context `%` + cost indicator, one-click **New Task** and `/compact`, and a reactive **Send / Stop (■)** button.

---

## 5. Typed Host ↔ Webview Message Contract (`types.ts`)

| Direction | `type` | Payload |
| --- | --- | --- |
| **Webview → Host** | `turn:send` | `{ text: string; attachedFiles: string[]; mode: 'manual' \| 'auto'; manualModel?: string }` |
| | `turn:stop` | `{}` |
| | `tool:approve` | `{ callId: string; decision: 'allow' \| 'deny' }` |
| | `session:action` | `{ op: 'list' \| 'new' \| 'resume' \| 'fork' \| 'compact'; sessionId?: string }` |
| | `review:action` | `{ op: 'keep' \| 'undo' \| 'diff'; paths?: string[] }` |
| | `mcp:action` | `{ op: 'refresh' \| 'openConfig' \| 'reloadSession' }` |
| | `files:search` | `{ query: string }` |
| **Host → Webview** | `stream:chunk` | `{ turnId: string; delta: string }` |
| | `step:update` | `{ callId: string; status: 'running' \| 'done' \| 'error' \| 'pending_approval'; label: string; command?: string; path?: string }` |
| | `turn:state` | `{ status: 'idle' \| 'running'; activeModel: string; routeReason?: string; contextPct?: number; cost?: string }` |
| | `review:files` | `{ files: Array<{ path: string; status: 'added' \| 'modified' \| 'deleted' }> }` |
| | `sessions:list` | `{ activeSessionId?: string; sessions: Array<{ id: string; title: string; updatedAt: string }> }` |
| | `mcp:status` | `{ servers: Array<{ name: string; status: string }> }` |
| | `files:results` | `{ files: string[] }` |
| | `error:banner` | `{ message: string; recoverable: boolean }` |

---

## 6. Step-by-Step Build Phases

1. **Phase 1 — Clean Scaffold & Guardrails:** Initialize fresh VS Code extension (`package.json`, `tsconfig.json`, `AGENTS.md` with Section 2 rules, `src/types.ts`). Verify `npm run compile` succeeds cleanly.
2. **Phase 2 — Transport & Sessions:** Implement `acpTransport.ts` (warm `auggie --acp`, streaming, `toolCallUpdate`, approvals, process-group Stop) and `sessionService.ts` (`session list --json`, `session stats`, `mcp list`).
3. **Phase 3 — Router & Workspace Review:** Implement `modelRouter.ts` (Phase 1 passthrough interface) and `workspaceReview.ts` (diff tracking, data-engineering ignore list, ephemeral file filtering, `@file` search).
4. **Phase 4 — UI Transplant & Wiring:** Transplant the Cursor/Copilot-style webview UI into `webview/`, wire it exclusively to `types.ts` messages, and verify coalesced markdown streaming + 50vh scrollable review dock.
5. **Phase 5 — Verification & Packaging:** Run the Acceptance Checklist below and package `.vsix`.

---

## 7. Acceptance Criteria Checklist

- [ ] **Zero legacy bloat:** No Cosmos code, no `assemblePrompt`, no `transcript.md` read/write, no plaintext MCP secrets in `globalStorage`.
- [ ] **Fast & credit-efficient:** `--enable-tool-search` is active by default; zero extra system-prompt stuffing per turn; live context `%` and cost display accurately.
- [ ] **Native session resume:** Closing and reopening VS Code or switching tasks resumes the exact native Auggie session with full history intact.
- [ ] **Model switching works cleanly:** Switching models mid-session retains full conversation context without restarting or losing history.
- [ ] **Bulletproof Stop:** Clicking Stop (■) during a hung `bash`, Python script, or `psql` command terminates the process group within 3 seconds and returns the composer to `idle`.
- [ ] **Readable Steps & smooth streaming:** Steps update from generic labels to actual commands/paths; streaming stays smooth without per-token Markdown lag.
- [ ] **Clean Data-Engineering Review Dock:** `.venv`, caches, `.parquet`, `.csv`, `.duckdb`, and same-turn create→delete files never pollute the Keep/Undo dock; dock scrolls internally at 50vh.
- [ ] **Honest MCP Drawer:** Displays real `auggie mcp list` output, never shows `0` servers as healthy, and Reload Session cleanly applies config edits.