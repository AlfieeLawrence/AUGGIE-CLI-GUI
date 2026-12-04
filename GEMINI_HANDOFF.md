# Auggie Local Chat V2 — Gemini Handoff (post v2.1.7+)

**Repo:** [AlfieeLawrence/AUGGIE-CLI-GUI](https://github.com/AlfieeLawrence/AUGGIE-CLI-GUI)  
**Package:** `auggie-local-chat` (VS Code extension)  
**Latest intent:** keep V2 hard boundaries while polishing Cursor/Copilot-like UX and fixing session/resume + Change Tracker accuracy.

---

## V2 hard boundaries (do not break)

1. Warm ACP via `@augmentcode/auggie-sdk` with CLI `--no-cloud`
2. **No Cosmos**
3. **No prompt assembly** (user text + `@file` refs only)
4. **No history reinjection** into prompts (UI `threadStore` is display-only)
5. **No `transcript.md`**
6. **No MCP secret merging** / bespoke tool schemas

Auggie owns sessions, indexing, rules, MCP. The extension owns UI + transport + Keep/Undo review.

---

## Architecture map

| Area | Files |
| --- | --- |
| Activate / status bar toggle | `src/extension.ts` |
| Host ↔ webview | `src/chatViewProvider.ts`, `src/types.ts`, `webview/main.ts` |
| ACP transport | `src/acpTransport.ts`, `src/sdkPermissionBridge.ts` |
| Session isolation | `src/sessionFiles.ts`, resume via ACP `session/resume` / `session/load` |
| Model/effort defaults | `src/defaults.ts`, `src/modelCatalog.ts`, `src/modelRouter.ts` |
| Change Tracker | `src/workspaceReview.ts`, `src/reviewTracker.ts` |
| Build | `esbuild.js`, `package.json` scripts `test` / `package` |

---

## Recent fixes (read before changing)

### Sessions (v2.1.6 → v2.1.7)

- **Bleed:** empty `--session *.jsonl` pins made Auggie continue the workspace’s last session while UI looked new.  
  **Fix:** New Chat = no `--session`/`--fork`/`--continue`; bind real ACP UUID to the UI thread.
- **Switch-back blank agent:** resume used process respawn + `session/new`, wiping agent memory (UI still showed history).  
  **Fix:** in-process ACP `session/resume` (then `load`); never overwrite stored UUID on failed resume.
- Model switch: prefer live `session/set_config_option` with value mapping; else `--fork` live UUID.

### Change Tracker / UI polish (in flight for next ship)

- Status bar **toggles** open/close (not open-only).
- Review pending files **per UI thread** (don’t vanish on chat switch).
- Don’t clear Keep/Undo set every turn; ignore Office lock files (`.!…!README.md`); prefer `git show HEAD:` before-image so edits don’t show as `+179 −0` rewrites.
- After tool approve, keep **command/path** in the step row (not bare “Approved”).
- Paperclip → native file picker; `@` is **files-only** typeahead (no Past Chats / Terminals — those would violate display-only `threadStore` / hidden context).
- `sessionFiles.ts` is UUID/path helpers only (empty `.jsonl` pin helpers removed).

---

## Known sharp edges for Gemini

1. **Native resume is still best-effort** on Auggie 1.x — UI history ≠ guaranteed agent memory if `session/resume`/`load` unsupported or UUID lost.
2. **Asking the model to recite history** can paraphrase (“scan” vs “can”); chat panel is source of truth for exact text.
3. **Change Tracker** is FS-watcher based; wholesale rewrites still look large; Office/temp noise must stay ignored.
4. **Secondary Side Bar** docking: open/hide uses auxiliary bar + sidebar toggles — location-specific hide is imperfect in VS Code.
5. Auto routing UI was removed until real Phase 2 lands in `modelRouter.ts` — don’t reintroduce prompt-stuffed Ask/Plan/Debug/Autopilot modes.
6. Permissions = CLI `--permission` presets only (`assisted` / `strict`).

---

## Verify before release

```bash
npm test
npm run package   # vsce package --no-dependencies
```

Manual:

1. New Chat → few turns → switch away → switch back → agent still knows first message.
2. Status bar Auggie toggles panel closed when already open.
3. Edit a tracked file mid-chat → switch chats → pending Change Tracker restores for that chat.
4. Approve a bash tool → step row still shows the command.
5. Paperclip opens file picker; `@` shows file search + context sections.

---

## Product north star

Cursor/Copilot-feel sidebar: honest composer (model · effort · Assisted/Strict), durable per-chat review, readable tool steps, one-click access (status bar / keybinding / editor title), without violating V2 boundaries.
