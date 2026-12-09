# Release: getting a project ready for the stores and its launch

Asked for on 8 Dec 2026. Mockups: the design canvas (https://claude.ai/artifact/DmRRLFGb9QexELr9qCj89j), row "Release" (R0 to R5). Ported from the projects module of the user's `personal` dashboard (`app/src/lib/projects/`, logged in `PORTING.md`).

**Status (8 Dec 2026): version 1 and round 1 built** (`packages/release/`, off until the user enables it; on the `release` branch). Tested against the fake agent and a fake Chrome (`test/release.test.ts`, `host/src/package-files.test.ts`). Real Chrome renders the eight designs and reports a text share (checked by hand on 8 Dec). Still to check: real models writing real words; the Play Console accepting the 32-bit icon; a screen capture test in a real Flutter project.

**What comes next:** `docs/release-requirements.md` (rounds 1 to 4: tools, records, checks, prompts, kit files and tests for each step, from a gap analysis against the market leaders). Round 1 (the stores' rules) is built: warnings beside problems (`releases.warnings`, amber, never blocking), Play's 2.3 ratio, 8 MB and no alpha on screenshots, blank-looking screens, four frames for Play, award and ranking words, capitals (with an Allow button and `capsAllow`), unattributed testimonials, Apple's pricing words, Play's 20% text share measured in Chrome, the Play icon as an opaque 32-bit PNG, keyword ideas, and the rules date and warnings in the kit. Rounds 2 (review readiness) and 3 (privacy and age-rating forms) wait on the open questions in its section 19.

Code: `src/release.ts` (the record, the words each platform needs, the six steps), `src/words.ts` (writer, editor, checks, one fix pass), `src/storyline.ts`, `src/render.ts` (Chrome through `processes`), `src/kit.ts`, `src/index.ts` (tools and the queue), `src/ported/` (from `personal`), `fonts/` (OFL, `tools/fetch-release-fonts.py`), `ui/release.html` and `ui/widget.html`.

## 1. What it is

The `release` package. A workspace whose project is about to ship gets a **Release** page (a main place in its sidebar, after Code) with six tabs: Overview, Store details, Words, Screenshots, Images, Kit. It prepares what goes out with a release: the store listing text for the App Store and Google Play, screenshots told as a story and set in a design, the icon checks, the Play feature graphic, a social card and a blog header, and a kit with all of it to paste into the stores' consoles.

**Not part of Deploy.** Deploy runs code on servers and keeps cloud keys; its plan left app stores to "a Release module later". Release needs no keys and reaches nothing outside this machine.

### 1.1 Principles (from `personal`, kept)
1. **Nothing is written to the stores.** The kit is for you to paste. No store, social or GitHub keys.
2. **You approve every word and image.** Agents and models draft; approving is a click by the user (the approve tool refuses an agent).
3. **Code checks the hard rules.** Each store's limits and banned words (`limits.ts`), each image's size, alpha and file size (`sizes.ts`), each storyline's shape (`story.ts`). A draft that breaks a hard rule can't be approved.
4. **One model writes, a second edits.** Options are written from the Brief, then edited by a model from another provider when one is set up (for voice, the store's rules and stock phrasing), then checked; a draft that still fails gets one fix pass.
5. **No made-up facts.** Drafts come from the Brief, the store details and what the user wrote; gaps are `[BRACKETED]`.

### 1.2 Not in version 1
Watching the stores (state, reviews, vitals), keyword positions, social posting and the outbox, GitHub Actions builds, launch timelines and directory kits, tracked links and QR codes, other languages than English (US). Each can follow; the `personal` code is the reference.

## 2. Where it appears (R0)
- **Settings › Add-ons:** "Release", off until turned on. Asks to put questions to a model, run commands in a workspace's folder (Chrome, copying screens), read workspaces and their Briefs, and keep files in each workspace's folder.
- **A workspace's sidebar:** Release (`workspace.tabs`, place `main`).
- **A workspace's Overview:** a summary once it has a release: how many steps are ready, and the next one (`workspace.widgets`).
- **The workspace chat:** agents get tools to draft words, write storylines, add captured screens and render. The PM is told to point the user at what waits for approval.

## 3. The steps (R1)
1. **Store details:** version, platforms (iOS, Android, web), app name, bundle ID, Play package, categories, support, marketing and privacy URLs, contact email, brand colour.
2. **Words (R2):** the project's tagline, short and long description; App Store name, subtitle, keywords, promotional text, description, What's New; Play title, short and full description, release notes; a privacy policy and a support page draft. Three options each, checked; you approve one or edit it.
3. **Screens:** the app's real screens, PNGs added in the page (from a simulator, an emulator or a browser) or by an agent (`release.addScreens`, from files it captured in the project folder, for example by running the app's integration test on a simulator).
4. **Screenshots (R3):** a storyline of 3 to 10 frames written from the Brief (`story.ts` rules: the first frame is the hook, no splash, login or settings screens), each frame given one of the screens; one of eight designs (`story-designs.ts`); rendered at each store size picked, then checked.
5. **Images (R4):** the icon checked (1024 × 1024, no transparency) and the Play icon made from it; the Play feature graphic, social card and blog header made from the approved words (`frames.ts`).
6. **Kit (R5):** per store, every field with a Copy button and every image by size; the whole kit as one zip, saved through the shell.

## 4. How it works
- **Records** (in the workspace's folder, `.drydock/`): `releases` (one a workspace: the store details, the chosen design, the storyline), `release_copy` (one a text field: its options, checks and what was approved), `release_images` (one an image made: its target, file and checks).
- **Files** (new in the core, §5): `.drydock/files/release/` in the workspace's folder: `screens/`, `renders/<target>/`, `images/`, `kit/`.
- **Drafting** runs like Visual brief: a tool saves a record as queued, its `entity.save.after` handler asks the models (`host.ask`, no tools) and saves the options.
- **Rendering:** each frame is one HTML page (fonts shipped with the package, the screen as a data URL, nothing remote), written to the package's folder; Chrome (`--headless --screenshot`) runs through `processes` (checked by the command guard) and writes the PNG; the package reads it back, crops, flattens and checks it (`png.ts`, `sizes.ts`). Chrome is found at its usual place (`DRYDOCK_CHROME` overrides it); without it, rendering says to install Chrome.

## 5. In the core
- **A package's own files in a workspace** (capability `files`): `packageFiles.write`, `.read`, `.list`, `.remove`, `.path` (the folder's absolute path, for commands' working folder). Kept in `<folder>/.drydock/files/<package>/`; base64 in and out; 7 MB a file (the API takes 10 MB a request). Plain relative paths only: no `..`, no hidden or odd names. A package only reaches its own folder.
- **The page bridge's `download`:** `{ drydock: 'download', name, data, type }` saves a file through the shell (a package page's frame can't download).
- **The page bridge's `navigate` to a tab:** `{ drydock: 'navigate', tab, params }` opens one of the package's own `workspace.tabs` in the frame's workspace; `params[0]` reaches the tab as `context.open` (the Overview summary's Go opens the step).

## 6. Decisions
- Files kept in the hidden `.drydock/` folder (the user can ask for a visible `release/` folder later).
- A project with no app store gets only Words (its own tagline and descriptions) and Images (social card, blog header).
- Writing with two models: a second provider only when one is set up; otherwise the same model edits.
- No ⌘K commands in version 1 (a command has no workspace to act on yet).
