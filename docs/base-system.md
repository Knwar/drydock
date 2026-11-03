# Base system: everything is a package

**Goal:** every module (Projects, Board, and whatever comes next) is a package that can be switched on or off at any time, with no special treatment from the core. A package can extend the core and other packages, and can offer its own extension points for others to use.

**Done when:** Projects and Board are packages. Board depends on Projects and adds itself to a project as a tab through a slot that Projects provides. Switching either one off or on updates the app live. Turning off Projects first asks to turn off Board too.

## What a package can do (all declared in `package.yaml`)

| Key | What it does | Example |
| --- | --- | --- |
| `requires` | Other packages it needs, with version ranges. It cannot be on while they are off | `board` requires `projects: ">=0.1 <1"` |
| `collections` | The data it owns (schema files) | `projects`, `cards` |
| `hooks` | Handlers on hook points: the core's, or any required package's | `board` vetoes `projects.project.archive.before` while a project still has unfinished cards |
| `provides.hooks` | **New hook points** this package fires, for others to use. Named `<package>.<name>` | `projects.project.create.before` (filter), `projects.project.create.after` (event) |
| `provides.slots` | **New UI slots** others can fill. Named `<package>.<name>` | `projects.project.tabs` |
| `ui` | **UI contributions**: items placed into a slot (the core's or a required package's) | a "Projects" sidebar link; a "Board" project tab |
| `tools` | Functions its code exposes, callable by the UI (and by agents later) | `projects.create` |
| `capabilities` | What it may read and write, and the secrets it may read by name (`secrets: [github-token]`). The user approves this when enabling it | — |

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
| `shell.sidebar` | links (`label`, `page`; optional `action` for a + button and `list` for items under it) | a sidebar entry; Projects lists its active projects under its heading |
| `shell.pages` | views (`view`) | a page at `#/p/<package>/<id>/…` |
| `shell.commands` | commands (`label`, `action`) | an entry in ⌘K |
| `shell.settings` | views | a section on the Settings page |

A package's own slots (`provides.slots`) are rendered wherever its views place a `slot` component. For example, the Projects page shows `projects.project.tabs` as tabs and passes the project's id to each tab's view.

## Views: how a package draws UI

| Kind | What it is | Used for |
| --- | --- | --- |
| `catalog` | A JSON tree of the shell's own components (stack, heading, text, table, form, button, tabs, slot…), with data bound to API queries. **No package code runs in the browser** | lists, forms, overviews |
| `collection` | The generic table and form of a collection | quick data views |
| `iframe` | The package's own HTML, sandboxed, talking to the daemon only through a message bridge that acts with the package's own grant | rich views (the kanban board) |

## On and off

- **Enable** checks that every required package is enabled first; the UI offers to enable them as well.
- **Disable** lists the enabled packages that depend on it; the UI asks before turning those off too.
- **Live update:** either change takes effect immediately in every open window (a `workspace.changed` notification).
- **Remove** is refused while other installed packages require it.
- **Data stays put:** turning a package off never touches its data.

## Bundled packages

The repo's `packages/` folder holds the first-party packages. `drydock init` installs and enables them, so a new workspace starts with Projects and Board.

## The iframe bridge

An iframe view is sandboxed with an opaque origin, so it cannot reach the API or the shell directly. It talks to the shell with `postMessage`, and the shell makes each call with the package's own grant:

| Direction | Message |
| --- | --- |
| shell → frame | `{ drydock: 'init', params, context, scheme, theme }` once loaded; `theme` holds the shell's design tokens |
| frame → shell | `{ drydock: 'call', id, method, params }`: any API method, run with the package's grant |
| shell → frame | `{ drydock: 'result', id, result }` or `{ drydock: 'error', id, error }` |
| shell → frame | `{ drydock: 'changed', change }` when anything changes; reload what you show |
| frame → shell | `{ drydock: 'navigate', page, params }` and `{ drydock: 'height', px }` |

`packages/board/ui/board.html` is a complete example.

## Status

Done: all seven steps below; `test/modules.test.ts` covers them over the wire.

## Build order

1. Manifest: `requires`, `provides.hooks`, `provides.slots`, `ui`. Dependency checks on load, enable, disable and remove.
2. Package-provided hook points: registered, schema-checked, and fireable only by their provider; `tools.call`.
3. UI registry (`ui.contributions`) and the `workspace.changed` notification.
4. Shell: render the core slots; page routes; the catalog renderer; the iframe bridge.
5. The Projects package (catalog views, the `projects.project.tabs` slot, its own hooks, a `projects.create` tool).
6. The Board package (requires Projects; an iframe board inside the project tab; lanes from the old Drydock).
7. Remove the core "Boards" and the sidebar "Hook inspector" link (the inspector moves under Settings).
