# Auggie Local Chat V2

Fast, credit-efficient Cursor/Copilot-style GUI wrapper for **Auggie CLI 1.x**.

The extension owns only the UI, warm ACP transport, and Keep/Undo review dock.
Auggie owns sessions, history, workspace indexing, rules, skills, and MCP.

See `V2_REBUILD_PLAN.md` and `AGENTS.md` for architecture and hard scope boundaries.

## Develop

```bash
npm install
npm run compile
```

Then launch **Run Auggie Local Chat V2** from the VS Code debugger (open this folder as the workspace), or:

```bash
npm run package
```

## Requirements

- Node 22+
- VS Code 1.100+
- `npm install -g @augmentcode/auggie` and `auggie login`
