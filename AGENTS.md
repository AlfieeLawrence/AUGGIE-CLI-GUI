# Auggie Local Chat V2 — Agent Rules

This repository is a **clean ground-up V2** rebuild of `auggie-local-chat`.
The VS Code extension owns **only** the UI, the warm ACP transport bridge, and the workspace diff/review dock.
**Auggie CLI 1.x** owns sessions, conversation history, workspace indexing, rules, skills, and MCP.

## Hard Scope Boundaries (Non-Negotiable)

Do **not** implement or carry over any of the following from v0.7.14+:

1. **No Cosmos (`--cloud-agent`):** Zero cloud-agent flags, catalog fetches, or split tool-availability branches.
2. **No custom prompt assembly:** Send only the user's message and `@`-file references. Never inject `AGENTS.md`, `copilot-instructions.md`, or intent-gated capability essays from the extension.
3. **No history reinjection:** Never maintain an 8KB/32KB history buffer to replay on model switch or restart. Native Auggie sessions preserve full context across model switches and restarts.
4. **No local `transcript.md` serialization:** Do not write, parse, or clean legacy `transcript.md` files. Auggie's native session storage is the single source of truth.
5. **No MCP secret handling or JSON merging:** Never copy MCP configs, env vars, or headers into VS Code `globalStorage`. Never build a Cursor MCP collector. Auggie manages MCP natively via `~/.augment/settings.json` and workspace configs.
6. **No bespoke hardcoded tools:** Do not build `vscode_test_postgres_connection`, `vscode_browser_*`, or custom PDF export engines. Database and browser access belong in standard MCP servers configured in Auggie; session export uses `auggie --export`.

## Delegation Contract

| Concern | Owner |
| --- | --- |
| Sessions / history / resume / fork / compact | Auggie CLI (`auggie session …`) |
| Workspace indexing | Auggie CLI (`--allow-indexing`) |
| Rules / skills (`AGENTS.md`, `.augment/rules/`) | Auggie CLI (native) |
| MCP connections | Auggie CLI (`auggie mcp list`, `~/.augment/settings.json`) |
| Warm ACP child process, streaming, Stop, approvals | Extension (`acpTransport.ts`) |
| Model selection before a turn | Extension (`modelRouter.ts` only) |
| Keep/Undo review dock + `@file` picker | Extension (`workspaceReview.ts`) |
| Chat UI | Extension (`webview/`) |

## Transport Defaults

Use **`@augmentcode/auggie-sdk` `Auggie.create()`** (ACP agent interface), not a custom stdio JSON-RPC client and not the bare AI SDK provider. See `TRANSPORT.md`.

Effective CLI flags (via SDK + `cliArgs`):

```bash
auggie --acp --no-cloud --workspace-root <workspacePath> --enable-tool-search --allow-indexing
```

`--enable-tool-search` is mandatory by default (avoids billing full MCP tool schemas every turn).

## Session persistence (1.x prerelease)

Wire native session IDs (`session list` / `--session` / `--fork`), **and** keep a UI-only thread index in VS Code `workspaceState` (metadata + visible messages + native `sessionId`) so sidebar history is never blank. Never reinject that index into prompts.

Verify resume with: `npm run spike:session-resume`.

## Model discovery

Do **not** hardcode model IDs in the UI or `modelRouter.ts`. Refresh from `auggie model list --json` (or SDK `listModels`) on startup and validate every router decision against that live list.

## Remote workspaces

`package.json` sets `"extensionKind": ["workspace"]` so Auggie CLI and local MCP run on the remote host under Remote-SSH / Dev Containers.

## Model Router Isolation

`src/modelRouter.ts` is the **only** place that decides which model/effort to use for a turn.
Route **strictly before a turn starts**, never mid-stream.
Transport and webview must depend only on the `ModelRouter` interface — never on vendor-specific heuristics.

## Message Bus

Host ↔ Webview communication uses the typed unions in `src/types.ts` exclusively. Do not invent ad-hoc `postMessage` shapes.
