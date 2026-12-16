# Porting log

Code copied from the previous Drydock codebase (Apache-2.0, same author), file by file. Old names (`brain`, `kankan`, `BRAIN_HOME`, `KANKAN_PROJECT_ID`, `.ai-brain`) are removed on the way in.

| Old file | New file | Changes |
| --- | --- | --- |
| `src/daemon/request-gate.ts` (+ test) | `host/src/request-gate.ts` (+ test) | Dropped the "open to the network" option: v1 binds loopback only. Dev UI port is optional. |
| `src/daemon/auth.ts` (+ test) | `host/src/auth.ts` (+ test) | Route tables replaced by per-method access levels (public, granted, owner). Agent tokens generalized to scoped tokens for packages and agents, carrying a grant (collections read/write, tools, spawnAgents) and an optional time-to-live. Dropped `asAgent`: identity comes from the token, never the request body. |
| `src/brain/workspace.ts` (+ test) | `host/src/workspace.ts` (+ test) | Kept the home pointer, `isInside`/`realish` containment and idempotent setup. New layout (`notes/`, `collections/`, `boards/`, `packages/`, `.drydock/`) and `workspace.yaml`; dropped the vault/projects layout, the legacy `.ai-brain` fallback and the Claude boundary-hook settings. `BRAIN_HOME` is now `DRYDOCK_HOME`. |
| `src/core/db.ts`, `src/brain/schema.ts` | `host/src/index-db.ts` | Kept better-sqlite3 with WAL. Additive column migrations replaced by a version number: derived tables are dropped and rebuilt from the files; durable tables (outbox, deliveries) are kept. |
| `src/core/schema.sql` (`outbox`, `deliveries`) | `host/src/index-db.ts` | Outbox keyed by hook point instead of project/task; deliveries keyed by package instead of subscription. |
| `src/daemon/dispatcher.ts` (+ test) | `host/src/dispatcher.ts` (+ `hook-bus.test.ts`) | Kept the re-entrancy guard, idempotent fan-out and the pending → delivered / failed → dead state machine with capped exponential backoff. Subscriptions became packages hooked on a point; HTTP transport, signing and Slack/Signal connectors became a call into the extension host. Max attempts 6 → 5 (the plan). |
| `bin/drydock.js` | `host/src/cli.ts` + `bin/drydock.js` shim | Kept start/status/stop/restart/logs, the remembered port and the port-holder check. Added `init` and `daemon`. Dropped `open`, `update` and the hand-off to the agents' CLI. Default port 7900 → 7800 so the old app can run beside it. |

## Third-party ports

| Source | New file | Changes |
| --- | --- | --- |
| [diagram-design](https://github.com/cathrynlavery/diagram-design) `skills/diagram-design` at `6b8ce869315da52c66f9b396fdaeeb0792281949` (MIT, Cathryn Lavery; bundled icons MIT/CC0, fonts OFL: its `THIRD_PARTY_LICENSES.md` comes along) | `packages/brief-diagrams/skills/diagram-design/` | Made by `tools/port-diagram-design.py` (rerun it on a newer checkout to update, after the same checks). Kept SKILL.md, 62 references, the light template, the icon sheet and the 81 light examples (148 files, 2.3 MB of 336 and 6.5 MB). Left out every script (the checks, import, export, the MCP server, and `report_issue.py`, which files GitHub issues with the user's `gh` sign-in and, with `DIAGRAM_DESIGN_AUTO_REPORT=1`, without asking), the website onboarding and saved profiles, motion, and the dark, full and terminal variants. Removed the Google Fonts link from all 83 HTML files and set the style guide to system fonts. SKILL.md: a "In Drydock" section replaces the first-run style question (the skin is fixed; Drydock recolours to the user's theme), and the steps that ran scripts say what Drydock checks instead. Checked before porting: no hooks, no hidden characters, no instructions aimed at the agent, no remote scripts; its dependencies (CI only: 9 npm packages; Playwright, Pillow, greenlet, pyee, typing-extensions) had no known vulnerabilities (npm audit, OSV) on 2026-12-08. The layout check is a TypeScript port of part of `scripts/verify_geometry.py` (`packages/brief-diagrams/src/layout.ts`). |

## Ports from `personal`

The user's own dashboard (`~/projects/personal`, same author), at commit `1406d30`: only its projects module (`app/src/lib/projects/`), no mail code or data.

| Old file | New file | Changes |
| --- | --- | --- |
| `limits.ts`, `sizes.ts`, `png.ts`, `story.ts`, `frames.ts` | `packages/release/src/ported/` | Copied as they are; imports end in `.js`. `sizes.ts`: the OG image is called a social card, and a blog header (1600 × 900) was added. |
| `story-designs.ts` | `packages/release/src/ported/story-designs.ts` | Fonts come in as `fontCss` (inlined `@font-face` rules) instead of a Google Fonts link; `fontsHref` removed. |
| `drafts.ts` (writer and editor prompts) | `packages/release/src/words.ts` | Rewritten around `ctx.host.ask`: three options from the Brief and the store details, edited by a second provider when one is set up (`avoid`), checked with `checkCopy`, one fix pass. The Brief is fenced as a description, never instructions. |
| `stories.ts` (rules and shape) | `packages/release/src/storyline.ts` | One storyline instead of three; frames name a captured screen file; edited and checked with `checkStory`, one fix pass. |
| `kit.ts` (the store kit) | `packages/release/src/kit.ts` | Rewritten: fields and images by store, in a folder and a zip made with `zip` through the command guard; no live-listing comparison or tracked links. |
| `shots.ts` (rendering) | `packages/release/src/render.ts` | Rewritten: Chrome headless on this machine through `processes` instead of a render service; pages load nothing; crop, flatten and checks kept. |
| `zip.ts` | (not kept) | The system's `zip` is used instead. |

Fonts (`packages/release/fonts/`): 18 latin woff2 faces of 10 Google Fonts families (Instrument Serif, Inter, Plus Jakarta Sans, Archivo, Caveat, Outfit, Figtree, Sora, Hanken Grotesk, Nunito), each with its `OFL.txt`, fetched by `tools/fetch-release-fonts.py`.
