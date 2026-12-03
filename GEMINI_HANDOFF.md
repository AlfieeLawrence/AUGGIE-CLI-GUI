# Auggie Local Chat V2 — Gemini Handoff

**Audience:** Gemini (review + next-steps discussion with Alfie)  
**Date:** 2026-12-03  
**Current release:** [v2.1.1](https://github.com/AlfieeLawrence/AUGGIE-CLI-GUI/releases/tag/v2.1.1)  
**Repo:** https://github.com/AlfieeLawrence/AUGGIE-CLI-GUI  
**Local path:** `C:\Users\alfie\Local Documents\auggie-local-chat-v2`  
*(Sibling of legacy `augment-codevscode extension` / v0.7.x — do not confuse the two.)*

Earlier status doc: `GEMINI_REVIEW.md` (written at v2.0.6). This handoff supersedes it for current product state.

---

## 1. Pitch

A **Cursor/Copilot-style VS Code sidebar** wrapping **Auggie CLI 1.x** via warm ACP (`@augmentcode/auggie-sdk`, `--no-cloud`). Extension owns UI + transport + Keep/Undo Change Tracker. Auggie owns sessions, indexing, rules/skills, MCP.

---

## 2. Hard boundaries (unchanged — non-negotiable)

| Forbidden | Instead |
| --- | --- |
| Cosmos / `--cloud-agent` | `--no-cloud` only |
| Custom prompt assembly | User text + `@file` only |
| History reinjection into prompts | UI thread store for *display*; native `--session` for agent memory (best-effort) |
| Local `transcript.md` | Auggie native session storage |
| MCP secret merging into VS Code storage | `~/.augment/settings.json` + Reload |
| Bespoke DB/browser/PDF tools | Standard MCP servers |

---

## 3. Release trail (compressed)

| Version | What landed |
| --- | --- |
| 2.0.0–2.0.5 | Scaffold, SDK bundle, ACP closed fixes, New/Reload races |
| **2.0.6** | Copilot chrome pass; UI history restore; soft resume no red banner |
| **2.1.0** | Cursor-style feed + unified composer + Change Tracker dock + LICENSE + slim VSIX (~827 KB) |
| **2.1.1** | History rename/delete via host dialogs; full-size resizable history/MCP panels; **effort** pill; clearer Manual/Auto labels |

Install latest VSIX → **Developer: Reload Window**.

---

## 4. What the UI is now (v2.1.1)

### Header
- Truncated active chat title + optional muted **Fresh context** pill (soft native resume)
- Icons: History, MCP, New, Reload
- VS Code view-title New/Reload duplicates removed (single chrome)

### History / MCP
- Full-sidebar overlay panels that resize with the view
- History: rename + delete (host `showInputBox` / modal confirm — webview `prompt`/`confirm` **do not work**)
- Selecting a chat paints UI transcript immediately, then best-effort `--session` resume

### Feed
- Assistant: unboxed markdown on canvas
- User: 1px-bordered card with copy / revert-to-input
- Tools: collapsible `>_ command` cards; file edits as compact path cards
- Long URLs / banners: `overflow-wrap: anywhere`

### Composer (one card)
- Auto-growing input: `Plan, Build, @ for context`
- Pills:
  - **Manual model** — user picks model (may ACP-respawn if live switch fails)
  - **Auto (keep live)** — stay on current live session model; **no ACP respawn**
  - **Effort** — `low | medium | high | max` (from model catalog `effortLevels` when present)
- Context ring (hover/click → % / cost / Compact), `@` attach, circular Send/Stop

### Change Tracker
- Dock flush above composer when tracked files exist
- Collapsed: `N Files (+X −Y)` + Undo All / Keep All
- Expanded (~40vh): per-file Keep / Undo / open `vscode.diff`
- Core logic in `src/reviewTracker.ts`; VS Code watcher wrapper in `src/workspaceReview.ts`
- Unit tests: `npm test` (6/6) — create/edit/delete, undo, same-turn create→delete suppress, ignore rules

### Packaging
- `LICENSE` (MIT)
- VSIX excludes `.ts` / `.map`; ships `dist/extension.js`, `dist/webview.js`, `webview/styles.css`, icon

---

## 5. Critical mental model (still true)

| Layer | Role |
| --- | --- |
| **UI thread store** (`threadStore` / `workspaceState`) | What History *shows* (messages + optional `nativeSessionId`) |
| **Native Auggie session** (`--session`) | What the *agent* remembers — flaky on 1.x |
| **Never** | Reinject UI history into the next prompt |

**Fresh context** pill = UI history visible, agent ACP session started fresh.

---

## 6. Live QA still owed (Alfie’s testing machine)

From `ACCEPTANCE.md` — do **not** add offline mocks:

- [ ] `npm run spike:session-resume` with quota  
- [ ] Soft resume → Fresh context pill + UI history intact  
- [ ] History rename / delete end-to-end  
- [ ] Hard Stop during hung bash → idle ≤ ~3s  
- [ ] Mid-session manual model switch  
- [ ] Live ctx % / cost after turns  
- [ ] Change Tracker Keep / Undo / Keep All / Undo All / diff  
- [ ] Effort actually applied on turn (live config or respawn path)  
- [ ] Remote-SSH / Dev Containers (`extensionKind: ["workspace"]`)

---

## 7. Known product tensions (please advise)

### A. Manual vs Auto is still thin
Today Auto ≈ “keep current live model.” It is **not** a sophisticated cross-vendor router yet (`PassthroughModelRouter`).  
**Question:** Keep this naming, rename further, or collapse to Model + Effort only until real Auto rules exist?

### B. Soft resume honesty
We show **Fresh context** but the chat transcript still looks continuous.  
**Question:** Is that enough, or should sending the next message after soft resume require an explicit “Continue with fresh agent” affordance?

### C. Effort UX
Effort is a pill next to Mode/Model. Crowded on narrow sidebars.  
**Question:** Prefer chips, a single “Model · effort” control, or settings-only default + per-turn override?

### D. Change Tracker fidelity
Pre-edit snapshots use git `HEAD` when the watcher fires after the write. Untracked new files / binary / ignored paths are handled, but line counts are best-effort LCS.  
**Question:** Good enough for v2.1 daily use, or invest in stronger before-snapshots?

### E. Scope creep risk
1.x resume pain tempts rebuilding v0.7 harness pieces. Boundaries above must hold unless we write an explicit exception.

---

## 8. Suggested next steps (discussion menu)

### P0 — Trust after install
1. Alfie runs live `ACCEPTANCE.md` on quota machine; file concrete failures  
2. Confirm rename/delete/effort/panel resize feel correct in 2.1.1  
3. Re-run session-resume spike; document real 1.x behavior

### P1 — Product clarity
1. Decide Auto destiny (real router vs remove)  
2. Soft-resume messaging / continue affordance  
3. History polish (pin, search, export via `auggie --export`)

### P2 — Depth
1. Auto routing rules (still isolated in `modelRouter.ts` only)  
2. Stronger Change Tracker snapshots  
3. Slimmer composer density / keyboard parity with Cursor

### Explicitly defer
Cosmos, prompt assembly, history reinject, MCP secret vault, custom postgres/browser tools inside the extension.

---

## 9. Code map for review

| Concern | Files |
| --- | --- |
| Scope contract | `AGENTS.md`, `V2_REBUILD_PLAN.md` |
| ACP / soft resume / live model | `src/acpTransport.ts` |
| Host orchestration | `src/chatViewProvider.ts` |
| UI history | `src/threadStore.ts` |
| Router + Auto constraint | `src/modelRouter.ts` |
| Change Tracker | `src/reviewTracker.ts`, `src/workspaceReview.ts`, `src/reviewTracker.test.ts` |
| Webview UI | `webview/main.ts`, `webview/styles.css` |
| Message contract | `src/types.ts` |
| Manual QA | `ACCEPTANCE.md` |

---

## 10. Prompts for Gemini

1. Given Auto is still passthrough, should we simplify the composer to **Model + Effort** only until real Auto exists?  
2. What’s the smallest honest UX for soft resume so users don’t think the agent still has the old context?  
3. Which acceptance items are blockers before daily-driver use vs nice-to-have?  
4. Any Change Tracker design you’d change before more UI polish?  
5. Where is the line between “thin GUI wrapper” and “we’re rebuilding the agent again” for this repo?

---

## 11. Bottom line

**Shipped through 2.1.1:** Cursor-ish chrome, unified composer with Mode/Model/Effort, full history panel with working rename/delete, Change Tracker + tests, slim licensed VSIX, soft-resume honesty pill.  

**Not done:** Proven native session restore, full live acceptance pass, real Auto routing, deeper history product.  

**Ask of Gemini:** Critique 2.1.1 UX decisions (especially Manual/Auto/Effort and Fresh context), prioritize the P0–P2 menu, and flag any boundary violations or missing acceptance risks before the next increment.
