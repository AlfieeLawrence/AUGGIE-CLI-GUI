# Auggie Local Chat V2 — Status Review & Next Steps

**Audience:** Alfie + Gemini  
**Date:** 2026-12-03  
**Current release:** [v2.0.6](https://github.com/AlfieeLawrence/AUGGIE-CLI-GUI/releases/tag/v2.0.6)  
**Repo:** https://github.com/AlfieeLawrence/AUGGIE-CLI-GUI  
**Local path:** `C:\Users\alfie\Local Documents\auggie-local-chat-v2`  
*(Sibling of the old `augment-codevscode extension` / v0.7.x tree — V2 was intentionally not an in-place wipe.)*

Use this doc to align on what shipped, what is still soft/unverified, and what to do next. Deep specs live in `V2_REBUILD_PLAN.md`, `AGENTS.md`, `TRANSPORT.md`, and `ACCEPTANCE.md`.

---

## 1. One-sentence pitch

A **Copilot/Cursor-style VS Code sidebar** that wraps **Auggie CLI 1.x** via warm ACP (`@augmentcode/auggie-sdk`), without rebuilding an agent harness on top of Auggie.

---

## 2. Why V2 existed

v0.7.14+ drifted into:

- Cosmos / cloud-agent branches  
- Custom prompt assembly  
- History reinject buffers  
- Local `transcript.md`  
- MCP secret merging into VS Code storage  
- Bespoke postgres / browser / PDF tools  

V2 hard rule: **extension owns UI + warm ACP + Keep/Undo review dock**. **Auggie owns** sessions, history, indexing, rules/skills, and MCP.

### Non-negotiable boundaries (still in force)

| Do not | Instead |
| --- | --- |
| Cosmos / `--cloud-agent` | `--no-cloud` only |
| Assemble system prompts from AGENTS.md etc. | User text + `@file` refs only |
| Reinject history into prompts | Native session + UI thread index for display |
| Write/parse `transcript.md` | Auggie native session storage |
| Merge MCP secrets into `globalStorage` | `~/.augment/settings.json` + Reload Session |
| Hardcoded DB/browser/PDF tools | Standard MCP servers |

---

## 3. Architecture (as built)

```text
auggie-local-chat-v2/
├── src/
│   ├── extension.ts           # activate, commands, view registration
│   ├── chatViewProvider.ts    # host ↔ webview bus, turn/session/MCP orchestration
│   ├── acpTransport.ts        # warm Auggie.create ACP, stream, Stop, soft resume
│   ├── sessionService.ts      # thin CLI: session list/stats, mcp list
│   ├── modelCatalog.ts        # live `auggie model list` (no hardcoded IDs)
│   ├── modelRouter.ts         # isolated Auto/manual routing (pre-turn only)
│   ├── threadStore.ts         # UI-only history in workspaceState
│   ├── workspaceReview.ts     # Keep/Undo + @file search
│   ├── sdkPermissionBridge.ts # Allow/Deny → ACP
│   ├── auggiePath.ts / cli.ts # path resolve + process-tree kill
│   └── types.ts               # Host↔Webview discriminated unions
└── webview/
    ├── main.ts                # Copilot-style chrome, history/MCP panels, composer
    └── styles.css
```

**Transport defaults:** SDK `Auggie.create` with `--no-cloud`, `--enable-tool-search`, `--allow-indexing`, permission ask for bash/execute-tool.  
**Remote:** `"extensionKind": ["workspace"]` so CLI/MCP run on the remote host.

**Important 1.x constraint:** Native ACP `--session` resume is **best-effort / often flaky**. UI threads in `workspaceState` are mandatory so the sidebar never goes blank.

---

## 4. Release trail (what we already fixed)

| Version | Fix |
| --- | --- |
| **2.0.0** | Initial V2 scaffold + packaging |
| **2.0.1** | Bundle `@augmentcode/auggie-sdk` into VSIX (`--no-dependencies`) |
| **2.0.2** | ACP “connection closed”: override SDK default `haiku4.5`, validate models, retry stale `--session` |
| **2.0.3–2.0.5** | New Task / Reload races — UI-first reset, await startup, inline chrome, force dispose/respawn |
| **2.0.6** | Copilot-style chrome; history restores UI transcript; soft resume no longer red-banners; quieter MCP |

Install latest VSIX from GitHub Releases → **Developer: Reload Window**.

---

## 5. What works today (expected UX)

### Chat chrome (2.0.6)
- Single icon toolbar: **history**, **MCP**, **+ new**, **reload** (no triple “Auggie” titles)
- View title is **Chat**; activity bar remains **Auggie**
- Floating history panel lists UI threads (title, relative time, message count)
- Selecting a chat paints stored messages immediately, then best-effort native resume
- MCP empty state lives in the MCP panel (Open config / Reload), not the main feed
- Soft native-resume failure → status bar note, **not** a scary red banner

### Turns
- Manual or Auto mode; models from live catalog
- Streamed assistant markdown; step list with Allow/Deny
- Stop path: cancel → watchdog → process-tree kill → respawn
- Composer chips for ctx % / cost; Compact when context is high
- Keep/Undo review dock after file edits

### Persistence model (critical mental model)

| Layer | Role |
| --- | --- |
| **UI thread store** (`threadStore`) | What the user *sees* in History (messages + optional `nativeSessionId`) |
| **Native Auggie session** (`--session`) | What the *agent* remembers across turns — may fail to resume on 1.x |
| **Never** | Reinject UI history into the next prompt |

So: “I can see the old conversation” ≠ “the agent still has that context.” After a soft resume fallback, the UI shows the old chat, but the ACP process is fresh — next turns start without that agent memory unless native resume succeeded.

---

## 6. Known gaps / unverified

From `ACCEPTANCE.md` and runtime experience:

1. **Native session resume spike = SKIP** on the build machine (quota / print-mode timeout). Treat agent-side restore as **unverified** until re-run with quota: `npm run spike:session-resume`.
2. **Soft resume is common** — stale/foreign `--session` closes ACP; we retry fresh. User history UI is preserved; agent context may not be.
3. **Acceptance checklist still mostly unchecked** for Stop, steps, review dock ignore rules, Remote-SSH, mid-session model switch, live ctx/cost accuracy.
4. **Auto router** is still a thin/passthrough-ish layer — Phase 2 “cross-vendor rules” not deeply productized.
5. **No automated UI tests** — ship quality has been manual + rapid VSIX releases.
6. **LICENSE file missing** (vsce warning on package).
7. **Packaging note:** VSIX includes `webview/main.ts` + maps; fine for now, but production packaging could slim maps / exclude `.ts` sources.
8. **Old repo** (`augment-codevscode extension`) is still the v0.7.x world — do not confuse the two when reviewing.

---

## 7. Design decisions worth debating with Gemini

### A. History truth source
Today: UI store for display, native session for agent brain.  
**Options:**
1. Keep dual-layer (current) — honest about 1.x flakiness  
2. Invest harder in making `--session` reliable (spike, Augment bugs, UX that shows “agent context lost”)  
3. Explicit “Continue without agent memory” vs “Retry native resume” when soft fallback happens  

### B. How Copilot-like should chrome get?
2.0.6 is a first pass (icon toolbar + floating panels).  
**Possible next UI:**
- History as a dedicated sub-view / previous-chats list like Copilot Chat  
- Per-thread rename / delete / export (`auggie --export`)  
- Clear badge when UI history ≠ live agent session  
- Collapse Mode/Model into a single compact composer control  

### C. Scope creep risk
Temptation to re-add Cosmos, prompt assembly, or custom tools when MCP/resume feels weak.  
**Proposal:** hold the hard boundaries unless a written exception is agreed — prefer fixing Auggie config / MCP / resume UX over extension-side agent reimplementation.

### D. Model Auto
How aggressive should Auto be (cost vs capability)? Should Auto ever respawn ACP, or only choose among models that can switch live?

### E. Distribution
GitHub VSIX releases work. Marketplace? Signed publisher? Private feed for work machines?

---

## 8. Proposed next steps (discussion menu)

Prioritize together — not a committed roadmap.

### P0 — Trust & clarity
- [ ] Re-run `npm run spike:session-resume` with quota; document real 1.x resume behavior  
- [ ] UI affordance when soft resume happened (“Showing saved chat · agent session is fresh”)  
- [ ] Walk `ACCEPTANCE.md` end-to-end on a real workspace and tick/fail each line  

### P1 — History product
- [ ] Rename / delete threads in history panel  
- [ ] Export thread / open native session folder if Auggie exposes it  
- [ ] Prefer native session list as secondary metadata once spike passes  

### P2 — Composer & polish
- [ ] Tighter Copilot parity (density, empty state, keyboard)  
- [ ] Confirm Stop / steps / review dock against acceptance  
- [ ] Slim VSIX (drop source maps / `.ts` from package if desired)  
- [ ] Add LICENSE  

### P3 — Router & remote
- [ ] Flesh out Auto routing rules against live catalog only  
- [ ] Verify Remote-SSH / Dev Containers path (`extensionKind: workspace`)  

### Explicitly defer (unless requirements change)
- Cosmos / cloud agents  
- Prompt assembly / history reinject  
- Custom postgres/browser tools inside the extension  
- MCP secret vault inside VS Code  

---

## 9. How to review the code quickly

| Topic | Start here |
| --- | --- |
| Scope contract | `AGENTS.md` |
| Full plan | `V2_REBUILD_PLAN.md` |
| ACP details | `TRANSPORT.md`, `src/acpTransport.ts` |
| UI history | `src/threadStore.ts`, `resumeThreadOrSession` in `chatViewProvider.ts` |
| Webview chrome | `webview/main.ts`, `webview/styles.css` |
| Message contract | `src/types.ts` |
| Manual QA | `ACCEPTANCE.md` |

---

## 10. Suggested discussion prompts for Gemini

1. Given 1.x soft resume, is the dual history model the right long-term design, or should we surface “agent context lost” more aggressively?  
2. What is the smallest Copilot-parity UI change that would make History feel trustworthy?  
3. Which acceptance items are true blockers vs nice-to-have before daily driver use?  
4. Where is the line between “thin GUI wrapper” and “we’re rebuilding the agent again”?  
5. What should Auto mode optimize for in a credit-sensitive data-engineering workflow?

---

## 11. Bottom line

**Shipped:** Clean V2 wrapper architecture, public GitHub releases through **2.0.6**, dynamic models, warm ACP, UI thread history that survives soft resume, Copilot-ish chrome pass.  

**Not done:** Proven native session restore, full acceptance pass, richer history product, Auto depth, packaging/license polish.  

**Risk to watch:** Filling 1.x gaps by reintroducing v0.7 harness patterns. Prefer honesty in the UI + Auggie-native ownership over extension-side workarounds.
