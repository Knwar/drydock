# Home: the main agent, the hierarchy, and reviews

The home page is where the user talks to one **main agent**, which runs an organisation of agents that report up a chain. Mockups (agreed 4 Nov 2026): https://claude.ai/artifact/AQR3RnUFAhPbsY2LRBW7pQ, row 2 (Home, Review sheet, Hierarchy, Card thread).

## Decisions

- **Home:** the chat in the middle, the "Pulse" sidebar on the right (needs you, working, up next, plans); replaced on 4 Dec 2026 by the lines (see "Home as lines" below), the chat moving to a dock. One continuous feed. A conversation (Home, a workspace's chat, the chat beside a package page) loads its last 50 posts and 50 older ones each time it is scrolled near the top, keeping the place (`home.feed` with `before`; it then follows changes `from` the oldest post loaded; `shell/src/lib/feed.ts`).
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
- [x] Questions go up the hierarchy (agreed 4 Dec 2026), as in a company: the user (or the main agent) > PM > team lead > agent. An agent's `ask_user` goes to whom it reports to on its scope (`scopes.reportsTo`: a higher role there, else the nearest lead above; so a worker asks its senior or team lead, else the PM, and a team lead the PM). That agent is woken (`Home.ask` in `host/src/home.ts`, a `wake` run with the question in the session's `asked`) to answer it with `answer` (`home.reply`), or pass it up with `ask_user`, the questions in its own words. The answer is posted and the first asker runs on with it on its scope; those who passed it up are told in a line on their scopes. One that cannot be run (no automated runs, its budget spent), fails, is cut off, takes over 15 minutes, or ends its turn having done neither passes it up by itself; a question only moves up, so it ends with the user at the latest. Only the PM's and the main agent's questions (and those of an agent with no place on its scope) are cards for the user, as before: the card names the first asker and who passed it up, and the user's answer goes to the first asker (`home.answer`). The exchange (who asked whom, what, the answer) is posted as plain posts in the workspace's chat (else the asker's scope). **Since 9 Dec 2026 the main agent stands between the PMs and the user** (the user: "the main agent is the highest agent, just below the user"; it decides like a manager). A PM's question (its own, or one passed up to it) goes to the main agent (`Home.askMain`), which is told what is going on, what the user said in that workspace and what they settled before it started. It answers what the user settled already, and makes the judgement calls the user would likely agree with (a library, the order of work, a trade-off within the Brief), saying why. It passes up with `ask_user` only what costs money or signs up for a service, is risky (security, people's data, deleting, legal), changes the product's direction, or is one of the user's own approvals (Brief, tech spec, plan, landing, permissions). What it decides is posted to the asker and, for the user to read when they like (`fyi`), on Home as "Decided for …". It carries on its conversation with the user (kept sessions), so it remembers what they told it. Not yet: blocking issues in reports still go straight to the user, not through it. Tests: `test/questions.test.ts`
- **Check: passed.** Tests (`test/scopes.test.ts`): a lead puts a worker on a card; the worker's report goes to the card's reviewer, who is woken and rolls it up to the lead, who reports to the main agent (since 8 Dec 2026, in the project's own chat, which its line on Home shows: Home holds only the main agent's own work); a blocking issue is said at once in the project, as needing the user; an agent cannot change a card in another project; a lead's budget stops runs and the project says so. What a project's agents want to remember is asked on that project's line. With real Claude Code: Quill as Punjab Garage's lead, woken by a message in the project, looked at it, reported (a report card in the project, the headline as one line on Home) and answered in the project's thread. Not built: waking on board events other than reports and messages (a card moving lanes); phases are H4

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

## Home as lines (4 Dec 2026)

The user chose the mockup "The line" for Home, keeping the sidebar and the rest of the frame as they are. The feed in the middle and the Pulse rail (Needs you, Working, Up next, the workspace strip) are gone; what they showed is now in the lines.

- **Every project is one line** (`shell/src/views/HomeView.tsx`, decided in `shell/src/lib/home.ts`): its name (opening its Overview) and how it stands ("Architect working", "Nobody working", "Moving", "Quiet"); **what happened**, the last three things from its chat (reports, what the user decided, the PM's words) and runs that ended on its cards and specs in the last day, each with who and how long ago; **your desk**, one column through every line: a button naming the most important thing that waits on you there by what you do ("Approve the Brief", "Answer 3 questions", "Review the change"), "+N" when more wait, with a hatched stretch before it saying how long the line has waited; "Nothing needed" when nothing does; and **what comes next**: who works now (live), what an agent has, what the starter list says follows, queued cards, or "<PM> picks it up". Nothing is said there that the daemon does not know.
- **Order:** lines that wait on you first, the longest waiting first; then those on the move; then quiet ones. What waits on you outside any project (the main agent's questions, a run asking that no project lists, reviews of changes in no project, memories to approve) has its own line at the top, named after the main agent.
- **Deciding in place:** a desk button opens the decision under its line, one at a time, the most urgent open to begin with: what is asked and why (the Overview's words), the thing itself with its buttons (the review, the spec, the Brief, the run that asks, the card that asks, the PM's conversation, the memories), the others waiting on that line, and a link to it in the project. Once decided, the line's next item shows, or the line moves on.
- **Above:** the greeting, how many decisions are at your desk and how many projects they stop, and how many have an agent working; then "Work runs until it reaches you." **Below:** a legend, "Cards done today" (cards in the Done lane that last changed today; opens Activity), and the message box to the main agent. Sending opens the conversation in a dock beside the lines, with Chat and Activity as before; a card opened from a link opens in a sheet there.
- **Narrow pages** (a container query on the page, so the sidebar's width counts): each line becomes a strip: name and status, what happened in a sentence, the desk button full width beside a hatched rail, then "Then: …".
- **Permissions go to the tray** (4 Dec 2026, `docs/agent-safety-plan.md`, "Where permissions are answered"): a line stopped by a permission still shows as stopped at the desk; opening it (the desk button, or "Also waiting") opens the permission tray on that request instead of the agent's session. The Overview does the same. A permission item names its run (`agents/<session>`), also in a workspace's chat.
- **Since when:** `workspaces.activity` now says since when the Brief, Kickoff (the PM's last word), a review and a permission have waited. The checks item has no time.
- Tests: `shell/src/lib/home.test.ts` (the desk button's words, a line's state, status, wait and what comes next, what happened, the order, the counts); `test/activity.test.ts` (since when Kickoff and the Brief wait).

