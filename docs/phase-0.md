# Phase 0: Foundation

**Gate:** a test package with no UI hooks `entity.save.before`, vetoes a bad record, and survives a daemon restart with its queued events delivered. The test talks to the daemon only over its socket.

**Status:** done. The gate test is `test/gate-0.test.ts`.

**Changed since:** the built-in `boards/` were removed (2026-11-03); the Board is now a package inside Projects. Notes gained folders, tags and a graph. See `docs/base-system.md`.

**Not in Phase 0:** web UI, Electron, the package manager UI, git install, migrations, MCP, ACP, connectors, secrets.

## T0. Repo and tooling
- [x] `git init` (local only), `.gitignore`, Apache-2.0 `LICENSE`, `README.md`, `PORTING.md`, `CLAUDE.md`
- [x] npm workspaces: `sdk/`, `host/`, `ext-host/` (+ `test-packages/`, not an npm workspace)
- [x] Strict TypeScript ESM; `node:test` + tsx; `npm test`, `npm run typecheck`

## T1. SDK: the protocol as the product
- [x] zod definitions: entity model, JSON-RPC envelope, error codes, token grants, package manifest, hook payloads
- [x] `npm run schemas` exports them to `sdk/schemas/*.json`

## T2. Workspace setup
- [x] `~/.drydock/config.json` pointer; layout (`notes/`, `collections/`, `boards/`, `packages/`, `.drydock/`) and `workspace.yaml`
- [x] Path containment

## T3. Entity store
- [x] Notes (Markdown + YAML frontmatter), records (one JSON per file), boards (one JSON per board)
- [x] Collection `schema.json`: text/number/date/select/relation/file, required fields, validation
- [x] Atomic writes; wiki-links and relations resolved into `links`
- [x] Quarantine for invalid files edited from outside

## T4. SQLite index
- [x] Entities, links, FTS5, outbox, deliveries/dead-letter (the audit log is JSONL in `.drydock/log/`, so deleting the index never loses it)
- [x] Full rebuild from disk; incremental update by content hash
- [x] Verify: delete, rebuild, identical index

## T5. Change feed
- [x] Recursive watch, debounce, diff against index, emit `entity.changed`
- [x] Own writes vs outside edits
- [x] Catch-up on start

## T6. Daemon and API
- [x] Request gate (ported)
- [x] Scoped tokens: user, local, package, agent; grants and time-to-live (ported, reworked)
- [x] Loopback HTTP + WebSocket; JSON-RPC 2.0 at `POST /rpc` and over WebSocket
- [x] Schema validation and audit log of every call
- [x] Methods: `entities.get/list/query/save/delete`, `collections.*`, `search`, `hooks.list`, `daemon.status`

## T7. Hook bus
- [x] Filters: priority, tie by package id, 200 ms default (2 s max), typed veto, read-only context, skip and log on timeout or throw
- [x] Events: outbox in the same transaction as the change, backoff, dead-letter after 5, event ids
- [x] Streams: bounded buffer, drop slow subscribers
- [x] Entity pipeline wired; the remaining catalog points declared

## T8. Package loading (minimal)
- [x] `package.yaml` validation: `hostApi` range, trust, capabilities, activation
- [x] Load from `packages/`, enabled via `workspace.yaml`

## T9. Extension host
- [x] Child process, JSON-RPC over a pipe, a token per package
- [x] Lazy activation
- [x] `host` API checked against grants
- [x] Restart with backoff on crash; the daemon stays up

## T10. `hooks.list()`
- [x] Catalog at runtime: point, kind, `since`, JSON Schema (16 points; the plan says 15 but lists 16)

## T11. Headless CLI
- [x] `drydock start | stop | status | logs`, `drydock daemon` (foreground)

## T12. Gate test and docs
- [x] Gate test over the wire; extension-host crash test
- [x] `docs/api.md`; `PORTING.md` current
