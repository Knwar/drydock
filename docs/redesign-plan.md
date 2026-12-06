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
- [x] Where things stand and Your next step lead the page (4 Dec 2026; see "Overview leads with the next step" below); the other things that wait on you follow, grouped by what you do with them, each with its action at hand (Review, Answer, Open). A PM message that asks (a question, or "Decision for you") waits on you whatever else does
- [x] Working now (a line when nobody is); Changed today and Team, a line each that opens
- [ ] Widgets from packages: `workspace.overview.cards` turned out to be settings (git's pull requests, Tech spec's planning rule) and stays in Workspace settings; summaries need their own slot (R9)
- [x] The PM docked on the right: the last messages, live, and a message box; "Open chat"
- Verify: pikachat's overview shows its reviews, the spec approval and the decision, each answerable there

### R5. Inbox (built)
- [x] Everything that waits on you in the workspace, filterable (Reviews, Decisions, Approvals, Permissions), with the agents' work in progress below
- [x] The selected item beside the list, where it is acted on: a review's changes (the review sheet), a spec (its page), the Brief, the run that asks (its session; a permission now opens the permission tray instead), the PM's question (the conversation with a message box)
- Verify: reviewing and approving a card from the Inbox lands it

### R6. Chat as the cockpit (built)
- [x] The conversation on the left; a workbench on the right: Live (the run being followed, its steps and what it asks), Board, Tech spec, Changes; "Follow the agents"
- [x] Permission requests show in Live beside the run that asks (since 4 Dec 2026 they are answered in the permission tray: Live names the request and opens the tray on it; `docs/agent-safety-plan.md`)
- Verify: during a card's run, Live follows it and its permission is answered there. Checked with the fake agent: a PM run asking to run npm install shows in Live with Allow and Reject; allowed there, the run goes on and the chat's card reads Answered

### R7. Code (built)
- [x] One page: an explorer (Changes: work in progress and in review, those for you first; Files; More: your folder, branches with starting a pull request, history) and tabs for what is open: a change's review (its files, diffs, checks, Approve, Request changes, Turn down), a file, the branches, the history. Where work lands and the checks are settings now (Workspace settings)
- [x] Files folds into it; its address opens the file in Code
- [x] As in an IDE (6 Dec 2026): the side panel's three views (Explorer, Search, Source control with a count), the tree by keyboard with git's letters, Go to file (Cmd/Ctrl+P), Search in files (Cmd/Ctrl+Shift+F), tabs with a preview, a file at a line and its changes, your folder's git (stage, commit, branches, pull, push, history, a commit's files), and a change that says what it is, who is on it and what happens next, with the agent's unsubmitted work shown read-only and only the actions that do something (`docs/git-plan.md`, Step 4b)
- Verify: reviewing a card's diff and approving it from Code; Go to file, Search, the tree's keys, staging and committing in a browser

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

### Workspace pages, tightened (30 Nov 2026)

Six changes the user agreed after using the redesign for a while: too many places in the sidebar, questions that had to be answered in prose, an Overview that showed two empty panels when nothing moved, and a Code tab full of change sets that were not really open.

- **Questions on a card.** Any agent (a PM above all) asks with the `ask_user` tool (`home.ask`): one to six questions, each with the answers to pick from and room for the user's own words. The card goes where approvals go (the workspace's chat, else the agent's scope), counts in Needs you ("<PM> asks you: …") until it is answered there or the user writes after it, and the answers reach the agent as the user's message where it asked (`home.answer`). One question with one answer to pick is answered in a click. The PM's instructions tell it to ask this way. The Ideaboard's own `ideaboard.ask` stays for the whiteboard. Tests: `test/pm.test.ts`.
- **Inbox folded into Overview.** Overview is the one place for what needs the user: an item opens beside the list, where it is acted on (a review, a spec, the Brief, a run, or the card that asks, with the conversation under it). Home's Needs you opens a workspace's items there too. The old `#/workspaces/<id>/inbox` address lands on Overview (with its item open).
- **Five places.** Overview, Chat, Board, Code, Docs; then what packages add. Team is a panel on Overview (members, the verticals' teams, members proposed, the verticals); Workspace settings is the gear beside the workspace's name, in the sidebar and on the page. The old Team address lands on Overview.
- **Where things stand.** When nobody works and nothing ran today, the Working now and What changed today panels give way to one line ("Stalled 13 days: waiting on your answer"), the last seven days in a sentence (cards done, changes landed, messages), and the last word said. (Replaced on 4 Dec 2026 by the section below, shown always.)
- **Badges.** Overview counts what needs the user; Chat counts posts since the user last opened it (kept in the browser); Code counts reviews waiting. Board 0.14.0 adds the cards it flags stuck (over their lane's time) to Needs you, in one line that opens the board.
- **Code without stale change sets.** The cause: a change set opens when an agent first works on a card (for its worktree and branch) and stayed "open" with nothing in it when the card was finished, or dropped, before anything was submitted. Now such a change set goes when its card is done or deleted and no run is on it (and at start), with its worktree, and with its branch when the branch has no commits of its own (`Changes.finished`, tested in `test/changes.test.ts`). Code lists a card's change set that nothing was submitted to yet last, as "<agent> on it, nothing yet", and opens it only when asked. A change set that conflicts with its target, one with nothing submitted yet, and a version that changes nothing each say what they are and what the user can do; an empty version can be sent back with a comment.

### Overview leads with the next step (4 Dec 2026)

People opened a project's Overview and did not know what to do: it opened on lists and left them to work out where the project stood. Research on Linear, Asana, Jira, Shopify and agent tools gave one pattern, approved as a mockup: a short written statement of where the project stands and one clear next action; lists after. Top to bottom, beside the docked PM (whose message box now invites plain words: "Tell <PM> what you want, in your own words"):

- [x] **Where things stand**, always: a health mark, two or three sentences, and who said them and when. The words are the PM's last report as the workspace's lead (its headline and the start of its summary); before it reports, a sentence from the phase (the PM is finding out what you want, reading the folder, has written the Brief for you, or the Brief is approved and what is under way). The mark: Waiting on you (the Brief to approve, or anything once under way), Just started (Kickoff or Discovery otherwise), On track (agents at work, or a run ended in the last day), else Quiet today / Quiet for N days since the last thing said in the workspace (or Nothing has happened yet)
- [x] **Your next step**, always, one main action. Something waits on you: the most important (the Brief, then reviews, permissions, answers, decisions, stuck cards; a particular question before "answer in Chat"), named as an action ("Read and approve the Brief", "Review the change: <card>", "Answer <PM>"), what it unlocks where known, its button (opens it beside the list; the Brief can also be approved there) and "Ask <PM> about it" (the message box). Nothing waits and agents work: "Nothing needs you right now", with Watch the team work (Chat's Live) and Tell the PM what to build next. Nobody works: Tell the PM what to build next. Amber only when it asks something of you
- [x] **Getting this project going**, until the first card is done: the Brief approved, the team added (a member besides the PM), the first tech spec approved, the first card done; each from what is so (`workspaces.state`'s `starter`, null once retired), the current one marked, a step left out while its package (Tech spec, Board) is off. With Board off it retires once every step is done. It is not the old lifecycle strip: a project loops through specs and builds, this list does not
- [x] **Also waiting on you**: the rest, under Approve, Review, Allow, Answer, Decide, Unblock; hidden when empty
- [x] **Working now** as before while agents work, a line when nobody is; **Changed today** (cards done, changes landed, runs ended in a line, opening to the runs) and **Team** (names, opening to the team panel); then packages' widgets
- Nothing is said until its data has loaded: the page shows grey blocks in their place
- Tests: `shell/src/lib/overview.test.ts` (the next step, its words, the groups, the health mark, the starter steps); `test/pm.test.ts` and `test/techspec.test.ts` (`starter`)
- Verify: in the user's Drydock, a new workspace, one waiting on the Brief, and one under way read like the mockups

### Home as lines (4 Dec 2026)

Home's page view is redesigned from the mockup "The line"; the sidebar and frame stay. Every project is one line: what happened, your desk (one column through every line, a button naming what waits on you there), and what comes next. A desk button opens the decision under its line, with the same pieces the Overview opens beside its list. The main agent's chat is the message box at the foot and a dock beside the lines (Chat and Activity), like the PM's dock on Overview. On a narrow page the lines become vertical strips. Details in `docs/home-plan.md` ("Home as lines").

