// Remote access: the user's phone (or any other client) reaching Drydock
// through a tunnel the user runs (docs/remote-plan.md). A paired device holds a
// token of its own and may call a fixed set of methods only. These are what it
// reads: Home in one call (home.summary), the detail behind one thing on it
// (home.item), and what changed since it last looked (events.since).
import { z } from 'zod';
import { Attention, Question, QuestionAnswer } from './home.js';

/** A phone or another client paired with Drydock. Its token is shown once, at pairing; only its SHA-256 is kept. */
export const Device = z.object({
  id: z.string(),
  name: z.string(),
  pairedAt: z.string(),
  /** when it last called Drydock, ISO (kept to the minute) */
  lastSeen: z.string().nullable(),
  /** where it last called from, as the tunnel said (X-Forwarded-For), or "this computer" */
  lastAddress: z.string().nullable(),
});
export type Device = z.infer<typeof Device>;

/** A hostname Drydock may be reached at through a tunnel: a plain DNS name, lowercase, no port, no scheme, no wildcard. */
// A port, when the tunnel serves Drydock on one (Tailscale serve --https=8240): pairing links carry it; 443 is https's own and is dropped.
export const RemoteHost = z
  .string()
  .min(3)
  .max(259)
  .regex(
    /^(?=[^:]*[a-z])(?![^:]*\.localhost(:|$))([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]([a-z0-9-]{0,61}[a-z0-9])?(:([1-9][0-9]{0,3}|[1-5][0-9]{4}|6[0-4][0-9]{3}|65[0-4][0-9]{2}|655[0-2][0-9]|6553[0-5]))?$/,
    'a hostname such as mac.tailnet.ts.net, with its port if the tunnel serves on one (mac.tailnet.ts.net:8240): lowercase letters, digits, - and dots; no scheme, wildcard or IP address; not under .localhost',
  )
  .transform((h) => h.replace(/:443$/, ''));

/** Something on Home that waits on the user, as Home says it, with a stable kind and id for home.item. */
export const WaitKind = z.enum(['permission', 'question', 'access', 'change', 'plan', 'spec', 'brief', 'chat', 'team', 'vertical', 'checks', 'stuck', 'phase', 'memories', 'deploy', 'other']);
export type WaitKind = z.infer<typeof WaitKind>;
/** The kinds home.item explains; the rest are decided on the computer (or by answering in Chat). */
export const ITEM_KINDS = ['permission', 'question', 'access', 'change', 'plan', 'spec', 'agent', 'team', 'vertical', 'brief', 'memories', 'checks'] as const;

export const WaitItem = z.object({
  kind: WaitKind,
  id: z.string(),
  /** what it is, in Home's words */
  title: z.string(),
  /** the desk button's words: "Approve the plan", "Allow or refuse" */
  gate: z.string(),
  /** who asks, when known */
  who: z.string().nullable(),
  since: z.string().nullable(),
  /** how long it has waited, in words */
  waited: z.string().nullable(),
  /** core, or the package that said it waits */
  source: z.string(),
  /** home.item has the detail behind it (and how to answer it) */
  detail: z.boolean(),
});
export type WaitItem = z.infer<typeof WaitItem>;

const Run = z.object({ session: z.string(), agent: z.string(), title: z.string(), status: z.string(), where: z.string(), workspace: z.string().nullable(), doing: z.string().nullable(), since: z.string().nullable() });

/** One project as one line, as Home draws it: what happened, what waits on you, what comes next. */
export const HomeLine = z.object({
  /** the workspace's id, or "home" for the main agent's line */
  id: z.string(),
  name: z.string(),
  workspace: z.string().nullable(),
  state: z.enum(['stopped', 'moving', 'quiet']),
  /** "Ada working", "Nobody working", "Moving", "Quiet" */
  status: z.string(),
  phase: z.string().nullable(),
  /** the starter list's steps while it runs */
  starter: z.array(z.object({ label: z.string(), done: z.boolean(), current: z.boolean() })).nullable(),
  /** its Board's cards in each lane */
  cards: z.record(z.string(), z.number().int()),
  /** the PM by name (the main agent on its own line) */
  pm: z.string(),
  busy: z.number().int(),
  happened: z.array(z.object({ who: z.string(), what: z.string(), when: z.string(), you: z.boolean() })),
  /** what waits on you, most important first */
  waiting: z.array(WaitItem),
  gate: z.string().nullable(),
  waitedMs: z.number().nullable(),
  waited: z.string().nullable(),
  working: z.array(Run),
  next: z.array(z.object({ text: z.string(), live: z.boolean() })),
  /** the PM's last few messages in its chat, oldest first, each with how much it asks of the user (an update is shown folded) */
  messages: z.array(z.object({ at: z.string(), text: z.string(), attention: Attention })),
});
export type HomeLine = z.infer<typeof HomeLine>;

export const HomeSummary = z.object({
  at: z.string(),
  /** where live updates stand now: give it to events.since to hear what changes after this */
  cursor: z.string(),
  /** the main agent's name */
  main: z.string(),
  /** Home's line over the page */
  headline: z.object({ desk: z.string(), work: z.string() }),
  counts: z.object({ decisions: z.number().int(), stopped: z.number().int(), working: z.number().int(), running: z.number().int(), doneToday: z.number().int() }),
  /** in Home's order: stopped lines first (the longest waiting first), then moving, then quiet; the main agent's line only when something waits there */
  lines: z.array(HomeLine),
  /** what waits on you outside any workspace */
  outside: z.array(WaitItem),
  /** every agent at work now, anywhere */
  running: z.array(Run),
});
export type HomeSummary = z.infer<typeof HomeSummary>;

/** A call that answers an item. `fill`: the params the client fills in (e.g. args.comments, optionId). */
export const ItemAction = z.object({ label: z.string(), method: z.string(), params: z.record(z.string(), z.unknown()), fill: z.array(z.string()).default([]) });
export type ItemAction = z.infer<typeof ItemAction>;

const Change = z.object({
  id: z.string(),
  title: z.string(),
  status: z.string(),
  version: z.number().nullable(),
  worker: z.string().nullable(),
  files: z.array(z.object({ kind: z.string(), path: z.string(), additions: z.number().nullable(), deletions: z.number().nullable() })),
  /** what the reviewer said, oldest first */
  review: z.array(z.object({ at: z.string(), by: z.string(), text: z.string() })),
  comments: z.array(z.object({ at: z.string(), text: z.string(), anchor: z.string().nullable(), version: z.number() })),
  checks: z.object({ status: z.string(), version: z.number(), results: z.array(z.object({ name: z.string(), ok: z.boolean() })) }).nullable(),
  conflicts: z.array(z.string()),
});

export const HomeItem = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('permission'), id: z.string(), session: z.string(), request: z.string(), agent: z.string(), project: z.string().nullable(), on: z.string().nullable(), title: z.string(), command: z.string(), toolKind: z.string().nullable(), guard: z.string().nullable(), plain: z.object({ says: z.string(), risk: z.string(), checked: z.boolean() }).nullable().default(null), at: z.string(), options: z.array(z.object({ optionId: z.string(), name: z.string(), kind: z.string() })), actions: z.array(ItemAction) }),
  z.object({ kind: z.literal('question'), id: z.string(), agent: z.string(), status: z.string(), questions: z.array(Question), answers: z.array(QuestionAnswer).nullable(), actions: z.array(ItemAction) }),
  z.object({ kind: z.literal('change'), id: z.string(), changes: z.array(Change), actions: z.array(ItemAction) }),
  z.object({
    kind: z.literal('plan'),
    id: z.string(),
    title: z.string(),
    status: z.string(),
    by: z.string().nullable(),
    points: z.number().nullable(),
    revision: z.boolean(),
    why: z.string().nullable(),
    phases: z.array(z.object({ name: z.string(), goal: z.string().nullable(), after: z.array(z.string()), cards: z.array(z.object({ title: z.string(), size: z.string().nullable(), agent: z.string().nullable() })) })),
    actions: z.array(ItemAction),
  }),
  z.object({
    kind: z.literal('spec'),
    id: z.string(),
    title: z.string(),
    status: z.string(),
    by: z.string().nullable(),
    summary: z.string().nullable(),
    /** its Open questions section, as written */
    questions: z.string().nullable(),
    findings: z.array(z.object({ id: z.string(), severity: z.string(), what: z.string(), where: z.string().nullable(), status: z.string() })),
    decisions: z.array(z.object({ number: z.number(), title: z.string(), decision: z.string(), status: z.string() })),
    reviewer: z.object({ by: z.string().nullable(), verdict: z.string().nullable(), comments: z.string().nullable() }),
    actions: z.array(ItemAction),
  }),
  z.object({ kind: z.literal('agent'), id: z.string(), agent: z.string(), title: z.string(), status: z.string(), where: z.string(), workspace: z.string().nullable(), started: z.string().nullable(), doing: z.string().nullable(), waitsOn: z.array(z.string()), actions: z.array(ItemAction) }),
  /** a PM's proposed team (its card in Chat): each member, and Add / Turn down for each still proposed, then Add all */
  z.object({
    kind: z.literal('team'),
    id: z.string(),
    workspace: z.string(),
    by: z.string().nullable(),
    vertical: z.string().nullable(),
    team: z.string().nullable(),
    why: z.string().nullable(),
    members: z.array(z.object({ name: z.string(), role: z.string(), reportsTo: z.string(), soul: z.string(), why: z.string(), status: z.string() })),
    actions: z.array(ItemAction),
  }),
  /** what an agent asks its sandbox to let it do (its card in Chat): write in a folder or reach a domain; Allow or Refuse while it is asked */
  z.object({
    kind: z.literal('access'),
    id: z.string(),
    workspace: z.string(),
    by: z.string().nullable(),
    folder: z.string().nullable(),
    domain: z.string().nullable(),
    /** the technical record */
    why: z.string(),
    /** in the user's words (words.ts accessWords): the question, what it is for, what yes and no do, and where it is taken back */
    question: z.string(),
    forWhat: z.string(),
    yes: z.string(),
    no: z.string(),
    undo: z.string(),
    status: z.string(),
    actions: z.array(ItemAction),
  }),
  /** a vertical the PM proposes (its card in Chat): Add or Turn down while it is proposed */
  z.object({ kind: z.literal('vertical'), id: z.string(), workspace: z.string(), by: z.string().nullable(), name: z.string(), why: z.string().nullable(), status: z.string(), actions: z.array(ItemAction) }),
  /** a workspace's Brief (id: the workspace): its text, Approve while it is not, and asking the PM for changes (a message in its chat) */
  z.object({ kind: z.literal('brief'), id: z.string(), workspace: z.string(), name: z.string(), by: z.string().nullable(), text: z.string(), approved: z.boolean(), actions: z.array(ItemAction) }),
  /** how a workspace's changes are tested (id: the workspace): what Drydock suggests from the project, Use these (when it suggests any) or No checks; decided once either is saved */
  z.object({
    kind: z.literal('checks'),
    id: z.string(),
    workspace: z.string(),
    name: z.string(),
    decided: z.boolean(),
    suggested: z.object({ setup: z.string().nullable(), checks: z.array(z.object({ name: z.string(), command: z.string() })), gate: z.enum(['block', 'warn']) }),
    actions: z.array(ItemAction),
  }),
  /** what agents want to remember (id: a project's workspace id for that project's, or "learnings" for those in no project): each proposal with its own Keep and Turn down; risk is what Drydock's check found in it */
  z.object({
    kind: z.literal('memories'),
    id: z.string(),
    proposals: z.array(
      z.object({
        id: z.string(),
        agent: z.string(),
        /** memory: a fact (about a workspace when `workspace` is set); learning: a lesson for all its work */
        kind: z.enum(['memory', 'learning']),
        text: z.string(),
        why: z.string().nullable(),
        workspace: z.string().nullable(),
        risk: z.string(),
        findings: z.array(z.string()),
        at: z.string(),
        actions: z.array(ItemAction),
      }),
    ),
    actions: z.array(ItemAction),
  }),
]);
export type HomeItem = z.infer<typeof HomeItem>;

/** A live update kept for replay: what a WebSocket subscriber was sent, with its cursor. */
export const LiveEvent = z.object({ cursor: z.string(), method: z.string(), params: z.record(z.string(), z.unknown()) });
export type LiveEvent = z.infer<typeof LiveEvent>;
