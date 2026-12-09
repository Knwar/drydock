# Drydock API

The daemon is the only thing that holds logic. Every client (the CLI, the web shell, Electron, a mobile app, agents, package code) uses this API and nothing else. The machine-readable spec is `sdk/schemas/` (regenerate with `npm run schemas`); this page is the overview.

## Transport

- The daemon listens on `127.0.0.1` only (default port 7800; `drydock start --port N` changes and remembers it). The running daemon's address is in `~/.drydock/daemon.json`.
- **HTTP:** `POST /rpc` with one JSON-RPC 2.0 request as the body. Batches are not supported.
- **WebSocket:** `/ws`. Send JSON-RPC requests as messages; responses come back the same way. Call `subscribe` (optionally `{ "collections": ["tasks"] }`) to receive notifications:
  ```json
  { "jsonrpc": "2.0", "method": "entity.changed", "params": { "op": "save", "collection": "tasks", "id": "t1", "hash": "…" } }
  ```
  You only receive changes to collections you may read. Each notification carries `params.cursor`; `events.since { cursor }` replays what you missed (or says `reset`).
- **Session handshake:** `GET /session` from Drydock's own web app sets an HttpOnly session cookie. Other clients use a bearer token.
- **The web shell:** `GET /app/`, served by the daemon (build it with `npm run build`).
- **Package UI files:** `GET /pkg/<name>/ui/<file>`, from a started package's `ui/` folder only, served with a sandbox policy for iframe views (opaque origin, no network).

Every request passes the request gate first: the `Host` header must name this machine, and a browser request must come from Drydock's own origin with a JSON body.

- **Remote hostnames** (off by default; `docs/remote-plan.md`): names a tunnel you run reaches Drydock at. Under them only `POST /rpc`, `/ws`, `GET /ping` and `GET /pair` answer, and only a paired device's token counts.

## Callers

| Caller | How it proves itself | May do |
| --- | --- | --- |
| user | session cookie (web app) | everything |
| local | `Authorization: Bearer <~/.drydock/token>` (CLI, your scripts) | everything |
| package | a token minted when the package activates | what its `capabilities` grant |
| agent | a token minted per session (Phase 2), or an MCP connection's lasting token (`drydock mcp add`) | what its grant names: read and write the library and call package tools (read-only connections: read) |
| a package's view | the user's session plus `x-drydock-package: <name>` (the shell sends it for catalog and iframe views) | that package's grant: it only ever lowers what the call may do |
| device | a token given once at pairing (`devices.pair`), `dev_…` | a fixed list of methods (Home, its decisions, chat), as the user; nothing else (`docs/remote-plan.md`) |

Each method's access level is `public`, `granted` (any caller with a token; the method checks the grant) or `owner` (user or local only). Every call is appended to `<library>/.drydock/log/audit-YYYY-MM-DD.jsonl` with the caller, method, target and outcome.

## Methods

The machine-readable list, with every parameter and result, is `sdk/schemas/methods/`.

**Daemon and entities**

| Method | Access | What it does |
| --- | --- | --- |
| `daemon.status` | granted | version, host API, library, pid, uptime |
| `entities.get` | granted | one entity or null |
| `entities.list` | granted | a collection's entities, newest first |
| `entities.query` | granted | entities whose props equal every given value |
| `entities.backlinks` | granted | entities that link here (wiki-links, relations) among those the caller may read |
| `entities.save` | granted | create or change an entity; runs `entity.save.before` filters, then schema validation |
| `entities.delete` | granted | delete; runs `entity.delete.before` filters |
| `collections.list` | granted | collections the caller may read, with schemas |
| `collections.define` | owner | create or replace a collection schema |
| `search` | granted | full-text search over what the caller may read |

`entities.save` takes `{ collection, id?, props, body?, ifHash? }`. Leave out `id` to have one made (for notes, from `props.title`). `ifHash: null` means "only if it does not exist"; a hash means "only if it has not changed since I read it". Only notes may have an id with folders in it.

**Notes (the vault)**

| Method | Access | What it does |
| --- | --- | --- |
| `notes.tree` | granted | every folder and note, for a file tree |
| `notes.resolve` | granted | the note a `[[Name]]` means: the exact path, else the shortest path with that name |
| `notes.move` | granted | rename or move a note; links to it in other notes are rewritten |
| `notes.mkdir` / `notes.rmdir` | granted | make a folder; remove an empty one |
| `notes.graph` | granted | every note and the links between them (notes linked but not made yet are marked missing) |
| `notes.tags` / `notes.tagged` | granted | every tag with its count; the notes with a tag (nested tags included) |

**Hooks, tools and events**

| Method | Access | What it does |
| --- | --- | --- |
| `hooks.list` | granted | every hook point (the core's and those enabled packages provide), with payload JSON Schemas |
| `hooks.filter` / `hooks.emit` / `hooks.stream` | granted | fire a point your package provides: run its filters, queue an event, push a stream item. Only the provider may |
| `tools.list` | granted | the package tools the caller may call, with input schemas |
| `tools.check` | owner | the vendor hook bridge: run `tool.call.before` for a tool call an agent CLI is about to make; `{ allow, reason, package }` |
| `tools.call` | granted | call a package tool; runs `tool.call.before`, emits `tool.call.after` |
| `hooks.registered` | owner | registered handlers with call counts, timeouts, vetoes, errors, p50/p95 |
| `events.deadLetters` / `events.retry` | owner | events whose delivery failed 5 times; put one back in the queue |
| `quarantine.list` | owner | files edited outside Drydock that were set aside, and why |

**Packages, UI and themes**

| Method | Access | What it does |
| --- | --- | --- |
| `packages.list` | granted | installed packages: on or off, running, error, requirements, dependents |
| `packages.check` | granted | check a package folder without installing it: `{ ok, problems, name, hooks, provides, tools, ui }` |
| `packages.install` | owner | from a folder path or a git URL; it starts off |
| `packages.enable` | owner | turn on, approving its capabilities. Refused (Conflict, `data.needs`) while a package it requires is off |
| `packages.disable` | owner | turn off; data stays. Refused (Conflict, `data.dependents`) while others need it, unless `cascade: true` |
| `packages.upgrade` | owner | from its source (or a new one), running its migrations; rolled back on failure |
| `packages.uninstall` | owner | remove it; its collections are archived. Refused while others need it |
| `ui.contributions` | granted | every UI slot and what started packages placed in it |
| `ui.catalog` | granted | a package's catalog view (validated JSON) |
| `profiles.save` / `.get` / `.delete` | owner | agents: settings, soul (Agents/<Name>/SOUL.md), memory, learnings, what they are told and what it costs |
| `profiles.models` | owner | the models an engine offers (asked of it, no prompt) |
| `profiles.decide` / `.pin` / `.compact` / `.undoCompact` | owner | keep or turn down what an agent proposed; pin a learning; compact; undo |
| `profiles.me` / `.propose` | granted | for a session running as an agent: which one; propose a memory or learning (the MCP tools `remember` and `learn`) |
| `skills.status` / `.scan` | owner | where skills are looked for, the last scan, Cisco's scanner; scan now. Records are in the `skills` collection |
| `skills.approve` / `.setEnabled` / `.file` | owner | approve a skill's current files; turn the user's own skills off and on; read one of its files |
| `skills.stage` / `.install` / `.discard` | owner | fetch and check skills before installing; install the ones picked |
| `skills.deepScan` / `.review` | owner | Cisco's skill-scanner on a skill; an AI review by an agent run without tools |
| `themes.list` / `themes.use` | granted / owner | theme packages, and which one is in use |
| `connections.list` / `.create` / `.revoke` | owner | outside agents connected over MCP; create returns the token once |
| `providers.list` / `.save` / `.delete` | owner | model providers (anthropic, openai, google, openrouter, compatible URL) and the provider policy (`providers.setPolicy`: require two for automated runs, off by default); `save` takes the key, nothing returns it |
| `providers.check` | owner | ask the provider to list its models with the stored key |
| `providers.scan` | owner | look for agent CLIs (Claude Code, Codex, Gemini CLI, Copilot CLI, Cursor Agent) and whether they are signed in; also on start and every 15 minutes. `providers.list` returns the last result |
| `agents.options` / `agents.setDefault` | owner | every agent × sign-in, which can run, and the default |
| `agents.usage` | owner | an agent option's model and plan windows (Claude Code: 5-hour and weekly, read through the Agent SDK with no prompt, cached 5 minutes; `fresh` reads now); the default option unless `option` names one |
| `agents.run` | granted | start a session (owner; packages and agents need `spawnAgents` and the two-provider rule) |
| `agents.prompt` / `.cancel` / `.close` | granted | the next prompt, stop a turn, end a session (its starter or the owner) |
| `agents.permit` | owner | answer a permission the agent asked for |
| `agents.transcript` | granted | a session's transcript and what it waits on (needs read on `sessions`); live: the `agent.update` notification |
| `secrets.list` / `.set` / `.delete` | owner | secrets by name; values are never returned |
| `secrets.get` | granted | a secret's value, only to a package or agent whose grant names it (`capabilities.secrets`); not even the owner reads a value back |
| `changes.get` / `.diff` / `.file` | owner | a change set (items, versions, comments); a file's or held record's diff (`since: base` or `comment`); an image from the card's branch |
| `changes.comment` / `.approve` / `.reject` / `.undo` / `.undoAuto` | owner | send a card back to its worker; approve (merge the branch, apply held edits) one card or a phase; turn down; undo an approval, or a note an agent made at once |
| `changes.submit` / `.review` | agent | a worker on a card submits its work; the card's reviewer approves it for the user or sends it back |
| `workspaces.create` | owner | start a workspace: name, what it is, and a folder (`existing`, `new`, or `clone` from a git link); git set up unless `git: false`; runs `workspace.create.before`, emits `.after` |
| `workspaces.update` / `.archive` | owner | rename or describe it; archive it (`workspace.archive.before` may veto) |
| `workspaces.folder` / `.setFolder` / `.setRemote` | owner | its folder (there or not, git branch, remote); give it a folder or point it at where its folder moved (its records move in); set its git remote. Drydock never pushes |
| `workspaces.state` / `.send` | owner | a workspace's phase, Brief, PM and verticals; say something in it (to its PM unless `to` names another agent), answered in its thread |
| `workspaces.setBrief` / `.approveBrief` | owner | change the Brief; approve it (the first phase ends, the PM proposes the team) |
| `workspaces.decideMember` / `.decideVertical` / `.setVerticals` | owner | add or turn down a proposed member (without `index`: all still proposed); a proposed vertical; set the verticals |
| `pm.writeBrief` / `.submitBrief` / `.proposeMembers` / `.proposeVertical` / `.proposeTeam` | agent | a workspace's PM only: its MCP tools `write_brief`, `submit_brief`, `propose_members`, `propose_vertical`, `propose_team` (a vertical's team with a team lead) |
| `packages.post` | package | a package with the `post` capability posts in a workspace's, team's or card's thread (text or its own card kind); `wake` wakes whoever leads there |
| `home.proposeWorkspace` | agent | the main agent only (MCP `propose_workspace`): a "New workspace" card in its conversation |
| `workspaces.startProposed` / `.declineProposed` | owner | start a proposed workspace as filled in on its card (its context goes to the PM), or turn it down |
| `fs.list` / `fs.mkdir` | owner | the folder browser: folders in a folder (marked git and workspace), and making one |
| `subscribe` | granted | WebSocket only: live notifications (below) |

## Notifications (WebSocket)

After `subscribe` (optionally `{ "collections": ["tasks"] }`):

- `entity.changed` `{ op, collection, id, hash }`: an entity was saved or deleted, by anyone, including edits made on disk. Only for collections you may read.
- `agent.update` `{ session }`: a session's transcript grew or what it waits on changed; read it with `agents.transcript`. Only if you may read `sessions`.
- `library.changed` (no params): packages, collections, schemas, UI contributions or the theme may have changed. Reload what you show.

## Errors

Standard JSON-RPC codes, plus:

| Code | Meaning |
| --- | --- |
| -32001 | Unauthorized: no valid token |
| -32002 | Forbidden: the caller's grant does not cover this |
| -32003 | Not found |
| -32004 | Vetoed: a filter refused. `data` is `{ code, message, package }` |
| -32005 | Schema violation: `data.errors` lists each problem |
| -32006 | Conflict: `ifHash` did not match, the target exists, or a package dependency is in the way (`data.needs` / `data.dependents`) |

## Entities on disk

| Kind | Path | Content |
| --- | --- | --- |
| note | `notes/<folders…>/<name>.md` | optional YAML frontmatter (props) + Markdown body; `[[wiki-links]]`, `#tags`. Hidden folders (`.obsidian`, `.trash`) are skipped, so the folder also works as an Obsidian vault |
| record | `collections/<name>/<id>.json` | a JSON object; validated against `collections/<name>/schema.json` when there is one |

An entity's id is its file name without the extension; a note's id includes its folders (`Projects/Plan`). Edits made on disk by any tool are picked up, indexed and turned into `entity.save.after` / `entity.delete.after` events. A record an outside edit breaks is moved to `.drydock/quarantine/` with a `.error.txt` beside it. A note with broken frontmatter stays and is read as plain text.

A workspace with a folder keeps what belongs to it (records whose scope is in it: its cards, posts, assignments, change sets) in `<folder>/.drydock/collections/`; their paths read `@<workspace>/collections/…`. The workspace record itself, sessions and agents stay in the library. While a folder is missing, its records stay in the index untouched.

## Packages

How packages work (the manifest, hooks they use and provide, UI slots, catalog and iframe views, the bridge, dependencies) is in `docs/base-system.md`; `packages/board` is a complete example. In short, a package's main module default-exports `{ hooks, tools }`, and hook handlers receive:

- **filters** (`*.before`, `agent.select`): `(payload, ctx)`; return nothing, `{ value }` or `{ veto: { code, message } }`. `ctx.host` can only read. 200 ms timeout by default (`timeout_ms` up to 2000).
- **events** (`*.after`): `(event, ctx)` where `event = { id, point, payload, attempt }`. Throw to be retried (backoff from 2 s, 5 attempts, then the dead-letter list). Use `event.id` to dedupe: delivery is at least once.
- **streams** (`*.stream`): `(item, ctx)`. A handler that falls 100 items behind is dropped.

`ctx.host` calls this API with the package's own token, so its capabilities apply; in event handlers and tools it can also fire the package's own points (`ctx.host.hooks.filter / emit / stream`) and read the secrets its capabilities name (`await ctx.host.secret('github-token')`).
