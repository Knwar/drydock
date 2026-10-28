# Phase 1: Shell

**Gate:** a fresh user installs a signed build, creates notes and a board, installs a schema-only package from a git URL, and sees its collection rendered with no package code.

**Not in Phase 1:** MCP, ACP, agents, connectors, secrets, catalog views (Phase 3 needs them first), mobile.

**Blocked on you:** signing and notarization need an Apple Developer account and a Windows certificate; auto-update through GitHub Releases needs the new GitHub repo. Everything up to that point is built and tested; the signing step is configured but cannot run.

## Decisions taken (open questions from the plan)

| Question | Choice | Why |
| --- | --- | --- |
| Editor: Tiptap or BlockNote | **Tiptap** | Markdown round trip: Tiptap 10/13 exact, BlockNote 7/13 (and BlockNote changed a blockquote's text); with our wiki-link and image setup Tiptap is 13/13 (`shell/src/editor/roundtrip.test.ts`) |
| Idea board shape | a wall of cards in columns, stored as one JSON per board | simplest thing that is a board; kanban proper is a Phase 3 package |
| Shell stack | React + Vite, served by the daemon at `/app/` | the old shell's stack; one origin for the gate and cookies |
| Desktop wrapper | Electron, attaching to a running daemon or starting one | headless first: the daemon never depends on Electron |

## P1-T1. Package manager (daemon)
- [x] `packages.install` from a folder path or a git URL: copy or clone into `packages/`, validate, record source, commit and manifest hash; installed **disabled**
- [x] `packages.enable` shows and records the capabilities approved; `packages.disable`
- [x] `packages.upgrade`: `package.upgrade.before` filter, migrations, re-approval when capabilities grow
- [x] `packages.uninstall`: archive its collections to `collections/_archived/<package>/`; never delete user data
- [x] `package.install.after` event

## P1-T2. Workspace history and migrations
- [x] The workspace is a git repo (made at `init`); upgrades commit
- [x] Migrations: ordered scripts in the package, run on upgrade; a failure rolls back the files and the index

## P1-T3. Shell chrome
- [x] Served by the daemon at `/app/`; session handshake; WebSocket live updates
- [x] Sidebar (notes, boards, collections), view area, command palette (⌘K)
- [ ] Theme tokens as CSS variables; light and dark; theme packages (`theme/` folder)

## P1-T4. Generic collection views
- [x] Table and form generated from `schema.json` (every field type, relations as links)

## P1-T5. Notes
- [x] Round-trip test of Tiptap vs BlockNote on a Markdown corpus; pick the more faithful one
- [x] Note editor, wiki-links, backlinks

## P1-T6. Idea board
- [x] Columns of cards; add, edit, move; saved as `boards/<id>.json`

## P1-T7. Package manager and hook inspector views
- [x] Install from path or git URL, review capabilities, enable, disable, upgrade, uninstall
- [x] Inspector: registered hooks with calls, p50/p95, timeouts, vetoes, errors; dead letters with retry

## P1-T8. Electron app
- [ ] Attaches to a running daemon or starts one; loads the shell from the daemon's loopback origin
- [ ] `contextIsolation` and sandbox on; no Electron APIs exposed to pages
- [ ] Builds for macOS and Windows (unsigned until certificates exist); signing and notarization configured

## P1-T9. Background service
- [ ] `drydock service install | uninstall` (launchd on macOS, systemd user unit on Linux)

## P1-T10. Gate test
- [ ] Over the wire: create notes and a board, install a schema-only package from a git URL, get its collection's generated view
- [ ] Browser smoke test of the same flow
