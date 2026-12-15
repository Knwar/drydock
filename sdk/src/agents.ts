// Agents Drydock runs itself, over the Agent Client Protocol (ACP): Claude
// Code, Codex, Gemini CLI. Each run is a session record in the core's
// `sessions` collection, with its transcript beside it.
import { z } from 'zod';
import type { CollectionSchema } from './entities.js';

export const AgentKind = z.enum(['claude', 'codex', 'gemini']);
export type AgentKind = z.infer<typeof AgentKind>;

/** How strong a model an agent needs: each provider maps each level to one of its models (Settings › AI accounts). */
export const ModelLevel = z.enum(['high', 'moderate', 'light']);
export type ModelLevel = z.infer<typeof ModelLevel>;

/** One provider's model for each level; null: none chosen (the engine's own default, or an OpenRouter key's default model). */
export const LevelTable = z.object({ high: z.string().nullable(), moderate: z.string().nullable(), light: z.string().nullable() });
export type LevelTable = z.infer<typeof LevelTable>;

/** A card's size: XS, S, M, L. */
export const CardSizeName = z.enum(['XS', 'S', 'M', 'L']);
export type CardSizeName = z.infer<typeof CardSizeName>;
/** Who works on a card: the developer who builds it, the reviewer who checks it. */
export const CardRole = z.enum(['developer', 'reviewer']);
export type CardRole = z.infer<typeof CardRole>;
const CardCell = z.object({ developer: z.string().nullable(), reviewer: z.string().nullable() });
/**
 * One option's model for card work, by the card's size and who works on it (null: the default for that cell, from the
 * level table: XS and S on moderate, M developers on moderate and reviewers on high, L on high).
 */
export const CardModels = z.object({ XS: CardCell, S: CardCell, M: CardCell, L: CardCell });
export type CardModels = z.infer<typeof CardModels>;
/** The level an unchosen card cell uses: XS and S on moderate; M built on moderate and reviewed on high; L on high. */
export const cardLevel = (size: CardSizeName, role: CardRole): ModelLevel => (size === 'L' || (size === 'M' && role === 'reviewer') ? 'high' : 'moderate');
export const EMPTY_CARD_MODELS: CardModels = { XS: { developer: null, reviewer: null }, S: { developer: null, reviewer: null }, M: { developer: null, reviewer: null }, L: { developer: null, reviewer: null } };

/** How many agent runs Drydock starts at once, and at what share of the plan's 5-hour limit new cards wait. */
/** `budget`: millions of weighted tokens a 5-hour window holds, for when the plan reports no usage (Drydock measures it from transcripts); 0: off. */
export const RunLimits = z.object({ perWorkspace: z.number().int().min(1).max(50), total: z.number().int().min(1).max(100), holdAtPercent: z.number().min(10).max(100), budget: z.number().min(0).max(1000) });
/** The 5-hour limit as Drydock last read it: from the plan, or measured against the budget. */
export const PlanUse = z.object({ percent: z.number(), resetsAt: z.string().nullable(), source: z.enum(['plan', 'measured']), used: z.number().optional() });
export type PlanUse = z.infer<typeof PlanUse>;
export type RunLimits = z.infer<typeof RunLimits>;

/** One way to run an agent: which agent, signed in how. What the picker lists. */
export const AgentOption = z.object({
  /** e.g. claude:cli (the CLI's own sign-in), claude:key:work (the API-key profile "work") or openrouter:or (the OpenRouter key "or") */
  id: z.string(),
  /** the engine; for OpenRouter, the one its default model runs on (each run picks by its model) */
  agent: AgentKind,
  /** "Claude Code · Claude Max subscription" */
  label: z.string(),
  /** the provider it counts as: anthropic, openai, google, or openrouter (Claude Code or Codex pointed at OpenRouter with its key) */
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
  version: 8,
  views: [],
  fields: {
    title: { type: 'text', required: true, multiple: false, description: 'The first prompt, shortened' },
    option: { type: 'text', required: true, multiple: false, description: 'How it runs, e.g. claude:cli' },
    agent: { type: 'select', required: true, options: [...AgentKind.options], multiple: false, description: 'Agent' },
    label: { type: 'text', required: true, multiple: false, description: 'Agent and sign-in' },
    model: { type: 'text', required: false, multiple: false, description: 'The model, as the agent named it' },
    profile: { type: 'text', required: false, multiple: false, description: 'The agent profile it runs as (an agent_profiles id)' },
    scope: { type: 'text', required: false, multiple: false, description: 'Where it posts: home, or a scope such as cards/<id>' },
    origin: { type: 'select', required: false, options: ['home', 'delegate', 'wake', 'agents'], multiple: false, description: 'What started it: a message on Home, a delegation, an event, or the Agents page' },
    delegatedBy: { type: 'text', required: false, multiple: false, description: 'The session that delegated it' },
    headline: { type: 'text', required: false, multiple: false, description: 'One line on what it did last, from its own answer' },
    status: { type: 'select', required: true, options: [...SessionStatus.options], multiple: false, description: 'starting, running, waiting (for a permission), ready (for the next prompt), failed, closed' },
    cwd: { type: 'text', required: true, multiple: false, description: 'The folder it works in' },
    worktree: { type: 'text', required: false, multiple: false, description: 'Its git worktree branch, when it has one' },
    startedBy: { type: 'text', required: true, multiple: false, description: 'user, local, package:<name> or agent:<id>' },
    turns: { type: 'number', required: true, multiple: false, description: 'Prompts sent' },
    contextTokens: { type: 'number', required: false, multiple: false, description: 'Tokens in its context, as the agent last reported' },
    engineSession: { type: 'text', required: false, multiple: false, description: 'The engine’s own id for the conversation (ACP), to carry it on later' },
    keep: { type: 'boolean', required: false, multiple: false, description: 'A later run of the same agent on the same scope may carry this conversation on' },
    resumedFrom: { type: 'text', required: false, multiple: false, description: 'The session whose conversation this one carried on' },
    cost: { type: 'number', required: false, multiple: false, description: 'Cost so far in US dollars, when the agent reports it' },
    contextChars: { type: 'number', required: true, multiple: false, description: 'Characters packages added through agent.run.before' },
    contextSources: { type: 'text', required: false, multiple: true, description: 'Packages that added context' },
    skills: { type: 'text', required: false, multiple: true, description: 'Skills it was given in its instructions or opened with the skill tool' },
    error: { type: 'text', required: false, multiple: false, description: 'Why it failed' },
    startedAt: { type: 'text', required: false, multiple: false, description: 'When it started (ISO)' },
    endedAt: { type: 'text', required: false, multiple: false, description: 'When it ended (ISO)' },
    interrupted: { type: 'boolean', required: false, multiple: false, description: 'It stopped mid-turn (Drydock stopped, or the agent quit) and can be run again' },
    told: { type: 'boolean', required: false, multiple: false, description: 'Its thread was told it was cut off' },
    retried: { type: 'text', required: false, multiple: false, description: 'The session that ran it again, after it was cut off' },
    sandbox: { type: 'select', required: false, options: ['on', 'partial', 'off'], multiple: false, description: 'Its wall: on (the OS keeps it to its folder and its workspace’s domains), partial (files only), off' },
    sandboxNote: { type: 'text', required: false, multiple: false, description: 'Why it is not, or not wholly, sandboxed' },
  },
};

/** The sandbox on this machine: whether agents must run in it, whether it can start and holds, and each agent CLI's own sign-in for it. */
export const SandboxStatus = z.object({
  mode: z.enum(['required', 'preferred', 'off']),
  /** DRYDOCK_SANDBOX set it, so it cannot be changed here */
  fixed: z.boolean(),
  kind: z.enum(['seatbelt', 'bwrap']).nullable(),
  /** why this machine has no sandbox */
  reason: z.string().nullable(),
  /** does it limit the network to a list of domains (macOS), or files only (Linux)? */
  network: z.boolean(),
  /** the last self-test: the wall tried for real */
  test: z.object({ ok: z.boolean(), checks: z.array(z.object({ name: z.string(), ok: z.boolean() })), at: z.string() }).nullable(),
  /** what every sandboxed session may reach, before its workspace's own list */
  domains: z.array(z.string()),
});
export type SandboxStatus = z.infer<typeof SandboxStatus>;

/** One line of a session's transcript (<library>/.drydock/sessions/<id>.jsonl). */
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
  /** what it wants to do, in a line or two, from the tool's input */
  detail: z.string().nullable().default(null),
  options: z.array(z.object({ optionId: z.string(), name: z.string(), kind: z.string() })),
  /** why the command guard brings it to the user, when it does (a risky command: it always asks) */
  guard: z.string().nullable().default(null),
  /** what it does and what could go wrong, in everyday words: the safety check's (checked), else the guard rule's own */
  plain: z.object({ says: z.string(), risk: z.string(), checked: z.boolean() }).nullable().default(null),
});
export type PendingPermission = z.infer<typeof PendingPermission>;

/** A permission waiting on the user anywhere: the request, who asks, since when, and in which project. */
export const WaitingPermission = PendingPermission.extend({
  session: z.string(),
  /** the agent that asks, by name */
  agent: z.string(),
  /** the tool call's kind as the engine says it (execute, edit, delete, move, fetch, other), when it says */
  kind: z.string().nullable(),
  /** when it was asked */
  at: z.string(),
  /** the workspace it is asked in (its id), or null outside any */
  workspace: z.string().nullable(),
  /** that workspace's name */
  project: z.string().nullable(),
  /** what in the workspace the agent works on (a card, a spec), when not its chat */
  on: z.string().nullable(),
});
export type WaitingPermission = z.infer<typeof WaitingPermission>;

/** A plan limit window, as the agent reports it: how much of it is used and when it resets. */
export const UsageWindow = z.object({ label: z.string(), usedPercent: z.number().nullable(), resetsAt: z.string().nullable() });
export type UsageWindow = z.infer<typeof UsageWindow>;

/** An agent option's model and how much of its plan is used, as the agent itself reports it. */
export const AgentUsage = z.object({
  option: z.string().nullable(),
  label: z.string().nullable(),
  via: z.enum(['subscription', 'api-key', 'cloud']).nullable(),
  /** e.g. Opus 5.5 */
  model: z.string().nullable(),
  /** where the model name came from: the last session on this option, or the agent's default */
  modelFrom: z.enum(['last-session', 'agent-default']).nullable(),
  /** the plan, e.g. max, when the agent reports one */
  plan: z.string().nullable(),
  /** plan limits; empty when the agent cannot report them (API keys have none) */
  windows: z.array(UsageWindow),
  /** shown with it (how it is billed) */
  notice: z.string().nullable(),
  /** when the plan usage was read; null when it was not */
  checkedAt: z.string().nullable(),
  /** why plan usage is missing, when it is */
  note: z.string().nullable(),
});
export type AgentUsage = z.infer<typeof AgentUsage>;
