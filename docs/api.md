# Drydock API

The daemon is the only thing that holds logic. Every client (the CLI, the web shell, Electron, a mobile app, agents, package code) uses this API and nothing else. The machine-readable spec is `sdk/schemas/` (regenerate with `npm run schemas`); this page is the overview.

## Transport

- The daemon listens on `127.0.0.1` only (default port 7800; `drydock start --port N` changes and remembers it). The running daemon's address is in `~/.drydock/daemon.json`.
- **HTTP:** `POST /rpc` with one JSON-RPC 2.0 request as the body. Batches are not supported.
- **WebSocket:** `/ws`. Send JSON-RPC requests as messages; responses come back the same way. Call `subscribe` (optionally `{ "collections": ["tasks"] }`) to receive notifications:
  ```json
  { "jsonrpc": "2.0", "method": "entity.changed", "params": { "op": "save", "collection": "tasks", "id": "t1", "hash": "…" } }
  ```
  You only receive changes to collections you may read.
- **Session handshake:** `GET /session` from Drydock's own web app sets an HttpOnly session cookie. Other clients use a bearer token.

Every request passes the request gate first: the `Host` header must name this machine, and a browser request must come from Drydock's own origin with a JSON body.

## Callers

| Caller | How it proves itself | May do |
| --- | --- | --- |
| user | session cookie (web app) | everything |
| local | `Authorization: Bearer <~/.drydock/token>` (CLI, your scripts) | everything |
| package | a token minted when the package activates | what its `capabilities` grant |
| agent | a token minted per session (Phase 2) | what its grant names, until it expires |

Each method's access level is `public`, `granted` (any caller with a token; the method checks the grant) or `owner` (user or local only). Every call is appended to `<workspace>/.drydock/log/audit-YYYY-MM-DD.jsonl` with the caller, method, target and outcome.

## Methods

| Method | Access | What it does |
| --- | --- | --- |
| `daemon.status` | granted | version, host API, workspace, pid, uptime |
| `entities.get` | granted | one entity or null |
| `entities.list` | granted | a collection's entities, newest first |
| `entities.query` | granted | entities whose props equal every given value |
| `entities.save` | granted | create or change an entity; runs `entity.save.before` filters, then schema validation |
| `entities.delete` | granted | delete; runs `entity.delete.before` filters |
| `collections.list` | granted | collections the caller may read, with schemas |
| `collections.define` | owner | create or replace a collection schema |
| `search` | granted | full-text search over what the caller may read |
| `hooks.list` | granted | the hook catalog with payload JSON Schemas |
| `hooks.registered` | owner | registered handlers with call counts, timeouts, vetoes, errors, p50/p95 |
| `events.deadLetters` | owner | events whose delivery failed 5 times |
| `events.retry` | owner | put a dead-lettered delivery back in the queue |
| `packages.list` | granted | installed packages: enabled, active, load error |
| `subscribe` | granted | WebSocket only: live `entity.changed` notifications |

`entities.save` takes `{ collection, id?, props, body?, ifHash? }`. Leave out `id` to have one made (from `props.title` for notes). `ifHash: null` means "only if it does not exist"; a hash means "only if it has not changed since I read it".

## Errors

Standard JSON-RPC codes, plus:

| Code | Meaning |
| --- | --- |
| -32001 | Unauthorized: no valid token |
| -32002 | Forbidden: the caller's grant does not cover this |
| -32003 | Not found |
| -32004 | Vetoed: a filter refused. `data` is `{ code, message, package }` |
| -32005 | Schema violation: `data.errors` lists each problem |
| -32006 | Conflict: `ifHash` did not match |

## Entities on disk

| Kind | Path | Content |
| --- | --- | --- |
| note | `notes/<id>.md` | optional YAML frontmatter (props) + Markdown body; `[[wiki-links]]` |
| board | `boards/<id>.json` | a JSON object |
| record | `collections/<name>/<id>.json` | a JSON object; validated against `collections/<name>/schema.json` when there is one |

An entity's id is its file name without the extension. Edits made on disk by any tool are picked up, indexed and turned into `entity.save.after` / `entity.delete.after` events. A record or board an outside edit breaks is moved to `.drydock/quarantine/` with a `.error.txt` beside it. A note with broken frontmatter stays and is read as plain text.

## Packages

A package is a folder in `packages/` with a `package.yaml` (schema: `sdk/schemas/package-manifest.json`), enabled in `workspace.yaml`. Its main module default-exports `{ hooks, tools }`. Hook handlers receive:

- **filters** (`*.before`, `agent.select`): `(payload, ctx)`; return nothing, `{ value }` or `{ veto: { code, message } }`. `ctx.host` can only read. 200 ms timeout by default (`timeout_ms` up to 2000).
- **events** (`*.after`): `(event, ctx)` where `event = { id, point, payload, attempt }`. Throw to be retried (backoff from 2 s, 5 attempts, then the dead-letter list). Use `event.id` to dedupe: delivery is at least once.
- **streams** (`*.stream`): `(item, ctx)`. A handler that falls 100 items behind is dropped.

`ctx.host` calls this API with the package's own token, so its capabilities apply. See `test-packages/guard` for a complete example.

A second notification, `workspace.changed` (no params), says packages, collections, schemas, UI contributions or the theme may have changed (a package was installed, enabled, disabled, upgraded or removed, or a schema file was edited). Reload what you show.
