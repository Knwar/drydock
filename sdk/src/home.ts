// The home feed: what the user and the agents say, in one place per scope
// (Home for the main agent; a workspace or a card for the agents working there).
// A post is a message, a one-line update, or a card: a widget with a plain-text
// summary, drawn by the core (task, approval, learning, text) or by a package.
import { z } from 'zod';
import type { CollectionSchema } from './entities.js';

export const PostKind = z.enum(['text', 'line', 'card']);
export type PostKind = z.infer<typeof PostKind>;

/** The core's card kinds; a package's are `<package>.<kind>`. */
export const CoreCardKind = z.enum(['task', 'approval', 'learning', 'text', 'findings', 'workspace', 'change', 'review', 'applied', 'brief', 'team', 'vertical', 'new-workspace', 'question']);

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
  at: z.string(),
});
export type Post = z.infer<typeof Post>;

/** What the main agent may look up: packages with their tools and card kinds, and the agents with their roles. */
export const Catalog = z.object({
  packages: z.array(z.object({ name: z.string(), description: z.string().nullable(), tools: z.array(z.object({ name: z.string(), description: z.string().nullable() })), cards: z.array(z.object({ kind: z.string(), description: z.string().nullable() })) })),
  agents: z.array(z.object({ id: z.string(), name: z.string(), role: z.string(), engine: z.string().nullable(), autonomy: z.string(), skill: z.string().nullable(), main: z.boolean() })),
});
export type Catalog = z.infer<typeof Catalog>;
