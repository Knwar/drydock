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
  - **Kickoff** (a new folder): the PM asks the questions an organisation asks when a project starts, a few at a time: the goal, who it is for, scope and what is out of scope, constraints, deadline and budget, how success is measured, risks, and stakeholders. The answers go into a living **Brief** note. Kickoff ends when you approve the Brief.
  - **Discovery** (an existing folder or a clone): the PM reads a bounded amount (the README, manifest files, the folder structure, recent git history). It writes the Brief from what it finds, lists open questions for you, and proposes verticals and a first team.
- **Team:**
  - The PM proposes members as approval cards. Each shows a name, role, a short soul, a skill, a model, and who they report to. It reuses an existing agent when one fits.
  - You approve members one by one. When several are suggested together, the card also has **Add all**.
  - When you approve, the agent is created if needed and assigned with its role. The PM keeps proposing members as requirements come in.
- **Verticals:**
  - Each workspace keeps a list of verticals (for example Web, API, Mobile; or YouTube scripts, Netflix scripts). The PM proposes a new one as an approval card.
  - Each card has **one** vertical. Board can filter by vertical and group its lanes by vertical.
  - Agents are not tied to verticals yet.
- **Existing projects** become workspaces with no folder. You can attach a folder later.

## Build order

Each milestone is usable on its own and ends with its own check.

### W1. Workspaces built in, as folders
- [ ] Rename the library: `workspace.yaml` → `library.yaml`, `--workspace` → `--library`, the code's names. Your current library is migrated on start
- [ ] Workspaces in the core:
  - the `workspaces` collection (from `projects`); tools `workspace.create` and `workspace.archive`;
  - hooks `workspace.create.before/after` and `workspace.archive.before/after`; slots `workspace.tabs` and `workspace.overview.cards`;
  - the scope `workspaces`, the card kind `workspace`, the sidebar section, and its pages
- [ ] Mounting folders:
  - a workspace's records are read from and written to `<folder>/.drydock/`; the watcher covers each folder;
  - a missing folder shows as "folder not found" and can be pointed somewhere else
- [ ] A folder browser served by the daemon (owner only): list folders, make a folder. Folder choice when creating a workspace: existing, new, or clone from a git link into a chosen folder. `git init` by default; add a remote later in the workspace's settings
- [ ] Board moves onto workspaces (`card.workspace`, the new slot names). Projects as a package is removed. Your projects and their cards migrate into workspaces with no folder
- **Check:**
  - Tests: create a workspace in a new folder (git initialised, records in its `.drydock/`), in an existing folder, and from a cloned local repository; a package hooked into `workspace.create.before` can veto; Board cards land in the workspace's folder; a moved folder shows as missing and can be re-pointed.
  - In the browser: create one of each kind.

### W2. The workspace's home and its PM
- [ ] The workspace page: the feed and chat (Home's layout) with the PM; Board and other modules as tabs
- [ ] The PM: created with each workspace from a PM template; the workspace's lead; reports to the main agent
- [ ] The phase on the workspace (kickoff, discovery, active). The Brief note in the folder; the Brief's approval card ends the first phase
- [ ] Kickoff questions, a few at a time; Discovery's bounded read of the folder
- **Check:** with real Claude Code, a new workspace goes through Kickoff to an approved Brief, and a cloned repository through Discovery.

### W3. The team
- [ ] `propose_members` (PM only): a team card with each member (role, soul, skill, model, reports to); approve one, turn one down, **Add all**
- [ ] On approval: create or reuse the agent, assign its role; the hierarchy shows on the workspace page
- **Check:** tests for approving one member, all members, and turning one down; with a real agent, the PM proposes a team after Kickoff.

### W4. Verticals
- [ ] Verticals on the workspace; `propose_vertical` (PM only) as an approval card
- [ ] A card's `vertical` (one); Board: a filter, and lanes grouped by vertical
- **Check:** tests for proposing, approving, and assigning cards; in the browser, Board filtered and grouped.
