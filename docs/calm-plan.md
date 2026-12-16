# A calm Drydock: nothing hangs on you, nothing repeats, agents keep their context

Planned 9 Dec 2026, from three audits of the live system (6 to 9 Dec: 395 agent runs, $149.67 recorded) and of every screen. Approved 9 Dec; being built on branch `calm-agents`.

## Built already (branch `calm-agents`, 9 Dec)

- The keeper wakes no PM while anything waits on the user; nudges are counted by the thing and kept on disk; a failed status check shows "could not check", never "nothing under way" (`docs/workspaces-plan.md`).
- Agents reflect only when the user corrects, refuses or stops them (`docs/agents.md`).
- A tech spec is read once a round, three times in all (`docs/techspec.md`).
- Reviewers always start fresh (`docs/git-plan.md`).
- An approved plan's phases start in order by themselves (`docs/plan.md`).
- Memory proposals no longer post chat cards or count as decisions.
- Agents cannot merge into the project's checkout around review (`docs/agent-safety-plan.md`).
- Checks: a project's suggested checks are applied on its first change, and the user is told in one line (`docs/git-plan.md`).
- Every item that waits on the user carries its `kind` and `subject`, and Home, Overview and the phone choose buttons from the kind (part of §1; the `waits` collection itself is still to build).
- Reports that reach a PM while all its workspace's work waits on the user are held and handed to it on its next run, not waking it (`docs/workspaces-plan.md`).
- Chat folds what repeats: one card per spec, plan, phase or review; progress folded (`shell/src/lib/fold.ts`). Quieter screens: Home rows in one sentence, no empty widgets or package tags, one-line counters, the reading and diagram folded (§4 in part).
- **Scored learning** (§3): every half hour, proposals are dropped in code (danger, Drydock's own tools) or scored 0 to 10 by the light model, +2 each time proposed again; 8+ kept, under 5 dropped, between held 30 days. Settings › Agents › an agent: **Learned by itself**, with Remove; Remove on every kept line (`docs/agents.md`, `host/src/learning.ts`). Not built: user corrections and refusals as score bonuses, an all-agents view, the line a day on Home, and a lesson about one project going to its workspace (they go where the agent proposed them).
- **Kept sessions** (§2): every run records the engine's session id. The next run of the same agent on the same scope, in the same folder and on the same engine, within 12 hours and under 120k context tokens, resumes it (`session/resume`, where the engine offers it) and is told only what is new: posts since, held reports, the phase, the Brief if it changed (`pm.since`). A wake, an answer, a question and work handed out on a card do the same. Questions from PMs now go to the main agent first, which decides like a manager and passes up only what is the user's (`docs/home-plan.md`). So does the main agent on Home (and any agent the user talks to there): it is told what is going on now and what others posted since, and remembers the rest of the conversation. A reviewer, or a run asked to be fresh, never resumes; if resuming fails it starts fresh with the full context (`host/src/agents.ts` `keptFor`). Checked against the stand-in agent only: a real Claude session resumed through the sandbox is still to check on the live daemon.

## 1. Waits: record, then resume (larger)

One record per thing that needs the user, instead of the same item rebuilt from text on Home, Overview, chat cards, the workbench and the tray.

- **Data:** a core `waits` collection, with these fields:
  - `kind` (review, approve-spec, approve-plan, approve-brief, question, permission, access, start-phase, stuck);
  - `subject` (the record it is about);
  - `workspace`;
  - `askedBy` (agent, scope, engine session);
  - `since`, `say` (plain), `detail`;
  - `resume` (who runs, on which scope, with what prompt);
  - `status` (open, resolved, superseded).
- **Triggers:**
  - Creating a wait ends that thread's turn: no agent stays waiting, and nothing re-wakes it.
  - Reports from below are appended to the wait and delivered when it resumes.
  - The user's existing actions resolve the wait and run its `resume` once: approve, send back, answer, permit, decide.
  - A permission the user has not answered within a short grace period ends the turn in the same way, and the answer resumes the session.
  - A question the PM asks in prose is not a wait; only `ask_user` makes one.
  - A newer question closes the older one.
- **UI:** Home, Overview and the phone read only open waits. Each wait has one place to act (Overview's item panel); every other copy is a link without buttons. Buttons come from `kind`, not from guessing the text (`shell/src/lib/overview.ts`, `gateOf`). Counts are open waits only.

## 2. Sessions that keep context (larger)

- **The PM:** one engine session per workspace, resumed for every event and sent only what is new. It starts afresh, seeded with a digest Drydock writes, when its context passes a limit or the Brief changes.
- **A developer on a card:** one session per card, resumed for send-backs, failed checks and comments, and closed when the card lands or is turned down.
- **Reviewers:** always a new, fresh session (built).
- **First, check:** that `session/resume` (the Claude adapter has it) works through the sandbox and model choice. Each run today pays about 24k tokens to start.

## 3. Scored self-learning (larger)

- **Collecting:** at session end, Drydock collects the agent's `learn` and `remember` calls.
- **Dropped in code, for free:**
  - lessons about Drydock's own tools, which go to a product friction log instead;
  - one-off failures;
  - near copies.
  - Anything with a danger finding is never kept automatically.
- **Scoring:** one call to a light model, batched across sessions, rates each lesson 0 to 10 on four questions: will it apply again, is it non-obvious, did the fix work, is it specific. Code then adds:
  - a correction from the user: +3;
  - a step the user refused: +2;
  - the same lesson seen twice: +2.
- **Keeping:**
  - 8 or more: kept.
  - 5 to 7: held quietly, and kept if it comes up again.
  - Under 5: dropped, and logged for 30 days.
  - A lesson about one project only goes to that workspace's memory.
- **UI:** Settings › Agents › an agent shows a **Learned** list (text, date, the run it came from, score) with Remove and Pin, plus an all-agents view. Home's activity gets one line a day ("Agents learned 3 things"), never counted as a decision.
- **Backlog:** run the 148 proposals now waiting through the scorer once.

## 4. Less noise on screen

### Quick, under a day each

1. **Chat:**
   - Superseded cards fold: older copies of a spec card, questions asked again, and old "needs attention" reports. Only the newest stays open with buttons.
   - Consecutive "updates" lines merge into one.
   - Posts with no attention level count as updates.
2. **Overview:**
   - The PM dock shows the last message and a reply box, with no cards.
   - The four counters go.
   - "Where things stand" shows its headline only and is never cut mid-sentence.
   - Waiting rows carry no ids.
   - Done cards show titles only.
3. **Empty states and status that never changes go:**
   - "Under way" twice per workspace;
   - Happening now and Home's Working now when empty;
   - the legend and the slogan lines;
   - empty package widgets, and frames sized to their content.
4. **The chat workbench** stays closed until an agent works; the Readable / Everything control moves into the header.
5. **Home rows:**
   - one sentence in place of the cut-off chips;
   - one wait time;
   - "and N more";
   - changes to review named and grouped.
6. **Sidebar:**
   - one badge per workspace;
   - Notes icons, Graph and Tags folded;
   - Deploy and Deployments hidden where nothing deploys.
7. **Docs:**
   - no empty diagram frame;
   - "How a fresh reader understood it" folded and closed.

### Larger

8. **Say and Detail** (plain-language R4) for report cards, spec cards, card summaries and "Where things stand": ids, branch and function names only under Detail.
9. **Settings and screens:**
   - Workspace settings and New workspace get Advanced folds (ease plan E5, E6).
   - The Agents and Skills pages fold away token counts, levels and quality scores.
10. **Long PM replies:**
    - the first paragraph, then "Read more";
    - the PM is told to keep replies short.
11. **Board:**
    - the current phase only;
    - the part chip hidden when there is one part;
    - empty lanes folded;
    - Roadmap statistics under Advanced.
12. **Home's opened desk:** a short decision view, not the whole spec.

## 5. Tokens

- **Models by level:** the effort levels map to different models; card work goes by the card's size (below). PM catch-ups and fresh readings run on the light level.
- **Reports:** reports and package posts are handled in code when nothing needs deciding, and wake the PM only when something does.
- **Spec re-reads** send the changes, not the whole spec.
- **Budget:** a daily cost budget per workspace, replacing the 1,500-runs limit, which never comes into play.

### Usage cut (asked for 11 Dec 2026; built)

The day after the permission work, Drydock started 238 runs in 40 minutes: 145 safety checks, 51 keeper wake-ups and 42 runs of real work. Over the life of the library, 343 runs were the keeper waking PMs about leftover work.

- **The safety check runs only for what is risky.** In its own copy of the project (a worktree), a command or file change the guard finds nothing risky in goes ahead without the check or the user; the copy is reviewed before it reaches the project. The check reads what the guard marks, and what an agent outside a worktree asks; the same action in the same place reuses its answer for a day.
- **The keeper moves only work someone asked for.** It wakes a PM only in a workspace where the user (or the main agent for them) wrote in the last 24 hours, at most once an hour (`DRYDOCK_NUDGE_MS`), twice per item, and never again while the same things are stalled and the cards have not moved.
- **No work nobody asked for.** Discovery maps an existing project (what it is, parts, features, components and services, state, open questions), proposes verticals and a team, asks only what the files cannot tell (never what to build), and stops. Approving the Brief, adding the team or a vertical starts no work. Under way, the PM runs the work it was asked for and only that; leftover cards wait until someone asks for them.
- **Background work can be paused** (Settings › Background work; `background: false` in config.json): the keeper stops, and every wake that is not the user's (reports up, send-backs) is held and handed over when the user next writes there. Runs already going finish their turn; a developer's submitted change is still reviewed.
- **Where usage goes:** Settings › Background work counts the last 7 days' runs by kind (you asked, agents on cards and reviews, Drydock woke an agent, safety checks, spec readings, learning) with minutes run (`background.runs`).

### The 5-hour limit in 75 minutes (14 Dec 2026; built)

On 14 Dec, botbotbot used a Max plan's 5-hour limit between 07:15 and 08:28: about 1,200 Opus calls across 48 sessions, with 8 to 12 agents at once on 14 cards. Weighted by token type, 58% was cached reads (big contexts read on every call), 21% cache writes and 21% output. Developers on M cards were half of it, the PM 17% and reviewers 12%. Findings:
- **The PM's 120k cap never applied.** `keptFor` kept runs under the cap and then took the newest, so once the conversation outgrew it, Drydock resumed it from an older run that had been small. The PM went from 307k to 447k tokens in an hour, woken 22 times, re-sending the phase text and 30 posts each time.
- **16 of the 22 wakes were card reports.** Notes that blocked nothing counted as issues, so the hold for cards in their review loop did not apply.
- **Everything ran on Opus:** the levels mapped moderate to Opus, and the lighter review for S cards picks moderate.
- **One card had two runs of its developer at once**, in the same worktree: the PM handed it a second task while its first was running.

What was built:
- **Kept sessions:** the newest run decides, sized by the largest run of its conversation. A lead starts afresh past 80k (`DRYDOCK_KEPT_LEAD_TOKENS`), anyone past 40k after an hour idle. A PM starting afresh is told where the work stands (phases, open cards with who has them and their changes; `pm.standing`). On resume it is not sent its own posts or report lines, and gets the phase text only when the phase changed (`phaseAt`).
- **Package context once per conversation:** a block is sent again only when its text changed (`contextHashes` on the session).
- **How many run at once** (Settings › Background work; `runs` in config.json): 3 a workspace and 4 in all by default. Tasks handed out on cards and wakes past it wait (`run-queue.json`, kept across restarts) and start by themselves, best first: more work on a card under way, then reviews, then leads, then new cards. The user's own messages, and asks and answers between agents, never wait. A task for an agent still at work on that card waits for its run. `delegate` says a task is queued.
- **The plan's limit:** at `holdAtPercent` (85) of the 5-hour window no new card starts; work under way goes on until 95%. Each workspace with work waiting hears it once. The keeper does not call queued work stalled.
- **Wake urgency** (`scopes.wake`): at once for the user's words, a blocking issue or a question for the user, a stalled card, and package events (spec, plan, deploy). A card's report otherwise reaches its lead in a digest: when the workspace has room and nothing waits, or after 10 minutes (`DRYDOCK_DIGEST_MS`). Reports in a review loop that block nothing are held for the next wake. A permission the user allows or refuses wakes the agent that asked, not the PM.
- **Models by card size** (Settings › AI accounts › Which model works on cards; `cardModels` in config.json): a model per size (XS, S, M, L) for the developer and the reviewer. An empty cell uses its level: XS and S on moderate, M developers on moderate and reviewers on high, L on high. A small card's review moves up to M for a diff over 50 lines or 3 files, or a sensitive path. A developer sent back twice moves up a size. An agent with its own model keeps it.
- **Card worktrees are locked**, and relinked if their link was lost, so the prune that each landing runs cannot unlink them.

Not done: Drydock handing out a phase's queued cards by itself (cards record no order between them, and the PM orders them); `submit` carrying the report; the reviewer given the diff in its prompt.

### Fewer, smaller steps (15 Dec 2026; built)

On 14 Dec, 21:30 to 23:00, 20 cards took 1,770 model calls on mostly Sonnet, a median of 57k tokens re-read each, and
80% of a Max plan's 5-hour limit in two hours. No cache misses, no subagents, the run limits held: the cost was steps
times context. Developers ran the whole suite, typecheck and lint up to 61 times a run, read the spec up to 18 times,
reviewers read the full change up to 10 times, almost every run spent a step loading Drydock's tools, and the hold at
85% never fired because Claude Code reports no usage for a Max sign-in.

- Every agent is told to work economically (agents.ts WORK_NOTE): independent reads, searches and edits together in one
  response; line ranges and grep over whole files; only the tests for what changed while working, the full checks once
  before submit, short output; nothing fetched twice; submit is the report on a card.
- A read repeated in one run with the same answer comes back as a short note (mcp.ts; `fresh: true` reads it again).
- `changes_of` lists the files and cuts the diffs at ~12k characters; one file's whole diff with `path`.
- A card's agent is told the exact spec sections its card points at (§6 → its heading), to read those once.
- Reviewers are told not to rerun checks Drydock ran on that version.
- Drydock's MCP tools load up front (ENABLE_TOOL_SEARCH=false); a command's output is cut at 15,000 characters and a
  tool's at 10,000 tokens (Claude Code's defaults: 30,000 and 25,000); git's credential helper is off in the agents' environment.
- The batching instruction is Anthropic's own wording for parallel tool calls (platform docs, parallel tool use).
- The 5-hour limit is measured from transcripts (budget.ts: the agents' and the user's own Claude Code sessions, weighed
  by cost, in the plan's window) against a budget set in Settings › Background work, when the plan reports nothing.

### Work in code, not in model calls (15 Dec 2026; built)

The rule from here on: Drydock does in code what code can do; a model is asked only for judgement. Two weeks of agent transcripts (12,267 steps, 155M weighted) had 42.5M in steps that called Drydock's own tools, many of them one item a call or a refused call tried again.

- **Every card move fires the board's hooks.** A worker starting, a change going to review, sent back or landed, and `board.tidy` used to save the lane straight to the store; they go through the same move as `board.move` now, with `by` (drydock, agent or user) in the payload. A package can redirect or veto Drydock's moves, except a landed change going to done.
- **Input read as people write it.** `board.move` has a schema, takes `card` or `id`, `lane` or `to`, and "In review", "review", "in-review" (50 of 84 calls were refused before). `board.list` finds a workspace by name or folder in any case ("pikachat", "knwar-com"). `techspec.read` and `techspec.write` find a section by its number ("6", "§6") or by the one heading containing the name. `techspec.drift` falls back to the phase finished last. `report` takes plain strings as issues and cuts a long headline or summary rather than refusing.
- **Several in one call.** `techspec.read` (`sections`), `techspec.write` (`sections: [{ section, text }]`), `delegate` (`tasks`), `board.check` (`items`), `get_record` (`ids`). The spec skills say to use them.
- **Lessons ride along.** `submit` and `report` take `lessons`, proposed as `learn` does, so the end of a run is one step, not two.
- **Status asked once.** Calls for a workspace's activity at the same moment share one; a package too slow to answer (200 ms) is answered with what it said last, within five minutes, instead of "could not check". The daemon log had 2,706 such timeouts, mostly Deploy and Tech spec from Home asking every workspace at once.

Not done yet: release copy written per kind (a writer and an editor call each; the short kinds could share one pair), command safety checks remembered by pattern, and the plain-words list given to agents up front.

## Open decisions for the user

- **Checks:** use the checks Drydock suggests automatically? That would run the project's own scripts (`npm test` and the like) without asking first. Today it waits for the user to choose, though nothing else waits on that choice.
- **Order:** which of 1 to 5 comes first. The recommended order is:
  1. waits (1), which removes most of the repetition;
  2. screen quick wins (4, items 1 to 7);
  3. scored learning (3);
  4. sessions (2), after the resume check.
