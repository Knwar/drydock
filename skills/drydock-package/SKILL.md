---
name: drydock-package
description: "Build a Drydock package (a module the user can switch on and off): its package.yaml, collections, hook handlers, its own hook points, UI in the sidebar, pages and commands, and tools. Use when asked to add a feature, module or package to Drydock."
---

# Building a Drydock package

Drydock is local library software. Everything beyond notes is a **package**: a folder with a `package.yaml` that declares what it owns, which hooks it handles, what it adds to the UI, and what it may touch. The user installs it, approves what it asks for, and can switch it off at any time. You write the folder; **you cannot install it.** The user does that in Settings › Packages.

`example/reading-list/` next to this file is a complete, working package. Copy its shape.

## How to work

1. **Look before you design.** Call the `hook_points` tool for every hook point there is (the core's and those packages provide). Call `list_collections` for the collections that exist. Do not reuse another package's collection names.
2. **Write the package in its own folder.** Use the folder the user named. If they named none, use `drafts/<name>/` in the folder you work in. Never write into the library's `packages/` folder: Drydock keeps installed copies there.
3. **Check it** with `check_package` (the absolute path of the folder). Fix every problem it lists, then check again until it says `ok: true`. It checks everything except running your code.
4. **Hand it over:** tell the user the folder's path, and that they install it in Settings › Packages (paste the path, Install, then Approve and turn on). Say what it will ask permission for.

## The folder

```
<name>/
  package.yaml        required: the manifest
  src/index.ts        the code (main): hook handlers and tools; TypeScript or JavaScript
  schema/<c>.json     one per collection it owns; also JSON Schemas for tool arguments
  hooks/<p>.json      JSON Schema of the payload of each hook point it provides
  ui/<v>.json         catalog views; ui/<v>.html for iframe views
  skills/<s>/SKILL.md agent skills it ships (the Agent Skills spec)
```

## package.yaml

```yaml
name: reading-list            # lowercase letters, digits and -; also the prefix of its tools, hook points and slots
version: 0.1.0                # semver
description: Books to read.
hostApi: ">=0.1 <1"           # always this, for now
main: src/index.ts            # the default; may be left out

requires:                     # other packages it needs, with version ranges (it cannot be on while they are off)
  board: ">=0.5 <1"           # leave out when it needs none; workspaces are built in, not a package

collections:                  # the data it owns
  - schema/books.json

capabilities:                 # what it may touch; the user approves this; ask for no more than it needs
  collections: { read: [books, workspaces], write: [books] }   # writing implies reading; never write another package's data
  secrets: [goodreads-token]  # only if it must; the user sets the value in Settings
  # spawnAgents: true         # only if it starts agent sessions
  # post: true                # only if it posts in workspaces' and cards' threads (ctx.host.post)
  # processes: true           # only if it runs commands in workspaces' folders or shows a preview (ctx.host.processes, ctx.host.previews)

tools:                        # functions its code exposes, named <package>.<tool>; the UI and agents call them
  - name: reading-list.finish
    description: Mark a book read.
    schema: schema/finish-args.json   # JSON Schema of its arguments (optional, but agents need it)
    # ask: false              # agents use it without asking the user each time: only for a tool that reads, or only proposes what the user then approves
    # ask: outside            # or: agents on a workspace use it without asking when the call is about that workspace (its workspace argument); never for the user's decisions
    # records: { book: books }  # with ask: outside, the arguments that name a record: it must be in the agent's workspace
    # timeout_s: 600          # a long tool (a build): up to 3600 s; report with ctx.progress, stop when ctx.signal aborts

hooks:                        # handlers on hook points: the core's, or a required package's
  - point: entity.save.before
    priority: 100             # lower runs first (default 100)

provides:                     # extension points for other packages
  hooks:
    - point: reading-list.book.finish.before   # <package>.<name>; .before = filter, .after = event, .stream = stream
      kind: filter
      description: Before a book is marked read. Change the rating, or veto.
      payload: hooks/finish.json
    - point: reading-list.book.finish.after
      kind: event
      description: A book was marked read.
      payload: hooks/finish.json
  slots:
    - id: reading-list.book.panels           # <package>.<name>
      accepts: view                          # link | view | command
      description: A panel on a book's page. The view gets context.book.

skills:                       # agent skills it ships: folders holding a SKILL.md (name matching the folder, a description saying when to use it)
  - skills/book-reviewer      # checked before it is turned on: a skill that breaks the spec or is flagged high risk keeps it off; agents read it with the skill tool

ui:                           # what it places into slots; ids unique within the package
  - slot: shell.sidebar
    id: nav
    label: Reading list
    page: list                # one of its own shell.pages ids, or "<package>/<id>"
    action: { type: navigate, page: new }    # optional + button beside the link
  - slot: shell.pages
    id: list
    view: { kind: catalog, source: ui/list.json }
  - slot: shell.commands
    id: add-book
    label: Add a book
    action: { type: navigate, page: new }
```

## Collections

`schema/books.json`:

```json
{ "name": "books", "title": "Books",
  "fields": {
    "title":  { "type": "text", "required": true, "description": "Title" },
    "status": { "type": "select", "options": ["to-read", "reading", "read"], "required": true },
    "rating": { "type": "number" },
    "workspace": { "type": "relation", "collection": "workspaces" } } }
```

Field types: `text`, `number`, `date` (YYYY-MM-DD), `select` (with `options`), `relation` (with `collection`), `file`, `boolean`; `multiple: true` holds a list. Each record is a JSON file on disk; saves that break the schema are refused. `notes` and `sessions` are reserved.

## The code

`src/index.ts` default-exports plain objects. Import nothing from Drydock: everything comes in through `ctx`.

```ts
export default {
  hooks: {
    // filter (*.before, agent.select): return nothing (no change), { value: changedPayload }, or { veto: { code, message } }
    'entity.save.before'(payload, ctx) {
      if (payload.input.collection !== 'books') return;   // filters see every save: return early for others
      return { value: { ...payload, input: { ...payload.input, props: { status: 'to-read', ...payload.input.props } } } };
    },
    // event (*.after): event = { id, point, payload, attempt }; throw to be retried; dedupe on event.id
    async 'reading-list.book.finish.after'(event, ctx) {},
  },
  tools: {
    // keyed by the tool's name without the package prefix ("finish" for reading-list.finish)
    async finish(args, ctx) { return { ok: true }; },
  },
};
```

`ctx.host`, checked against the package's capabilities:

| | Filters and streams | Events and tools |
| --- | --- | --- |
| `get(collection, id)`, `list(collection, {limit, offset})`, `query(collection, where, {limit})`, `search(q)` | yes | yes |
| `save({ collection, id?, props, body?, ifHash? })`, `delete(collection, id)` | no | yes |
| `hooks.filter(point, payload)`, `hooks.emit(point, payload)`, `hooks.stream(point, payload)` (its own points only) | no | yes |
| `secret(name)` (only names in `capabilities.secrets`) | no | yes |
| `post({ scope, text?, summary?, card?: { kind, data }, wake? })` (capability `post`): in a workspace's, team's or card's thread; `wake` also wakes whoever leads there | no | yes |
| `processes.run({ workspace, command, cwd?, env?, stdin? }, onLine?)`, `processes.start(…)` (`keep: true` outlives the call), `read(id, from)`, `stop(id)`, `list()` (capability `processes`): argv, no shell, in the workspace's folder; the command guard checks each one, and what it would ask about runs only in a tool call the user made | no | yes |
| `previews.set(workspace, port)`, `previews.remove(workspace)` (capability `processes`): show what listens on a loopback port at `http://<workspace>.localhost:<port>/` | no | yes |
| `files.list(workspace, path)`, `files.read(workspace, path)` (capability `processes`): a workspace's files, never ones that hold keys | no | yes |
| `secrets.put(name, value)`, `remove(name)`, `names(prefix)` (capability `secretSpace`): write-only secrets under `<space>:`, used as `{{secret:<name>}}` in commands' env and stdin and in requests | no | yes |
| `request({ method, url, headers, body, auth, capture, redact })` (capability `domains`): HTTP with keys filled in by the daemon, only to the listed domains | no | yes |
| `call(tool, args)`: a tool of a package that fills one of its slots; `contributions(slot)`; `cancel(call)`; `running(call)`; `standing.grant/revoke` | no | yes |

Also `ctx.package` (its name) and `ctx.log(message, data?)`. A tool also gets `ctx.call` (its call's id), `ctx.signal` (aborts when the call is cancelled or runs out of time) and `ctx.progress(message, data?)` (sent to whoever follows the call). A tool also gets `ctx.caller`: `{ kind }` (user, local, package, agent), and for an agent its `profile`, `name`, `scope`, `role`, `workspace`, and `pm` (whether it is that workspace's PM). Check it when only some callers may use a tool. Records are `{ id, collection, props, body, hash, updatedAt, links }`.

Rules: a filter has 200 ms (`timeout_ms` up to 2000 on the hook entry) and cannot write. An event may arrive more than once: make handlers safe to repeat. A tool that changes something should run its own `.before` filter (and stop on a veto), then emit its `.after` event, so other packages can join in (see the example's `finish`).

## Hook points

Call `hook_points` for the live list, with payload schemas. The core's:

| Point | Kind | Payload |
| --- | --- | --- |
| `entity.save.before` / `.after` | filter / event | `{ input: { collection, id, props, body }, previous, caller }` / `{ entity, previous, caller }` |
| `entity.delete.before` / `.after` | filter / event | `{ entity, caller }` |
| `tool.call.before` / `.after` | filter / event | `{ tool, args, caller }`; includes agent CLIs' own tools (Bash, Edit…), with `caller.id` like `claude-code:<session>` |
| `agent.select` | filter | `{ task, candidates, chosen }`: set `chosen` to pick the agent |
| `agent.run.before` | filter | `{ session, prompt, context }`: append `{ source, text }` to `context` (capped at 4000 characters per package) |
| `agent.run.stream` / `agent.run.after` | stream / event | progress / `{ session, agent, ok }` |
| `view.render.*`, `command.run.*`, `package.install.after`, `package.upgrade.before` | | see `hook_points` |

A package may hook the core's points, its own, and those of packages it `requires`.

## UI

Slots the core provides:

| Slot | Takes | Needs |
| --- | --- | --- |
| `shell.sidebar` | a link | `label`, `page`; optional `icon`, `action` (+ button) and `list` (items under it); an app in the app rail |
| `shell.pages` | a view | `view`; shown at `#/p/<package>/<id>` |
| `shell.commands` | a command in ⌘K | `label`, `action` |
| `shell.settings` | a view | `view`; a section in Settings |
| `workspace.tabs` | a view | `label`, `view`; a page of each workspace, under "More from packages" (the view gets `context.workspace`, its id). Add `place: board`, `docs` or `code` when it belongs there instead: a view beside Board, a document in Docs, a panel in Code |
| `workspace.widgets` | a view | `view`; a short summary on a workspace's Overview (gets `context.workspace`) |
| `workspace.settings` | a view | `view`; a section of a workspace's settings (gets `context.workspace`) |

What waits on the user (a review, an approval, a question) is not a slot: add it with the `workspace.status` hook, and it shows in the workspace's Overview and Inbox.

Workspaces are built into Drydock: their hooks are the core's (`workspace.create.before`/`.after`, `workspace.archive.before`/`.after`; the payload's `workspace` has `id`, `name`, `description`, `status`, `folder`). Other packages provide slots too; fill them only if you `require` that package.

**Views.** `catalog` (preferred): a JSON tree the shell draws with its own components; no package code runs in the browser. `collection`: `{ kind: collection, collection: books }`, the generic table and form. `iframe`: your own HTML, sandboxed, for what the catalog cannot do (see `packages/board/ui/board.html` in the Drydock repo).

A catalog file is `{ "bind": { "<name>": <query> }, "root": <node> }`. Nodes:

| Node | Fields |
| --- | --- |
| `stack`, `row` | `children` |
| `heading` | `text`, `level` 1-3 |
| `text` | `text`, `muted` |
| `card` | `title`, `children` |
| `empty` | `text` |
| `button` | `label`, `action`, `variant` primary / plain / danger |
| `table` | `data` (a query), `columns: [{ label, value }]`, `rowAction`, `empty` |
| `form` | `collection`, `fields`, `submit: { label, tool?, then? }`, `initial`; without `tool` it saves the record itself |
| `tabs` | `items: [{ id, label, child }]`, `slot`, `context` |
| `slot` | `id`, `context` |

A query is `{ "method": "entities.list" | "entities.query" | "entities.get" | "entities.backlinks" | "search" | "collections.list", "params": {…} }`, run with the package's own permissions. An action is `{ "type": "navigate", "page": "<id>", "params": [] }` or `{ "type": "tool", "tool": "<package>.<tool>", "args": {} }`, with optional `then` (the next action; `{{result}}` is this one's result) and `confirm` (a question to ask first).

Templates in strings: `{{params.0}}` (the page's route params), `{{item.props.title}}` (a table row), `{{<bind name>.props.x}}`, `{{context.workspace}}` (what a slot's provider passes), `{{result.id}}`.

## Before you hand it over

- [ ] `check_package` says `ok: true`
- [ ] every tool and hook point is named `<package>.…`, and every hook in `hooks` has a handler in the code (and every tool a function)
- [ ] capabilities name only what it uses; it writes only its own collections
- [ ] filters return early for what is not theirs; events are safe to repeat
- [ ] the user knows the path, how to install it, and what it asks for
