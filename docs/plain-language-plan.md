# Plain to you, exact to agents: a plan for how Drydock talks

Written 8 Dec 2026, from a read of every message, card, permission and setting text the user sees, and of every instruction that tells agents how to write. Nothing here is built. The overview mockup it goes with: https://claude.ai/artifact/6nqaMPAPfUavHBRX5m1Uxj

It builds on `docs/ease-plan.md` (labels and screens) and covers what that plan leaves out: the sentences agents and Drydock write while work goes on, how much of it reaches the user, and where.

## Who reads what

Drydock's user is more technical than most: they know what a build, a test or a download is. They should not need to know what a worktree, an egress list, an MCP tool, a scope or a session is to decide something.

Agents need the opposite: exact paths, domains, commands, versions and error lines, or they lose quality.

So every message has two readers, and every message gets two layers:

- **Say**: what the user reads first. Plain, short, and it answers the questions below.
- **Detail**: the exact technical record, one click away for the user and always in full for agents. Nothing is dropped; it is moved.

## What the study found

### 1. Most decisions are worded by Drydock, and most of that is fine

About 60 user-facing strings were read; the examples here give their file and line. The best ones already follow a pattern worth copying everywhere:

> "Approving it lets <the PM's name> propose the team and start the work. If something in it is wrong, say so and <the PM's name> rewrites it." (`shell/src/lib/overview.ts:32`)

> "Checks run each time an agent submits a change, in its own copy of the project, before it reaches you. A failure sends the change back to the agent with the output, so you only review work that passes." (`WorkspaceOverview.tsx:287`)

Both say what happens if you say yes, and what to do if it is wrong.

### 2. Where it goes wrong

| Problem | How often | Example |
|---|---|---|
| Internal words in the main sentence | about 1 in 2 strings | "Its worktree is removed with everything not submitted in it (its branch is kept for a week)" |
| No word on what refusing does, or how to undo | about 1 in 3 decisions | "Allow access" (to read? write? the internet?) |
| Raw technical text where the decision is | every permission request | `asks your permission: mcp__drydock__delegate`, a raw shell command as the main line |
| Answer buttons written by the agent engine, not Drydock | every permission | "Yes, and bypass permissions", "Yes, and use auto mode", "Yes, and don't ask again for npm commands" (for this run? this project? ever?) |
| Two messages that disagree | sandbox domains | the access card tells the agent a domain works at once; the settings page tells the user "It applies to agents started from now on" |
| Errors passed through raw | errors from the system | "bubblewrap cannot start here: … does not allow user namespaces", `${cmd} failed: <last stderr line>` |

The 20 words seen most in user-facing text, most first: Brief, card, sandbox, run, branch, checks, worktree, vertical, PM/lead, command guard, remote/push, domain/host/port, land, submit/commit, auto mode, phase/Kickoff/Discovery, tool names (`mcp__…`, Grep, Bash), token/session, package/skill ids, Seatbelt/bubblewrap.

### 3. Agents are never told who they are writing for

- Only the main agent is told to be plain ("brief and plain; lead with what matters", `host/src/profiles.ts:24`).
- The PM is told to be "brief and concrete" (`pm.ts:38`), not plain.
- Team members get no tone rules at all; their instructions are what the PM writes for them.
- `request_access` asks the agent for `why`: "what you were doing, and what was refused" (`mcp.ts:183`). That is a technical reason, and it is shown to the user as is.
- Only one place names several readers: the Tech spec architect skill ("the PM who plans from it, the agents who build from it, and the user who approves it").

### 4. No field anywhere separates "say" from "detail"

Agent-written fields are single free-text strings: `why`, `summary`, `headline`, the post text. The only split is in permissions, where Drydock turns the tool into a plain verb (`whatOf`: "run a command") and keeps the exact input (`detail`). That split works, and it is the model for the rest.

### 5. Chat has no idea of importance

Posts are `text`, `line` or `card`. Whether one "needs you" is guessed: a decision card kind, or text whose last paragraph ends in "?" or matches "needs you|your decision" (`LiveReply.tsx:122`). So a PM progress note and a PM question look the same, and thinking and tool steps stream at full size while they run.

## The rules

### For every sentence the user reads

1. **Lead with the outcome for the user**, not the mechanism. "So you can try the app tonight", not "pinning fvm to 3.44.9".
2. **A decision answers four questions:** what happens if I say yes; what happens if I say no; can I undo it, and where; does it cost time, money or space. Leave out what is "nothing" only when it is obvious.
3. **Name things the way the user would**: "Google's Android download site", then the domain in Detail. "Your project's folder", not the path. "A copy of the project", not a worktree.
4. **One idea a sentence, about 20 words or fewer.** Two or three sentences for a card's Say.
5. **No raw text in Say**: no paths, commands, tool ids, error lines, JSON or version ranges. They go in Detail, in full.
6. **Numbers only when they help decide**: "2.2 GB, once" helps; "142 packages resolved" does not.
7. **Buttons say what they do**: "Allow downloads from Google", "Not now", "Keep 3.44.9", never "Yes, and bypass permissions".

### For Detail

Exact, complete, copyable: the command, the domain, the path, the version, the error line, where to undo it. Written for an agent or an engineer. Never shortened.

### A short word list

Words that never appear in Say, with what to say instead. Drydock's code checks Say text against this list (R4).

| Instead of | Say |
|---|---|
| worktree | the agent's copy of the project |
| branch, commit, submitted | its changes, saved, handed in for review |
| land, merge | add to your project |
| sandbox, sandbox list | what agents can reach; the project's allowed sites and folders |
| domain, host, egress | site |
| run, session | (the agent's name) working on (task) |
| card | task |
| vertical | part (the iPhone app, the server) |
| command guard | Drydock's safety check |
| auto mode | "Ask me first: off" |
| token, sign-in for agents | the agents' own sign-in |
| MCP tool, tool ids | what it does, as a verb |
| remote, push | GitHub (or the service's name), send to GitHub |
| Seatbelt, bubblewrap, namespaces | macOS's / Linux's app sandbox (in Detail only) |

`docs/ease-plan.md` E1 renames the labels (Workspace → Project, Verticals → Parts and so on). This list is for sentences, and the two must agree.

## Before and after

| Where | Now | After (Say) | Detail keeps |
|---|---|---|---|
| Access card | "Builder asks to reach dl.google.com: gradle sync failed fetching AGP 8.7" | "Let Builder download Android tools from Google? It needs them to build the Android app. It can only download from that site, and you can take it back in Project settings." | domain, the agent's technical why, what list it joins, where to undo |
| Permission | "Builder asks your permission: `mcp__drydock__delegate`" | "Builder wants to hand part of the work to Developer." | the tool and its input |
| Permission buttons | "Yes, and don't ask again for npm commands" | "Allow", "Always allow installing packages in this project", "Refuse" | the engine's own option and its scope |
| Review, turn down | "Its worktree is removed with everything not submitted in it (its branch is kept for a week)…" | "Throw this work away? Anything the agent hasn't handed in is deleted. What it handed in is kept for a week, in case you change your mind." | worktree path, branch name, the expiry date |
| Conflict | "It conflicts with main in lib/app.dart, so it cannot land as it is." | "Someone else changed the same part of `app.dart`, so this can't be added yet. Ask the agent to fix it, or throw it away." | the files, the target branch, the git command |
| Sandbox error | "agents run sandboxed, and bubblewrap is not installed" | "Agents can't start: this computer is missing the tool Drydock uses to keep them in their folder. Install it, or let agents run without it." | the package name and command to install it, the setting |
| Device run | "Ended (exit 65)" | "The run on your iPhone failed while signing the app. See what it printed." | exit code, the last lines |
| Status | "Running `flutter build ios --simulator --debug`" | "Building the iPhone app (about 2 minutes)" | the command |
| Brief | "Approve the Brief to end the first phase" | "Approve the plan for the project. The PM then picks a team and work starts. You can still change it later." | (none) |
| Checks pill | "nothing checks this change" | "Not tested: this project has no tests set up." | which checks exist |

## Roadmap

In the order you asked for: first the chat and the overview (what is going on, what comes next, what is done), then the words.

### R1. A chat you can read (first)

- **Every post gets an attention level**, set by Drydock, not guessed from text:
  - `needs-you`: a decision, question or permission. Open, and pinned in the side panel's Needs you.
  - `answer`: the reply to something you said. Open.
  - `update`: progress. Folded into one line per stretch ("4 updates · nothing for you").
  - `fyi`: something ready to read when you like (a plan drafted, a summary). Folded to one line, which says what it is.
  - `working`: thinking and tool steps. Folded to one line while they run ("Thinking…", "3 steps · building the iPhone app"), and to "Thought for 14 seconds" after.
- **How it is set:**
  - Drydock sets it from what a post is: the final answer to your turn is `answer`; a `post` tool call is `update`; decision cards are `needs-you`.
  - The `post` tool gains an optional `fyi`.
  - Only Drydock may set `needs-you`, through cards and `ask_user`, so agents cannot shout.
- **Folded is never hidden:** a click opens it, and "Show everything" opens all.
- Chat is the same in the shell and on the phone (`home.summary` and `home.item` carry the level).

**Done when:** in a day of real PM chat, every line that is open either needs you or answers you, and a test fails if a progress post renders open.

### R2. The overview page you leave open

The mockup's layout, built for real:

- **Where things stand:**
  - the PM's few sentences from its last report;
  - four numbers: done this week, in progress, waiting on you, agent time today;
  - the next milestone, with what's left.
- **Happening now:** one large card per task in progress:
  - why it matters, and "what this means for you";
  - the plan as a checklist;
  - a live commentary written for the user;
  - proof such as a screenshot, and the files touched;
  - when the task finishes, its card slides into Done.
- **Also running:** everything that is not a board task, from one new list in the daemon (`workspaces.processes`).
  - Each entry has: kind, title, state, progress, a big number, a plain note (Say) and its Detail.
  - **Sources that report already:** agent runs of every kind (PM chats, reviews), Run on a device, access requests.
  - **New sources:**
    - Flutter and toolchain downloads, with bytes done;
    - check and test runs, with pass/fail counts from their output;
    - review progress;
    - package schedules.
- **Up next** and **Done:** queued tasks with an estimate, and a carousel of finished milestones. Each milestone opens on what it changed, in Say and Detail.
- **Side panel:** Needs you, then the chat from R1.
- **Live commentary:** each plan step already has a title. When an agent posts progress or updates its plan, it may add a one-sentence `say`, and the card shows those (R4). There is no separate call per step: a call of its own would make the agent read its whole context again each time, which costs about 5–10% more per task (see What it costs).

**Done when:** you can follow a whole task from the page without opening Chat or Agents, and every process that runs longer than 10 seconds shows in Also running.

### R3. Drydock's own words: decisions, permissions, errors

Drydock writes these itself, so they can be fixed in one place:

- **Permissions:**
  - Drydock writes the answer buttons itself and maps them to the engine's options. Each one says its scope: once; this task; this project.
  - The main line is `whatOf`, with the tool's purpose. The command or input moves to Detail.
- **Every decision card follows the four questions.**
  - The Allow and Refuse texts say what each does and where to undo it.
  - The "domain works at once" and "agents started from now on" disagreement is settled in code, then said the same way in both places.
- **Errors:**
  - Each kind of error the daemon returns gets a Say sentence and keeps the raw text as Detail.
  - A dead end names its way out, with a button (ease-plan rule 4).
- **Status lines:** `stepOf` and `stepText` turn tool steps into verbs ("Building the iPhone app"), with the command as Detail.

**Done when:** the strings listed in this study are all rewritten, and a test walks every card kind, permission and error template and checks its Say against the word list.

### R4. Agents write both layers

- **The data:** agent-written fields become pairs.
  - `request_access`: `say` ("what it's for, in words the user knows") and `why` (technical).
  - `report`: a `headline` that follows the rules, plus `detail`.
  - `post`: an optional `detail`.
  - `ask_user`: an `explain` line per question.
  - `show_card`: `summary` already exists; add `detail`.
  - The progress and plan calls agents already make (`post`, plan updates) take an optional `say`: one plain sentence on the step just done. It feeds the commentary on the overview's task cards (R2). No new tool, so no extra round trip.
- **The instructions:** one shared paragraph, "Writing for the user", added to every agent's instructions after its soul. It holds the rules above, short, and the word list:
  - The PM and the main agent get it in full.
  - Team members get it for anything that reaches the user.
  - Their messages to each other stay technical.
- **The check:** when an agent writes a Say field, Drydock checks it against the word list and for raw text (paths, `mcp__`, backticks, long hex, version ranges).
  - When it fails, the tool answers the agent with what to fix, and the agent writes it again, once. A second failure is accepted and shown with a small flag, so an agent never loops on wording.
  - It is a check at the tool, not a model call, so it costs nothing per message.
- **The PM as editor:** the PM's `report` and the overview's "Where things stand" are the user's main reading. The PM writes them from the team's technical reports, so the plain/technical translation happens once, at the top.

**Done when:** in a test project, no agent's Say field contains a word from the list, and the agents' Detail fields still carry the commands, paths and errors (checked by the same test).

### R5. A word you don't know is one hover away

- Drydock's own terms (Brief, task, part, the agents' own sign-in) get a one-line hover definition wherever they appear.
- In Detail, technical terms link to a short glossary page.
- Settings pages each start with one sentence on what the page is for (ease-plan E6 already moves them).

**Done when:** every term in the word list's right-hand column has a definition, and the glossary is reachable from any Detail.

### R6. Check it with people

Before and after each phase, using ease-plan's "How we know it worked" plus three tasks of its own:

1. A permission request arrives: say what allowing it does and how to undo it.
2. Leave the overview open for 10 minutes: say what got done and what's next.
3. Turn down a piece of work: say what is lost.

Count the words they asked about, and how many messages they had to open to understand what happened.

## What it costs, and what it does to quality

Measured on the 141 agent sessions in the library on 8 Dec 2026: a session reads about 30,000 tokens of context at the median (53,000 at the 90th percentile) and costs about $0.19.

| Part | Extra tokens | Why |
|---|---|---|
| R1, R2, R3, R5 | 0% | Drydock's own code: folding, attention levels, the processes list and the rewritten cards make no model calls |
| The "Writing for the user" rule (R4) | about +1% of what agents read (~300 tokens on 30,000) | it sits in the instructions, which are cached: well under 1% of cost |
| The Say line beside the Detail (R4) | +2–5% of what agents write | ~40 tokens on each message that reaches the user, a few a session; code and tool calls, most of what agents write, are unchanged |
| The Say check sending text back (R4) | under 1% | only on a failure, and once at most |
| Task commentary (R2) | about +1% | a `say` on calls agents make anyway; a call of its own per step would have cost +5–10% |

In all: about **+2–4%** in tokens and cost.

Quality:

- **The risk is agents simplifying their work, not just their words.** So only Say is checked for plain words; Detail is required where it exists and never shortened; agents' messages to each other stay technical. A test fails if a Detail field loses its commands, paths or error lines.
- **A Say that is wrong is worse than jargon.** Statements about safety and permissions ("it can only download from that site", "you can take it back in Project settings") come from Drydock's own templates, which know the facts; agents write only what a request is for.
- **The rule's share of the agent's attention is small**: about 1% of its context, and it covers only what reaches the user.
- **Gains**: asking the PM "what this means for you" makes it reason about outcomes, which catches a bad plan sooner. Folded chat changes only what the user sees: agents still read the full history, so their decisions do not change.

## Order and size

| Phase | Depends on | Size | Mostly in |
|---|---|---|---|
| R1 Readable chat | none | medium | sdk Post, host home/pm, shell chat |
| R2 Overview + processes | R1 for the side panel | large | new `workspaces.processes`, overview view |
| R3 Drydock's own words | none (can run beside R1) | medium | pm.ts, summary.ts, permissions, errors |
| R4 Agents write both layers | R3's word list | medium | mcp.ts tools, profiles, a Say check |
| R5 Glossary | R3 | small | shell |
| R6 People check | each phase | small | none |

R1 and R3 can be built at the same time. R2 is the biggest piece because of the processes list.

## Where it stands (8 Dec)

Built, all tests passing (610), not yet committed:

- **R1**: attention levels on every post, the readable chat (Readable · Everything · Needs you) with updates folded into one line, "Worked for … · N steps", and Technical details under a message.
- **R2**: `workspaces.processes` (Also running: agents at other work, tests on a change, the workspace's Flutter being made, a run on a device, requests waiting on you), and the overview's Happening now cards with their checklist and commentary, Up next, and the Done carousel; the four counters under Where things stand.
- **R3**: Drydock's own words on decisions, permissions, access requests, errors and the review sheet; the permission card says "asks your permission to …", with the exact step in its detail.
- **R4**: "Writing for the user" in every agent's instructions (about 230 tokens); the plain-words check on posts, card summaries, questions to the user and a report's headline, sent back once.
- **R5**: the glossary (`GLOSSARY` in `sdk/src/words.ts`), hover definitions for Drydock's own terms in Where things stand, and "What do these words mean?" under every Technical details (`#/glossary`).
- **R6, the automated half**: `drydock words` audits the chat history. The sessions with people are still to do.

Baseline from `drydock words` on messages written before these changes: in Pikachat, 44% of the agents' messages shown open fail the check (most often "MCP", code in backticks, "sandbox", ids, "vertical"); in Itslink, 49% (backticks, ids, paths, "vertical"). Run it again after a week of new messages.

## Decisions for the user

Taken on 8 Dec 2026 as recommended below, when the user said to start R1–R6.


1. **Attention levels set by Drydock, not by agents.** Agents may mark a post `fyi` but never `needs-you`. Recommended, so an agent can't make noise.
2. **Say written by the agent, or translated by a model.** Recommended: written by the agent, checked by rules. A translating model call on every message costs money and adds delay.
3. **Folded by default.** Progress and thinking are folded for everyone, with "Show everything" remembered per project. Recommended.
4. **The permission buttons.** Drydock's own buttons in place of the engine's. Recommended, though it means Drydock must map every engine's options (Claude, Codex, others).
5. **Where R2's Also running starts.** Recommended: agent runs, device runs and Flutter copies first, since they report already; then checks, reviews and schedules.
