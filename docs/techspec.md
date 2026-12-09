# Tech spec: the technical design, approved before work is planned

The Tech spec package (`packages/techspec`) adds the step tech companies take between "the idea is approved" and "the work is planned": a technical design (a design doc or RFC) with its architecture decisions (ADRs), reviewed and signed off. Agreed with the user on 13 Nov 2026. The user named it Tech spec, so it is not confused with UI design. They chose the reviewer then the user as the gate.

## How it works

- **Where it sits:** Ideaboard → Brief → **Tech spec** → Plan → Board. New work in a workspace is planned only from an approved spec.
- **The PM starts it** (`techspec.start`) before planning a piece of work: after the Brief is approved, when an idea is taken into the workspace, or for a big change. It picks the size:
  - **note:** a half-page design note for a small change (headings Approach and Risks);
  - **full:** a spec for a new system or a big change (Context, Goals and non-goals, Design, Alternatives, Risks, Testing, Rollout, Open questions).

  One spec is in progress per workspace at a time.
- **The architect writes it.** A spec is a scope (`specs/<id>`, under its workspace). The PM delegates it to the team's architect there, an agent with the package's `architect` skill. With no architect, the PM proposes one (`propose_members`, role senior, skill architect) or writes the spec itself.
  - The architect writes the whole text with `techspec.write`; the tool refuses a text missing a heading its size needs. It revises one section at a time by passing `section` (its heading).
  - A spec over 12,000 characters is read as its outline, then a section at a time (`techspec.read` with `section`). Agents' tool results are capped: a real 53,000-character spec was spilled to a file, and the agents copied it into temporary files to work on it.
  - It records each costly choice as a numbered decision with `techspec.decide`: context, options with pros and cons, the decision and why, and consequences. A decision can replace an earlier one.
  - It submits with `techspec.submit`.
- **The reviewer, then the user.**
  - On submit, the PM is woken to hand the spec to the team's reviewer (any agent with role reviewer, other than its author). The reviewer works in the spec's scope with the `spec-review` skill.
  - The reviewer's `techspec.review` either approves it for the user or sends it back, with what to change, blocking items first. Sent back, the PM hands it to its author again.
  - With no reviewer on the team, a submitted spec goes straight to the user.
- **The user approves it** from its card in the workspace's thread, or from its page. It can also be sent back with comments, or dropped. The page shows the spec, the review, and the decisions; its conversation, with the PM, is beside it. The user may approve a spec still with the reviewer (Approve without waiting for the review).
- **Then the PM plans from it.** On approval, the PM is woken to plan:
  - each unknown the spec lists becomes a spike card in the first phase;
  - each card's description points at the section it implements;
  - criteria come from its Testing section.

  The approved plan uses the spec up (`planned`), so the next piece of work needs its own spec.
- **Changed after it was approved** (`techspec.revise`, 7 Dec 2026): when the user settles something an approved spec should say (a decision, a changed requirement), its author or the PM reopens it with why. It becomes a draft (`revising` keeps why, the chat says so), is written and submitted as usual, and goes to the user for approval again. `techspec.write` on an approved spec points to it. A plan already made from it stays; approved again, the PM is told to revise the plan where the change touches it. Before this, only the user could reopen a spec (send it back, and only while submitted), and agents kept asking the user to.
- **The gate on Plan** (`tool.call.before`):
  - `plan.propose` is refused unless an approved spec is waiting to be planned.
  - `plan.propose` and `plan.revise` are both refused while a spec is in progress.
  - Revising a plan under way, with no spec in progress, is allowed.
- **Card agents follow it.** An agent working on a card is told the approved spec it follows and the decisions in force, and reads the spec with `techspec.read` when its card touches the design.
- **Per workspace:** the workspace's Settings has a Tech spec card, "Plan new work only from an approved tech spec", which is on by default. Turn it off for work that isn't software.

## What the core gained for it

- **Package skills** (`skills:` in `package.yaml`): the package ships `architect` and `spec-review`, checked before it turns on and listed in Settings › Skills while it is on (`docs/base-system.md`, `docs/skills.md`).
- **The `skill` tool:** an agent gets its assigned skill pasted into its instructions when the skill is short, and reads it with the `skill` tool when it is long. This works whatever engine runs it (`docs/agents.md`).
- **`read_brief`** (`workspaces.brief`): an agent reads the Brief of the workspace it works in. Agents delegated into a scope work in their own git worktree, where the Brief file isn't present.

## Tech spec 0.2: reviews that start fresh and come to an end (built; step 4 in its short form)

Agreed with the user on 14 Nov 2026. Built the same day: steps 1, 2, 3 and 5, in `packages/techspec` 0.2.0, with the core's `ask` capability and fresh delegation, and tested against the fake agent (`test/techspec.test.ts`). Step 4 was then built in a short form, agreed with the user on 15 Nov 2026: the card's reviewer is told to check the change against the section and decisions. It is not handed the section itself. A run with real Claude Code and Codex is still to do. This is drawn from Google's Elephant–Goldfish Model (EGM): `google/elephant-goldfish-model`, Apache-2.0, from Dave Rensin's essay "Elephants, Goldfish and the New Golden Age of Software Engineering". In EGM, the **elephant** is the session that holds all the context and writes the design. A **goldfish** is a new session that remembers nothing, and is given only the design and a reading list. If a goldfish can't understand the design from the text alone, the design isn't finished.

The architect is our elephant. The agents that build the cards are goldfish already: they get the spec, not the architect's conversation. EGM publishes no measurements, so each step below has a check of its own, and the parts we don't take wait for evidence.

### What we take, and where

| When | Check | Cost |
|---|---|---|
| A spec is submitted | **The comprehension check:** a goldfish reads the spec alone and writes back what it would build | 1 run with no tools, per submit |
| The reviewer reviews | **Rounds that end:** findings with IDs and severities; settled findings stay settled; a cap on rounds. The reviewer starts fresh, without its memory | No extra run |
| A card is in review | The card's reviewer also checks the change against the spec section it implements and the decisions in force | No extra run |
| A phase is done | **The drift check:** the whole spec against the code, listing only the differences | 1 run per phase |

**Not taken:**
- **EGM's plugin as it is.** Its reviewers run inside Claude Code or Codex, out of Drydock's sight, without its records or its choice of provider.
- **All five of EGM's review stages.** For a 33,000-character spec that is about 9 runs per round.
- **Several reviewers with one lens each**, for full specs only, about 3× the cost. Added later only if steps 1–3 still let things through.
- **EGM's brainstorm.** Ideaboard does that.

### The steps

1. **The comprehension check.**
   - **What the core gains:** a package capability `ask` (`caps.ask: true`), so a package can run a single prompt with no tools (`ctx.host.ask({ prompt, title, avoid })`, built on `agents.ask`). It runs on a provider other than `avoid` when there is one, so a different model reads the spec from the one that wrote it.
   - **Why it can't happen inside the tool call:** a package's tool call times out after 30 s (`CALL_TIMEOUT_MS`), so the check runs after the call returns.
   - **The flow:** `techspec.submit` sets the status to `checking` and returns at once.
     - The package asks with the spec's text alone: no Brief, no code, no conversation, no memory. The prompt: say in your own words what this builds, its parts, its data and its main flow; then list every point you had to guess.
     - The answer is saved on the spec (`comprehension`: paraphrase, guesses, which engine).
     - The PM is woken to hand it back to the author.
     - The author compares the paraphrase with what it meant. It either revises the spec, or confirms with `techspec.submit` and `checked: true`, which sends it on to the reviewer (or to the user) as now.
   - **Which version counts:** a spec edited after the check is checked again on its next submit.
   - **At most three readings in a row** (7 Dec 2026): a reader always guesses something, and a spec in a real workspace went round 12 readings at 10 to 13 guesses each. After the third reading in a row that still guesses, the spec goes on as it is (to the reviewer, or the user), with the guesses listed on it, and the chat says so. The count (`roundReadings`) starts again each time the spec goes on, so a spec sent back gets three more. The PM's wake says how many readings are left, and asks the author to fix only guesses that would make a builder build the wrong thing.
   - **One reading a round, three in a spec's life** (changed 9 Dec 2026): the cap above started again each time the spec went on, so one spec was read 18 times, and every reading cost a reading, a PM run and an author run. Now a spec is read once a round: the author compares that reading once, and what it submits next goes on unread (`roundReadings` is 1). A reading that guesses nothing goes on at once, with no round back to the author. After three readings in all (`readings`), it is not read again: it goes on, with the last guesses listed on it.
   - **Where it shows:** the spec's page shows the paraphrase and the guesses under "How a fresh reader understood it", so the user and the reviewer see them too.
   - **When the check fails:** if the reader answers nothing usable, the spec goes on with "not checked" shown. It is never shown as passed.
   - **When the reader cannot run at all** (changed 4 Dec 2026): no provider, or a model or sign-in the provider refuses. Some engines say so as text, not as an error (Codex: "The 'gpt-6.2-astra' model is not supported when using Codex with a ChatGPT account."), and the core's `ask` takes such an answer for the engine's own error (`ENGINE_ERROR`, `host/src/agents.ts`). The spec stops (`reader_failed`, "waiting for you"), with the provider's words on its page, in one post in the workspace's thread and on the live panel as waiting on you, and nobody is woken. Before, the error was saved as the reading, the author could not act on it and reported it blocked, and the PM, woken by that report and by the keeper's "Stalled" nudges every ten minutes for the spec "back with its author" (an item with new words for each reading, so its three-nudge cap began again), handed it back at least five rounds in 40 minutes. Once the user fixes the provider and says so, the author submits it again. A run with no agent now uses its provider's model for `moderate` (`docs/agents.md`), so a level table set to a model the account takes is what the reader runs on.
   - **Verify:** a fake-agent cue answers the check; submit → `checking` → the author is woken with the paraphrase → a confirmed submit reaches the reviewer. A spec saved after its check is checked again. When the run fails, the spec shows "not checked".
2. **Review rounds that come to an end.**
   - **Findings:**
     - `techspec.review` takes `findings: [{ severity: blocker | major | nit, what, where }]` beside its verdict.
     - Each finding gets an ID (`F1`, `F2`…) that it keeps across rounds.
     - A verdict of `changes` needs at least one blocker or major. Nits alone are suggestions and don't send a spec back.
   - **The author answers:** on resubmit, the author answers each open finding with `techspec.submit` and `answers: [{ id, outcome: fixed | contested, why }]`.
   - **Settled and reopened:**
     - A contested finding is settled, and the reviewer may not raise it again.
     - A finding marked fixed closes when the next review doesn't raise it again.
     - The user sees the contested ones and can reopen any of them.
   - **What the reviewer is given:** each round, the open findings and the author's answers (`techspec.read`), not its earlier prose.
   - **The cap:** a round with no open blocker or major approves the spec for the user. After a set number of rounds (3, set in the workspace's Tech spec card), the spec goes to the user with its open findings listed. The user can approve it, send it back, or allow another round.
   - **Verify:**
     - stable IDs across rounds;
     - a contested finding can't come back;
     - nits alone don't send a spec back;
     - at the cap, it goes to the user with the open findings on its card and page.
3. **The reviewer starts fresh.**
   - **What the core gains:** `delegate` takes `fresh: true`. That session gets the agent's soul and skill, but not its memory or learnings, and is shown as fresh on its page.
   - **The flow:** Tech spec's wake tells the PM to hand reviews over with `fresh: true`, and with a short task ("review spec X"), not its own summary of the spec.
   - **Why:** an agent's memory may hold opinions about the project from earlier, and the PM's summary would steer the review.
   - **Verify:** a fresh session's instructions have no memory part; a review handed over by the PM is fresh.
4. **Card reviews check against the spec.**
   - **The flow:** when the agent on a card is its reviewer (a `reviewer` or `senior` assignment, woken by a submit), `cardContext` also gives it the spec section that the card's description points at, and the decisions in force.
   - **The reviewer is asked:** where does this change depart from that section or a decision? A departure that isn't explained is a reason to send the card back.
   - **No section:** a card that names none gets the spec's outline instead.
   - **Built in a short form:** the reviewer (or senior) on a card is told to read the section the card's description points at, with `techspec.read` and `section` (the outline when the card names none), check the change against it and the decisions, and send it back for a departure it doesn't explain. It is not handed the section: finding it in a description the PM writes freely would be a guess. Hand it over only if drift reports show card reviews missing departures.
   - **Verify:** a reviewer on a card is told this; a worker on the same card is not.
5. **The drift check at the end of a phase.**
   - **The flow:** when Plan marks a phase done (Tech spec reads `phases`, `entity.save.after`), the PM is woken to hand a drift check to the team's reviewer, fresh, in the spec's scope.
   - **The reviewer reads** the spec and the code the phase changed. It records only the differences with `techspec.drift`, in four kinds:
     - missing (described but not built);
     - incomplete (a data shape missing fields);
     - shortcut (hard-coded where the spec asks for logic);
     - diverged (a different pattern or library).
   - **Where it shows:** on the spec's page, by phase, with "No drift" when there is none.
   - **What happens to it:** the PM may turn each difference into a card, or a decision that replaces one, with the user's approval as usual.
   - **Verify:** a phase marked done wakes the PM; a drift report with two differences shows on the page; "No drift" shows when there are none.

### Order

1, 2 and 3 first: they are cheap and aim at what the real run showed. A spec resting on research only its author saw. A reviewer that sent version 2 back again, with nothing to end the rounds. Then 4, which is small. Then 5, once phases are being finished for real. After that, a real run with Claude Code writing and Codex checking.

## Check

- **Tests:**
  - `test/techspec.test.ts`:
    - the skills listed;
    - a plan refused before a spec;
    - start, with one at a time;
    - headings checked;
    - a decision numbered;
    - a plan refused while the spec is in progress;
    - the `ask` capability shown, and refused to anyone else;
    - on submit, a fresh reader (another provider, no tools) reads the spec alone and its reading goes back to the author, who must confirm with `checked: true`;
    - the reviewer, handed it fresh, has no memory in its instructions; nits alone don't send a spec back; a blocker does, as F1;
    - each open finding is answered before resubmitting; an edited spec is read again; a reader whose provider refuses its model stops the spec for the user, said once, with nobody woken and nothing nudged; submitted again, it goes on marked unread when the reader answers nothing;
    - a fix that isn't one stays open under its ID; a contested finding is settled and can't be raised again;
    - at the cap of 3 rounds, it goes to the user with what is open; the user reopens a contested finding and sends it back for a fourth round; the reviewer approves;
    - approved by the user;
    - planned once;
    - a card's agent told the decisions; its reviewer, and not its worker, told to check a change against the spec;
    - a phase done asks for a drift check; the fresh reviewer records two differences; a second check replaces the report;
    - the requirement turned off.
  - `test/package-skills.test.ts` and `test/profiles.test.ts` cover package skills and the skill tool.
- **With real Claude Code** (a throwaway library, 13 Nov 2026; a Brief for a garage's booking site, approved):
  - The PM, told by the package, proposed an Architect (with the `architect` skill) and a Reviewer, and set out the order: spec, the user's approval, then the plan.
  - Once the team was added and the user said go ahead, it started the spec "Booking site" (full) and delegated it to the Architect in the spec's scope.
  - The Architect, its skill pasted in its instructions, read the Brief and researched prices on the web. It wrote a 33,000-character spec with 8 decisions (Cloudflare Workers, Neon Postgres in London, double bookings prevented by a Postgres exclusion constraint, Brevo for email and SMS, staff login through Cloudflare Access, UTC times with a London-time cron, anonymising after 12 months), then submitted it.
  - The PM handed it to the Reviewer, which opened the `spec-review` skill itself with the `skill` tool. It sent the spec back with four blocking items (stale reminders, late-night SMS, a rate limit the free plan cannot do, and inconsistencies). The PM handed it back; the Architect revised it and resubmitted, and the Reviewer sent version 2 back again.
  - Found and fixed: the review was longer than a wake may carry, so it failed after it was saved; and a long spec was too big to read or rewrite whole (sections, above).
  - Not run for real: the user's approval and the plan made from it. Those are covered by the tests.
