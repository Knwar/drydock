# The workspace redesign

Agreed with the user on 18 Nov 2026, from testers' feedback and the design canvas (https://claude.ai/artifact/DmRRLFGb9QexELr9qCj89j, the "Combined" row and the shared screens). The aim: a professional product a manager runs from one place, with every option where people expect it.

## What testers said, and the answer

| Feedback | Answer |
|---|---|
| Replies appear all at once; long chats are hard to follow | Replies stream as they are written; agent steps fold into one line per run; decisions stand out and carry their buttons |
| The right panel is never used | Gone as a fixed panel. Overview docks the PM there; Chat puts a workbench there that follows the agents |
| The items under a workspace in the sidebar are confusing | A fixed, labelled workspace sidebar: Overview, Inbox, Chat, Board, Docs, Code, Team, then pages from packages |
| Code and Files are two places | One IDE-style Code page: what changed, the file tree, branches; editor tabs |
| Plan is unclear and unlike the Board | Board is the kanban, full width; the roadmap is a view beside it; a strip shows the phase on the board and what "done" means |
| Settings is hard to understand | Grouped sections, each setting explained, with its default |

## The shell

- **One sidebar, a tree** (chosen 18 Nov 2026 over the first build's app rail beside a second sidebar, which looked odd; option 3 of the navigation variations on the canvas): Home; Workspaces, the one you are in open with its places (Overview, Inbox, Chat, Board, Docs, Code, Team, From packages, Workspace settings) under a guide line, the others folded with their phase; Apps from packages (`shell.sidebar`: Ideaboard, Packing list), an app's own list under it while you are in it, + to add one; Notes with the graph, collections and tags; and at the foot the agents' usage, Agents and Settings.
- **Where packages appear** (nine places, from the canvas): app rail; core places (Board, Docs, Code) extended by a package; More from packages; Overview widgets (`workspace.overview.cards`); Needs you items (new `inbox.items`); chat cards (`provides.cards`); review panels (`review.panels`); ⌘K commands (`shell.commands`); Settings sections (`shell.settings`).

## Phases

Each phase is built, checked in the user's running Drydock, and committed before the next.

### R1. The shell: app rail and context sidebar (built, then replaced by one sidebar)
- [x] App rail with Home, Workspaces, Notes, the `shell.sidebar` apps, Add, Agents, Search, theme, Settings; the current place lit
- [x] Workspace sidebar: a switcher (every workspace, New, All workspaces), the fixed places, "More from packages" for the other `workspace.tabs`, Workspace settings; counts beside places (cards done, in review)
- [x] Notes sidebar: the tree, tags, collections; an app's own list for apps with one
- [x] The workspace's right rail leaves every page but Chat (until R6); Board and the rest get the full width
- Verify: every page still opens from the new places (Chat, Brief, Files, Code, Board, Plan, Tech spec, Ideas, Settings, Notes, Ideaboard, Packing list, Agents, Settings); nothing is reachable only from the old sidebar

### R2. Streaming chat (built)
- [x] A run at work in a scope shows its reply as it is written (from its live transcript), with a caret, until its post lands
- [x] Its steps (tools) fold into one line ("Read 2 files · ran flutter test"), opened on click
- [x] Decisions (posts that ask the user, approvals) are marked and keep their buttons; a filter for All · Decisions
- Verify: with real Claude Code, a PM reply streams in the workspace chat and on Home; the finished post replaces it without a jump. Checked with the fake agent's `stream-words` cue (two steps, then words over a few seconds): the steps fold, the words stream with a caret, the post replaces it

### R3. Board (built; the phase strip is Board 0.10.0)
- [x] Board is the kanban, full width; Roadmap (Plan's page) is a view beside it, not a separate place
- [x] A phase strip over the lanes: the phase on the board, its goal, the other phases; picking one shows its cards
- Verify: the pikachat board at full width; Roadmap one click away; Plan no longer in the sidebar

### R4. Overview (built; the first page of a workspace)
- [x] Where the work is: Brief → Tech spec → Plan → Build → Review → Ship, with counts, each a link
- [x] Needs you, with each item's action at hand (Review, Answer, Open; the Brief approved right there). A PM message that asks (a question, or "Decision for you") waits on you whatever else does
- [x] Working now; What changed today
- [ ] Widgets from packages: `workspace.overview.cards` turned out to be settings (git's pull requests, Tech spec's planning rule) and stays in Workspace settings; summaries need their own slot (R9)
- [x] The PM docked on the right: the last messages, live, and a message box; "Open chat"
- Verify: pikachat's overview shows its reviews, the spec approval and the decision, each answerable there

### R5. Inbox (built)
- [x] Everything that waits on you in the workspace, filterable (Reviews, Decisions, Approvals, Permissions), with the agents' work in progress below
- [x] The selected item beside the list, where it is acted on: a review's changes (the review sheet), a spec (its page), the Brief, the run that asks (its session), the PM's question (the conversation with a message box)
- Verify: reviewing and approving a card from the Inbox lands it

### R6. Chat as the cockpit (built)
- [x] The conversation on the left; a workbench on the right: Live (the run being followed, its steps and what it asks), Board, Tech spec, Changes; "Follow the agents"
- [x] Permission requests show in Live beside the run that asks
- Verify: during a card's run, Live follows it and its permission is answered there. Checked with the fake agent: a PM run asking to run npm install shows in Live with Allow and Reject; allowed there, the run goes on and the chat's card reads Answered

### R7. Code (built)
- [x] One page: an explorer (Changes: work in progress and in review, those for you first; Files; More: your folder, branches with starting a pull request, history) and tabs for what is open: a change's review (its files, diffs, checks, Approve, Request changes, Turn down), a file, the branches, the history. Where work lands and the checks are settings now (Workspace settings)
- [x] Files folds into it; its address opens the file in Code
- Verify: reviewing a card's diff and approving it from Code

### R8. Docs, Team, Settings (built)
- [x] Docs: the Brief and the tech specs in one list, each with where it stands, the one picked beside it (read, approve, send back); the Brief's old address and Tech spec's tab open here. Other packages' documents come with R9
- [x] Team: the members, who they report to, what each is doing, the verticals' teams, members proposed, the verticals (what the old right panel held). Adding or removing a member from here is still to come
- [x] Settings: grouped (Workspace, How work gets done, Code, Danger zone) with an index, each group saying what it holds; packages' sections in the group they are about (git's with Code). A search across settings is still to come
- Verify: every existing workspace setting is still there, in its group

### R9. Packages in their places (built)
- [x] `workspace.tabs` may name a core place (`place: board | docs | code`); Plan 0.4.0's page is Board's Roadmap, Tech spec 0.4.0's specs are in Docs; Code opens a package's panel in a tab. Plan's and Tech spec's older versions keep these places until upgraded
- [x] `workspace.widgets`: a package's summary on Overview, labelled with it (Board 0.11.0's cards in progress); `workspace.settings` for settings sections, `workspace.overview.cards` kept as its old name
- [x] What waits on the user needs no new slot: the `workspace.status` hook (Tech spec's and Plan's items use it) already feeds Needs you and the Inbox
- [x] The base-system doc and the package guide (`skills/drydock-package`) describe the nine places
- Verify: the manifest takes `place` (board, docs, code) and refuses others; Board's summary lands in `workspace.widgets`; Plan and Tech spec stay in Board and Docs in the user's Drydock

### On a phone (built 18 Nov 2026)

Up to 820px wide (phones, a tablet upright): the sidebar is a drawer behind a top bar (☰, Drydock, search), closed when you go somewhere, by tapping outside it or by Escape; tap targets are at least 40px. The chat fills the screen with its message box kept in view (the workbench is for a wider screen; what agents ask also comes as a card in the chat). Inbox and Docs show the list, or the item picked with a way back. Overview's steps sit in two columns, settings' index wraps, tabs scroll, long paths wrap, a card opened from the feed takes the screen, and a package page's conversation opens over it from a Chat button. Board 0.12.0: lanes stack open on a narrow screen (folding is remembered either way), and a card's dialog opens where the card was. Checked at 390 × 800 through the shell's dev server (`npm run dev` in shell/, the daemon started with `--web-port 5190`, which main.ts now reads).
