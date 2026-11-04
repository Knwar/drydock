// Workspaces: what the user works on, each a folder on the machine. Built into
// Drydock (not a package). The record lives in the library (it is the list of
// workspaces); what belongs to a workspace (its cards, feed, change sets) lives
// in the folder, under .drydock/, which is never committed to the folder's git.
import { z } from 'zod';
import type { CollectionSchema } from './entities.js';

export const WORKSPACES_SCHEMA: CollectionSchema = {
  name: 'workspaces',
  title: 'Workspaces',
  owner: 'core',
  version: 1,
  views: [],
  fields: {
    name: { type: 'text', required: true, multiple: false, description: 'Name' },
    description: { type: 'text', required: false, multiple: false, description: 'What it is' },
    status: { type: 'select', required: true, options: ['active', 'paused', 'archived'], multiple: false, description: 'Status' },
    started: { type: 'date', required: false, multiple: false, description: 'Started' },
    folder: { type: 'text', required: false, multiple: false, description: 'Its folder on this machine (absolute); its records live in <folder>/.drydock/' },
  },
};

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
  /** a new folder, made at path */
  z.object({ mode: z.literal('new'), path: z.string().min(1) }),
  /** a git repository cloned into path (which must not exist yet) */
  z.object({ mode: z.literal('clone'), path: z.string().min(1), url: z.string().min(1).max(2000) }),
]);
export type FolderChoice = z.infer<typeof FolderChoice>;

export const FolderInfo = z.object({
  path: z.string().nullable(),
  exists: z.boolean(),
  git: z.boolean(),
  branch: z.string().nullable(),
  remote: z.string().nullable(),
});
export type FolderInfo = z.infer<typeof FolderInfo>;

/** One folder in the folder browser. */
export const DirEntry = z.object({ name: z.string(), path: z.string(), git: z.boolean(), workspace: z.boolean() });
export type DirEntry = z.infer<typeof DirEntry>;
