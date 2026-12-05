# Easy first: a plan for the shell

Written 1 Dec 2026, from a walk through every screen of the running shell (Home, the workspace list and its five pages, new workspace, Agents, a session, the seven Settings tabs, workspace settings, Ideaboard). Nothing here is built.

## The rule

Drydock should be as easy as a browser: one box to type in, your things in a list, and everything else out of the way but one click from where you would look for it.

On every screen that means:

1. **One main thing.** Each screen answers one question and has one obvious action.
2. **Plain words.** A label says what the thing does for the user, not what it is called in the code.
3. **Advanced, in place.** Anything a first-week user does not need sits behind an "Advanced" fold on the same screen, closed by default and remembered once opened. There is no separate "expert mode": a mode hides things from people who then cannot find them.
4. **A dead end names its way out.** Any "cannot" comes with a button that goes to the fix.

## What is hard today

| Where | What a new person meets |
|---|---|
| Everywhere | The product's own words: workspace, package, provider, secret, vertical, engine, soul, worktree, hook, spec, command guard, `.drydock/`, remote |
| Sidebar | Seven kinds of thing in one column: Home, workspaces with five pages each, Apps, Notes with four unlabelled icons, Graph, a usage meter, Agents, Settings |
| Home | Three columns. "27 waiting on you" is said twice, and 24 of the 27 are memories to approve, which bury the 3 that matter. The workspace strip repeats the sidebar |
| Workspace list | A table of folder paths, raw statuses and dates like `2026-11-05` |
| New workspace | A folder path, a git checkbox and "its PM starts with Kickoff" before the person has typed a name |
| Overview | A six-step strip, "reports to", "verticals", and a chat beside it that is the same chat as the Chat page |
| Chat | A right panel with Live, Board, Tech spec and Changes, which repeat Board, Docs and Code |
| "Auto" switch | On every workspace page, top right, with no word on what it does |
| Agents | A developer console (run as, folder, "its own git worktree"). Sessions are titled with the raw prompt, and a session opens on the full instructions the agent was given |
| Settings | Seven tabs, opening on Packages: an install-from-folder box and six `deploy-*` rows. Then token budgets (Agents), "spec ✗" and "not reviewed" (Skills), Hook inspector |
| Workspace settings | One long page: sandbox domains, command lists, checks, pull requests, Gitea servers, all at the same weight as the name |
| Getting ready | Nothing says "agents can run" or "they cannot, because…" in one place. Today's case: the page showed two sign-ins and agents still refused to run |

## Phases

Each phase can ship by itself. They are in the order of most ease for least work.

### E1. Words

Labels only: no API, record or file name changes.

| Now | Proposed | Note |
|---|---|---|
| Workspace | Project | the biggest one; needs a yes (see Decisions) |
| Packages | Apps | the sidebar already says Apps |
| Providers and secrets | AI accounts, and Keys | two things, two names |
| Agents (in Settings) | Team | they are the people of a project |
| Agents (sidebar) | Runs | and it moves under Advanced |
| Verticals | Parts | "iOS app, Android app" are parts of the project |
| Hook inspector | Developer | |
| Auto | Ask me first: on / off | says what changes for the user |
| Engine, soul, tokens per session | under Advanced | not shown on the cards |

Also: dates as "5 Nov" or "3 days ago", statuses as words a person would use (Kickoff becomes "Getting started", Discovery "Reading your project"), and no file paths outside Advanced.

Done when: a list of every label in the shell has no word from the left column outside an Advanced fold.

### E2. Ready or not

- First run becomes three steps: where projects go (built), connect an AI account, start the first project.
- "Connect" is one button per account that does everything agents need, the agents' own sign-in included. The user never sees two sign-ins for one account.
- One readiness line, shown on Home and in Settings: "Ready" or "Agents cannot run: Codex needs connecting" with the button.
- Every refusal in chat carries that same button rather than a path through Settings.

Done when: on a fresh home folder, a person gets from install to a first reply without opening Settings.

### E3. The sidebar

- Top: Home. Then Projects, by name, with a dot when one needs you. The open project shows its pages (as now).
- Notes folds to one line until opened; its four icons get labels.
- Apps stays.
- Foot: the usage meter and Settings. Agents (Runs) and Graph leave the sidebar: Runs to Settings › Advanced and to each project, Graph to Notes.

Done when: the sidebar of a new install shows five things or fewer.

### E4. Home

- One column: the chat, and above it only what needs you.
- Memories to approve become one line ("24 things your agents learned: review") and do not count toward "needs you".
- The count is said once. The workspace strip goes (the sidebar has it). Working and Up next fold into the Activity tab.

Done when: the number on Home equals the number of decisions only the user can make.

### E5. A project

- Overview answers three things in this order: what needs you, what is happening, how far along it is. Team and Parts move to project settings.
- The six-step strip keeps its place, in plain words, with only the current step explained.
- One chat. Overview keeps a short "last message and reply box" that opens Chat; the full chat is not shown twice.
- Chat's right panel is closed by default and opens when an agent is working.
- New project: name and what it is first. Folder and git sit under Advanced with today's defaults.

Done when: a new project can be started by typing a name and pressing Enter.

### E6. Settings

Global Settings becomes five sections:

1. **General**: projects folder, backup, light or dark
2. **AI accounts**: connect, usage, which one is used; API keys
3. **Team**: the agents, by name and role; "Ask" and what they learned
4. **Apps**: on and off, with the six deploy targets as one Deploy app
5. **Advanced**: sandbox, skills, planning rules, install an app from a folder, Runs, Developer

Project settings shows name, description and archive; "How work gets done", Code and the sandbox lists sit under Advanced.

Done when: Settings opens on General, and every section but Advanced fits one screen without scrolling.

### E7. Finish

- Every empty page says what goes there and has its one action.
- Loading shows the page's shape, not the word "Loading…".
- A run is titled by what it did, and opens on what the agent said and did; the instructions it was given are behind "Show what it was told".
- Every icon-only button has a label on hover and for screen readers.
- The whole of E1 to E6 checked at phone width.

## How we know it worked

Five tasks, tried before and after by someone who has not seen Drydock, with no help:

1. From a fresh install, get a reply from Drydock.
2. Start a project from an idea.
3. Find and answer the thing that is waiting on you.
4. See what the agents changed today.
5. Add an API key.

For each: did they finish, how many clicks, and which words they asked about. The same five run as shell tests against a fresh daemon, so a later change that adds a step fails.

## Decisions for the user

1. **Workspace or Project?** Recommended: Project in the shell, `workspace` unchanged in the API, records and docs.
2. **The sandbox on a new install.** Recommended: keep "do not run unsandboxed" and make Connect (E2) do the agents' sign-in, so nobody meets the refusal. The other way is to default to "run it, and say it is not sandboxed".
3. **Advanced as folds, or one switch for the whole shell?** Recommended: folds, per the rule above.

## Not in this plan

New features, a visual restyle (colours, type, spacing), and anything in the daemon beyond the readiness line and the one-button connect of E2.
