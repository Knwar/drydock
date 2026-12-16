# Git like an IDE, and a branch for each phase (15 Dec 2026)

The user asked for git in Drydock to work as it does in VS Code and other IDEs,
and for each phase to work on its own branch, pushed, with a pull request, a new
branch for the next phase. A hard rule stands over all of it: Drydock never pushes
to the main branch (main, master, or the default branch GitHub names), from the
Code tab, a package or an agent.

## 1. The Code tab's source control, as in VS Code

What VS Code's Source Control view does, in your own folder, all run by the daemon:

- [x] **Fetch** (`git fetch --prune`), by hand and when the Code tab opens (at most every 3 minutes): ahead and behind are then true.
- [x] **Pull** fast-forward; when both sides moved, git's refusal offers **Pull with merge** or **Pull with rebase**.
- [x] **Sync**: pull, then push (on the main branch: pull only).
- [x] **Branches**: local and remote. A remote-only branch is switched to by making a local branch that tracks it. A new branch can start from any branch, local or remote, and never tracks the branch it starts from (so it publishes under its own name). Rename. Delete (a branch not merged asks first; the current branch and an agent's open work cannot be deleted).
- [x] **Merge into the current branch** (`git merge --no-edit`). Conflicts are listed; staging a file marks it resolved.
- [x] **Finish or abort** what git is in the middle of: a merge (commit), a rebase (`--continue`), a cherry-pick or revert. Staging and committing work while merging.
- [x] **Stash**: save (new files too, with a message), list, apply, pop, drop.
- [x] **Undo the last commit** (its changes stay staged) and **amend**, both refused once the commit is pushed.
- [x] **Commit and push** (or publish). Commit and sync is not built: commit, then Sync.
- [x] **A pull request for the current branch** (the git package, with the token): the open one is shown with its link; otherwise one is opened into the main branch, after the branch is pushed.

## 2. A branch for each phase

A workspace setting, **Branch for each phase** (on for a workspace with a remote, unless turned off):

- [x] The first card of a phase makes `phases/<name>` (not `phase/`, the milestone tags' names) and every card of the phase lands there (reviewed in Drydock as now). A phase begun before the setting keeps the target its cards have.
- [x] Where it starts: the last phase's branch while its pull request is not merged (stacked, so work does not wait on you); otherwise the main branch as the server had it at the last fetch (hourly, and when the Code tab opens).
- [x] Each landing pushes the phase branch (never main). No pull request for each card: one for the phase.
- [x] When the phase's last card lands (its milestone), the git package opens the phase's pull request into the main branch (or into the last phase's branch while that one is open), with the phase's digest as its description.
- [x] Merged on GitHub, the main branch here is brought up to date (fast-forward only; your checkout is moved only when it is clean and on main), hourly and when the Code tab opens.

## Built (15 Dec 2026)

- Daemon: `host/src/checkout.ts` (fetch, pull modes, branches, merge, abort and continue, stashes, undo, amend, the main branch's name), `host/src/workspaces.ts` (the methods, sync, `catchUpMain`, the default branch asked of GitHub), `host/src/changes.ts` (`phaseTarget`, the milestone's `milestone` on the phase's last change set). The daemon fetches every workspace hourly.
- The git package (0.3.0, two new tools, so it is approved again): `git.branch_pr`, `git.open_pr`, the phase's pull request (`phasePr`), no pull request for each card on a phase branch.
- The Code tab: `shell/src/views/CodeScm.tsx` (source control, the branch's pull request), `WorkspaceCode.tsx` (the setting).
- Tests: `test/code.test.ts` (merge, undo and amend, stashes, remote branches, rename and delete, pull with a merge or rebase, sync on main, main caught up), `test/git-package.test.ts` (a branch's pull request; a phase's branch, pushed, its one pull request, main never pushed, the next phase stacked), `host/src/command-guard.test.ts` (never main).

Not covered yet:

- A phase merged on GitHub with **squash** is seen as merged only when GitHub deletes its branch (turn on "Automatically delete head branches"); with a merge commit, from the history.
- Pushing waits on the workspace's push switch (Code tab › Where work lands): without it a phase's branch stays here and Drydock says so.
- Gitea's phase pull requests are built the same way but not tested against the fake Gitea.
