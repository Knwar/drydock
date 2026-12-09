import { z } from 'zod';

/** What a package or an agent may touch. '*' in a list means all. */
export const Grant = z.object({
  collections: z.object({ read: z.array(z.string()).default([]), write: z.array(z.string()).default([]) }).default({ read: [], write: [] }),
  tools: z.array(z.string()).default([]),
  spawnAgents: z.boolean().default(false),
  /** secrets it may read by name (never '*') */
  secrets: z.array(z.string()).default([]),
  /** post in workspaces' and cards' threads (packages that ask for it) */
  post: z.boolean().default(false),
  /** ask a model one question with no tools (packages that ask for it) */
  ask: z.boolean().default(false),
  /** push a workspace's branches to its remote, where the workspace allows it (packages that ask for it) */
  push: z.boolean().default(false),
  /** run commands in workspaces' folders, through the command guard, and register previews (packages that ask for it) */
  processes: z.boolean().default(false),
  /** keep its own files in each workspace's folder (packages that ask for it) */
  files: z.boolean().default(false),
});
export type Grant = z.infer<typeof Grant>;

export const Caller = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('user') }),
  z.object({ kind: z.literal('local') }),
  z.object({ kind: z.literal('package'), id: z.string() }),
  z.object({ kind: z.literal('agent'), id: z.string() }),
  z.object({ kind: z.literal('daemon') }),
]);
/** Who caused something, as recorded in events and the audit log. 'daemon' is the daemon itself (outside edits it found on disk). */
export type Caller = z.infer<typeof Caller>;
