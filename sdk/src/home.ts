// The home feed: what the user and the agents say, in one place per scope
// (Home for the main agent; a workspace or a card for the agents working there).
// A post is a message, a one-line update, or a card: a widget with a plain-text
// summary, drawn by the core (task, approval, learning, text) or by a package.
import { z } from 'zod';
import type { CollectionSchema } from './entities.js';

export const PostKind = z.enum(['text', 'line', 'card']);
export type PostKind = z.infer<typeof PostKind>;

/** The core's card kinds; a package's are `<package>.<kind>`. */
export const CoreCardKind = z.enum(['task', 'approval', 'learning', 'text', 'findings', 'workspace', 'change', 'review', 'applied', 'brief', 'team', 'vertical', 'new-workspace', 'question', 'access']);

/** A question an agent asks the user on a card: the answers to pick from (the user can always add their own words), one or several. */
export const Question = z.object({
  question: z.string().min(1).max(500),
  options: z.array(z.string().min(1).max(200)).max(8).default([]),
  multiple: z.boolean().default(false),
});
export type Question = z.infer<typeof Question>;

/** The user's answer to one question: the options picked, and their own words. */
export const QuestionAnswer = z.object({ picked: z.array(z.string()).max(8).default([]), text: z.string().max(4000).default('') });
export type QuestionAnswer = z.infer<typeof QuestionAnswer>;

/**
 * How much a post asks of the user, set by Drydock where the post is made
 * (docs/plain-language-plan.md, R1): `needs-you` (a decision, a question, a
 * permission: open, and counted), `conversation` (what the user said, and the
 * answer to it: open), `update` (progress: folded with the updates around it)
 * and `fyi` (something to read when they like: folded to its one line). Agents
 * may mark a post `fyi`; only Drydock makes one `needs-you`.
 */
export const Attention = z.enum(['needs-you', 'conversation', 'update', 'fyi']);
export type Attention = z.infer<typeof Attention>;

/** The core's card kinds that ask the user to decide, answer or allow something. */
export const DECISION_CARD_KINDS = ['approval', 'brief', 'team', 'vertical', 'access', 'workspace', 'stopped', 'review', 'phase', 'question'];

/** An agent's message that asks the user something in prose (the fallback where no card was used): its last paragraph ends on a question. */
export function asksInProse(text: string): boolean {
  const t = text.trim();
  const last = t.split(/\n\s*\n/).at(-1) ?? '';
  return /\?\s*$/.test(last) || /\b(decision for you|your decision|needs you|waiting on you)\b/i.test(t);
}

/**
 * A post's attention when Drydock did not set one where it was made (posts from
 * before it did, and packages'): what the user wrote and an agent's message are
 * conversation, unless the message asks in prose; a card that asks something is
 * needs-you, a package's card too; lines and the other cards are updates, a
 * note or findings to read when they like.
 */
export function attentionOf(p: { author: string; kind: PostKind; text?: string | null; card?: PostCard | null }): Attention {
  if (p.author === 'user') return 'conversation';
  if (p.kind === 'line') return 'update';
  if (p.kind === 'card') {
    const c = p.card;
    if (!c) return 'update';
    if (c.package || DECISION_CARD_KINDS.includes(c.kind)) return 'needs-you';
    return ['text', 'findings', 'learning', 'applied'].includes(c.kind) ? 'fyi' : 'update';
  }
  if (p.author.startsWith('package:') || p.author === 'daemon') return 'update';
  return asksInProse(p.text ?? '') ? 'needs-you' : 'conversation';
}

export const PostCard = z.object({
  /** null for the core's own kinds */
  package: z.string().nullable(),
  kind: z.string(),
  data: z.unknown(),
});
export type PostCard = z.infer<typeof PostCard>;

/** The core's `posts` collection, written by the daemon only. */
export const POSTS_SCHEMA: CollectionSchema = {
  name: 'posts',
  title: 'Posts',
  owner: 'core',
  version: 1,
  views: [],
  fields: {
    scope: { type: 'text', required: true, multiple: false, description: 'Where it was posted: home, or a scope such as workspaces/<id>' },
    author: { type: 'text', required: true, multiple: false, description: 'user, agent:<profile id>, package:<name> or daemon' },
    authorName: { type: 'text', required: true, multiple: false, description: 'Who, as shown' },
    kind: { type: 'select', required: true, options: [...PostKind.options], multiple: false, description: 'A message, a one-line update, or a card' },
    text: { type: 'text', required: false, multiple: false, description: 'The message (Markdown), or the line' },
    summary: { type: 'text', required: false, multiple: false, description: 'A card in plain words: shown when it cannot be drawn' },
    follows: { type: 'text', required: false, multiple: false, description: 'A record the card follows live, as collection/id' },
    session: { type: 'text', required: false, multiple: false, description: 'The agent session it belongs to' },
    attention: { type: 'select', required: false, options: [...Attention.options], multiple: false, description: 'How much it asks of the user: needs-you, conversation, update or fyi (set where it is made; else worked out)' },
    detail: { type: 'text', required: false, multiple: false, description: 'The technical record behind a plain message: commands, paths, errors (shown on request)' },
    took: { type: 'number', required: false, multiple: false, description: 'An answer: how long the agent worked on it, in seconds' },
    steps: { type: 'number', required: false, multiple: false, description: 'An answer: how many steps (tool calls) the agent took' },
    at: { type: 'text', required: true, multiple: false, description: 'When it was posted' },
  },
};

export const Post = z.object({
  id: z.string(),
  scope: z.string(),
  author: z.string(),
  authorName: z.string(),
  kind: PostKind,
  text: z.string().nullable(),
  summary: z.string().nullable(),
  card: PostCard.nullable(),
  follows: z.string().nullable(),
  session: z.string().nullable(),
  /** how much it asks of the user (R1) */
  attention: Attention,
  /** the technical record behind a plain message, when there is one */
  detail: z.string().nullable(),
  /** an answer: how long its agent worked on it (seconds), and in how many steps */
  took: z.number().nullable(),
  steps: z.number().nullable(),
  at: z.string(),
});
export type Post = z.infer<typeof Post>;

/** What the main agent may look up: packages with their tools and card kinds, and the agents with their roles. */
export const Catalog = z.object({
  packages: z.array(z.object({ name: z.string(), description: z.string().nullable(), tools: z.array(z.object({ name: z.string(), description: z.string().nullable() })), cards: z.array(z.object({ kind: z.string(), description: z.string().nullable() })) })),
  agents: z.array(z.object({ id: z.string(), name: z.string(), role: z.string(), engine: z.string().nullable(), autonomy: z.string(), skill: z.string().nullable(), main: z.boolean() })),
});
export type Catalog = z.infer<typeof Catalog>;
