# Ideaboard: ideas talked through on a whiteboard

Ideas you talk through with an agent, each on a board of its own, as on a whiteboard in a meeting room. The agent keeps the board as the discussion goes: it writes down what you say, researches, adds options and risks, links what belongs together, takes off what no longer holds, and records decisions. When an idea makes sense, you take it into a workspace, whose PM turns it into work. Agreed with the user on 13 Nov 2026; the mockup they approved: https://claude.ai/artifact/Tg7EpBXLfVFWDazwfVEW4m.

## How it works

- **Where ideas start.** On Home, when you float an idea, the main agent starts it on the Ideaboard (`ideaboard.start`) instead of offering a workspace; it offers a workspace only when you ask for one. In a workspace, an idea floated with the PM stays in that workspace.
- **You are shown it was created.** `ideaboard.start` returns a card, and the agent shows it in its conversation (`show_card`, kind `idea`) instead of writing a link. The card is marked *Idea board created* and shows the title, the question at its heart, a line on what to do there, the open questions, decisions and items so far (live), and an *Open the idea board* button. Once the idea is planned in a workspace, the card says so.
- **An idea is a scope** (`ideas/<id>`): its page is the board with its conversation beside it. On Home the main agent answers there; in a workspace, its PM. Anyone else can be picked in the message box.
- **The board** is Excalidraw (MIT), kept in the idea's record (`ideas.elements`). What you draw is saved as you go; what the agent changes arrives as the record changes. The two are merged element by element, with Excalidraw's own reconcile. Files you drop on the board are kept in `idea_files`.
- **What the agent does on the board** (tools; agents use them without asking each time):
  - `start`, `read`, `summary`
  - `add`: questions, and the options, risks, sources (with their link), points and notes that belong to one; plain text and frames; links across questions
  - `update`: reword, change the kind of, or move its own items, including to another question
  - `connect` and `disconnect`
  - `remove`: its own items only, saying why; the board shows the removal with Undo
  - `ask`: a question for the user, with the answers to pick from (one, or any with `multiple`); for each option, the follow-up a pick leads to (`then`), if the agent can tell; `settles` when any pick settles it; the question it follows up, if any
  - `send`: the user sends their answers not yet sent, together
  - `brief`: the agent's brief of the idea: what it understands the idea to be, and what will be built from what was settled
  - `decide`: decisions and open questions
  - `tidy`: the user lays the board out in columns (agents can't)
  - `undo`
  - `wrap_up`: writes the note `Ideas/<title>` (the brief first: what it is, what will be built; then decisions, open questions, question by question)
- **The board is organised by question.** Every option, risk, source, point and note belongs to a question (`about`: the question's id, or the ref of one added in the same call), or to the idea as a whole (`general: true`). Put beside a question (`near`), a card belongs to it. While the board has questions, an agent's card with neither is refused and told to say which. Cards in a frame are exempt. On boards made before this, a card with no `about` belongs to the one question an arrow joins it to, if there is exactly one.
  - **Columns.** Each question is a column, left to right in the order the questions were asked, with its cards stacked under it. A new card goes to the foot of its question's column; a new question starts a column to the right of everything. Cards about the idea as a whole have a column of their own. Agents don't link a card to its own question, since the column shows it; links are for what connects across questions.
  - **Tidy up** (the board's button, `ideaboard.tidy`) lays every card outside a frame out again: one column per question, options first, then risks, sources, points and notes; the idea-as-a-whole column last. The user's free drawings stay where they are. It is undone in History like any change.
- **Decisions answer questions.**
  - Choosing an option (`decide` with the option as `item`) marks it chosen and its question answered.
  - Deciding a question (`item`: the question, `text`: what was decided) answers it. An open question recorded on it is settled with that `answer`, rather than a second decision being added.
  - A new open question (`open: true`) goes on the board as a question card in a column of its own.
  - Dropping a decision unmarks what it marked, unless another decision still says so.
- **Asking and answering.**
  - The agent asks with `ideaboard.ask`: a question card, with the answers to pick from as its options (pick one, or pick any with `multiple: true`), and `follows` for a follow-up.
  - On the Outline, each open question has an answer form: radio buttons or checkboxes for its options, a box for your own words (the only field when there are no options), and *Answer*. That is `decide` with `choose` (the options picked) and `text` (your words). The decision keeps both: `chosen` and `answer`, e.g. "Invoice ready; Payment failed; plan changes only for annual plans". Picking more than one on a pick-one question is refused.
  - On the board, an open question with options is labelled *PICK ONE* or *PICK ANY*, a follow-up *FOLLOW-UP*, and the options picked *CHOSEN ✓*.
- **Answers go back to the agent in rounds: one review per round.**
  - **Branches.** When the agent asks, it can give an option the follow-up a pick of it leads to (`then`: a question with its own options, branches up to three deep). Picking that option asks the follow-up at once, by the agent who wrote it, without waiting for a run. The decision lists it in `led`. `settles: true` says any pick settles that question alone.
  - **Every answer of yours joins the round** (`told: false`, *in this round* on the Outline): picks a branch already followed up, picks on settled questions, your own words, typed answers. Answers that are fine alone can pull against each other, or open a question together, so none skip the review. Answers the agent records itself (you answered in the chat) are its own and not sent back.
  - **The round ends** with *Send answers* (`ideaboard.send`), or on its own when an answer leaves no question open. One post in the idea's conversation lists the round ("You answered on the board: …", noting the follow-ups a branch already asked and the questions a pick settles). It wakes whoever answers there once: the workspace's PM, or the main agent on Home.
  - **The review** looks at the round's answers together, with what was decided before: what each settles, and what they raise in combination. It brings the idea's brief up to date, and asks the next round's questions with `ideaboard.ask` (`follows`: the question each comes from, with branches where it can tell). If nothing more is needed, it says the idea is talked through and suggests wrapping it up or taking it into a workspace.
  - So a round costs one run, never one per answer; branches save the waiting, not the review.
  - Follow-ups are placed in the columns right after the question they follow up (by Tidy up). They are listed with *Follows up …* on the Outline, and the question they follow shows *Led to: …*.
- **Your items are yours.** An agent never rewords, moves or removes what you put on the board; it adds a note beside it instead. Every agent change is listed in History and can be undone.
- **Cards are set to be read.** Notes, questions, sources, options, risks and points are cards in a plain sans (Excalidraw's Helvetica), left-aligned, with crisp edges and a colour per kind. Above each card, the page puts a small label in its colour: its kind, its state (*Open*, *Answered ✓*, *Chosen ✓*, *Decided ✓*), the source's site, and who put it there. The label is grouped with the card so they move together. It is not an item: agents don't see it, and it goes with its card when the card is removed. Cards from before this style are restyled once when the board opens.
- **When the page measures text.** The daemon places what an agent adds but can't measure text exactly. The page wraps each card's text with the real font, sizes the card to fit, moves the agent's cards below it down, and lays its arrows again.
- **Two views: Outline and Board.** The Outline is the default; the browser remembers which one you last chose. The header's Outline tab shows how many questions are open.
  - **The Outline** reads the board as a page that scrolls, built from the same record as the board:
    - a box to add a question;
    - **Open questions**, each with its answer form and its cards grouped by kind (hidden when none is open);
    - **The idea as a whole**:
      - the agent's brief: *What Drydock understands* and *What will be built* (`ideaboard.brief`, brought up to date at the end of each round's review, and marked when it was written before your latest answers);
      - every decision made, each with the question it answers;
      - the notes about the idea as a whole;
    - **Answered questions**, each with its decisions and cards (chosen options marked, sources with their site and link);
    - anything else with words on the board (plain text, cards in frames, your own shapes).

    From it you choose an option, record what was decided on a question, drop a decision, or *Show on board*, which switches to the Board with that question's column, or that card, in view.
  - **The Board** opens showing the whole board if it reads at 60% zoom or more; otherwise it shows the latest question's column. It never zooms in past 100%, and keeps clear of Excalidraw's toolbar.
- **The conversation beside the page can be hidden** (the button at its top right), leaving a slim *Chat* rail to bring it back. The browser remembers it for every page with a conversation beside it.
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
