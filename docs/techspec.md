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

## Check

- **Tests:**
  - `test/techspec.test.ts`:
    - the skills listed;
    - a plan refused before a spec;
    - start, with one at a time;
    - headings checked;
    - a decision numbered;
    - a plan refused while the spec is in progress;
    - submit to the reviewer, who is told to review, reads the Brief, and sends it back;
    - revised and approved by the reviewer;
    - approved by the user;
    - planned once;
    - a card's agent told the decisions;
    - the requirement turned off.
  - `test/package-skills.test.ts` and `test/profiles.test.ts` cover package skills and the skill tool.
- **With real Claude Code** (a throwaway library, 13 Nov 2026; a Brief for a garage's booking site, approved):
  - The PM, told by the package, proposed an Architect (with the `architect` skill) and a Reviewer, and set out the order: spec, the user's approval, then the plan.
  - Once the team was added and the user said go ahead, it started the spec "Booking site" (full) and delegated it to the Architect in the spec's scope.
  - The Architect, its skill pasted in its instructions, read the Brief and researched prices on the web. It wrote a 33,000-character spec with 8 decisions (Cloudflare Workers, Neon Postgres in London, double bookings prevented by a Postgres exclusion constraint, Brevo for email and SMS, staff login through Cloudflare Access, UTC times with a London-time cron, anonymising after 12 months), then submitted it.
  - The PM handed it to the Reviewer, which opened the `spec-review` skill itself with the `skill` tool. It sent the spec back with four blocking items (stale reminders, late-night SMS, a rate limit the free plan cannot do, and inconsistencies). The PM handed it back; the Architect revised it and resubmitted, and the Reviewer sent version 2 back again.
  - Found and fixed: the review was longer than a wake may carry, so it failed after it was saved; and a long spec was too big to read or rewrite whole (sections, above).
  - Not run for real: the user's approval and the plan made from it. Those are covered by the tests.
