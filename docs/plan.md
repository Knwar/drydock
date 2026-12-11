# Plan: phases and cards

The Plan package (`packages/plan`) lets a workspace's PM split work into **phases**, and each phase into **cards** that agents work on. Agreed with the user on 5 Nov 2026.

## How it works

- **The PM plans.** When a piece of work is bigger than a few cards, the PM proposes a plan (`plan.propose`). A plan is a list of phases. Each phase has a goal (what is true when it is done), what it waits for (`dependsOn`), and its cards. Each card has what to do, when it is done, a size, an optional vertical, and a suggested agent.
- **The user approves the outline.** The plan is posted as a card in the workspace's chat. You approve it there or send it back with comments.
  - On approval, the phases that wait for nothing start at once: their cards go on Board.
  - A later phase **starts by itself** when what it waits for is done (changed 9 Dec 2026: you approved the whole plan, and each phase waiting for a click left the work, and the PM, waiting on you). With **Ask me before each later phase starts** (Planning settings, or the Plan tab's Sizing), it becomes **ready** instead and you start it from its card.
  - A phase under way shows its progress ("2 of 5 cards done"), held by the team: it never counts as the PM's stall, since its cards' agents have the work.
  - Phases with nothing between them run **in parallel** (a setting).
- **A phase is done when its cards are.** Board moves a card as its work goes: its worker starts → in progress, submitted for review (and while checks run) → in review, sent back → in progress, approved → done (docs/flow-plan.md §2). The reviewer lands each card when it approves it; the phase's milestone is reached when its last card lands. A phase being reviewed is the team's work, not the user's. Proposed changes to the plan for a step that started since are out of date and cannot be approved. When the phase is done, Drydock posts what it took (agent runs, prompts) beside its size, and the PM is asked to learn from it.
- **Replanning.** The PM proposes changes to the phases not started yet (`plan.revise`). Started and finished phases stay as they are.
- **Breaking cards down.** The PM, or a team lead or senior over a card, splits it into parts (`plan.split_card`). The card is done when its parts are.

## Sizing: effort, not days

Agents don't fit calendar time: a card can take minutes of agent work and hours waiting for review. So cards are sized as T-shirts worth points (default XS 1, S 2, M 3, L 5, XL 8):
- **Largest card** (default M). A plan or split with a bigger card is refused, saying what to split.
- **Phase size cap** (default 20 points). A bigger phase is refused.
- **Parallel phases** (default on).

The defaults are in **Settings › Planning**; a workspace can set its own on its **Plan** tab. The Plan tab also shows how each size compared with what its cards actually took.

## Acceptance criteria (Board 0.8, Plan 0.2; 13 Nov 2026)

- A card has a **description** (what and why) and **acceptance criteria**: a checklist, each item `{ text, done, by, at }`, with its progress (`3/5`) on the card. Cards from before had `requirements`; Board's migration made them the description, and Plan's "Done when" line the first criterion.
- The PM plans each card with its criteria as a list (`criteria: [...]`; a single `done` line is still taken).
- The agent working on a card is told its description and criteria (Board adds them to the run with `agent.run.before`) and ticks each with `board.check` as it is met; it may untick one that does not hold, and so may the reviewer or the user. `board.check` does not ask the user: ticking is progress, not content. Only agents on that card tick it; an agent cannot tick by saving the card.
- A card with criteria not met is not done: agents cannot move it there (`board.move` or saving its lane); the user can, by saying so (`force`; the board asks first).

## Cards that say enough, and work that proves itself (Board 0.13, Plan 0.5; 18 Nov 2026)

- **A card's brief is most of what its worker is told**, so the plan tool refuses a thin one: every card says what to do and why (`what`, a sentence or more), where the work is (`where`: files, folders, part of the app, the spec section), how to check it (`verify`), and at least one acceptance criterion; `outOfScope` when it isn't obvious. They become its description. `plan.split_card` asks the same of each part.
- **What every card's run is told besides** (Board, `agent.run.before`), so cards don't repeat it: its phase's goal and the other cards in the phase with their lanes, and the workspace's checks (or that there are none, so the worker runs the tests itself and says what it ran).
- **Evidence on every tick:** an agent ticking a criterion with `board.check` gives `evidence`, the command it ran and what that showed, or the file and line; without it the tick is refused. The evidence shows under the criterion on the card, and the reviewer is told to send back a tick its evidence doesn't show.
- **Bugs prove their fix:** a card of `kind: bug` (a plan's bug card says how it shows itself, `repro`) is not submitted until its worker records a reproduction with `board.repro`: the test command, and the test files the branch adds. Drydock runs it on the card's branch, where it must pass, and on the target branch with those test files, where it must fail; either not holding sends the work back, whatever the workspace's gate (`host/src/changes.ts`).
- **Checks set up:** until a workspace under way has saved its checks (or saved none), Needs you says nothing verifies the agents' changes, the reviewer is told no checks ran, and the review card says "nothing checks this change".
- Not added: debugging or verification skills for agents. As instructions alone nothing would enforce them; the rules above are checked by Drydock instead.
- Tests: `test/criteria.test.ts`.

## What the core gained for it

- `ctx.caller` for package tools: who called (an agent with its scope, role, workspace, and whether it is that workspace's PM).
- The `post` capability: a package posts in a workspace's, team's or card's thread, and can wake whoever leads there.
- `ask: false` on a package tool: agents use it without asking each time. Only for tools that read, or that only propose what the user then approves; the user approves the list with the package.
- Permission requests show their arguments readably, not as JSON.
- A package's sandboxed pages may load their own script, style and image files (the request gate and CSP name its `ui/` folder).

## Check

- Tests (`test/plan.test.ts`): sizing refused above the largest card and changed in settings, with a workspace override; a plan proposed (an agent cannot approve it), approved (the first phase starts, the PM is told), the next phase made ready and started, two phases ready together, a revision replacing the phases not started, a card split and done with its parts. `test/changes.test.ts`: Board moves a card to in progress when its worker starts, to in review and to done as its changes go; each card of a phase lands when reviewed, the milestone with the last; `board.tidy`; a blocked card says why. `plan.roadmap` and out-of-date plan changes: `test/plan.test.ts`.
- With real Claude Code: asked to plan the garage booking site, the PM read the sizing and proposed 6 phases and 26 cards (65 points), each within the limits, with two pairs of phases in parallel. Approved, Foundations and Content started together. The Plan tab showed the phases in waves.
