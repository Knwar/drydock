// Agents Drydock runs itself, over the Agent Client Protocol (ACP): Claude
// Code, Codex, Gemini CLI. Each run is a session record in the core's
// `sessions` collection, with its transcript beside it.
import { z } from 'zod';
import type { CollectionSchema } from './entities.js';

export const AgentKind = z.enum(['claude', 'codex', 'gemini']);
export type AgentKind = z.infer<typeof AgentKind>;

/** One way to run an agent: which agent, signed in how. What the picker lists. */
export const AgentOption = z.object({
  /** e.g. claude:cli (the CLI's own sign-in) or claude:key:work (the API-key profile "work") */
  id: z.string(),
  agent: AgentKind,
  /** "Claude Code · Claude Max subscription" */
  label: z.string(),
  /** the provider it counts as: anthropic, openai, google */
  vendor: z.string(),
  via: z.enum(['subscription', 'api-key', 'cloud']),
  /** the API-key profile it uses, if any */
  profile: z.string().nullable(),
  available: z.boolean(),
  /** why it cannot run, when it cannot */
  reason: z.string().nullable(),
  /** shown before its first run (how it is billed) */
  notice: z.string().nullable(),
});
export type AgentOption = z.infer<typeof AgentOption>;

export const SessionStatus = z.enum(['starting', 'running', 'waiting', 'ready', 'failed', 'closed']);
export type SessionStatus = z.infer<typeof SessionStatus>;

/** The core's `sessions` collection: one record per agent session, written by the daemon only. */
export const SESSIONS_SCHEMA: CollectionSchema = {
  name: 'sessions',
  title: 'Agent sessions',
  owner: 'core',
  version: 1,
  views: [],
  fields: {
    title: { type: 'text', required: true, multiple: false, description: 'The first prompt, shortened' },
    option: { type: 'text', required: true, multiple: false, description: 'How it runs, e.g. claude:cli' },
    agent: { type: 'select', required: true, options: [...AgentKind.options], multiple: false, description: 'Agent' },
    label: { type: 'text', required: true, multiple: false, description: 'Agent and sign-in' },
    status: { type: 'select', required: true, options: [...SessionStatus.options], multiple: false, description: 'starting, running, waiting (for a permission), ready (for the next prompt), failed, closed' },
    cwd: { type: 'text', required: true, multiple: false, description: 'The folder it works in' },
    worktree: { type: 'text', required: false, multiple: false, description: 'Its git worktree branch, when it has one' },
    startedBy: { type: 'text', required: true, multiple: false, description: 'user, local, package:<name> or agent:<id>' },
    turns: { type: 'number', required: true, multiple: false, description: 'Prompts sent' },
    contextTokens: { type: 'number', required: false, multiple: false, description: 'Tokens in its context, as the agent last reported' },
    cost: { type: 'number', required: false, multiple: false, description: 'Cost so far in US dollars, when the agent reports it' },
    contextChars: { type: 'number', required: true, multiple: false, description: 'Characters packages added through agent.run.before' },
    contextSources: { type: 'text', required: false, multiple: true, description: 'Packages that added context' },
    error: { type: 'text', required: false, multiple: false, description: 'Why it failed' },
  },
};

/** One line of a session's transcript (<workspace>/.drydock/sessions/<id>.jsonl). */
export const TranscriptEntry = z.object({
  at: z.string(),
  kind: z.enum(['user', 'context', 'text', 'thought', 'tool', 'plan', 'permission', 'status', 'error']),
  /** text for user, context, text, thought, status, error; the ACP payload otherwise */
  text: z.string().optional(),
  data: z.unknown().optional(),
});
export type TranscriptEntry = z.infer<typeof TranscriptEntry>;

/** A permission the agent is waiting on. */
export const PendingPermission = z.object({
  id: z.string(),
  title: z.string(),
  options: z.array(z.object({ optionId: z.string(), name: z.string(), kind: z.string() })),
});
export type PendingPermission = z.infer<typeof PendingPermission>;
