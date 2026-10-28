# Phase 0: Foundation

**Gate:** a test package with no UI hooks `entity.save.before`, vetoes a bad record, and survives a daemon restart with its queued events delivered. The test talks to the daemon only over its socket.

**Not in Phase 0:** web UI, Electron, the package manager UI, git install, migrations, MCP, ACP, connectors, secrets.

## T0. Repo and tooling
- [x] `git init` (local only), `.gitignore`, Apache-2.0 `LICENSE`, `README.md`, `PORTING.md`, `CLAUDE.md`
- [x] npm workspaces: `sdk/`, `host/`, `ext-host/` (+ `test-packages/`, not an npm workspace)
- [x] Strict TypeScript ESM; `node:test` + tsx; `npm test`, `npm run typecheck`

## T1. SDK: the protocol as the product
- [ ] zod definitions: entity model, JSON-RPC envelope, error codes, token grants, package manifest, hook payloads
- [ ] `npm run schemas` exports them to `sdk/schemas/*.json`

## T2. Workspace setup
- [ ] `~/.drydock/config.json` pointer; layout (`notes/`, `collections/`, `boards/`, `packages/`, `.drydock/`) and `workspace.yaml`
- [ ] Path containment

## T3. Entity store
- [ ] Notes (Markdown + YAML frontmatter), records (one JSON per file), boards (one JSON per board)
- [ ] Collection `schema.json`: text/number/date/select/relation/file, required fields, validation
- [ ] Atomic writes; wiki-links and relations resolved into `links`
- [ ] Quarantine for invalid files edited from outside

## T4. SQLite index
- [ ] Entities, links, FTS5, outbox, deliveries/dead-letter, audit log
- [ ] Full rebuild from disk; incremental update by content hash
- [ ] Verify: delete, rebuild, identical index

## T5. Change feed
- [ ] Recursive watch, debounce, diff against index, emit `entity.changed`
- [ ] Own writes vs outside edits
- [ ] Catch-up on start

## T6. Daemon and API
- [x] Request gate (ported)
- [x] Scoped tokens: user, local, package, agent; grants and time-to-live (ported, reworked)
- [ ] Loopback HTTP + WebSocket; JSON-RPC 2.0 at `POST /rpc` and over WebSocket
- [ ] Schema validation and audit log of every call
- [ ] Methods: `entities.get/list/query/save/delete`, `collections.*`, `search`, `hooks.list`, `daemon.status`

## T7. Hook bus
- [ ] Filters: priority, tie by package id, 200 ms default (2 s max), typed veto, read-only context, skip and log on timeout or throw
- [ ] Events: outbox in the same transaction as the change, backoff, dead-letter after 5, event ids
- [ ] Streams: bounded buffer, drop slow subscribers
- [ ] Entity pipeline wired; the remaining catalog points declared

## T8. Package loading (minimal)
- [ ] `package.yaml` validation: `hostApi` range, trust, capabilities, activation
- [ ] Load from `packages/`, enabled via `workspace.yaml`

## T9. Extension host
- [ ] Child process, JSON-RPC over a pipe, a token per package
- [ ] Lazy activation
- [ ] `host` API checked against grants
- [ ] Restart with backoff on crash; the daemon stays up

## T10. `hooks.list()`
- [ ] Catalog at runtime: point, kind, `since`, JSON Schema (16 points; the plan says 15 but lists 16)

## T11. Headless CLI
- [ ] `drydock start | stop | status | logs`, `drydock daemon` (foreground)

## T12. Gate test and docs
- [ ] Gate test over the wire; extension-host crash test
- [ ] `docs/api.md`; `PORTING.md` current
