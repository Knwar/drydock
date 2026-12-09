// Agent profiles: named agents with their own soul, skill, engine, model,
// autonomy, memory and learnings (like Hermes Agent's profiles). Settings live
// in the core's `agent_profiles` collection; what the agent is and knows lives
// in the vault as notes the user can read and edit:
//   Agents/<Name>/SOUL.md       who it is: follows it into every session
//   Agents/<Name>/Memory.md     facts worth keeping, one per line
//   Agents/<Name>/Learnings.md  lessons from its mistakes, one per line (#pinned ones survive compaction)
//   Agents/<Name>/Workspaces/<workspace id>.md  facts about one workspace, told to it only there
// An agent works on several workspaces, like an employee: its learnings follow it everywhere.
// What an agent wants to remember or learn arrives as a proposal in
// `agent_proposals`; the user approves it (or, when the profile allows,
// it is approved at once unless the danger checks flag it).
import { z } from 'zod';
import { ModelLevel } from './agents.js';
import type { CollectionSchema } from './entities.js';

/** How much an agent may do without asking: read-only refuses changes; ask brings every permission to the user; edits accepts file edits by itself. */
export const Autonomy = z.enum(['read-only', 'ask', 'edits']);
export type Autonomy = z.infer<typeof Autonomy>;

export const ProfileName = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9 _-]{0,39}$/, 'letters, digits, spaces, _ and - (at most 40)');

export const ProfileInput = z.object({
  /** leave out to create one */
  id: z.string().optional(),
  name: ProfileName,
  /** SOUL.md: who it is, in a few short paragraphs */
  soul: z.string().max(8000),
  /** an agent option (claude:cli, openrouter:or…) it always runs on; null: the default one (Default, by level) */
  engine: z.string().nullable().default(null),
  /** a model the engine offers, which it always runs on; null: the model the engine's level table gives for its level */
  model: z.string().nullable().default(null),
  /** how strong a model it needs; left out: kept, or for a new agent from its role (its name) */
  level: ModelLevel.optional(),
  autonomy: Autonomy.default('ask'),
  /** a skill record id; null: none */
  skill: z.string().nullable().default(null),
  /** the folder it works in (absolute); null: the library */
  folder: z.string().nullable().default(null),
  /** tokens memory and learnings may take in every session before they are compacted */
  budget: z.number().int().min(200).max(20000).default(1500),
  /** approve: every memory and learning waits for the user; auto: kept at once unless the danger checks flag it */
  approval: z.enum(['approve', 'auto']).default('approve'),
});
export type ProfileInput = z.infer<typeof ProfileInput>;

/** The core's `agent_profiles` collection, written by the daemon only. */
export const PROFILES_SCHEMA: CollectionSchema = {
  name: 'agent_profiles',
  title: 'Agents',
  owner: 'core',
  version: 2,
  views: [],
  fields: {
    name: { type: 'text', required: true, multiple: false, description: 'Its name' },
    notes: { type: 'text', required: true, multiple: false, description: 'Its notes folder in the vault, e.g. Agents/Reviewer' },
    engine: { type: 'text', required: false, multiple: false, description: 'The agent option it always runs on; empty for the default' },
    model: { type: 'text', required: false, multiple: false, description: 'The model it always runs on; empty for its level’s' },
    level: { type: 'select', required: false, options: [...ModelLevel.options], multiple: false, description: 'How strong a model it needs: high, moderate or light' },
    autonomy: { type: 'select', required: true, options: [...Autonomy.options], multiple: false, description: 'How much it may do without asking' },
    skill: { type: 'text', required: false, multiple: false, description: 'Its skill (a skills record id)' },
    folder: { type: 'text', required: false, multiple: false, description: 'The folder it works in; empty for the library' },
    budget: { type: 'number', required: true, multiple: false, description: 'Tokens memory and learnings may take before compaction' },
    approval: { type: 'select', required: true, options: ['approve', 'auto'], multiple: false, description: 'Whether memories and learnings wait for the user' },
    lastCompacted: { type: 'text', required: false, multiple: false, description: 'When memory and learnings were last compacted' },
  },
};

/** The core's `agent_proposals` collection: what agents want to remember or learn. */
export const PROPOSALS_SCHEMA: CollectionSchema = {
  name: 'agent_proposals',
  title: 'Agent memory proposals',
  owner: 'core',
  version: 4,
  views: [],
  fields: {
    profile: { type: 'text', required: true, multiple: false, description: 'The agent (an agent_profiles id)' },
    kind: { type: 'select', required: true, options: ['memory', 'learning'], multiple: false, description: 'A fact to remember, or a lesson learned' },
    text: { type: 'text', required: true, multiple: false, description: 'What it wants to keep' },
    why: { type: 'text', required: false, multiple: false, description: 'What happened that taught it' },
    session: { type: 'text', required: false, multiple: false, description: 'The session it came from' },
    workspace: { type: 'text', required: false, multiple: false, description: 'A fact kept on a workspace: the workspace it is about (told to the agent only there)' },
    project: { type: 'text', required: false, multiple: false, description: 'The workspace it was proposed in: where the user is asked about it (none: on Home)' },
    status: { type: 'select', required: true, options: ['proposed', 'approved', 'rejected'], multiple: false, description: 'Waiting, kept, or turned down' },
    risk: { type: 'select', required: true, options: ['none', 'low', 'medium', 'high', 'critical'], multiple: false, description: 'What the danger checks found in it' },
    findings: { type: 'text', required: false, multiple: true, description: 'What the danger checks flagged' },
    score: { type: 'number', required: false, multiple: false, description: 'How much it is worth keeping, 0 to 10 (learning.ts): 8 and up kept, under 5 dropped, between held' },
    scoredAt: { type: 'text', required: false, multiple: false, description: 'When it was scored' },
    seen: { type: 'number', required: false, multiple: false, description: 'How many times agents proposed it (the same thing in other words counts)' },
    decidedBy: { type: 'select', required: false, options: ['you', 'score'], multiple: false, description: 'Who kept or dropped it' },
    reason: { type: 'text', required: false, multiple: false, description: 'Why it was dropped or kept, in a line' },
  },
};

/** What goes into an agent's instructions in every session, and what each part costs. */
export const ProfileContext = z.object({
  parts: z.array(z.object({ part: z.enum(['soul', 'skill', 'writing', 'memory', 'learnings', 'guide']), tokens: z.number().int() })),
  total: z.number().int(),
  /** memory and learnings, which the budget bounds */
  remembered: z.number().int(),
  budget: z.number().int(),
  text: z.string(),
});
export type ProfileContext = z.infer<typeof ProfileContext>;

/** A line of Memory.md or Learnings.md. */
export const MemoryLine = z.object({ text: z.string(), pinned: z.boolean() });
export type MemoryLine = z.infer<typeof MemoryLine>;
