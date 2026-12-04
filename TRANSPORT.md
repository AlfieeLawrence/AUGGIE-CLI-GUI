# Transport decision (Augment 1.x)

## Choice: `@augmentcode/auggie-sdk` Agent ACP interface

We use **`Auggie.create()`** (local ACP agent over stdio), **not** the bare AI SDK provider (`AugmentLanguageModel` / `generateText` / `streamText`).

| Capability | SDK ACP (`Auggie`) | Status in V2 |
| --- | --- | --- |
| Streaming | `onSessionUpdate` → `agent_message_chunk` / tool updates | ✅ `acpTransport.ts` |
| Turn cancel | `client.cancel()` | ✅ + process-tree Stop watchdog |
| Tool approvals | `requestPermission` via `sdkPermissionBridge` patch | ✅ Allow/Deny in UI |
| Mid-session model switch | Live `session/set_config_option` using advertised `model` / `thought_level` configIds; else `--fork` the live ACP UUID (never silent) | ✅ before-turn only |
| New Chat isolation | Spawn with **no** `--session`/`--fork`/`--continue`; bind the new ACP UUID to the UI thread. Never pass empty pin files (they made Auggie continue the workspace's last session) | ✅ |
| Shell task terminals | Prefer ACP client `terminal/*` when advertised; else buffer `tool_call_update` output into a clickable Pseudoterminal | ✅ |
| ACP diagnostics | VS Code Output Channel `Auggie ACP` (initialize / session/new / set_config_option / respawn) | ✅ |
| Workspace tools / indexing | `allowIndexing`, `--enable-tool-search`, `--no-cloud` | ✅ |

### Why not raw `auggie --acp` JSON-RPC?

The SDK already launches `auggie --acp`, speaks ACP, and exposes the surface we need. A custom stdio client would duplicate that without benefit.

### Why not the AI SDK provider route?

The provider talks to Augment’s HTTP chat API only — no local workspace tools, MCP, indexing, or ACP permissions. Wrong product for this extension.

### Session recovery caveat (1.x prerelease)

Native session IDs are still wired (`--session` / `--fork` + `auggie session list`). Because recovery is not guaranteed on Auggie 1.2.x, V2 also keeps a **UI-only thread index** in VS Code `workspaceState` (visible messages + metadata + native `sessionId`). That index is never reinjected into prompts.
