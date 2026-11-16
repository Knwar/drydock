// Changes held for review. What an agent changes while working on a card is
// held until the user approves it: code on the card's own git branch, notes and
// records as proposed versions beside the live ones. The worker submits a
// change set; the card's reviewer (an agent) looks first; then the user, by the
// unit the package chose (a card, or a phase of cards together). Approving
// merges and applies; it can be undone.
import { z } from 'zod';
import type { CollectionSchema } from './entities.js';

export const ChangeItem = z.object({
  kind: z.enum(['code', 'media', 'note', 'record']),
  /** a file in the repository, or collection/id */
  path: z.string(),
  op: z.enum(['add', 'edit', 'delete']),
  additions: z.number().int().nullable(),
  deletions: z.number().int().nullable(),
});
export type ChangeItem = z.infer<typeof ChangeItem>;

export const ChangeStatus = z.enum(['open', 'checking', 'in_review', 'changes_requested', 'ready', 'applied', 'rejected', 'reverted']);
export type ChangeStatus = z.infer<typeof ChangeStatus>;

/** The core's `changesets` collection: one per card, across its versions. Written by the daemon only. */
export const CHANGESETS_SCHEMA: CollectionSchema = {
  name: 'changesets',
  title: 'Change sets',
  owner: 'core',
  version: 3,
  views: [],
  fields: {
    scope: { type: 'text', required: true, multiple: false, description: 'The card (collection/id) the work is for' },
    workspace: { type: 'text', required: false, multiple: false, description: 'The workspace it is in (workspaces/<id>)' },
    phase: { type: 'text', required: false, multiple: false, description: 'The phase it is approved with, when the package groups cards' },
    status: { type: 'select', required: true, options: [...ChangeStatus.options], multiple: false, description: 'open, checking (its checks run), in_review (by the reviewer agent), changes_requested, ready (for the user), applied, rejected, reverted' },
    version: { type: 'number', required: true, multiple: false, description: 'Submissions so far' },
    worker: { type: 'text', required: false, multiple: false, description: 'The agent doing the work' },
    summary: { type: 'text', required: false, multiple: false, description: 'What the worker says it did, last time' },
    repo: { type: 'text', required: false, multiple: false, description: 'The git repository code is held in' },
    branch: { type: 'text', required: false, multiple: false, description: 'The card’s branch' },
    base: { type: 'text', required: false, multiple: false, description: 'The commit the branch started from' },
  },
};

/** How a change to a collection is treated: done at once (with undo), held for review, or always asked. */
export const ReviewRule = z.enum(['auto', 'review']);
export type ReviewRule = z.infer<typeof ReviewRule>;

/** A check a workspace runs on each version of a card: a command, in the card's worktree. */
export const Check = z.object({ name: z.string().min(1).max(60), command: z.string().min(1).max(1000) });
export type Check = z.infer<typeof Check>;

/** A workspace's checks: what to set up once per worktree, what to run, and whether a failure blocks approval. */
export const ChecksSettings = z.object({
  setup: z.string().max(1000).nullable().default(null),
  checks: z.array(Check).max(10).default([]),
  gate: z.enum(['block', 'warn']).default('block'),
});
export type ChecksSettings = z.infer<typeof ChecksSettings>;

/** The checks of a change set's latest version, as they ran. */
export const ChecksRun = z.object({
  version: z.number(),
  status: z.enum(['running', 'passed', 'failed']),
  results: z.array(z.object({ name: z.string(), command: z.string(), ok: z.boolean(), ms: z.number(), output: z.string() })),
  at: z.string(),
});
export type ChecksRun = z.infer<typeof ChecksRun>;
