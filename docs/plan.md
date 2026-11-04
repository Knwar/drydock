# Plan: phases and cards

The Plan package (`packages/plan`) lets a workspace's PM split work into **phases**, and each phase into **cards** that agents work on. Agreed with the user on 5 Nov 2026.

## How it works

- **The PM plans.** When a piece of work is bigger than a few cards, the PM proposes a plan (`plan.propose`). A plan is a list of phases. Each phase has a goal (what is true when it is done), what it waits for (`dependsOn`), and its cards. Each card has what to do, when it is done, a size, an optional vertical, and a suggested agent.
- **The user approves the outline.** The plan is posted as a card in the workspace's chat. You approve it there or send it back with comments.
  - On approval, the phases that wait for nothing start at once: their cards go on Board.
  - A later phase becomes **ready** when what it waits for is done, and you start it from its card. So its cards are confirmed when it starts.
  - Phases with nothing between them run **in parallel** (a setting).
- **A phase is done when its cards are.** Board moves a card as its held changes go: submitted for review → in review, sent back → in progress, approved → done. When the phase is done, Drydock posts what it took (agent runs, prompts) beside its size, and the PM is asked to learn from it.
- **Replanning.** The PM proposes changes to the phases not started yet (`plan.revise`). Started and finished phases stay as they are.
- **Breaking cards down.** The PM, or a team lead or senior over a card, splits it into parts (`plan.split_card`). The card is done when its parts are.

## Sizing: effort, not days

Agents don't fit calendar time: a card can take minutes of agent work and hours waiting for review. So cards are sized as T-shirts worth points (default XS 1, S 2, M 3, L 5, XL 8):
- **Largest card** (default M). A plan or split with a bigger card is refused, saying what to split.
- **Phase size cap** (default 20 points). A bigger phase is refused.
- **Parallel phases** (default on).

The defaults are in **Settings › Planning**; a workspace can set its own on its **Plan** tab. The Plan tab also shows how each size compared with what its cards actually took.

## What the core gained for it

- `ctx.caller` for package tools: who called (an agent with its scope, role, workspace, and whether it is that workspace's PM).
- The `post` capability: a package posts in a workspace's, team's or card's thread, and can wake whoever leads there.
- `ask: false` on a package tool: agents use it without asking each time. Only for tools that read, or that only propose what the user then approves; the user approves the list with the package.
- Permission requests show their arguments readably, not as JSON.
- A package's sandboxed pages may load their own script, style and image files (the request gate and CSP name its `ui/` folder).

## Check

- Tests (`test/plan.test.ts`): sizing refused above the largest card and changed in settings, with a workspace override; a plan proposed (an agent cannot approve it), approved (the first phase starts, the PM is told), the next phase made ready and started, two phases ready together, a revision replacing the phases not started, a card split and done with its parts. `test/changes.test.ts`: Board moves a card to in review and to done as its changes go.
- With real Claude Code: asked to plan the garage booking site, the PM read the sizing and proposed 6 phases and 26 cards (65 points), each within the limits, with two pairs of phases in parallel. Approved, Foundations and Content started together. The Plan tab showed the phases in waves.
