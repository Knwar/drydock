// Entities as files. Pure functions from bytes to entities and back, schema
// validation, and the one way the daemon writes a file (atomically).
//
//   notes/<id>.md                      a note: optional YAML frontmatter + Markdown
//   boards/<id>.json                   a board
//   collections/<name>/<id>.json       a record; collections/<name>/schema.json is its schema
//   collections/_archived/...          records of uninstalled packages; not indexed
import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { CollectionName, EntityId, RESERVED_COLLECTIONS, typeOf, type CollectionSchema, type Entity, type Link } from '@drydock/sdk';
import { parse, stringify } from 'yaml';

export const hashOf = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex');

/** Which entity a workspace-relative path holds, or null when it holds none. Notes may sit in folders; hidden ones (.obsidian, .trash) are skipped. */
export function locate(rel: string): { collection: string; id: string } | null {
  const parts = rel.split('/');
  const stem = (file: string, ext: string) => (file.endsWith(ext) && !file.startsWith('.') ? file.slice(0, -ext.length) : null);
  let found: { collection: string; id: string | null } | null = null;
  if (parts.length >= 2 && parts[0] === 'notes') {
    const name = stem(parts[parts.length - 1], '.md');
    found = { collection: 'notes', id: name === null ? null : [...parts.slice(1, -1), name].join('/') };
  } else if (parts.length === 2 && parts[0] === 'boards') found = { collection: 'boards', id: stem(parts[1], '.json') };
  else if (parts.length === 3 && parts[0] === 'collections' && parts[2] !== 'schema.json') found = { collection: parts[1], id: stem(parts[2], '.json') };
  if (!found?.id) return null;
  if (!CollectionName.safeParse(found.collection).success || !EntityId.safeParse(found.id).success) return null;
  // collections/notes and collections/boards would shadow the reserved collections
  if (parts[0] === 'collections' && (RESERVED_COLLECTIONS as readonly string[]).includes(found.collection)) return null;
  return { collection: found.collection, id: found.id };
}

export class ParseError extends Error {}

const FRONTMATTER = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/;
/** #tag as Obsidian reads it: after a space or line start, letters, digits, _ - and / (nesting), not all digits. */
const TAG = /(?:^|[\s(])#([\p{L}\p{N}_\-/]*[\p{L}_\-/][\p{L}\p{N}_\-/]*)/gu;
const CODE = /```[\s\S]*?```|`[^`\n]*`/g;
const WIKI = /\[\[([^\]|#\n]+)(?:#[^\]|\n]*)?(?:\|[^\]\n]*)?\]\]/g;

/** Read a file's bytes into an entity (links unresolved). Throws ParseError on bad content. */
export function parseEntity(rel: string, bytes: Buffer, mtimeMs: number, schema: CollectionSchema | null): Entity {
  const at = locate(rel);
  if (!at) throw new ParseError(`not an entity path: ${rel}`);
  const text = bytes.toString('utf8');
  const base = { id: at.id, collection: at.collection, type: typeOf(at.collection), path: rel, updatedAt: Math.round(mtimeMs), hash: hashOf(bytes) };
  if (at.collection === 'notes') {
    const m = FRONTMATTER.exec(text);
    let props: Record<string, unknown> = {};
    if (m) {
      let fm: unknown;
      try {
        fm = parse(m[1]);
      } catch (e) {
        throw new ParseError(`frontmatter is not valid YAML: ${(e as Error).message}`);
      }
      if (fm != null && (typeof fm !== 'object' || Array.isArray(fm))) throw new ParseError('frontmatter must be a mapping');
      props = (fm as Record<string, unknown>) ?? {};
    }
    const body = m ? text.slice(m[0].length) : text;
    return { ...base, props, body, links: [...wikiLinks(body), ...tagLinks(body, props)] };
  }
  let props: unknown;
  try {
    props = JSON.parse(text);
  } catch (e) {
    throw new ParseError(`not valid JSON: ${(e as Error).message}`);
  }
  if (!props || typeof props !== 'object' || Array.isArray(props)) throw new ParseError('must be a JSON object');
  return { ...base, props: props as Record<string, unknown>, body: null, links: schema ? relationLinks(props as Record<string, unknown>, schema) : [] };
}

export function wikiLinks(body: string): Link[] {
  const seen = new Set<string>();
  for (const m of body.matchAll(WIKI)) seen.add(m[1].trim());
  return [...seen].map((name) => ({ kind: 'wiki' as const, target: `notes/${name}`, resolved: false }));
}

/** The note's tags: #tags in its text (not in code) and its frontmatter `tags`, lowercased, each once. */
export function tagLinks(body: string, props: Record<string, unknown>): Link[] {
  const seen = new Set<string>();
  for (const m of body.replace(CODE, ' ').matchAll(TAG)) seen.add(m[1].replace(/\/+$/, '').toLowerCase());
  const fm = props.tags;
  for (const t of Array.isArray(fm) ? fm : typeof fm === 'string' ? fm.split(/[,\s]+/) : []) if (typeof t === 'string' && t.replace(/^#/, '')) seen.add(t.replace(/^#/, '').toLowerCase());
  return [...seen].filter(Boolean).map((t) => ({ kind: 'tag' as const, target: `tags/${t}`, resolved: true }));
}

export function relationLinks(props: Record<string, unknown>, schema: CollectionSchema): Link[] {
  const links: Link[] = [];
  for (const [name, field] of Object.entries(schema.fields)) {
    if (field.type !== 'relation' || !field.collection) continue;
    const v = props[name];
    for (const id of Array.isArray(v) ? v : v == null ? [] : [v]) if (typeof id === 'string') links.push({ kind: 'relation', field: name, target: `${field.collection}/${id}`, resolved: false });
  }
  return links;
}

/** The bytes for an entity's props and body. */
export function serialize(collection: string, props: Record<string, unknown>, body: string | null | undefined): string {
  if (collection !== 'notes') return JSON.stringify(props, null, 2) + '\n';
  const text = body ?? '';
  return Object.keys(props).length ? `---\n${stringify(props).trimEnd()}\n---\n${text}` : text;
}

const DATE = /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/;

/** Problems with props against a collection schema; empty when valid. Fields the schema does not name are allowed. */
export function validate(props: Record<string, unknown>, schema: CollectionSchema): string[] {
  const errors: string[] = [];
  for (const [name, field] of Object.entries(schema.fields)) {
    const v = props[name];
    if (v === undefined || v === null || v === '') {
      if (field.required) errors.push(`${name} is required`);
      continue;
    }
    const values = field.multiple ? (Array.isArray(v) ? v : null) : [v];
    if (!values) {
      errors.push(`${name} must be a list`);
      continue;
    }
    for (const x of values) {
      const bad = (what: string) => errors.push(`${name} must be ${what}`);
      if (field.type === 'text' || field.type === 'file' || field.type === 'relation') typeof x === 'string' || bad('text');
      else if (field.type === 'number') (typeof x === 'number' && Number.isFinite(x)) || bad('a number');
      else if (field.type === 'boolean') typeof x === 'boolean' || bad('true or false');
      else if (field.type === 'date') (typeof x === 'string' && DATE.test(x) && !Number.isNaN(Date.parse(x))) || bad('a date (YYYY-MM-DD or ISO 8601)');
      else if (field.type === 'select') (typeof x === 'string' && (field.options ?? []).includes(x)) || bad(`one of: ${(field.options ?? []).join(', ')}`);
    }
  }
  return errors;
}

/** Write a file so a reader never sees half of it: a temp file in the same folder, then rename. */
export function writeAtomic(path: string, data: string | Buffer): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = join(dirname(path), `.${randomBytes(6).toString('hex')}.tmp`);
  try {
    writeFileSync(tmp, data);
    renameSync(tmp, path);
  } catch (e) {
    rmSync(tmp, { force: true });
    throw e;
  }
}

/** A new record id: time-ordered, so a folder listing sorts by creation. */
export function newId(now = Date.now()): string {
  return `${now.toString(36).padStart(9, '0')}${randomBytes(4).toString('hex')}`;
}

/** A note name from a title: the title itself, without the characters a file name or a link cannot hold. */
export function noteIdFromTitle(title: string): string {
  const id = title.replace(/[/\\:*?"<>|#^[\]\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().replace(/^[.\s]+|[.\s]+$/g, '').slice(0, 120);
  return id || 'Untitled';
}
