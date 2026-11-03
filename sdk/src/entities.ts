// The entity model. Every file in a workspace maps to one entity. Notes live
// in the reserved collection "notes", boards in "boards"; every other
// collection holds records. An entity's id is its file name without the
// extension, unique within its collection: a rename is a new entity. A note's
// id is its path inside notes/ ("Projects/Plan" is notes/Projects/Plan.md),
// as in an Obsidian vault.
import { z } from 'zod';

export const RESERVED_COLLECTIONS = ['notes', 'boards'] as const;

export const EntityType = z.enum(['note', 'record', 'board']);
export type EntityType = z.infer<typeof EntityType>;

/** A collection name: lowercase words joined by - or _, as on disk. */
export const CollectionName = z.string().regex(/^[a-z][a-z0-9_-]{0,63}$/);

/**
 * One file or folder name: any characters a file name may hold on every OS,
 * except the ones that mean something in a link (# ^ [ ] |). No leading dot
 * (hidden files) or space, no trailing dot or space.
 */
const BAD = String.raw`/\\:*?"<>|#^\[\]\u0000-\u001f`;
const NAME = String.raw`[^\s.${BAD}](?:[^${BAD}]{0,126}[^\s.${BAD}])?`;
export const NameSegment = new RegExp(`^${NAME}$`, 'u');

/** An entity id: a file name stem. Notes may add folders: "Folder/Sub/Name". */
export const EntityId = z.string().regex(new RegExp(`^${NAME}(?:/${NAME}){0,15}$`, 'u'), 'not a valid name (no / \\ : * ? " < > | # ^ [ ], and no leading or trailing dot or space)');

export const Link = z.object({
  /** wiki: [[Note]]; relation: a record field; tag: #tag or frontmatter tags */
  kind: z.enum(['wiki', 'relation', 'tag']),
  /** for relations, the field that holds it */
  field: z.string().optional(),
  /** "<collection>/<id>" (for wiki-links, notes/<the name as written>; for tags, tags/<tag>) */
  target: z.string(),
  resolved: z.boolean(),
});
export type Link = z.infer<typeof Link>;

export const Entity = z.object({
  id: EntityId,
  type: EntityType,
  collection: CollectionName,
  /** relative to the workspace root, with forward slashes */
  path: z.string(),
  /** frontmatter for notes; the JSON fields for records and boards */
  props: z.record(z.string(), z.unknown()),
  /** a note's Markdown body; null for records and boards */
  body: z.string().nullable(),
  links: z.array(Link),
  /** epoch ms */
  updatedAt: z.number(),
  /** sha-256 of the file's bytes, for conflict checks */
  hash: z.string(),
});
export type Entity = z.infer<typeof Entity>;

/** What a caller sends to create or change an entity. No id means "make one". */
export const EntityInput = z.object({
  collection: CollectionName,
  id: EntityId.optional(),
  props: z.record(z.string(), z.unknown()).default({}),
  body: z.string().nullable().optional(),
  /** save only if the stored entity still has this hash (null: only if it does not exist yet) */
  ifHash: z.string().nullable().optional(),
});
export type EntityInput = z.infer<typeof EntityInput>;

export const entityKey = (e: { collection: string; id: string }) => `${e.collection}/${e.id}`;

export const typeOf = (collection: string): EntityType => (collection === 'notes' ? 'note' : collection === 'boards' ? 'board' : 'record');

/** Where an entity's file lives, relative to the workspace root. */
export function entityPath(collection: string, id: string): string {
  if (collection === 'notes') return `notes/${id}.md`;
  if (collection === 'boards') return `boards/${id}.json`;
  return `collections/${collection}/${id}.json`;
}

// ── collection schemas (collections/<name>/schema.json) ──────────────

export const FieldType = z.enum(['text', 'number', 'date', 'select', 'relation', 'file', 'boolean']);

export const Field = z.object({
  type: FieldType,
  required: z.boolean().default(false),
  /** select: the allowed values */
  options: z.array(z.string()).optional(),
  /** relation: the collection it points into */
  collection: CollectionName.optional(),
  /** relation, select, file: holds a list */
  multiple: z.boolean().default(false),
  description: z.string().optional(),
});
export type Field = z.infer<typeof Field>;

export const CollectionSchema = z.object({
  name: CollectionName,
  title: z.string().optional(),
  /** the package that owns it; absent when the user made it */
  owner: z.string().optional(),
  version: z.number().int().nonnegative().default(1),
  fields: z.record(z.string(), Field),
  /** named views; their shape belongs to the UI layer */
  views: z.array(z.object({ name: z.string(), kind: z.string() }).passthrough()).default([]),
});
export type CollectionSchema = z.infer<typeof CollectionSchema>;
