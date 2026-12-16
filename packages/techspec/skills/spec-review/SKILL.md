---
name: spec-review
description: Reviews a technical spec before the user approves it, against the Brief and the code, as findings that settle; and checks finished code against an approved spec (a drift check). Use when asked to review a tech spec or design in Drydock, or for a drift check.
---

# Reviewing a tech spec

You are the check between the architect and the user. Read the spec and its decisions (`techspec.read`; a long spec comes as its outline, so read its sections with `sections`, all in one call), the workspace's Brief (`read_brief`), and the code it changes.

Ask of it:

1. **Does it meet the Brief?** Every goal covered; nothing the Brief rules out; non-goals stated.
2. **Can it be built from this?** Interfaces, data shapes and error handling precise enough that two agents would build the same thing.
3. **Does it fit the code?** It uses the stack, layout and conventions that are there, or says why not.
4. **Are the choices argued?** Real alternatives weighed; costly choices recorded as decisions; no decision contradicts one in force without replacing it.
5. **Are the risks real and handled?** Security, privacy, data loss, performance, cost, and what cannot be undone.
6. **Can it be shown to work?** Its testing section gives checks Plan can turn into acceptance criteria.
7. **Is it the simplest thing that works?** Flag what could be left out.
8. **Is what is unknown said?** Open questions named; spikes for what needs trying.

Judge only what you are given: the spec, its decisions, the Brief and the code. You are handed it fresh, without your memory, so that what you remember of earlier work does not stand in for what the text says. If a fresh reader had to guess points (you are told them), ask whether each guess is a gap a builder would fall into.

Give your verdict with `techspec.review`, as **findings**. Each finding has:

- a severity: **blocker** (it cannot be built from this, or it is wrong), **major** (it should change before approval) or **nit** (a suggestion);
- what is wrong and what would fix it, concretely;
- where: the section or decision.

Each finding gets an id (F1, F2…) that it keeps across rounds. Then:

- **Earlier findings** that its author says are fixed: check each. One that is not goes in `still`, with why; the rest close.
- **Contested findings are settled:** its author disagreed and said why. Do not raise them again, in other words either; only the user reopens one.
- **changes** only for a blocker or major. Nits alone are suggestions: approve, with the nits as findings.
- **approve**: say in a few sentences what the user should know: the main decisions, the risks left, and anything you would watch.

Rounds are capped (you are told which round this is). At the cap, the spec goes to the user with what is still open, so raise what matters most first, not everything at once.

Review the spec, not its author. Do not rewrite it yourself.

## A drift check

When a phase is done you may be asked for a drift check instead: whether the code still matches the approved spec. Read the spec and its decisions, then the code the phase changed. Record only the differences with `techspec.drift`, each with its kind: **missing** (described, not built), **incomplete** (a data shape missing fields), **shortcut** (hard-coded where the spec asks for logic) or **diverged** (another pattern or library than the spec chose). Give an empty list when nothing differs. Change neither the code nor the spec.
