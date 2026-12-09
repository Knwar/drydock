# Base system: everything is a package

**Goal:** every module (Board, and whatever comes next) is a package that can be switched on or off at any time, with no special treatment from the core. A package can extend the core and other packages, and can offer its own extension points for others to use.

**Done when:** Projects and Board are packages. Board depends on Projects and adds itself to a project as a tab through a slot that Projects provides. Switching either one off or on updates the app live. Turning off Projects first asks to turn off Board too. (Done. Since 5 Nov 2026 projects are **workspaces, built into the core** (`docs/workspaces-plan.md`): the core provides their hooks and slots, and Board fills them without requiring another package.)

## What a package can do (all declared in `package.yaml`)

| Key | What it does | Example |
| --- | --- | --- |
| `requires` | Other packages it needs, with version ranges. It cannot be on while they are off | a package that adds to Board's cards requires `board: ">=0.5 <1"` |
| `collections` | The data it owns (schema files) | `cards` |
| `hooks` | Handlers on hook points: the core's, or any required package's | `board` vetoes the core's `workspace.archive.before` while a workspace still has unfinished cards |
| `provides.hooks` | **New hook points** this package fires, for others to use. Named `<package>.<name>` | `board.card.move.before` (filter), `board.card.move.after` (event) |
| `provides.slots` | **New UI slots** others can fill. Named `<package>.<name>` | `<package>.tabs` |
| `provides.credentials` | **A section on Settings › Providers and secrets** (after API keys) for the secrets it reads: each one with a label and a hint, every one named in `capabilities.secrets`. The shell draws it and saves the value straight to the encrypted store; the package's code never handles the form | `git`'s *Git integration*: pick GitHub or Gitea, add its token |
| `provides.repositories` | **Repositories to clone a new workspace from**: `sources` (a tool listing where, e.g. GitHub and each Gitea server, with whether it can be used) and `list` (a tool listing the repositories on one: name, owner/name, description, private, https and ssh addresses). The new-workspace page shows them | `git`: `git.sources`, `git.repos` |
| `ui` | **UI contributions**: items placed into a slot (the core's or a required package's) | a "Board" tab on each workspace (`workspace.tabs`) |
| `tools` | Functions its code exposes, callable by the UI and by agents. A call has 30 s unless the tool says more (`timeout_s`, up to an hour); it reports `ctx.progress` to whoever follows it (the `tool.progress` notification, by the `call` id the caller picked), and `tools.cancel` aborts its `ctx.signal` and stops the commands it started | `board.move` |
| `skills` | **Agent skills** it ships: folders holding a `SKILL.md` (the Agent Skills spec). Shown with Drydock's checks on the approval screen; one that breaks the spec or is flagged high or critical risk keeps the package off. While the package is on they are listed in Settings › Skills (scope `package`, approved as checked when it was turned on), and agents read them with the `skill` tool or get them in their instructions; turning it off takes them away. An upgrade that adds one asks for approval again | Tech spec ships `skills/architect` |
| `capabilities` | What it may read and write, the secrets it may read by name (`secrets: [github-token]`), `post` (it posts in workspaces' and cards' threads and wakes whoever leads there; in a conversation beside a page, a scope no one is assigned to such as an idea, the wake runs whoever answers there: the workspace's PM, or the main agent on Home), and `push` (it pushes a workspace's branches to its remote with the machine's git sign-in, `ctx.host.push`, only in workspaces that allow pushing, never forced), `ask` (it asks a model one question with no tools, `ctx.host.ask`, which reads only the prompt and runs as a session shown under Agents; another provider than the one named in `avoid` answers when one can), `processes` (it runs commands, argv with no shell and a minimal environment, in a workspace's folder, `ctx.host.processes`: the command guard checks each one, what it refuses never runs, what it would ask about runs only inside a tool call the user made, and it never reads where keys live; a call's processes stop with the call unless kept; and it shows an app at `<workspace>.localhost:<daemon port>`, `ctx.host.previews`), and `files` (it keeps its own files in each workspace's folder, `<folder>/.drydock/files/<package>/`, `ctx.host.own` and `packageFiles.*`: plain relative paths only, 7 MB a file, never another package's folder). The user approves this when enabling it, with the list of tools agents use without asking (`ask: false` on a tool), and those they use without asking inside their own workspace (`ask: outside`, with `records` naming the arguments that hold a record: `docs/agents.md`) | Plan: `post: true`; `plan.propose` with `ask: false`; Tech spec: `ask: true` |
| `capabilities.secretSpace` | **Secrets it keeps without reading them**, under `<space>:`: set by the user in its views (`secrets.put`, write-only, nobody reads one back), used as `{{secret:<name>}}` in its commands' env and stdin and in its requests (never on a command line or in a URL), shown as •••• in their output in every form (base64, URL, hex, JSON-escaped). Packages that require it use its space too. A stored value may be a password-manager reference (`ref:bw://…`, `ref:bws://…`, `ref:op://…`), read when used | deploy: `secretSpace: deploy` |
| `capabilities.domains` | **Where its requests may carry keys** (`ctx.host.request`): hosts, or `*.suffix`. The daemon fills the keys in (headers or body; an `auth` of AWS SigV4 or a Google service account, signed or minted here), over https only, and can keep values from the answer as short-lived secrets the package uses but never sees (`capture`, a registry login) | deploy-aws: `domains: ["*.amazonaws.com"]` |
| `schedule` | **Tools the daemon runs on its own**, each every `every_s` seconds (at least 15), as the daemon, never as the user; shown when the package is approved | deploy: `deploy.watch` every 15 s |
| `ui[].place` | On a `workspace.tabs` view: `board`, `docs` or `code` (a view of that place), or `main` (a place of its own after Code). On a `shell.sidebar` link: `top`, beside Home | deploy's Deploy (`main`) and Deployments (`top`) |

## What a package's code reaches, besides records and hooks

All through `ctx.host`, each checked against the package's capabilities by the daemon:

| | What | Rules |
| --- | --- | --- |
| `processes` | Commands in a workspace's folder (or, with no workspace, an empty folder of their own); on another machine with `remote` (Drydock's own ssh, the host key pinned, the key the user's ssh-agent or a secret) | The command guard checks each one: what it refuses never runs; what it would ask about, and anything on another machine, runs only in a call the user made |
| `previews` | An app shown at `<workspace>.localhost:<port>` | Proxied, websockets included; never reaches the API |
| `files` | A workspace's files, read-only | Never ones that hold keys |
| `request` | HTTP with keys filled in by the daemon | Only to `capabilities.domains` |
| `secrets` | `put`, `remove`, `names` in its space | `put` and `remove` only for the user (one of its views, or a call the user made) |
| `call`, `cancel`, `running`, `contributions` | Tools of packages that fill its slots (a provider of deploy's), carrying the first call's caller; what fills a slot | A call it makes stops with it, and can have a time limit |
| `standing` | Record a standing approval (something the user turned on, auto-deploy) for one of its own tools and the arguments a later call must match | Only in a call the user made; a call `standing: true` that matches counts as the user's |

A tool also gets `ctx.call`, `ctx.signal` and `ctx.progress`, and `ctx.caller.presence`: whether the user proved they are there with a passkey for this call (`verified`), didn't (`none`), or has none set up (`not-set-up`). Protected actions ask for it.

## Hooks

Hooks work like WordPress, across three moments:

| Moment | Kind | Like WordPress | Can change the outcome |
| --- | --- | --- | --- |
| before (`*.before`) | filter | `apply_filters` | yes: return a changed value, or veto |
| during (`*.stream`) | stream | — | no: a live feed of progress |
| after (`*.after`) | event | `do_action` | no: react; delivered at least once, retried |

The core fires its own points (`entity.save.before`, …). A package fires the points it provides by calling `host.hooks.filter(point, payload)` or `host.hooks.emit(point, payload)` from its code. Only the providing package may fire them. Payloads are checked against the JSON Schema the provider declares.

## UI slots

The core provides these slots:

| Slot | Accepts | Rendered as |
| --- | --- | --- |
| `shell.sidebar` | links (`label`, `page`; optional `icon`, `action` for a + button and `list` for items under it) | an app in the app rail; with `list`, its page has a sidebar listing the items |
| `shell.pages` | views (`view`; optional `chat`, a scope such as `ideas/{{params.0}}`) | a page at `#/p/<package>/<id>/…`; with `chat`, it fills the window and that scope's conversation shows beside it (answered by the PM of the workspace the scope is in, or the main agent) |
| `shell.commands` | commands (`label`, `action`) | an entry in ⌘K |
| `shell.settings` | views | a section on the Settings page |
| `workspace.tabs` | views (`label`, `view`; optional `place`, `list`, a query with `{{workspace}}`) | a page of each workspace, under "More from packages" in its sidebar; with `place` (`board`, `docs`, `code`), part of that place instead: a view beside Board (Plan's Roadmap), a document in Docs (Tech spec's specs), a panel in Code. The view gets `context.workspace`. With `list`, it shows only while the query finds something there |
| `workspace.widgets` | views | a summary on a workspace's Overview, labelled with the package (Board's cards in progress); gets `context.workspace` |
| `workspace.settings` | views | a section of a workspace's settings, in the group it is about (git's with Code, the rest with How work gets done); gets `context.workspace`. `workspace.overview.cards` is its old name |
| `workspace.brief` | views | shown on a workspace's Brief, above its text; gets `context.workspace` (the Visual brief package's diagrams). With none, the Brief is its text alone |
| `review.panels` | views | a panel on a pull request's page, under its header; gets `context.changeset` (the GitHub and Gitea package's pull request and CI) |

Where a package shows up, then, is one of ten places a person already looks: an app in the rail (`shell.sidebar`, `shell.pages`); part of a workspace's Board, Docs or Code (`workspace.tabs` with `place`); "More from packages" (`workspace.tabs`); a summary on Overview (`workspace.widgets`); what needs the user, in Overview and the Inbox (the `workspace.status` hook); a card in a conversation (`provides.cards`); a panel when reviewing changes (`review.panels`); the top of a workspace's Brief (`workspace.brief`); ⌘K (`shell.commands`); and a settings section (`shell.settings`, `workspace.settings`). See `docs/redesign-plan.md`.

A package's own slots (`provides.slots`) are rendered wherever its views place a `slot` component. For example, a package's page can show `<package>.tabs` as tabs and pass an id to each tab's view, as the core's workspace page does with `workspace.tabs`.

## Views: how a package draws UI

| Kind | What it is | Used for |
| --- | --- | --- |
| `catalog` | A JSON tree of the shell's own components (stack, heading, text, table, form, button, tabs, slot…), with data bound to API queries. **No package code runs in the browser** | lists, forms, overviews |
| `collection` | The generic table and form of a collection | quick data views |
| `iframe` | The package's own HTML, sandboxed, talking to the daemon only through a message bridge that acts with the package's own grant | rich views (the kanban board) |

## On and off

- **Enable** checks that every required package is enabled first; the UI offers to enable them as well.
- **Disable** lists the enabled packages that depend on it; the UI asks before turning those off too.
- **Live update:** either change takes effect immediately in every open window (a `library.changed` notification).
- **Remove** is refused while other installed packages require it.
- **Data stays put:** turning a package off never touches its data.
- **Skills follow it:** turning a package on checks the skills it ships and refuses if one fails; the skill records are rescanned whenever a package is turned on or off, upgraded or removed.

## Bundled packages

The repo's `packages/` folder holds the first-party packages. `drydock init` installs and enables them, so a new library starts with Board (workspaces are built in).

## The iframe bridge

An iframe view is sandboxed with an opaque origin, so it cannot reach the API or the shell directly. It talks to the shell with `postMessage`, and the shell makes each call with the package's own grant:

| Direction | Message |
| --- | --- |
| shell → frame | `{ drydock: 'init', params, context, scheme, theme }` once loaded; `theme` holds the shell's design tokens |
| frame → shell | `{ drydock: 'call', id, method, params }`: any API method, run with the package's grant |
| shell → frame | `{ drydock: 'result', id, result }` or `{ drydock: 'error', id, error }` |
| shell → frame | `{ drydock: 'changed', change }` when anything changes; reload what you show |
| frame → shell | `{ drydock: 'navigate', page, params }`, `{ drydock: 'navigate', tab, params }` (one of its own workspace tabs, in the frame's workspace; `params[0]` reaches it as `context.open`), `{ drydock: 'download', name, data, type }` (save a file it made, base64, through the browser), `{ drydock: 'open', url }` (an http or https address, in a new tab), `{ drydock: 'presence', id }` (the user proves they are there with their passkey; the shell answers `{ drydock: 'presence', id, token }`, null when none is set up, for `tools.call`'s `presence`), `{ drydock: 'passkey', id, name }` (add a passkey), `{ drydock: 'height', px }`, and `{ drydock: 'newWorkspace', draft: { name, description, context }, then: { tool, args } }` (opens the new-workspace form filled in; once the user starts it, the tool is called with `workspace` added) |

`packages/board/ui/board.html` is a complete example.

## Status

Done: all seven steps below; `test/modules.test.ts` covers them over the wire.

## Build order

1. Manifest: `requires`, `provides.hooks`, `provides.slots`, `ui`. Dependency checks on load, enable, disable and remove.
2. Package-provided hook points: registered, schema-checked, and fireable only by their provider; `tools.call`.
3. UI registry (`ui.contributions`) and the `library.changed` notification.
4. Shell: render the core slots; page routes; the catalog renderer; the iframe bridge.
5. The Projects package (catalog views, the `projects.project.tabs` slot, its own hooks, a `projects.create` tool).
6. The Board package (requires Projects; an iframe board inside the project tab; lanes from the old Drydock).
7. Remove the core "Boards" and the sidebar "Hook inspector" link (the inspector moves under Settings).
