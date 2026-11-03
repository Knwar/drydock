# Phase 1: Shell

**Status:** everything except packaged, signed builds is done and tested (`test/gate-1.test.ts`, plus the flow by hand in Chrome and the Electron app). Run it today with `npm run desktop`, or `drydock start` and a browser.

**Gate:** a fresh user installs a signed build, creates notes and a board, installs a schema-only package from a git URL, and sees its collection rendered with no package code.

**Changed after review (2026-11-02):** the standalone idea board was the wrong reading of the plan and is gone. Instead, every module is a package (`docs/base-system.md`): Projects is in the sidebar, and the Board is a module inside a project, provided by the Board package through Projects' own slot and hooks. Notes became an Obsidian-style vault (folders, file tree, rename with link updates, tags, daily notes, graph). The gate's "a board" is now a project's board.

**Not in Phase 1:** MCP, ACP, agents, connectors, secrets, catalog views (Phase 3 needs them first), mobile.

**Blocked on you:** signing and notarization need an Apple Developer account and a Windows certificate; auto-update through GitHub Releases needs the new GitHub repo. Everything up to that point is built and tested; the signing step is configured but cannot run.

## Decisions taken (open questions from the plan)

| Question | Choice | Why |
| --- | --- | --- |
| Editor: Tiptap or BlockNote | **Tiptap** | Markdown round trip: Tiptap 10/13 exact, BlockNote 7/13 (and BlockNote changed a blockquote's text); with our wiki-link and image setup Tiptap is 13/13 (`shell/src/editor/roundtrip.test.ts`) |
| Idea board shape | ~~a standalone board~~ replaced: the Board package inside Projects | the old Drydock's model: Projects in the sidebar, the board a module of a project |
| Shell stack | React + Vite, served by the daemon at `/app/` | the old shell's stack; one origin for the gate and cookies |
| Desktop app | later, by the user's choice (2026-11-03) | the installer and signing wait until the certificates exist |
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
- [x] Sidebar (notes file tree, what packages place there, collections of schema-only packages), view area, command palette (⌘K)
- [x] Theme tokens as CSS variables; light and dark; theme packages (`theme/` folder)

## P1-T4. Generic collection views
- [x] Table and form generated from `schema.json` (every field type, relations as links)

## P1-T5. Notes
- [x] Round-trip test of Tiptap vs BlockNote on a Markdown corpus; pick the more faithful one
- [x] Note editor, wiki-links, backlinks

## P1-T6. Board
- [x] ~~Standalone idea board~~ replaced by the Board package: a project tab with the lanes backlog → queued → in progress → in review → done (`packages/board`)

## P1-T7. Package manager and hook inspector views
- [x] Install from path or git URL, review capabilities, enable, disable, upgrade, uninstall
- [x] Inspector: registered hooks with calls, p50/p95, timeouts, vetoes, errors; dead letters with retry

## P1-T8. Electron app
- [x] Attaches to a running daemon or starts one; loads the shell from the daemon's loopback origin
- [x] `contextIsolation` and sandbox on; no Electron APIs exposed to pages
- [ ] Packaged builds for macOS and Windows, signed and notarized. **Not done.** Needs: a Node runtime bundled beside the app (the daemon must not run inside Electron's runtime, whose native-module ABI differs from better-sqlite3's), better-sqlite3 built per platform, electron-builder, then certificates (blocked on you)

## P1-T9. Background service
- [x] `drydock service install | uninstall` (launchd on macOS, systemd user unit on Linux)

## P1-T10. Gate test
- [x] Over the wire: create notes, install a schema-only package from a git URL, get its collection's generated view (`test/gate-1.test.ts`); projects and their board (`test/modules.test.ts`)
- [x] Browser smoke test of the same flow
