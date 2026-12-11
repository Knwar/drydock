# Work that flows: one card per task, sized, moved by Drydock, phases in plain view

Planned 10 Dec 2026, from the owner's review of the live system and three read-only investigations of the code (roadmap UX by Fable; the card lifecycle; what wakes the architect and reviewer). Approved 10 Dec with the recommended answers to the three decisions; built the same day on branch `calm-agents`.

## Built (10 Dec)

- **No false waits** (§5 fixes): each card lands when its review approves it, and the milestone waits for the phase's last card. A phase being reviewed is the team's work. Proposed plan changes for a step that started since are out of date and cannot be approved. Only a plan, spec, Brief, team or question holds the keeper.
- **A card for every task** (§1, §2): `delegate` takes a `size`. Work handed out on a project with no card gets one, in progress, marked `adhoc`; or it goes on the card the task names. Board moves a card to In progress when its worker starts, and back from review when its change is no longer there. It reads a change's current status, and counts checks running as In review. `board.tidy` puts existing cards where their work says. The PM is told about sizes, that fixes go on their card, that reviews come by themselves, and that reading commands do not ask. Reading commands (`git status/log/diff`, `ls`, `cat`, `grep`) already ran without asking; the PM's prompt said otherwise. Tests do not run without asking: they can write, so a test run is a developer's XS task.
- **Only the agents a task needs** (§3): the spec text asks for a spec only for L work, and a design note for M with a design question. A run reports to whoever delegated it, never to the reviewer. A reviewer reviews code before the architect does. An XS card's change is reviewed on the light model, an S card's on the moderate one; a larger diff, or one touching sensitive files, gets more (`changes.ts reviewLevel`). Sizes are not yet raised on the card itself, and an owner override in chat ("full review on this") is not built.
- **Tech spec page** (§4): the summary, written for the owner, shown; the technical spec folded under it, each section folded on its own; findings that wait on the owner stay visible.
- **Roadmap** (§5 view): `plan.roadmap` (the phone may call it, and `plan.start_phase`). The Overview's "Where things stand" has a roadmap line: steps with marks and counts, what is under way, what comes next by itself, or that the plan waits. "Your next step" approves a plan, or starts a step, in place. The Roadmap tab approves or sends back. A waiting plan says what approving starts. Phases are "steps of the roadmap" on that tab. A card an agent blocks must say why (`blockedWhy`); the reason is on the board and among what waits. Not built: the step and held tasks on Home's project line (Home shows the plan's wait text, which now says what approving starts), and "Starts after …" on queued cards.

The four problems share one root: **work is not always on a card, and a card carries no size that anything reads.** So the board cannot follow the work, and every task gets the full process. The order below builds that base first.

## 1. Every piece of work is a card with a size (base for 2 and 3)

**Found.** `delegate` makes the card scope optional (`host/src/mcp.ts:205-208`). Without it the work runs in the PM's workspace scope with no card (`host/src/home.ts:585-599`). The same is true of `pm.send` / `prompt` to a named agent (`host/src/pm.ts:550-578`). Live data: 62 delegations on cards and 46 with no card. The ones with no card include "Fixes on branch…", "Re-review the fixes…" and "Install build…". Cards already have `size` XS–XL and `kind` (`packages/board/schema/cards.json:53-81`), but nothing reads them.

**Change.**
- `home.delegate`: when the caller is on a workspace and gives no card, Drydock creates one through the hooked save path:
  - title and description from the task;
  - `kind` (`chore` by default) and an `adhoc` mark;
  - the size the PM gives;
  - straight into `in_progress`.
  
  Then it delegates on `cards/<id>`. `pm.send` / `prompt` aimed at a worker do the same.
- `delegate` gains a **required `size`** (XS, S, M, L), set by the PM. The PM's prompt (`pm.ts:68-70`) explains it in one line each:
  - XS: one command, a rename, a one-line fix;
  - S: one small change in a few files;
  - M: a feature;
  - L: several features or a new area.
- **Small work the PM does itself.** For XS that needs no code change (run a command, look something up), the PM does it without delegating. Owner's call: the PM runs with `autonomy: 'ask'` (`pm.ts:154`), so each command prompts you today. A short allowlist of read-only commands (`git status`/`log`/`diff`, `ls`, tests) would let it do these without asking.

## 2. The board follows the work by itself

**Found.**
- Board already moves a card from its change's status: submitted → In review, sent back / checks failed → In progress, landed → Done (`packages/board/src/index.ts:71-79`). This only works for work on a card (§1).
- **Nothing moves a card to In progress when an agent starts on it.** Plan creates cards in Queued, and the first move is submit → In review. That is why cards jumped from Queued to Review.
- **Failed reviews:**
  - the PM delegates "re-review" and "fixes" with no card, so the change stays `in_review` and so does the card;
  - a reviewer outside the card cannot call `review_changes` (`host/src/changes.ts:509-512`), so it reports instead of sending the change back.

**Change.**
- Board hooks sessions: when a worker's run on `cards/x` starts and the card is in Backlog or Queued, it moves to **In progress**. A card in In review whose change is no longer in review also moves back to In progress. `checking` (checks running) shows as In review.
- Reviews are bound to the card. A reviewer delegated by hand attaches to the card whose change waits for review, and `review_changes` takes a card or change id. The PM prompt says reviews come by themselves after `submit` and are never delegated.
- The Board hook reads the change's current status rather than the event's copy, so a retried delivery cannot put back an old lane.
- A one-off repair moves each card on your existing boards to the lane its change says.
- Tests (`test/changes.test.ts` covers only In review and Done):
  - sent back → In progress;
  - checks failed → In progress;
  - a worker starting → In progress;
  - delegating with no card makes one.

## 3. Only the agents a task needs

**Found.** Nothing reads a size:
- **The architect is pushed into every task.** The techspec package tells every PM run to start a spec and delegate it to the architect "for software work of any size" (`packages/techspec/src/index.ts:170-178`).
- **The architect is woken when a developer finishes.** The architect ranks as `senior`, and a developer's report goes to the senior before the PM (`host/src/scopes.ts:189-196`). The architect is also told to hand out follow-up work.
- **A reviewer wakes on every submit** (`changes.ts:339-350, 420-436`). When no reviewer is assigned it takes the architect (`changes.ts:401`).
- **Both run at the `high` model level** (`host/src/profiles.ts:44`).

**Change, by the card's size:**

| Size | Spec / architect | Developer reports to | Review |
|---|---|---|---|
| XS | none | the PM | checks, then one quick review at the `light` level |
| S | none | the PM | checks, one reviewer pass at `moderate` |
| M | design note if the PM sees a design question | whoever delegated it | full |
| L | full spec | whoever delegated it | full |

- Techspec's PM text asks for a spec only for M (a note, when needed) and L. The plan veto (no plan without a spec) stays.
- A report goes to **whoever delegated the work**, never to a senior merely because it ranks higher.
- `reviewerOf` prefers a reviewer over the architect; the architect reviews code only when there is no reviewer.
- **Drydock can raise a size, never lower it.** At submit:
  - a diff over about 50 lines or 3 files is raised to at least M;
  - a diff that touches dependencies, lockfiles, CI, migrations, auth, secrets or sandbox and permission settings gets at least the S review, whatever the size.
  
  Checks always run. Nothing lands without a review pass or your click.
- **You can override.** A size on the card is yours to change. You can also say "full review on this" in chat.

## 4. Tech spec: short on top, the rest folded

**Found.** `packages/techspec/ui/spec.html` puts everything in one long page, one after another: status, summary, review, findings, the reader's questions, then the whole text and the decisions.

**Change.**
- **Shown open:**
  - the title, status and buttons;
  - then the summary as a short plain paragraph, without a label.
  
  The architect's skill (`skills/architect/SKILL.md`) asks for that summary in 2–4 sentences an owner understands: what gets built, what changes for the user, the main choice made.
- **Under it, folded: "Read the technical spec".** It holds everything the page shows now:
  - the review;
  - findings;
  - the reader's questions;
  - your comments;
  - the text, with each `##` section folded on its own under its heading;
  - decisions;
  - the code against the spec.
- **Findings stay visible** when they wait for your decision (rounds used up, a finding contested), so nothing that needs you is hidden.

## 5. The roadmap where you look, and no false "waiting for approval"

**Found: these are bugs, not just layout.**
1. **One "waits on you" line holds the whole project.** The keeper wakes no PM, and holds reports, while anything waits on you (`pm.ts:342, 415`). Any false line below therefore stops the work. This is the "agent keeps blocking tasks" you saw.
2. **A proposed plan revision stays "waiting for your approval" after its phase ran.** It is live now: "Performance and SEO fixes (round 2)", proposed 9 Dec 17:53. Its phase "Structured data" ran and finished that night. Approving it now would make a duplicate phase and start it, so **don't approve it until this is fixed.**
3. **A phase "in review" says its changes wait for you,** though the reviewer agent approves them. The button opens the Roadmap tab, which has no review button.
4. **A finished card does not land until every card in its phase is reviewed** (`changes.ts:548-556`, Board's `phaseField`). Each one shows "ready for your review" in the meantime.

**Fixes (first, they unblock work):**
- A phase in review reads as the team's work ("the reviewer is reading 3 changes"), not yours.
- A proposed revision whose phases already started is marked superseded. Approving checks again against the phases as they stand.
- A change waits on you only when you are its approver.
- The keeper holds only work that depends on what waits on you, not the whole project.
- Each card lands when its review approves it. The phase stays as the milestone. Phase grouping applies only when you approve every change yourself.

**Then the view:**
- **Overview, under "Where things stand", one roadmap line** (hidden when there is no plan):
  ```
  Roadmap   ✓ Core ─ ● Settings 2 of 5 ─ ○ Chats ─ ○ Try on phone
            Next: Chats starts by itself when Settings is done.
  ```
  When something waits on you, the same line says so and what it holds:
  ```
  Roadmap   ✓ Core ─ ◐ Changes to the plan: waiting for you
            Nothing new starts until you decide. Approving starts "Chats" (4 tasks).
            [Approve]  [Send back]  [Read it]
  ```
  Backend: a `plan.roadmap` call (phases with done/total and what each waits for; what waits on you, what it holds and what it unlocks), allowed for the phone too.
- **Approve in place:**
  - Overview's detail shows the plan or phase card with its buttons, not just text and "Open";
  - the Roadmap tab's "Waiting for you" row gets Approve and Send back;
  - the phone can start a phase (`home.item` accepts `phase`).
- **Home names the step and what is held:** "Meal Finder · Step 2 of 4, Settings · waiting for you to approve plan changes; 4 tasks held".
- **A held task says why.** Cards gain `blockedWhy`, required when an agent marks a card blocked. Blocked cards join the status list with that reason. Queued cards read "Starts after Settings" or "Waits for you to approve the plan".
- **Words:** the plan's phases are called "steps" on screen, so "phase" no longer means two things (the workspace's Kickoff / Discovery stage, and the plan's phases).

## Order

1. §5 fixes (false waits, landing per card): the owner's work is stalled by them today.
2. §1 and §2 together: a card for every task, moved by Drydock, repair of existing boards.
3. §3: sizes gate the architect, reports and review.
4. §4: tech spec page.
5. §5 view: roadmap line, approve in place, Home line, reasons on held cards.

Each step with its tests, run in full before the next. The live daemon is restarted only when you say.

## Decisions for the owner

1. **Read-only commands for the PM without asking each time** (§1). Recommended yes, for a fixed list: `git status/log/diff`, `ls`, `cat`, the project's tests.
2. **Quick review for XS** (§3). Recommended: one `light`-level review, and the change lands by itself. The alternative is checks only, then you click to land it. That costs no tokens but adds a click for you.
3. **Land each card when reviewed instead of per phase** (§5). Recommended yes. Phases remain as milestones.
