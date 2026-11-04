// Scopes and the hierarchy. A scope is somewhere agents work and post: Home,
// or a record a package declares as one (Projects: a project; Board: a card,
// inside its project). Agents are assigned to scopes with a role; who reports
// to whom follows from the roles and the scopes' parents:
//   a worker → the scope's reviewer or senior → the lead of the scope above → … → the main agent on Home.
// Reports go up one level at a time; anything blocking also goes straight to Home.
import { z } from 'zod';
import type { CollectionSchema } from './entities.js';

export const Role = z.enum(['worker', 'reviewer', 'senior', 'lead']);
export type Role = z.infer<typeof Role>;
/** higher reports to nobody on the same scope; lower reports to the next one up */
export const ROLE_RANK: Record<Role, number> = { worker: 1, reviewer: 2, senior: 2, lead: 3 };

/** The core's `assignments` collection: an agent on a scope, with a role. Written by the daemon only. */
export const ASSIGNMENTS_SCHEMA: CollectionSchema = {
  name: 'assignments',
  title: 'Assignments',
  owner: 'core',
  version: 1,
  views: [],
  fields: {
    scope: { type: 'text', required: true, multiple: false, description: 'The scope, as collection/id' },
    profile: { type: 'text', required: true, multiple: false, description: 'The agent (an agent_profiles id)' },
    role: { type: 'select', required: true, options: [...Role.options], multiple: false, description: 'worker, reviewer, senior or lead' },
    budget: { type: 'number', required: false, multiple: false, description: 'A lead’s scope: agent runs a day for everything under it' },
    headline: { type: 'text', required: false, multiple: false, description: 'Its last report, in one line' },
    summary: { type: 'text', required: false, multiple: false, description: 'Its last report’s summary' },
    reportedAt: { type: 'text', required: false, multiple: false, description: 'When it last reported' },
  },
};

export const Issue = z.object({
  text: z.string().min(1).max(1000),
  severity: z.enum(['low', 'medium', 'high']).default('medium'),
  /** work stops until it is resolved */
  blocking: z.boolean().default(false),
  /** a decision from above, more work from someone, or the user */
  needs: z.enum(['decision', 'work', 'user']).default('decision'),
});
export type Issue = z.infer<typeof Issue>;

export const ScopeInfo = z.object({
  scope: z.string(),
  title: z.string(),
  /** its parent scopes up to home, nearest first */
  chain: z.array(z.object({ scope: z.string(), title: z.string() })),
  assignments: z.array(z.object({ id: z.string(), profile: z.string(), name: z.string(), role: Role, reportsTo: z.string().nullable(), headline: z.string().nullable(), summary: z.string().nullable(), reportedAt: z.string().nullable() })),
  /** the lead's budget over this scope and below: runs a day */
  budget: z.object({ limit: z.number(), used: z.number(), scope: z.string() }).nullable(),
});
export type ScopeInfo = z.infer<typeof ScopeInfo>;
