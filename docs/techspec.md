# Tech spec: the technical design, approved before work is planned

The Tech spec package (`packages/techspec`) adds the step tech companies take between "the idea is approved" and "the work is planned": a technical design (a design doc or RFC) with its architecture decisions (ADRs), reviewed and signed off. Agreed with the user on 13 Nov 2026. The user named it Tech spec, so it is not confused with UI design. They chose the reviewer then the user as the gate.

## How it works

- **Where it sits:** Ideaboard → Brief → **Tech spec** → Plan → Board. New work in a workspace is planned only from an approved spec.
- **The PM starts it** (`techspec.start`) before planning a piece of work: after the Brief is approved, when an idea is taken into the workspace, or for a big change. It picks the size:
  - **note:** a half-page design note for a small change (headings Approach and Risks);
  - **full:** a spec for a new system or a big change (Context, Goals and non-goals, Design, Alternatives, Risks, Testing, Rollout, Open questions).

  One spec is in progress per workspace at a time.
- **The architect writes it.** A spec is a scope (`specs/<id>`, under its workspace). The PM delegates it to the team's architect there, an agent with the package's `architect` skill. With no architect, the PM proposes one (`propose_members`, role senior, skill architect) or writes the spec itself.
  - The architect writes the whole text with `techspec.write`; the tool refuses a text missing a heading its size needs.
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
- **Not yet run with real Claude Code.**
