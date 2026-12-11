# Workspaces: folders, a PM, a team, verticals

Projects become **workspaces**, built into Drydock. A workspace is a folder on the machine. Each one has a PM agent that starts it the way an organisation starts a project, builds the team, and keeps track of its verticals. Agreed with the user on 4 Nov 2026.

## Decisions

- **Projects are renamed to workspaces everywhere:** the collection, tools, hooks, slots, scopes, card fields and the UI.
- **Workspaces are built in.** Like Skills and Providers, they belong to the core and cannot be switched off. Packages still attach through the same hooks and slots, now named for workspaces. Board stays a package.
- **Drydock's own data folder is renamed the library** (`~/Documents/Drydock`, `library.yaml`, `--library`), so that "workspace" means only a project folder.
- **A workspace's data lives in its own folder,** under `<folder>/.drydock/`: the workspace record, its cards and other records, its notes (the Brief), its feed and its change sets. The library keeps the list of folders it has opened, the agents, sessions and secrets. The SQLite index covers the library and every opened workspace, and stays disposable.
- **Starting a workspace:** you give a name and what it is (as today), plus a folder. The folder can be:
  - **existing:** chosen in a folder browser;
  - **new:** created in a folder you pick;
  - **cloned:** from a git link, into a folder you pick. Private repos use the machine's own git sign-in; Drydock never asks for a token.
- **`<folder>/.drydock/` is never committed:** it holds Drydock's records, not the project's. Drydock lists it in the repository's `.git/info/exclude` (local to the machine; the project's `.gitignore` is left alone).
- **Git is on by default.** A new folder is set up with `git init`. You can connect a remote (such as GitHub) at any time. Drydock never pushes unless you ask. Held code changes (H4) use the workspace's own repository.
- **The PM:** each workspace gets its own PM agent, made from a PM template with its own memory. It is the lead of the workspace and reports to the main agent. The workspace's page has the same chat layout as Home, with the PM in place of the main agent.
- **The first phase:**
  - **Kickoff** (a new folder): the PM asks the questions an organisation asks when a project starts, a few at a time: the goal, who it is for, scope and what is out of scope, constraints, deadline and budget, how success is measured, risks, and stakeholders. The answers go into a living **Brief** note. Kickoff ends when you approve the Brief. How the Brief is shown, and the optional diagram of it: `docs/visual-brief.md`.
  - **Discovery** (an existing folder or a clone): the PM maps the project and starts nothing. It reads a bounded amount (docs, manifest files, two or three levels of folders, entry points and screens, recent git history), writes the Brief as a map (what it is, parts, features, components and services, state, open questions), proposes verticals and a first team, asks only what the files cannot tell, and says it is ready for tasks (since 11 Dec 2026: `docs/calm-plan.md` › Usage cut).
- **Team:**
  - The PM proposes members as approval cards. Each shows a name, role, a short soul, a skill, a model, and who they report to. Agents are shared across workspaces, like employees (agreed 4 Dec 2026): a member is named for its role (Architect, Developer), and the agent of that role Drydock already has is put on the team instead of a new one; its place on the team (role, whom it reports to) is this workspace's. Each workspace keeps its own PM. What an agent remembers on a workspace is told to it only there; its learnings go everywhere (`docs/agents.md`).
  - You approve members one by one. When several are suggested together, the card also has **Add all**.
  - When you approve, the agent is created if needed and assigned with its role. The PM keeps proposing members as requirements come in.
- **Verticals:**
  - Each workspace keeps a list of verticals (for example Web, API, Mobile; or YouTube scripts, Netflix scripts). The PM proposes a new one as an approval card.
  - Each card has **one** vertical. Board can filter by vertical and group its lanes by vertical.
  - Agents are not tied to verticals yet.
- **Who starts workspaces:** the user, and the main agent, which only proposes one on a card in the conversation (when what is discussed should be a workspace of its own); nothing is made until the user starts it there. What the conversation settled goes to the new workspace's PM. **Agents never archive or delete workspaces.** A PM never starts workspaces: something new inside its workspace is a new vertical. (Agreed 5 Nov 2026.)
- **A vertical's own team:** when a vertical grows, the PM can propose a team for it with a team lead, who reports to the PM; that vertical's cards then sit under the team. Agents are otherwise picked for a card by what they are good at, not by vertical.
- **Questions follow the team:** an agent asks whom it reports to (a worker its team lead or senior, else the PM; a team lead the PM), who answers from the Brief, the specs and what is decided, or passes it up. Only what the PM cannot settle reaches you, as a question card in the workspace's chat; the questions and answers below you show there as plain posts (`docs/home-plan.md`).
- **Existing projects** become workspaces with no folder. You can attach a folder later.

## Build order

Each milestone is usable on its own and ends with its own check.

### W1. Workspaces built in, as folders: done
- [x] Rename the library: `workspace.yaml` → `library.yaml`, `--workspace` → `--library`, the code's names (`LibraryPaths`, `library.changed`). An old config and `workspace.yaml` are migrated when read
- [x] Workspaces in the core:
  - the `workspaces` collection (written by Drydock only); methods `workspaces.create`, `.update`, `.archive`, `.folder`, `.setFolder`, `.setRemote`;
  - hooks `workspace.create.before/after` and `workspace.archive.before/after`; slots `workspace.tabs` and `workspace.overview.cards`;
  - the scope `workspaces`, the card kind `workspace` (agents may show it), the sidebar section, its pages, ⌘K entries
- [x] Mounting folders (`host/src/store.ts`, `host/src/workspaces.ts`):
  - a workspace's records are read from and written to `<folder>/.drydock/collections/`; the watcher covers each folder; the folder is stamped (`.drydock/workspace.json`) so opening it again finds the same workspace;
  - a missing folder shows as "not found", its records stay known, and it can be pointed somewhere else
- [x] A folder browser served by the daemon (owner only), with a path you can type or paste. Choosing the folder when creating a workspace: existing, new, or cloned from a git link into a chosen folder (no prompts; a private repository uses the machine's own git sign-in). `git init` by default, `.drydock/` in `.git/info/exclude`; a remote can be added later on the workspace's Overview
- [x] Board 0.5 is on workspaces (`card.workspace`, a migration for its cards, the core's slots and archive hook). The Projects package is removed. On start, projects become workspaces with the same ids (a project's `repo` becomes its folder), scopes that named a project name its workspace, bundled Board is upgraded (it asks for approval again: it now reads workspaces), and the Projects package is uninstalled with its collection archived
- [x] Held changes (H4) use the workspace's folder as the repository; agents on a workspace work in its folder
- **Check: passed.**
  - Tests (`test/workspaces.test.ts`): a new folder (git set up, `.drydock/` excluded, cards and posts kept in the folder, the repository's status clean); an edit made in the folder is picked up; a remote added; a moved folder shows as missing and is pointed at again; a package hooked into `workspace.create.before` changes and vetoes; a non-empty, relative, or in-library folder refused; an existing folder without git; a clone (and a failed one); a workspace given a folder later moves its records in; the folder browser; projects from before become workspaces. Board, scopes, held changes, cards and MCP tests moved to workspaces.
  - On a copy of the user's library: Punjab Garage became a workspace, Board upgraded 0.1.0 → 0.5.0 (waiting for approval), Projects removed with its data archived. In the browser: a workspace cloned from a git repository into a chosen folder; its Board; a card written into the folder.
  - Not built: agents cannot create or archive workspaces yet (the Projects tools did that); W2 gives the PM what it needs

### W2. The workspace's home and its PM: done
- [x] The workspace page: Chat (Home's layout: the feed, the message box talking to the PM, the team listed first in "Talk to"), Brief, the modules' tabs (Board), Overview; beside the chat, the phase, the Brief, the team, the verticals and the folder
- [x] The PM (`host/src/pm.ts`): made with each workspace (`<Name> PM`, from a PM template soul) and assigned as its lead, reporting to the main agent; on start, every active workspace gets one. `workspaces.create { pm: false }` makes one without
- [x] The phase on the workspace (`kickoff`, `discovery`, `active`): a folder with work in it starts with Discovery, anything else with Kickoff. The Brief is Markdown in `<folder>/.drydock/brief.md`; `submit_brief` posts its approval card; approving it ends the first phase and wakes the PM to propose the team
- [x] Each message is a fresh run with what the workspace says about itself: the phase's instructions, the Brief, the team, the verticals, the recent thread. Kickoff asks two or three questions at a time; Discovery reads at most about 15 files with its file tools and `git log`
- [x] A permission an agent asks for in a conversation is posted in that conversation (a workspace's chat), not only on Home
- **Check: passed** with real Claude Code (throwaway library): a new workspace's PM opened Kickoff with three questions, wrote a full Brief from two answers, asked for approval; approved, it proposed a team of four and three verticals. A cloned repository went through Discovery: the PM read it, wrote the Brief, noticed the API would not start, proposed verticals (API, Mobile) and a team, and asked its open questions. Tests: `test/pm.test.ts`

### W3. The team: done
- [x] `propose_members` (PM only): a team card with each member (role, soul, why, whom it reports to; optionally an agent to reuse, a skill, an engine, a model); add one, turn one down, **Add all**
- [x] On adding: the agent is made (or reused: the one named for the role, shared with other workspaces) and assigned its role on the workspace; the rail shows the team with whom each reports to. A worker reports to a senior before a reviewer
- **Check: passed.** Tests: adding one, turning one down, adding the rest, and the resulting hierarchy. In the browser: Add all on the PM's proposed team of four

### W4. Verticals: done
- [x] Verticals on the workspace; `propose_vertical` (PM only) as an approval card; added or removed by hand beside the chat
- [x] A card's `vertical` (one; Board 0.6). Board: filter chips, a colour per vertical (the card's edge and tag), the vertical chosen when editing; a new card belongs to the vertical being shown
- [x] Board 0.9: the old Drydock's board (kankan's overlay), ported. Lanes collapse to a strip (remembered; an accordion when narrow); the board shows the active phases' cards and every done card ("2 cards in later phases hidden · Show"); a card shows who works on it (a live dot, or "waits for your answer"), its last step, its review round (R2, red from R3), criteria met, a bar, and how long it has sat in its lane, flagged stuck past 72h queued and 24h in progress or in review (`laneSince`, kept by Board); cards slide when they move and glow when they change. A card opens in a dialog: its description, criteria (ticked there by the user, the one being worked on marked), its lane, edit and delete. Agents move cards without asking (`board.move` is `ask: false`)
- **Check: passed.** Tests: proposing, adding, a duplicate refused, setting the list, cards queried by vertical. In the browser: Board filtered and grouped by vertical

### W5. Workspaces the main agent proposes; a vertical's own team: done
- [x] `propose_workspace` (the main agent only): a "New workspace" card in the conversation, with its name, what it is and a folder to choose (new, existing or clone, as on the New workspace page); **Start workspace** makes it, **Not now** turns it down. The context the main agent gives goes to the new PM, which opens Kickoff with a first Brief from it and asks only what is missing. The main agent's digest lists the workspaces and says it never archives them
- [x] A PM cannot propose workspaces (refused); `proposeMembers` refuses a team lead outside a vertical's team
- [x] `propose_team` (PM only): a team for a vertical with one team lead (role `lead`) and members. Added, it is a `teams` record (a scope inside the workspace, kept in its folder); the lead reports to the PM, its members to the lead; a card of that vertical sits under the team (its worker reports to the team lead), a card of a vertical without a team under the PM. A team lead may change cards of its vertical. The rail shows each vertical's team under the PM
- **Check: passed.** Tests (`test/pm.test.ts`): a vertical's team proposed, added, its hierarchy and the chain of its cards; a lead refused outside one; a PM's workspace proposal refused; the main agent's proposal started (context handed to the PM) and another turned down. With real Claude Code: told on Home about a separate parts shop, the main agent advised, put a "Car Parts Shop" card up and asked whether to start it; started from the card, its PM opened Kickoff with a 321-word Brief drafted from that conversation and asked three questions about what was missing

### Choosing a folder (5 Nov 2026)
- [x] The computer's own folder dialog (`fs.pick`, run by the daemon: Finder on a Mac, zenity or kdialog on Linux); a browser page is never told a folder's path. The in-page browser is the fallback where there is no dialog
- [x] Two choices instead of three: a folder on this computer (the project, or a new one made with New Folder in the dialog; empty starts Kickoff, with work in it starts Discovery, and the form says which) or a clone. A folder inside a project offers the project itself; a new folder or clone inside a git repository is refused
- [x] Remove from Drydock (`workspaces.remove`): an archived workspace's record, PM and places on teams go (the team's agents stay: they are shared); its folder stays on disk

### Sections in the sidebar; Files; Settings (13 Nov 2026)
- [x] Each workspace opens in the sidebar into its sections: Chat, Brief, Files, what packages place in `workspace.tabs` (Board, Plan), Settings. The page has no tab bar; its header and the rail stay in place on every section
- [x] Files: the folder as a tree (opened as needed; what git ignores dimmed) and the file beside it, coloured by its language, with line numbers. Read-only (`workspaces.files`, `workspaces.readFile`; nothing outside the folder): files are changed by agents, through review. Tests: `test/workspaces.test.ts`
- [x] Settings (was Overview): name and description, the folder and its remote, the packages' `workspace.overview.cards`, archive or remove
- [x] Board 0.7.1: "New card" opens a form (title, requirements, vertical, size, lane) instead of a full-width input

## Not built yet

- The Brief is a file, not a note: it has no links or backlinks.

## The workspaces folder, and starting a workspace (16 Nov 2026)

Asked for by the user: as in the previous Drydock, a folder is chosen once and new workspaces are made inside it, with no folder dialog. That works the same when Drydock runs on another computer.

- **Onboarding.** On first run, before anything else, Drydock asks *Where should your workspaces live?*
  - The suggestion is `~/Projects` when it exists, else `~/Drydock Projects`.
  - Browsing goes through the daemon, so it is the computer Drydock runs on.
  - Kept per machine, in Drydock's home config (`projects`), not in the library, since folders are a machine's.
  - Changed under Settings › Library.
  - It is made if missing. It is refused when it is `/`, the home folder, inside the library, or inside a git repository (`setup.status`, `setup.setProjects`).
- **Starting a workspace: the source first, then its details**, since the source can fill the details in.
  - **Start fresh:** a folder is made in the workspaces folder, named after the workspace (`punjab-garage`, then `-2` when taken). Its name can be changed with *Rename* before starting. git is on by default. Its PM starts with Kickoff.
  - **Clone a repository:**
    - From a source a package offers (`provides.repositories`; the git package offers GitHub and each Gitea server listed, ready once its token is set): a searchable list of your repositories, newest first, with private ones marked.
    - Or **a git address**.
    - Over HTTPS or SSH, remembered in the browser. Cloning uses the computer's own git sign-in.
    - Picking a repository fills the name (`punjab-garage` → *Punjab Garage*) and the description from the repository. Anything you have typed yourself is kept.
    - It goes into the workspaces folder, named after the repository. Its PM starts with Discovery.
  - **A folder on this computer:** tucked away, for a project already there. It uses the in-page browser, never a system dialog.
  - **Name** is required. **What it is** is optional ("leave it empty and the PM asks you").
  - The folder each choice will use is shown before starting (`workspaces.planFolder`).
  - `workspaces.create` takes `new` and `clone` without a path (then in the workspaces folder, optionally `folderName`), and is refused until a workspaces folder is chosen.
  - The main agent's suggested-workspace card uses the same choices.
- **No system folder dialogs** anywhere in the shell now. A moved folder is pointed at with the in-page browser too. (`fs.pick` stays in the API, unused.)
- Tested (`test/workspaces.test.ts`, `test/git-package.test.ts`, `host/src/packages.test.ts`):
  - refused before a folder is chosen; the library and relative paths refused;
  - fresh, `-2` and a renamed folder;
  - a clone named after its repository;
  - your repositories listed from a fake GitHub and a fake Gitea, with search and an unknown source refused;
  - a manifest naming a tool it lacks refused.

  In the browser, on a scratch daemon: onboarding, then *Clone a repository* from GitHub. Picking `kanwar/punjab-garage` filled in *Punjab Garage* and its description.

## Moving on by itself (built)

- **The live panel** (`workspaces.activity`, top of the rail): what needs you, who works on what with their last step, what waits on an agent, recent runs. Packages add items through the `workspace.status` hook (Tech spec, Plan).
- **Decisions wake the PM:** adding or turning down members or verticals wakes it to carry on; approving the Brief already did.
- **The keeper** (every minute, `DRYDOCK_KEEP_MS`): in a workspace under way with nothing running, an item an agent has and nobody is on for 2 minutes (`DRYDOCK_STALL_MS`) wakes the PM, at most every 10 minutes (`DRYDOCK_NUDGE_MS`) and 3 times; then the thread says it needs the user. An idle workspace counts: the PM's question waits on the user, else the PM decides the next step.
  - **Nothing is nudged while the user is waited on** (changed 9 Dec 2026): when anything in the workspace waits on the user (a question, a Brief, spec or plan to approve, a change to review, a permission), the keeper leaves it alone. The item is recorded where the user sees it, and their answer wakes the PM itself. Before, it woke the PM for work only the user could move: one PM was woken 20 times in two days to say that a spec still waited for approval.
  - **Nudges are counted by the thing, and kept on disk** (`keeper-nudges.json` in the library's data folder, forgotten after a week): keyed on the item's scope or link, not its words, so "1 of 3 cards done" turning into "2 of 3" does not start the count again, and nor does a daemon restart.
  - **Reports wait while the workspace is parked on the user** (9 Dec 2026): when all that is left in a workspace waits on the user (nothing with an agent), a report from below with no issues does not wake the PM. It is held, and handed to the PM's next run, whatever starts it (the user writing, approving, a wake), under "Reports that came in while the work waited on the user". A report with issues still wakes it.
  - **A status check that fails is unknown, not idle**: a package whose `workspace.status` handler times out, throws or returns something invalid is reported by the hook bus as skipped. The panel then says "Drydock could not check Tech spec just now", it never adds "Nothing is under way", and the keeper waits for the next look. The four first-party handlers get 2 seconds (`timeout_ms: 2000`) instead of the default 200 ms, and Tech spec's items are cut to the 400 characters an item may hold.
- **Runs cut off** (Drydock stopped, or the agent quit) are failed with why, posted in their thread, and can be run again once (`agents.retry`).
