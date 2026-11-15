# Ideaboard: ideas talked through on a whiteboard

Ideas you talk through with an agent, each on a board of its own, as on a whiteboard in a meeting room. The agent keeps the board as the discussion goes: it writes down what you say, researches, adds options and risks, links what belongs together, takes off what no longer holds, and records decisions. When an idea makes sense, you take it into a workspace, whose PM turns it into work. Agreed with the user on 13 Nov 2026; the mockup they approved: https://claude.ai/artifact/Tg7EpBXLfVFWDazwfVEW4m.

## How it works

- **Where ideas start.** On Home, when you float an idea, the main agent starts it on the Ideaboard (`ideaboard.start`) instead of offering a workspace; it offers a workspace only when you ask for one. In a workspace, an idea floated with the PM stays in that workspace.
- **An idea is a scope** (`ideas/<id>`): its page is the board with its conversation beside it. On Home the main agent answers there; in a workspace, its PM. Anyone else can be picked in the message box.
- **The board** is Excalidraw (MIT), kept in the idea's record (`ideas.elements`). What you draw is saved as you go; what the agent changes arrives as the record changes. The two are merged element by element, with Excalidraw's own reconcile. Files you drop on the board are kept in `idea_files`.
- **What the agent does on the board** (tools; agents use them without asking each time):
  - `start`, `read`, `summary`
  - `add`: notes, questions, sources (with their link), options, risks, points, text and frames, placed where they fit, near an item or in a frame, with links
  - `update`: reword, change the kind of, or move its own items
  - `connect` and `disconnect`
  - `remove`: its own items only, saying why; the board shows the removal with Undo
  - `decide`: decisions and open questions
  - `undo`
  - `wrap_up`: writes the note `Ideas/<title>`
- **Your items are yours.** An agent never rewords, moves or removes what you put on the board; it adds a note beside it instead. Every agent change is listed in History and can be undone.
- **Cards are set to be read.** Notes, questions, sources, options, risks and points are cards in a plain sans (Excalidraw's Helvetica), left-aligned, with crisp edges and a colour per kind. Above each card, the page puts a small label in its colour: its kind, its state (*Open*, *Answered ✓*, *Chosen ✓*, *Decided ✓*), the source's site, and who put it there. The label is grouped with the card so they move together. It is not an item: agents don't see it, and it goes with its card when the card is removed. Cards from before this style are restyled once when the board opens.
- **When the page measures text.** The daemon places what an agent adds but can't measure text exactly. The page wraps each card's text with the real font, sizes the card to fit, moves the agent's cards below it down, and lays its arrows again.
- **Decisions panel.** Open questions come first, each with *Mark decided* and *Drop*, and a box to add one. Decided items follow. A decision about an item has *Show on board*, which scrolls to the card and selects it. The header's Decisions button shows how many questions are open.
- **Taking an idea into a workspace.** The board's button asks where:
  - **a workspace there is:** the idea is planned there (`ideaboard.move`). It moves into that workspace's folder, its board becomes read-only, and the PM is woken with what was settled. The PM adds it to the Brief, posts its approach, then plans it as new phases with Plan (`plan.propose`, or `plan.revise` while a plan is under way), asking first if the idea is thin.
  - **a new one:** the new-workspace form opens, filled in from the idea. Its PM starts Kickoff from what was settled: it drafts the Brief from it, asks only what it leaves open, and plans phases once the Brief is approved.

  A workspace's own idea is planned in it the same way, or moved to another.
- **In a workspace,** an **Ideas** section appears under it in the sidebar once it has an idea.

## What the core gained for it

- `chat.send` and `chat.agent`: a conversation in any scope, answered by the PM of the workspace it is in, or the main agent.
- A page's `chat` (manifest): the page fills the window, with that scope's conversation beside it.
- A workspace section's `list`: the section shows only while it lists something there.
- The frame message `newWorkspace`: the new-workspace form filled in, then a tool called with the new workspace.
- Package frames may load fonts and `blob:` images. Their scripts, styles and fonts carry a CORS header, because module scripts and fonts are fetched with CORS from the sandboxed page's opaque origin.
- The main agent's and the PM's instructions: a new idea goes on the Ideaboard first.

## Building the board

`npm run build:ideaboard` builds `packages/ideaboard/web` into `packages/ideaboard/ui/board`, which ships with the package, so installing never builds anything. Excalidraw's fonts are copied beside it, except the 12 MB Chinese/Japanese/Korean fallback font. Its Mermaid import and two of its dependencies are pinned in the root `package.json` (`overrides`) to versions without known advisories.

## Check

- **Tests:** `test/ideaboard.test.ts`.
- **With real Claude Code** (a throwaway library, 13 Nov 2026):
  - Told on Home about selling parts at a garage, the main agent started "Selling parts at the garage" and filled the board: the question, a note, two linked options, three risks and a point.
  - Talking on the idea, it recorded the two decisions the user made and researched UK rules on GOV.UK, putting them in a frame of sources.
  - Asked for costs, it added a frame in a free column and linked it.
  - Moved to a new workspace, the PM wrote a 459-word Brief from the board and asked only three questions.
  - The board became read-only, under the workspace's Ideas.
