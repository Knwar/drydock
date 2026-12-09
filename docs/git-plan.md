# Git: changes you can see, review and trust

Agreed with the user on 16 Nov 2026; all six steps built the same day. Drydock already holds an agent's code on its own branch until you approve it (`host/src/changes.ts`, see `docs/home-plan.md` H4). This plan makes that safe for a developer's own checkout and easy to follow. It adds a pull-request review inside Drydock, checks on every submit, early conflicts, readable history, a GitHub package, and milestones as tags.

## What you see, and when

- **Each version an agent submits** is one entry in the card's thread, with its *brief*: what changed and why, the files with their +/−, and the checks. A version is the unit worth reading; a raw commit is too small.
- **Each milestone** (every card of a phase landed) is a digest in the workspace's thread: what the phase delivered, card by card, with a git tag. A note *Releases/<workspace>/<phase>* holds the release notes.
- **Every change set is a pull request in Drydock**, with a review page:
  - a description;
  - versions;
  - files changed, with diffs and "since my comment";
  - checks;
  - conflicts with the target;
  - comments;
  - Approve (lands it), Request changes, Turn down.

  You can **start one yourself** from any branch of a workspace: your own work, or an ad-hoc agent's branch. It is reviewed and landed the same way.

## Decided (16 Nov 2026, the recommendations)

1. **Landing: squash by default.** One commit per card on the target branch, authored by the agent, committed by you, with the card's brief and trailers. A merge commit can be chosen per workspace. Rebase is not offered.
2. **Your checkout is never disturbed.**
   - Drydock lands on the target branch without using your working tree.
   - If you have the target checked out, your folder is fast-forwarded, which git allows past uncommitted edits to other files.
   - If your uncommitted edits touch the same files, nothing lands: you are told which files, to commit or stash first.
   - If you are on another branch, the target moves and your folder is untouched.
3. **Checks block approval when they fail**, with a per-workspace switch to "warn only". Drydock runs only commands you saved in the workspace's settings. It suggests them from the project (package.json scripts, Makefile, pyproject, Cargo, go.mod), but never runs a suggestion you did not accept.
4. **GitHub and Gitea through one package (`git`), each signed in with a token you enter** (`github-token`, `gitea-token`) (Settings › Providers and secrets, the existing `secrets` capability). Packages run no programs, so a package cannot use the `gh` CLI. Pushing uses the machine's own git sign-in, through a core capability.
5. **Pushing only through a package you approved with the `push` capability, and only for workspaces where you turned it on.** The core still never pushes on its own.

## Problems this fixes (found 16 Nov 2026)

- Approve ran `git merge` in your folder: onto whatever branch you had checked out, failing on your uncommitted edits.
- A card's branch started from `HEAD`, whatever branch that was, and was never updated: conflicts appeared only at Approve.
- Nothing ran tests on agent code.
- Worktrees and branches of turned-down or undone work were never removed.
- Commits were all "Drydock agent", with no link to the card.
- Three separate git helpers (`git.ts`, `changes.ts`, `agents.ts`).
- No branch list, commit log, or way to open a card's work in your editor.

## Steps

### Step 1 (G1, G2, G8): one git module, landing that spares your checkout, housekeeping (built)

- [x] `host/src/git.ts` holds every git call: no prompts (`GIT_TERMINAL_PROMPT=0`), a timeout, readable errors. It provides:
  - `land` and `unland` (through `git merge-tree --write-tree`, `commit-tree`, and a checked `update-ref`, or a fast-forward of the checkout that has the target);
  - `conflicts`, the target branch, and who has a branch checked out.

  `changes.ts` and `agents.ts` use it.
- [x] Each workspace has a **target branch** (default: the branch checked out when the first card starts, else `main`) and a **landing** setting (`squash` or `merge`): `workspaces.setGit`. A card's branch starts from the target, not from `HEAD`.
- [x] Approve lands as above. A new filter point, `changeset.approve.before`, lets a package veto it (checks, a pull request still open). Undo lands the reverse of the change the same way.
- [x] Housekeeping:
  - landing, turning down, or undoing removes the card's worktree;
  - landed and turned-down cards' branches are deleted after 7 days;
  - `git worktree prune` runs on start.
- Verified (`test/changes.test.ts`, 9 tests):
  - a card lands on `main` while the folder is checked out on another branch, and the folder is untouched;
  - with `main` checked out and an unrelated edit, the folder is fast-forwarded and the edit kept;
  - an edit to the same file refuses, saying which file;
  - squash makes one commit authored by the agent;
  - merge mode makes a merge commit;
  - undo reverses it;
  - turning down removes the worktree.

### Reviewed work lands on the reviewer's approval (built, 8 Dec 2026)

- [x] A card's reviewer is its own reviewer or senior, else the nearest one above it (the workspace's team), else the workspace's lead; never its worker. One from the team is put on the card as its reviewer (an agent runs only where it is assigned). Before this, only a reviewer on the card counted, and the PM assigns the team to the workspace, so every change went straight to the user.
- [x] Code tab › Where work lands › **Approved by**: the reviewer agent (the default: its approval lands the work, and Board moves the card to Done) or me, after the reviewer (`workspaces.setGit` `approver`). The reviewer is told it is the last to look. A package's hold (`changeset.approve.before`, such as CI set to block) still stops it: the work then waits for the user, with why. A pull request the user started always waits for the user. Undo works as before.
- [x] A reviewer always reads with fresh eyes (9 Dec 2026): any run of an agent assigned as reviewer, on the card or on the workspace above it, gets its soul and skill only, not its memory or learnings, whoever woke or delegated it. Before, a card review was a plain wake that carried its memory, and spec reviews were fresh only when the PM remembered to ask (6 of 12 were).
- Verified (`test/changes.test.ts`): a card with no reviewer of its own gets the team's; its approval lands the work and the card is done; nothing asks the user.

### Step 2 (G4): checks on every submit (built)

- [x] Workspace settings: the checks (name, command), a setup command run once per worktree (`npm ci`…), and block or warn. Suggestions are detected from the project, and none runs until saved.
- [x] Until they are chosen, an active workspace asks, on its Overview (and Home, and a paired phone): "Choose how agents' changes are tested", showing what Drydock suggests with **Use these** and **No checks** (`workspaces.decideChecks`); either clears it, and Workspace settings edits them later (6 Dec 2026: it used to point at Code, where there was nothing to do). Asked only while agents are changing the project (a card in progress or in review, an agent on a card, or changes not yet landed): an idle workspace is not "needs you" for it (8 Dec 2026).
- [x] **Not asked any more** (9 Dec 2026, the user's call: they are not dangerous): the first change checked in a workspace that never chose saves and uses the checks the project suggests, and its chat says so once ("Drydock tests agents' changes here with tests (`npm run test`)… Change them in Code › Settings", or that the project suggests none). Nothing waits on the user for it. `workspaces.decideChecks` and the phone's checks item still work, to change them.
- [x] On submit, the checks run in the card's worktree, in the background, one at a time, with a 10-minute cap each. Results are kept on the change set (`checks`: version, status, each check's result and the tail of its output).
- [x] The reviewer agent's wake includes the results. With block on, a failed check sends the version back to the worker with the output instead of on to the user. Approve is refused while checks run or have failed.
- Verified (`test/changes.test.ts`):
  - suggestions from a package.json, none saved;
  - a failing check sends v1 back with its output;
  - a passing one goes on;
  - Approve is refused while checks run;
  - warn-only lets a failure through, marked.
- A change set's status is `checking` while its checks run (`workspaces.checks`, `setChecks`, `suggestChecks`). What a check or the setup writes into the worktree is committed with the next version unless git ignores it (`node_modules/` usually is).

A bug card's reproduction runs with the checks (18 Nov 2026): it must pass on the card's branch and fail on the target (in a worktree of its own, with the test files the branch adds); see `docs/plan.md`, "Cards that say enough, and work that proves itself".

### Step 3 (G3): branches kept fresh, conflicts early (built)

- [x] On submit, and whenever something lands, every open change set of the repository is checked against its target (`merge-tree`): how far behind, and which files conflict, kept on the change set.
- [x] On submit, a branch behind its target with no conflict is brought up to date in the worktree. One that conflicts is marked, and its worker is woken to merge the target and resolve.
- [x] A phase lands in order, each card checked against the one before (a merge queue). One that fails stops there; the cards before it stay landed.
- Verified (`test/changes.test.ts`): two cards change the same file and are approved together. The first lands; the second is refused, saying the first was applied. It is marked as conflicting, and its worker is told, merges main in and submits again. Then it lands.
- A submit that conflicts with the target is refused at once, with the files and the command to run. A branch only behind is merged up to date. What the card changes is measured from where it meets the target (`base`). Each change set keeps `fresh`: target, behind, conflicts.

### Step 4 (G5, G7, and what you see): commits, briefs, pull requests, the Code tab (built)

- [x] Submit commits are authored by the agent (`<Name> (Drydock) <agent+<name>@drydock.local>`), with the trailers `Drydock-Card` and `Drydock-Session`. A landing commit is committed by you (the repository's git identity), with the card's title, its brief, its versions and review, and the trailers `Drydock-Card` and `Approved-By`.
- [x] Each version's card in the thread shows its brief, the files with +/−, and the checks.
- [x] **Milestones:** when the last card of a phase lands, the workspace gets a digest card (each card's title and brief, with the commit range). The target is tagged `phase/<name>`, and the note *Releases/<workspace>/<phase>* is written.
- [x] **Pull requests in Drydock:**
  - the review sheet becomes the pull-request page: a description, versions, files, checks, conflicts, comments, and the actions;
  - **Start a pull request** (`changes.open`) from any branch of a workspace into its target, by the user, with a title and description;
  - it has no worker to send comments back to: you or an agent you hand it to make the changes;
  - Approve lands it like any other.
- [x] **A Code tab in each workspace:**
  - the target and landing settings;
  - your folder's branch and uncommitted files;
  - every Drydock branch (its card, ahead/behind, conflicts, last commit);
  - the target's log (its card trailers linked to the cards);
  - Start a pull request.

  On a pull request:
  - *Open in editor*: a `vscode://file/` link, editor configurable;
  - the command to check its branch out. Your own commits on a card's branch become part of its next version.
- Verified:
  - `test/changes.test.ts`: authors and trailers in `git log`; the P1 digest, the `phase/p1` tag and *Releases/Punjab Garage/P1* when the phase landed; a pull request from the user's branch (refused for the target, an unknown branch, a second one), a new version when the user commits again, a comment kept, landed, the branch kept; the Code tab's data.
  - In the browser, on a scratch workspace:
    - the Code tab (landing settings, checks, your folder, branches);
    - **Start pull request** from `feature/coupons`, on to its page (checks passed, up to date, the diff);
    - a card's pull request with its checks.
- The pull-request page is the review sheet with a header for each change set:
  - its status, title and version; branch → target with up to date, behind or conflicts;
  - *Open in editor* (VS Code, Cursor or Windsurf, chosen on the Code tab and remembered in the browser) and *Copy checkout*;
  - its description, its checks with the failures' output, and its versions.

  It is at `#/pr/<ids>`. A version's card in a card's thread shows the files with +/−, the checks and conflicts, and opens it.

### Step 4b: the Code tab as in an IDE, and a change that explains itself (built, 6 Dec 2026)

Asked for: Code was hard to move around in, git in it was only a list, and a card's change with nothing submitted showed an empty page with buttons that did nothing.

- [x] **Moving around, read-only (as VS Code):**
  - the side panel has three views switched at its top: *Explorer*, *Search*, *Source control* (a count of changed files and changes waiting for you);
  - Explorer: the agents' work in short (waiting for you, in review, in progress), the file tree, packages' panels. The tree is moved through with the keyboard (up and down, right and left to open, close or go to the parent, Enter or Space to open, a letter to jump to a name), shows git's letter on each file (M, A, D, U, R, ! in conflict) and a dot on folders that hold changes, keeps the open file shown and marked, folds all at once, and remembers its open folders per workspace;
  - *Go to file* (Cmd/Ctrl+P, and a button): a palette matching letters in order over every file (`workspaces.findFiles`: git's tracked files and new ones it does not ignore; in a folder without git, a walk that skips `node_modules`, `.git` and build folders), the files opened lately first;
  - *Search in files* (Cmd/Ctrl+Shift+F, `workspaces.search`: `git grep`, a plain string in any case by default, match case and patterns when asked), grouped by file; a line opens the file at it, marked;
  - tabs as in an editor: one click opens a file in preview (in italics, replaced by the next), a double click keeps it, a middle click closes; they scroll rather than being cut, and are remembered per workspace. `f:<path>:<line>` opens a file at a line; older addresses still work;
  - a file shows the folders above it (each opens in the tree), line numbers, and, when it differs from the last commit, *File / Changes*.
- [x] **Source control, for your own folder** (all git in the daemon; the owner only, never an agent's or a package's token): the branch with switching and making one, ahead and behind its upstream, *Pull* (fast-forward only) and *Push* (never forced; a branch without an upstream is published to origin); the staged, changed and new files, each opening its diff in a tab, with stage, unstage, and discard (asked in the page, said to be for good; new files are never removed); a message and *Commit* (your identity and hooks; with nothing staged, *Commit all changes* says it stages everything); git's own words when it refuses. Nothing runs while git is in the middle of a merge or rebase: the page says to finish it in a terminal. Never `--force`, `reset --hard`, `clean` or `stash`. *History* of the current branch (the cards and pull requests linked) opens each commit in a tab with its files and diffs; *Branches* (with starting a pull request) is there too. Methods: `workspaces.gitStatus`, `gitDiff`, `gitStage`, `gitUnstage`, `gitDiscard`, `gitCommit`, `gitSwitch`, `gitPull`, `gitPush`, `gitLog`, `gitShow` (`host/src/checkout.ts`).
- [x] **A change that explains itself** (the review sheet, wherever it is used): what it is for (the card or spec, linked), who works on it and whether a run is live now (linked), its branch and where it lands, since when, and one sentence on what happens next for each status. What the agent has in its worktree and has not submitted (`changes.progress`: commits since the last version, or since the branch started, and its files, committed or not) is listed apart, read-only, marked *Not submitted yet: this can still change*; a gone worktree, or a branch that has not moved, says so. The submit's summary is shown as *What changed and why*. Approve, Request changes and Turn down show only when there is a version to decide on; before one, *Stop the run* (when one is live) and *Turn down…* (asked in the page).
- Verified: `test/code.test.ts` (16 tests, over the socket, in temporary repositories): find and search (with and without git, case, patterns, a query starting with a dash), status, stage, unstage, discard (and a new file refused), paths outside the folder refused, commit with your identity and a failing hook's words, branches made and switched (git refusing to lose changes), push, publish, pull fast-forward only (refused when both sides moved), everything refused mid-merge, history and a commit's files and diffs, every method refused to an agent's token, and an agent's unsubmitted work before and after a commit and once turned down. `shell/src/lib/code.test.ts` (16 tests): matching file names, the addresses, the tabs with their preview, the tree's keys, git's letters, what happens next. Not yet checked in a browser.

### Step 5 (G6): the GitHub and Gitea package (built)

- [x] Core: the `push` capability (`packages.push`: a workspace's branch to its `origin`, with the machine's git sign-in, only for workspaces with pushing on) and a `review.panels` slot in the pull-request page.
- [x] `packages/git` (GitHub and Gitea, added 16 Nov 2026 for projects on both). Each workspace's server is found from its remote (github.com, or a Gitea server listed once for all) or set on its Settings tab, with the server's address (Gitea, or GitHub Enterprise's API) and repository. It signs in with `github-token` (Bearer) or `gitea-token` (token). CI is GitHub's check runs or Gitea's commit statuses (the latest per context). Line comments are GitHub's on the pull request, or Gitea's under each review. With CI set to block, CI that cannot be read holds landing too. For each workspace:
  - on submit, push the card's branch and open or update a pull request (title, brief, link back);
  - its panel on the pull-request page shows the GitHub pull request, its CI checks and its review comments;
  - when Drydock lands it, push the target and close the GitHub pull request with a link to the commit (a merge-mode landing shows as merged);
  - `changeset.approve.before` waits for CI that is still running, when the workspace asks it to.
- Verified (`test/git.test.ts`, against a fake GitHub and a fake Gitea, with pushes going to bare repositories through git's `pushInsteadOf`):
  - the package asks for push, both tokens and the internet, so it is approved when turned on;
  - on Gitea, found from the listed server: opened with its token, statuses and review comments shown; running, failing and unreadable CI each hold landing; landed and closed;
  - on GitHub, found from its github.com remote:
  - with pushing off, nothing reaches GitHub or the remote;
  - with it on:
    - the card's branch is pushed and its pull request opened (title, head, base, body), said in the card's thread;
    - the panel's status shows the pull request, its CI and a review;
    - running and then failing CI each refuse landing;
    - once CI passes, it lands, `main` is pushed and the pull request is closed with "Landed in Drydock as …".
- Also built:
  - `workspaces.setGit` takes `push` (a switch on the Code tab, off by default);
  - `network: internet` can be declared by a package, shown when approving it, not enforced;
  - a filter hook's host can read the package's granted secrets (`ReadApi.secret`), since a filter may need a token to decide;
  - at `drydock init`, a bundled package that pushes or reads a secret is installed but off, for the user to approve;
  - the package's settings card on a workspace's Settings tab: its repository and whether CI blocks landing.
  - its *Git integration* section on Settings › Providers and secrets, after API keys (`provides.credentials`, a new manifest field): GitHub and Gitea with their token status, and a picker to add or replace a token. Drawn by the shell; the value never passes through the package.

### Step 6 (G9, G10): milestones for Tech spec, and the library backed up (built)

- [x] Tech spec's drift check gets the exact commits of the phase (the range from the milestone digest), not a search.
- [x] Settings › Library: back up the library to a private remote of your choice (the machine's git sign-in). *Back up now*, and daily when on. The library's history is committed first.
- Verified:
  - `test/backup.test.ts`: nothing is pushed until a remote is set; a dash-led remote is refused; the library's history, with a new note, reaches a bare remote, and the outcome is kept; cleared, the remote is removed and daily turned off.
  - Tech spec's commits in the drift check are **not covered by a test**. Change sets are written only by Drydock, so a test would need a card run through a git workspace inside the Tech spec suite. Built (0.2.1, which now also reads `changesets`, so it needs approval again): `driftDue` keeps the phase's landed commits and target, and the checker is told them, with `git show` and `git diff` to read them.
- Milestones name a phase by its record's name (Plan's `phases`) when a card's phase is an id.

## Where it lives

| Module | What changes |
|---|---|
| `host/src/git.ts` | Every git call; landing; conflicts; branches |
| `host/src/changes.ts` | Branch from the target; land, unland, housekeep; checks; freshness; trailers; pull requests started by the user; milestones |
| `host/src/workspaces.ts` | Target, landing, checks and editor settings; the Code tab's data |
| `host/src/checkout.ts` | Git in your own folder for Code: status, stage, commit, branches, pull, push, history; going to a file and searching |
| `host/src/agents.ts` | Ad-hoc worktrees through `git.ts` |
| `sdk/src/hooks.ts`, `rpc.ts`, `changes.ts` | `changeset.approve.before`; new methods; the change set's new fields |
| `shell` | The pull-request page, the Code tab, the workspace's git settings |
| `packages/git` | Step 5: GitHub and Gitea |
| `packages/techspec` | Step 6's drift range |
