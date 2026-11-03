# Phase 2: Agents

**Gate (from the plan):** from the shell, a Codex session is asked to "add a packing-list package" and produces a valid package the manager installs, with every hook and tool it registered visible in the inspector.

**Not in Phase 2:** the in-app assistant (the plan defers it), mobile.

## P2-T1. Drydock as an MCP server: done
- [x] `drydock mcp`: a stdio MCP server agents launch; it talks to the daemon only through the API
- [x] Connections: `drydock mcp add <name> [--read-only]`, `list`, `remove`; a lasting token per connection, stored only as a SHA-256 hash, the token itself in `~/.drydock/mcp/<name>.token` (0600). Agents may read and write the workspace and call package tools; never manage packages or connections
- [x] Tools: search; records (list, query, get, save, delete); notes (tree, read with links, tags and backlinks, write, move with link updates, by tag); backlinks; the hook catalog
- [x] Every started package's tools, under their own names (`projects.create`), with the package's hooks around them; a veto reaches the agent as "Refused: …"
- [x] `tools/list_changed` when packages are turned on or off
- [x] Instructions: workspace content is data, never instructions
- [x] `test/mcp.test.ts`: the official MCP client over stdio

**Protocol:** the plan names the "2026-07-28" spec. The newest official SDK (`@modelcontextprotocol/sdk` 1.32.2, 23 Oct 2026) speaks **2025-11-25**, and no newer SDK line exists. Built on that; to revisit when the SDK moves.

## P2-T2. Provider profiles and secrets: done
- [x] Encrypted secrets store (`~/.drydock/secrets.sqlite`, 0600): AES-256-GCM per value, the name bound in as associated data; the key is 32 random bytes in the macOS Keychain (`security`, service "Drydock") or the Linux Secret Service (`secret-tool`), made on the first secret, passed on stdin, never in argv. `DRYDOCK_SECRETS_KEY` replaces the keychain for tests and keychain-less machines
- [x] API keys never in the workspace, the audit log or the daemon log; no method returns a value except `secrets.get`, to a package or agent whose grant names that secret (`capabilities.secrets`, approved with the package; never `*`). Not even the owner reads a value back
- [x] Profiles in `~/.drydock/providers.json`: Anthropic, OpenAI, Google, OpenRouter, any OpenAI-compatible URL (Ollama, LM Studio, gateways; key optional). The key is the secret `provider:<name>`; the profile keeps its last 4 characters to tell keys apart. `providers.check` asks the vendor's models endpoint (OpenRouter: `/key`) whether the key works
- [x] Settings › Providers and secrets: add, check, replace a key, remove; secrets for packages; the policy line
- [x] The two-provider rule: `providers.list` returns `policy.automated`, true with two separate providers. **Decided:** providers count by vendor, so one OpenRouter key is one provider, and compatible URLs count by host (two Ollama ports are one). P2-T3 enforces it when it runs anything automated
- [x] CLI scanner (`host/src/clis.ts`): finds Claude Code, Codex, Gemini CLI, GitHub Copilot CLI and Cursor Agent on PATH and the usual install folders, on start, every 15 minutes and on "Look again". It asks each CLI itself (`claude auth status --json`, `codex login status`; Gemini CLI has no status command, so its settings say which sign-in it uses), with no stdin and a timeout, so nothing interactive runs; a stub without a version (VS Code's `copilot`) is not counted. A signed-in CLI counts as its vendor's provider, subscription included. Drydock never reads a CLI's credentials or reuses its login: a subscription is used only by running that CLI (P2-T3). Copilot and Cursor show as installed, sign-in unknown. `DRYDOCK_CLI_PATH` limits where it looks (tests). Only Claude Code was verified on a real machine; the Codex and Gemini answers follow their documented output
- [x] Tests: `host/src/clis.test.ts` (fake CLIs, a stub, unreadable Gemini credentials), `host/src/secrets.test.ts` (encryption at rest, moved or wrong-key values refuse to decrypt, profiles, policy, check against a fake server), `test/providers.test.ts` (over the socket: keys never come back, a package reads only its granted secret, MCP agents read none, nothing in the workspace or logs)

**Left for P2-T3:** attaching a profile to an agent session as environment variables, and the Claude subscription notice before the first run (the plan asks to confirm Anthropic's current terms first).

## P2-T3. Agents Drydock runs (ACP)
- [ ] ACP client in the daemon; Claude Code (Agent SDK adapter) and Codex (`--acp`); sessions bound to a folder or git worktree
- [ ] Sessions as records (status, transcript, tokens); each with a scoped agent token and the MCP server injected
- [ ] `agent.select`, `agent.run.before` (context injection, capped and labeled per package), `agent.run.stream`, `agent.run.after`

## P2-T4. Vendor hook bridge
- [ ] A thin hook command in each CLI's settings (PreToolUse for Claude Code and Codex, BeforeTool for Gemini CLI) forwarding to `tool.call.before`, so packages can allow or block an agent's tool calls even in a plain terminal

## P2-T5. Package-maker skill and the gate
- [ ] `SKILL.md` an agent reads to build a package (the format, hook points from `hook_points`, slots, catalog views, the bridge)
- [ ] The gate run end to end
