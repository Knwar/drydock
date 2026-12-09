# A calm Drydock: nothing hangs on you, nothing repeats, agents keep their context

Planned 9 Dec 2026, from three audits of the live system (6 to 9 Dec: 395 agent runs, $149.67 recorded) and of every screen. Waits for the user's approval before it is built.

## Built already (branch `calm-agents`, 9 Dec)

- The keeper wakes no PM while anything waits on the user; nudges are counted by the thing and kept on disk; a failed status check shows "could not check", never "nothing under way" (`docs/workspaces-plan.md`).
- Agents reflect only when the user corrects, refuses or stops them (`docs/agents.md`).
- A tech spec is read once a round, three times in all (`docs/techspec.md`).
- Reviewers always start fresh (`docs/git-plan.md`).
- An approved plan's phases start in order by themselves (`docs/plan.md`).
- Memory proposals no longer post chat cards or count as decisions.
- Agents cannot merge into the project's checkout around review (`docs/agent-safety-plan.md`).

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

- **Models by level:** the effort levels map to different models (the user's config now maps all three to Opus). PM catch-ups and fresh readings run on the light level.
- **Reports:** reports and package posts are handled in code when nothing needs deciding, and wake the PM only when something does.
- **Spec re-reads** send the changes, not the whole spec.
- **Budget:** a daily cost budget per workspace, replacing the 1,500-runs limit, which never comes into play.

## Open decisions for the user

- **Checks:** use the checks Drydock suggests automatically? That would run the project's own scripts (`npm test` and the like) without asking first. Today it waits for the user to choose, though nothing else waits on that choice.
- **Order:** which of 1 to 5 comes first. The recommended order is:
  1. waits (1), which removes most of the repetition;
  2. screen quick wins (4, items 1 to 7);
  3. scored learning (3);
  4. sessions (2), after the resume check.
