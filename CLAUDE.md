# Drydock

Requirements: "Drydock Shell — Implementation Plan" (https://claude.ai/artifact/5BFa2S3SNe5KpsTRPq67P8). Phase task lists: `docs/phase-0.md` (done), `docs/phase-1.md` (done but the desktop installer), `docs/phase-2.md` (done). How modules are packages (manifest, hooks, slots, views, bridge): `docs/base-system.md`. Skills (built in, Settings › Skills): `docs/skills.md`. Agents with a soul and memory (built in, Settings › Agents): `docs/agents.md`. The home page, main agent, hierarchy and reviews (built): `docs/home-plan.md`. Workspaces (folders, a PM, a team, verticals; built): `docs/workspaces-plan.md`. Phases and sized cards (the Plan package): `docs/plan.md`. Ideas talked through on a whiteboard (the Ideaboard package): `docs/ideaboard.md`. Technical specs and their decisions, approved before work is planned (the Tech spec package): `docs/techspec.md`. Stopping dangerous agent commands, and running Drydock and each workspace in Docker (command guard, auto mode and the per-session sandbox with the agents' own home and sign-in built, a real signed-in agent still to check in it; the per-session hook and workspace containers planned): `docs/agent-safety-plan.md`. Git: landing that spares your checkout, checks, conflicts, pull requests in Drydock, the Code tab, GitHub, milestones, library backup (built): `docs/git-plan.md`. The workspace redesign (app rail and context sidebar, streaming chat, Board, Overview, Inbox, cockpit, Code, Settings, where packages appear; in progress): `docs/redesign-plan.md`. Deployments (a workspace's project run locally or on SSH, DigitalOcean, AWS or Google Cloud; the Deployment centre with status, uptime and logs; keys kept out of every model's reach; built, real accounts still to check): `docs/deploy-plan.md`. Making the shell easy for a first-time user (plain words, one main thing a screen, advanced in place; planned): `docs/ease-plan.md`. How a workspace's Brief is shown, and the Visual brief add-on that draws a diagram of it (built): `docs/visual-brief.md`. Themes and appearance (built-in themes, theme packages, accent, font, corners, kept in the library; Settings › Appearance; built): `docs/themes.md`. How Drydock talks: plain words for the user and exact detail for agents, a readable chat, and the live overview (built but the sessions with people): `docs/plain-language-plan.md`. Store listings, screenshots, launch images, the reviewers' details and the privacy and age-rating forms for a workspace's project (the Release add-on, ported from `personal`; rounds 1 to 3 built and round 4 in part, real models, stores and Chrome still to check; what each round holds: `docs/release-requirements.md`): `docs/release-plan.md`. Remote access from your phone through a tunnel you run (remote hostnames, paired devices with a fixed list of methods, `home.summary`, `home.item`, resuming live updates; built, a real tunnel and phone still to check): `docs/remote-plan.md`. Making Drydock calm (nothing hangs on the user, one record per decision, sessions that keep context, scored self-learning, less noise on screen; quick fixes built, the rest planned): `docs/calm-plan.md`. Work that flows (a card with a size for every task, cards moved by Drydock, the architect and reviewer only where a task needs them, a short tech spec page, phases in plain view; built 10 Dec): `docs/flow-plan.md`. Nothing from a later phase starts before the current phase's gate passes.

## Layout

- `sdk/`: the protocol. zod definitions for the API, entities, manifests and hook payloads, exported as JSON Schema. This is the product; the daemon is one implementation of it.
- `host/`: the daemon. Library store, SQLite index, hook bus, outbox, package registry, JSON-RPC server.
- `ext-host/`: the extension host, a child process of the daemon that runs package code.
- `shell/`: the web shell (React + Vite, Tiptap editor), served by the daemon at `/app/`. Holds no state; calls the API only.
- `desktop/`: the Electron app, a window onto the shell. Attaches to the daemon or starts it; never runs logic.
- `packages/`: the first-party packages (Board, Plan, Ideaboard, Tech spec, git: GitHub and Gitea) that `drydock init` installs (git off until the user approves it). Built only on the public package format. Ideaboard's whiteboard (Excalidraw) is built from `packages/ideaboard/web` with `npm run build:ideaboard`; the built `ui/board` ships with the package.
- `test-packages/`: Drydock packages used by tests.
- `skills/`: Drydock's own agent skills (`drydock-package`, the package-maker guide, served to agents as `package_guide`).

## Rules

- Every module is a package (in `packages/`), switchable on and off. The core only provides the store, hooks, slots and the shell frame.
- Headless first: all business logic lives in the daemon. Clients (Electron, browser, mobile) only call the API.
- Gate and integration tests talk to the daemon over its socket, never by importing its code.
- Files in the library are the source of truth; SQLite is a disposable index.
- Code ported from the old Drydock codebase (`~/Documents/projects/ai-brain`) is copied file by file, old names removed, and logged in `PORTING.md`. Never import the old system wholesale.

## Commands

- `npm test`: all tests (`node:test` + tsx)
- `npm run typecheck`
- `npm run build`: build the shell; `npm run desktop`: build and open the desktop app
