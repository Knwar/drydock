// Workspaces: what the user works on, each a folder on the machine. Built into
// Drydock (not a package). The record lives in the library (it is the list of
// workspaces); what belongs to a workspace (its cards, feed, change sets) lives
// in the folder, under .drydock/, which is never committed to the folder's git.
import { z } from 'zod';
import { ModelLevel } from './agents.js';
import type { CollectionSchema } from './entities.js';

export const WORKSPACES_SCHEMA: CollectionSchema = {
  name: 'workspaces',
  title: 'Workspaces',
  owner: 'core',
  version: 2,
  views: [],
  fields: {
    name: { type: 'text', required: true, multiple: false, description: 'Name' },
    description: { type: 'text', required: false, multiple: false, description: 'What it is' },
    status: { type: 'select', required: true, options: ['active', 'paused', 'archived'], multiple: false, description: 'Status' },
    started: { type: 'date', required: false, multiple: false, description: 'Started' },
    folder: { type: 'text', required: false, multiple: false, description: 'Its folder on this machine (absolute); its records live in <folder>/.drydock/' },
    phase: { type: 'select', required: false, options: ['kickoff', 'discovery', 'active'], multiple: false, description: 'Kickoff (a new workspace: gathering requirements), discovery (an existing folder: understanding it), active (the Brief is approved)' },
    verticals: { type: 'text', required: false, multiple: true, description: 'Its lines of work (Web, API, Mobile…); each card belongs to one' },
  },
};

/** A vertical's own team inside a workspace: its lead reports to the PM, and the cards of that vertical sit under it. Written by Drydock only. */
export const TEAMS_SCHEMA: CollectionSchema = {
  name: 'teams',
  title: 'Teams',
  owner: 'core',
  version: 1,
  views: [],
  fields: {
    name: { type: 'text', required: true, multiple: false, description: 'Its name, e.g. Mobile team' },
    workspace: { type: 'relation', collection: 'workspaces', required: true, multiple: false, description: 'The workspace it is in' },
    vertical: { type: 'text', required: true, multiple: false, description: 'The vertical it works on; that vertical’s cards sit under it' },
  },
};

export const Phase = z.enum(['kickoff', 'discovery', 'active']);
export type Phase = z.infer<typeof Phase>;

/** A member the PM proposes for the workspace's team. */
export const ProposedMember = z.object({
  name: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9 _-]{0,39}$/, 'letters, digits, spaces, _ and - (at most 40)'),
  /** under the PM (the workspace's lead): senior and reviewer report to the PM; a worker to a senior or reviewer when there is one */
  /** lead: only on a vertical's team (its team lead, reporting to the PM) */
  role: z.enum(['lead', 'senior', 'reviewer', 'worker']),
  /** what the member is there for: a short soul */
  soul: z.string().min(1).max(4000),
  why: z.string().max(1000).default(''),
  /** an agent already in Drydock to put on the team instead of making a new one (its id or name) */
  reuse: z.string().optional(),
  /** a skill by name; left out: none */
  skill: z.string().optional(),
  /** how strong a model it needs; left out: from its role (see levelOf in host/src/profiles.ts) */
  level: ModelLevel.optional(),
});
export type ProposedMember = z.infer<typeof ProposedMember>;

/** A proposed member on the team card, with what became of it. */
export const MemberCard = ProposedMember.extend({ status: z.enum(['proposed', 'added', 'declined']), reportsTo: z.string(), agent: z.string().optional() });
export type MemberCard = z.infer<typeof MemberCard>;

/** What a workspace's page shows beside its chat. */
export const WorkspaceState = z.object({
  phase: Phase,
  brief: z.string(),
  pm: z.object({ id: z.string(), name: z.string() }).nullable(),
  verticals: z.array(z.string()),
  /** the verticals that have a team of their own */
  teams: z.array(z.object({ id: z.string(), name: z.string(), vertical: z.string() })),
  /**
   * Getting a new workspace going, each step from what is so: the Brief approved, a team member
   * added, a tech spec approved, a card done (null: its package is off). Null itself once a card
   * is done (with Board off, once every step is), when the list retires.
   */
  starter: z.object({ brief: z.boolean(), team: z.boolean(), spec: z.boolean().nullable(), card: z.boolean().nullable() }).nullable(),
});
export type WorkspaceState = z.infer<typeof WorkspaceState>;

/**
 * One thing under way in a workspace, as its live panel shows it: what it is,
 * who it waits on (you, or an agent by name), and where to open it. Core adds
 * its own (the Brief, a proposed team, changes to review); packages add theirs
 * through the workspace.status hook.
 */
export const StatusItem = z.object({
  text: z.string().min(1).max(400),
  /** you: only the user moves it on; agent: the agent named in `agent` has it */
  waiting: z.enum(['you', 'agent']),
  /** what kind of thing waits on the user, said by whoever adds it (never guessed from its words): what its button does */
  kind: z.enum(['permission', 'question', 'access', 'change', 'plan', 'spec', 'brief', 'chat', 'team', 'vertical', 'checks', 'stuck', 'phase', 'memories', 'deploy', 'other']).optional(),
  /** the record it is about (a post, a change set, a session, a spec, a plan, a phase): one item per thing, wherever it is shown */
  subject: z.string().max(200).optional(),
  /** the agent who has it, by name, when waiting on an agent */
  agent: z.string().max(200).optional(),
  /** the shell route that opens it, e.g. workspaces/<id>/brief or p/techspec/spec/<id> */
  href: z.string().max(500).optional(),
  /** the scope an agent works on it in (specs/<id>, cards/<id>): with no run there, it has stalled */
  scope: z.string().max(200).optional(),
  /** since when, ISO */
  since: z.string().optional(),
  /** who added it: core or a package's name */
  source: z.string().max(100).default('core'),
});
export type StatusItem = z.infer<typeof StatusItem>;

/** An agent run in a workspace, for its live panel. */
export const ActivityRun = z.object({
  session: z.string(),
  agent: z.string(),
  title: z.string(),
  status: z.string(),
  scope: z.string(),
  /** what the scope is, in words (the spec's title, a card's) */
  where: z.string(),
  started: z.string().nullable(),
  ended: z.string().nullable(),
  /** running: its last step (a tool, or that it is writing); waiting: the permission it asks for */
  doing: z.string().nullable(),
  /** why it stopped, when it failed */
  error: z.string().nullable(),
  /** a run that stopped before it finished can be run again */
  retry: z.boolean(),
});
export type ActivityRun = z.infer<typeof ActivityRun>;

/**
 * Something Drydock is doing for a workspace that is not a task on its board
 * (docs/plain-language-plan.md, R2): an agent at other work (the PM, a review),
 * tests running on a change, a toolchain being made ready, a run on a device, a
 * request waiting on the user. `say` is in plain words; `detail` keeps the
 * exact record.
 */
export const Process = z.object({
  id: z.string(),
  kind: z.enum(['agent', 'checks', 'toolchain', 'device', 'access']),
  /** what it is, in a few words: "Flutter 3.44.9 for this workspace" */
  title: z.string(),
  state: z.enum(['running', 'waiting', 'done', 'failed', 'idle']),
  /** the one line it says now, plain: "Getting it ready; only once for this workspace" */
  say: z.string(),
  /** the big figure, when there is one: "3 of 4 pass" */
  figure: z.string().nullable(),
  /** done of total, when it is counted */
  progress: z.object({ done: z.number(), total: z.number() }).nullable(),
  detail: z.string().nullable(),
  since: z.string().nullable(),
  /** where it opens, as a route: agents/<session>, workspaces/<id>/chat/<post>, pr/<id> */
  href: z.string().nullable(),
});
export type Process = z.infer<typeof Process>;

/** A task an agent is doing now: on Home (every project) and in its workspace. */
export const TaskNow = z.object({
  workspace: z.string(),
  project: z.string(),
  session: z.string(),
  agent: z.string(),
  /** the task's title, or where the agent works when it is not on a task */
  title: z.string(),
  /** the board card it works on, when it is one */
  card: z.string().nullable(),
  /** why it matters: the task's first sentence */
  why: z.string().nullable(),
  doing: z.string().nullable(),
  waiting: z.boolean(),
  started: z.string().nullable(),
  /** its checklist: met of all, and the next one not met */
  criteria: z.object({ done: z.number(), total: z.number(), next: z.string().nullable() }).nullable(),
  /** the agent's latest update on it, plain */
  said: z.object({ text: z.string(), at: z.string() }).nullable(),
});
export type TaskNow = z.infer<typeof TaskNow>;

/**
 * What is being worked on across every project now, for Home (docs/plain-language-plan.md,
 * R2 on Home): the tasks agents are doing, and other work under way or waiting on
 * the user. Nothing that ended and nothing queued: those are each workspace's
 * (workspaces.tasks).
 */
export const WorkingNow = z.object({
  tasks: z.array(TaskNow),
  /** other work running or waiting on the user, from each project's Also running */
  others: z.array(Process.extend({ workspace: z.string(), project: z.string() })),
});
export type WorkingNow = z.infer<typeof WorkingNow>;

/** A task on a workspace's board, as its overview (and a phone's widget) shows it. */
export const TaskLine = z.object({
  card: z.string(),
  title: z.string(),
  /** its first sentence */
  why: z.string().nullable(),
  size: z.string().nullable(),
  /** its checklist, each with whether it is met */
  criteria: z.array(z.object({ text: z.string(), done: z.boolean() })),
  /** when it moved to done (finished tasks only) */
  finished: z.string().nullable(),
  /** the changes that made it, newest last (finished tasks only) */
  changes: z.array(z.object({ id: z.string(), version: z.number().nullable(), status: z.string() })),
});
export type TaskLine = z.infer<typeof TaskLine>;

/**
 * A workspace's tasks in one call, for its overview and a phone's widget: what
 * agents do now, the queue in order, and what finished, newest first, a page at a
 * time (`before` is the last `finished` seen).
 */
export const WorkspaceTasks = z.object({
  now: z.array(TaskNow),
  next: z.array(TaskLine),
  done: z.array(TaskLine),
  /** finished tasks in all, for "1 of 4" */
  doneTotal: z.number(),
  /** finished in the last seven days */
  doneThisWeek: z.number(),
});
export type WorkspaceTasks = z.infer<typeof WorkspaceTasks>;

/** What is going on in a workspace right now: who works on what, what waits on you or on an agent, and what just ran. */
export const WorkspaceActivity = z.object({
  working: z.array(ActivityRun),
  items: z.array(StatusItem.extend({ stalled: z.boolean(), nudged: z.number().int() })),
  recent: z.array(ActivityRun),
  /** packages that could not say what they have just now (their status check failed): what is under way is not fully known */
  unchecked: z.array(z.string()).optional(),
});
export type WorkspaceActivity = z.infer<typeof WorkspaceActivity>;

/** Where the main agent suggests a proposed workspace's folder comes from; the user chooses on the card. */
export const FolderSuggestion = z.object({ mode: z.enum(['new', 'existing', 'clone']), path: z.string().optional(), url: z.string().optional() });
export type FolderSuggestion = z.infer<typeof FolderSuggestion>;

/** A workspace as the hooks see it. */
export const WorkspaceDraft = z.object({
  id: z.string().optional(),
  name: z.string(),
  description: z.string().optional(),
  status: z.string().optional(),
  started: z.string().optional(),
  folder: z.string().nullable().optional(),
});
export type WorkspaceDraft = z.infer<typeof WorkspaceDraft>;

/** Where a new workspace's folder comes from. */
export const FolderChoice = z.discriminatedUnion('mode', [
  /** a folder that is already there */
  z.object({ mode: z.literal('existing'), path: z.string().min(1) }),
  /** a new folder, made at path; without one, in the workspaces folder, named folderName (else after the workspace) */
  z.object({ mode: z.literal('new'), path: z.string().min(1).optional(), folderName: z.string().min(1).max(120).optional() }),
  /** a git repository cloned into path (which must not exist yet); without one, into the workspaces folder, named folderName (else after the repository) */
  z.object({ mode: z.literal('clone'), path: z.string().min(1).optional(), folderName: z.string().min(1).max(120).optional(), url: z.string().min(1).max(2000) }),
]);

/** Where new workspaces go on this machine (chosen at onboarding), and a suggestion when none is chosen yet. */
export const SetupStatus = z.object({ projects: z.string().nullable(), suggested: z.string() });
export type SetupStatus = z.infer<typeof SetupStatus>;

/** Where a new workspace's folder would be made: its path, inside the workspaces folder, named so it is free. */
export const PlannedFolder = z.object({ projects: z.string().nullable(), folderName: z.string(), path: z.string().nullable() });
export type PlannedFolder = z.infer<typeof PlannedFolder>;
export type FolderChoice = z.infer<typeof FolderChoice>;

export const FolderInfo = z.object({
  path: z.string().nullable(),
  exists: z.boolean(),
  git: z.boolean(),
  branch: z.string().nullable(),
  remote: z.string().nullable(),
  /** the branch cards land on, and how (squash: one commit per card; merge: a merge commit) */
  target: z.string().nullable().default(null),
  landing: z.enum(['squash', 'merge']).default('squash'),
  /** whether a package you approved with the push capability may push its branches to its remote */
  push: z.boolean().default(false),
  /** who approves agents' reviewed work: the reviewer agent (its approval lands it) or you */
  approver: z.enum(['reviewer', 'you']).default('reviewer'),
  /** each phase works on a branch of its own (phases/<name>), pushed, with one pull request into the main branch when it lands */
  phaseBranches: z.boolean().default(false),
});
export type FolderInfo = z.infer<typeof FolderInfo>;

/** A workspace's code, for its Code tab: where cards land, your folder's state, every branch, and the target's history. */
export const CodeInfo = z.object({
  git: z.boolean(),
  folder: z.string().nullable(),
  target: z.string().nullable(),
  landing: z.enum(['squash', 'merge']),
  push: z.boolean(),
  approver: z.enum(['reviewer', 'you']),
  phaseBranches: z.boolean().default(false),
  remote: z.string().nullable(),
  current: z.string().nullable(),
  dirty: z.array(z.object({ status: z.string(), path: z.string() })),
  branches: z.array(
    z.object({
      name: z.string(),
      ahead: z.number(),
      behind: z.number(),
      conflicts: z.array(z.string()),
      last: z.object({ sha: z.string(), subject: z.string(), author: z.string(), at: z.string() }),
      changeset: z.object({ id: z.string(), title: z.string(), status: z.string(), pr: z.boolean(), worktree: z.string().nullable(), version: z.number().optional().describe('submissions so far: 0 until the first'), items: z.number().optional().describe('what its latest version changes'), worker: z.string().nullable().optional().describe('the agent doing the work, by name') }).nullable(),
    }),
  ),
  log: z.array(z.object({ sha: z.string(), subject: z.string(), author: z.string(), at: z.string(), card: z.string().nullable(), cardTitle: z.string().nullable(), pr: z.string().nullable() })),
});
export type CodeInfo = z.infer<typeof CodeInfo>;

/** One folder in the folder browser. */
export const DirEntry = z.object({ name: z.string(), path: z.string(), git: z.boolean(), workspace: z.boolean() });
export type DirEntry = z.infer<typeof DirEntry>;

/** One entry in a workspace's file tree. `path` is relative to the workspace's folder. */
export const FileEntry = z.object({ name: z.string(), path: z.string(), dir: z.boolean(), ignored: z.boolean().describe('git ignores it'), size: z.number().optional() });
export type FileEntry = z.infer<typeof FileEntry>;

/** A file in a workspace's folder, as text; `text` is null for a binary file or one too big to show. */
export const FileContent = z.object({ path: z.string(), size: z.number(), text: z.string().nullable(), binary: z.boolean(), tooBig: z.boolean() });
export type FileContent = z.infer<typeof FileContent>;

/** A file git reports in your folder: its path, and a letter for what happened to it (M changed, A added, D deleted, R renamed, U untracked, ! conflicted). */
export const GitFile = z.object({ path: z.string(), status: z.string(), from: z.string().optional().describe('a renamed file’s old path') });
export type GitFile = z.infer<typeof GitFile>;

/** Your folder as git sees it, for Code's Source control: the branch, how it stands against its upstream, and its files by where they are. */
export const RepoStatus = z.object({
  git: z.boolean(),
  /** the branch checked out (null: detached, or no git) */
  branch: z.string().nullable(),
  /** the commit checked out, short (null before the first commit) */
  head: z.string().nullable(),
  /** the branch it pulls from and pushes to (origin/main), if it has one */
  upstream: z.string().nullable(),
  ahead: z.number().int(),
  behind: z.number().int(),
  /** it has a remote to pull from and push to */
  remote: z.boolean(),
  /** git is in the middle of something (merging, rebasing, cherry-picking, reverting): Drydock does nothing until it is finished */
  busy: z.string().nullable(),
  staged: z.array(GitFile),
  changes: z.array(GitFile),
  untracked: z.array(GitFile),
  conflicted: z.array(GitFile),
  /** the local branches, to switch to */
  branches: z.array(z.string()),
  /** the remote's branches with no local branch of the same name (origin/x), to switch to as a new local branch that tracks it */
  remoteBranches: z.array(z.string()).default([]),
  /** the project's main branch (main, master, or the default branch the server names): Drydock never pushes to it */
  main: z.string().nullable().default(null),
  /** the commit checked out is already on the remote: it is not undone or amended here */
  pushed: z.boolean().default(false),
  /** how many stashes are kept */
  stashes: z.number().int().default(0),
  /** more files changed than are listed */
  truncated: z.boolean(),
});
export type RepoStatus = z.infer<typeof RepoStatus>;

/** A commit, as a history lists it, with the card or pull request it landed from. */
export const CommitLine = z.object({ sha: z.string(), subject: z.string(), author: z.string(), at: z.string(), card: z.string().nullable(), cardTitle: z.string().nullable(), pr: z.string().nullable() });
export type CommitLine = z.infer<typeof CommitLine>;

/** One commit, whole: its message, who and when, and the files it changed. */
export const CommitDetail = CommitLine.extend({
  body: z.string(),
  email: z.string(),
  parents: z.array(z.string()),
  files: z.array(z.object({ path: z.string(), status: z.string(), additions: z.number().nullable(), deletions: z.number().nullable() })),
});
export type CommitDetail = z.infer<typeof CommitDetail>;
