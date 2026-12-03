# V2 Acceptance Checklist

Manual verification after `npm run compile` / F5:

- [ ] **Zero legacy bloat:** No Cosmos flags/UI, no `assemblePrompt`, no `transcript.md`, no MCP secrets in `globalStorage`.
- [ ] **Fast & credit-efficient:** `--enable-tool-search` on by default; user message + `@file` refs only; live ctx `%` / cost in composer.
- [ ] **UI thread history:** Sidebar history stays populated from VS Code `workspaceState` even if native resume fails.
- [ ] **Native session resume (best-effort):** History drawer → resume attempts `--session`; verify with `npm run spike:session-resume` when the account has quota.
- [ ] **Dynamic models:** Composer model list comes from live `auggie model list --json` (no hardcoded IDs).
- [ ] **Model switching:** Manual model change mid-session uses live ACP config / native `--session` respawn (no history reinject).
- [ ] **Bulletproof Stop:** Stop during hung bash returns composer to idle within ~3s.
- [ ] **Readable Steps:** Generic tool labels update to command/path; shell step click focuses **Auggie** terminal.
- [ ] **Change Tracker:** Collapsed `N Files (+X −Y)` bar above composer; expand for per-file Keep/Undo + `vscode.diff`; ignores `.venv`, caches, parquet/csv/duckdb, same-turn create→delete; max-height ~40vh scroll. Unit tests: `npm test`.
- [ ] **Fresh context pill:** Soft native resume shows muted `Fresh context` in the header while UI history remains.
- [ ] **Composer card:** Unified Mode/Model pills + context ring + Send/Stop; Auto never respawns ACP for model switches.
- [ ] **Honest MCP Drawer:** Empty list shows unconfigured copy (never “0 healthy”); Open Config + Reload Session work.
- [ ] **Remote:** With Remote-SSH/Dev Containers, extension runs as `workspace` kind (CLI/MCP on remote host).

## Spike note (auggie 1.2.3)

`npm run spike:session-resume` exited **SKIP** on the build machine (print-mode turn timed out / account usage limits). Treat native ACP/session restore as **unverified** until re-run with quota; UI thread index is mandatory.
