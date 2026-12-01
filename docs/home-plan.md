# Home: the main agent, the hierarchy, and reviews

The home page is where the user talks to one **main agent**, which runs an organisation of agents that report up a chain. Mockups (agreed 4 Nov 2026): https://claude.ai/artifact/AQR3RnUFAhPbsY2LRBW7pQ, row 2 (Home, Review sheet, Hierarchy, Card thread).

## Decisions

- **Home:** the chat in the middle, the "Pulse" sidebar on the right (needs you, working, up next, plans). One continuous feed. A conversation (Home, a workspace's chat, the chat beside a package page) loads its last 50 posts and 50 older ones each time it is scrolled near the top, keeping the place (`home.feed` with `before`; it then follows changes `from` the oldest post loaded; `shell/src/lib/feed.ts`).
- **Talk to:** a dropdown in the message box; the main agent by default, any agent on request. A direct conversation also shows in that agent's own scope.
- **Cards** in the feed come in three sizes: compact (inline), expanded (a sheet over the chat that hides the right sidebar; Esc closes; its own link), full page (pop out).
- **Cards come from packages.** A package declares card kinds with a compact and an expanded view (catalog or iframe, as today). The core provides the shared ones (task, approval, learning, findings, text). Every card carries a plain-text summary, so the feed reads right when its package is off.
- **Hierarchy:** like an organisation. The main agent on Home; a lead per project; seniors, mids and interns on cards. Each agent posts only in its own scope (Home, a project, a card), enforced by its token. Packages declare what a scope is (Projects: project → card; others their own).
- **Reporting goes up one level at a time,** compactly: a headline (~30 tokens) pushed up, a summary (~200) kept on the card, full detail only on request. Leads roll up their cards; anything blocked passes straight through. Issues are structured (severity, blocking, what is needed).
- **The main agent starts fresh each time it wakes,** with its soul, a digest of what is open (kept by Drydock, not the AI) and the new reports; older reports are looked up with a tool. Agents wake on events, not in a loop; each scope has a budget.
- **Risky actions** (running commands, publishing, spending, touching files outside the scope) go straight to the user, never up the chain.
- **Changes are held until approved** (a project may choose apply-then-review). Code on its own branch; notes, documents and records as a proposed version beside the live one.
- **What needs approval is set by rules, not agents:** just do it (with Undo) / review / always ask. Packages set the defaults per kind of task; projects and agents can loosen or tighten them; out-of-scope changes always come for review.
- **The module decides the approval unit:** a card, or a phase of dependent cards approved together.
- **Senior agents review before the user.** The user's comment goes back to the same worker, in the card's thread, with the lead taking part; the next version shows only what changed since the comment.

## Build order

Each milestone is usable on its own; each ends with its own check.

### H1. Home feed and the main agent: done
- [x] `posts`: the core collection behind every feed (scope, author, kind: text, line or card; summary; card data or a record it follows)
- [x] The main agent: a built-in agent profile ("Drydock", editable like any agent; engine default: Claude Code on the user's plan). Each message is a fresh run with its soul, learnings, the open-work digest and what is new
- [x] Its tools: `post`, `show_card`, `catalog` (packages, their tools and card kinds; agents and their roles), `delegate` (a task to an agent), `report_of` (a scope, at headline, summary or full depth)
- [x] The home page: the feed, the Pulse sidebar, the message box with "Talk to", engine and model, plan usage and attachments
- [x] The sheet: a card expanded over the chat, sidebar hidden, linkable; "pop out" to a page
- **Check: passed** with real Claude Code (throwaway library): asked who it is and what exists, it answered from its catalog; asked to have Quill write a release note, it asked to delegate (approved from the feed's card), Quill ran, its task card showed the result, the sheet showed its session. Also: Drydock's own read and post tools need no permission; handing work on asks. Tests: `test/home.test.ts`

### H2. Cards from packages: done
- [x] `provides.cards` in package.yaml: a kind, its data schema, a compact and an expanded view
- [x] The core's card kinds: task, approval, learning, findings, text, line
- [x] Rendering in the feed and the sheet; the summary when the package is off; cards that follow a record update live
- [x] Projects and Board provide their cards (project roll-up, card status)
- **Check: passed.** Tests: `test/cards.test.ts` (a test package's card kind with a schema; turned off, its cards keep their summary). With real Claude Code: asked about Punjab Garage, the main agent found the card kinds in its catalog and showed the Projects card (with Board's in-progress list drawn inside it through the slot) and the Board card. Agents show core cards of kind text and findings; task, approval and learning cards are Drydock's own. A Home answer is what the agent said after its last tool call

### H3. Scopes and the hierarchy: done
- [x] Packages declare scopes and their parent (Projects: `projects`, `cards` → `project`)
- [x] Assignments: a scope's agents and their roles (lead, senior, worker, reviewer) and who they report to; phases in Board (cards grouped, with an approval unit)
- [x] Scoped session tokens: post only in its scope; write only what its scope owns; anything else comes to the user
- [x] `report(headline, summary, issues)`: kept on the scope, sent to the parent agent; leads batch roll-ups; blocked items pass straight up
- [x] Waking on events (a card moves, a report arrives) with batching; a budget per scope, shown beside plan usage
- **Check: passed.** Tests (`test/scopes.test.ts`): a lead puts a worker on a card; the worker's report goes to the card's reviewer, who is woken and rolls it up to the lead, who rolls it up to Home as one line; a blocking issue reaches Home at once; an agent cannot change a card in another project; a lead's budget stops runs and Home says so. With real Claude Code: Quill as Punjab Garage's lead, woken by a message in the project, looked at it, reported (a report card in the project, the headline as one line on Home) and answered in the project's thread. Not built: waking on board events other than reports and messages (a card moving lanes); phases are H4

### H4. Changes held for review: done
- [x] Proposed changes: a held version of notes and records; code on a branch per card (a worktree at `.drydock/worktrees/<scope>`, from the project's `repo`); change sets per card and per phase (`changesets`, `host/src/changes.ts`)
- [x] Review rules: package defaults per collection (`provides.review`: create, edit, delete as auto or review; `phaseField`), the core's default for notes (a new note at once with undo, edits and deletions held). Not built: project and agent overrides, always-ask for external and irreversible actions; out of scope is refused (H3), not held
- [x] The senior review step before the user: the card's reviewer (or senior) is woken on submit and approves or sends it back (`review_changes`)
- [x] The review sheet: changes grouped by card; code diff, note with word-level tracked changes, record before and after, image; comments anchored to a file; keyboard (A, C, J, K). Not built: anchors to a line or paragraph, images side by side, approving part of a phase, a package's own previews
- [x] Comments go back to the same worker in the card's thread (the project is told); the next version can show only what changed since the comment; approving merges (`--no-ff`) and applies held edits; undo reverts the merge and restores the records (any time, no window)
- **Check: passed.** Tests (`test/changes.test.ts`, against the fake agent and a real git repository): the worker writes on its branch, the reviewer sends v1 back, v2 reaches the user while main is untouched; a comment brings v3 with a since-comment diff; approve merges, undo reverts; Board's phase waits for both cards and is approved together; a held note edit applies on approval and undoes; a note made at once can be undone. In the browser: the review card, the sheet (diff, tracked changes, J/K/A), approve, undo, and the review under Needs you
- **Check (the whole plan):** the canvas's story end to end with real agents: a request to the main agent, a lead's phase of four cards, a senior's review, the user's comment, v3, approval applies the phase, the release notes follow

## Open

- Where this sits against the plan's Phase 3 (the OBS overlay and the secretary dashboard as packages), which has not started.
- Notifications outside Drydock (a ready review, a blocked card) are not designed yet.

## Chat apart from activity, and one inbox (30 Nov 2026)

Asked for by the user after using Home with three workspaces: the conversation with the main agent was buried under workspaces' reports, and the counts of what waits on them disagreed.

- **Two sides of the feed** (`shell/src/views/HomeView.tsx`): **Chat** is what the user said, what the main agent said and did, and any agent's full answer. **Activity** is the rest: one-line reports, findings, learnings, changes applied. Activity shows how many posts arrived since it was last opened (kept in the browser). An agent's repeated one-line reports fold into its latest ("and 3 earlier updates"). Both have day separators.
- **One "Needs you" list, one count** (`useHome`), used by the header and the rail: changes to review, permissions asked, what each workspace waits on the user for (from `workspaces.activity`: a Brief, a spec's verdict, a PM's question), and memories to approve. Each opens where it is answered.
- **Memories are decided in the rail**: kept or turned down one by one, or all of one agent's at once (not offered when the danger checks flagged any).
- **A strip of workspaces** under the greeting: phase, how many are at work, how many things wait on the user.
- The rail no longer repeats plan usage (the sidebar has it); "Up next" names each card's workspace and opens it. The message box shows the agent's model, not the week's usage.
