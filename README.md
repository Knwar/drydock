# Drydock

Local workspace software with no central hub. It starts as a notes vault (Markdown files, folders, links, tags, a graph, like Obsidian) and grows by packages: every module, Projects and Board included, is a package you can turn on or off, and packages extend each other through hooks and UI slots. Coding agents connect over MCP: `drydock mcp add claude-code` (Phase 2, in progress).

A headless daemon holds all the logic; the desktop app, the browser and other clients talk to it over a JSON-RPC API.

**Status:** Phase 0 done; Phase 1 done except packaged, signed builds. How modules work as packages: `docs/base-system.md`. The API: `docs/api.md`.

## Run it

```bash
npm install
node bin/drydock.js init ~/Documents/Drydock
node bin/drydock.js start
node bin/drydock.js status
npm run build                 # the web shell, then open http://127.0.0.1:7800/app/
npm run desktop               # or the desktop app
node bin/drydock.js service install   # optional: start with your computer
node bin/drydock.js mcp add claude-code   # connect an agent; it prints the line to add Drydock to it
node bin/drydock.js hooks install claude  # optional: packages may allow or block its tool calls, even in a plain terminal
```

API keys go in Settings › Providers and secrets: Anthropic, OpenAI, Google, OpenRouter, or any OpenAI-compatible URL (Ollama, LM Studio). They are encrypted in `~/.drydock/secrets.sqlite` with a key in the macOS Keychain (the Secret Service on Linux), never in the workspace. Agent CLIs you are signed in to (Claude Code, Codex, Gemini CLI) are picked up automatically and count too, subscriptions included. Anything automated needs two separate providers; with one, Drydock is interactive only.

```bash
```

`npm link` puts `drydock` on your PATH.

## Develop

Needs Node 22 or newer.

```bash
npm install
npm test
npm run typecheck
```

## License

Apache-2.0. See `LICENSE`.
