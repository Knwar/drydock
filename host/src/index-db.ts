// The SQLite index: a disposable copy of what the workspace files say, for
// fast reads, relations and full-text search. Delete it and the daemon
// rebuilds it from the files. The outbox (queued hook events) lives here too,
// so an event is committed in the same transaction as the change that caused
// it; those tables survive a rebuild.
import Database from 'better-sqlite3';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import type { CollectionSchema, Entity, Link } from '@drydock/sdk';

export type DB = Database.Database;

/** Bump when the derived tables change shape: they are dropped and rebuilt from the files. */
const INDEX_VERSION = 2;

const DERIVED = `
CREATE TABLE entities (
  collection TEXT NOT NULL,
  id         TEXT NOT NULL,
  type       TEXT NOT NULL,
  path       TEXT NOT NULL UNIQUE,
  props      TEXT NOT NULL,            -- JSON
  body       TEXT,
  links      TEXT NOT NULL,            -- JSON array of Link (unresolved)
  updated_at INTEGER NOT NULL,
  hash       TEXT NOT NULL,
  PRIMARY KEY (collection, id)
);
CREATE INDEX entities_updated ON entities (collection, updated_at DESC);
CREATE TABLE links (                   -- for backlinks and resolution
  src     TEXT NOT NULL,               -- "<collection>/<id>"
  kind    TEXT NOT NULL,
  field   TEXT,
  target  TEXT NOT NULL                -- "<collection>/<id>"
);
CREATE INDEX links_src ON links (src);
CREATE INDEX links_target ON links (target);
CREATE VIRTUAL TABLE fts USING fts5 (key UNINDEXED, text, tokenize = 'unicode61');
CREATE TABLE collections (
  name     TEXT PRIMARY KEY,
  schema   TEXT,                       -- JSON CollectionSchema, null when the collection has none
  archived INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE quarantine (              -- files edited outside Drydock that failed to parse or validate
  path  TEXT PRIMARY KEY,              -- where it was found
  moved TEXT NOT NULL,                 -- where it is now, relative to the workspace
  error TEXT NOT NULL,
  at    INTEGER NOT NULL
);
`;

const DURABLE = `
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS outbox (    -- every hook event, appended in the transaction of its change
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  point      TEXT NOT NULL,
  payload    TEXT NOT NULL,            -- JSON
  created_at INTEGER NOT NULL,
  status     TEXT NOT NULL DEFAULT 'pending'  -- pending (not yet fanned out) -> processed
);
CREATE TABLE IF NOT EXISTS deliveries (  -- one per (event x subscribed package)
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  outbox_id       INTEGER NOT NULL,
  package         TEXT NOT NULL,
  status          TEXT NOT NULL DEFAULT 'pending',  -- pending | failed (retry due later) | delivered | dead
  attempts        INTEGER NOT NULL DEFAULT 0,
  last_error      TEXT,
  next_attempt_at INTEGER,
  created_at      INTEGER NOT NULL,
  updated_at      INTEGER NOT NULL,
  UNIQUE (outbox_id, package)          -- fan-out is idempotent
);
CREATE INDEX IF NOT EXISTS deliveries_due ON deliveries (status, next_attempt_at);
`;

interface Row {
  collection: string;
  id: string;
  type: string;
  path: string;
  props: string;
  body: string | null;
  links: string;
  updated_at: number;
  hash: string;
}

/** Text for a LIKE pattern, with its wildcards escaped (ESCAPE '\\'). */
const like = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`);

/** An FTS5 query that matches every word as a prefix, with no operators a user could trip over. */
export function ftsQuery(q: string): string | null {
  const words = q.match(/[\p{L}\p{N}_]+/gu);
  return words ? words.map((w) => `"${w}"*`).join(' ') : null;
}

const textOf = (e: Entity) => [e.id, ...Object.values(e.props).flatMap((v) => (typeof v === 'string' ? [v] : Array.isArray(v) ? v.filter((x) => typeof x === 'string') : [])), e.body ?? ''].join('\n');

export class Index {
  readonly db: DB;

  constructor(path: string) {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
    this.db = new Database(path);
    this.db.pragma('journal_mode = WAL');
    this.db.pragma('synchronous = NORMAL');
    this.db.exec(DURABLE);
    const v = this.db.prepare("SELECT value FROM meta WHERE key = 'index_version'").get() as { value: string } | undefined;
    if (v?.value !== String(INDEX_VERSION)) this.resetDerived();
  }

  /** Drop and recreate the derived tables (the outbox stays). The caller then re-reads the files. */
  resetDerived(): void {
    this.db.transaction(() => {
      for (const t of ['entities', 'links', 'fts', 'collections', 'quarantine']) this.db.exec(`DROP TABLE IF EXISTS ${t}`);
      this.db.exec(DERIVED);
      this.db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('index_version', ?)").run(String(INDEX_VERSION));
    })();
  }

  tx<T>(fn: () => T): T {
    return this.db.transaction(fn)();
  }

  close(): void {
    this.db.close();
  }

  // ── entities ─────────────────────────────────────────────────────

  upsert(e: Entity): void {
    const key = `${e.collection}/${e.id}`;
    this.db
      .prepare('INSERT OR REPLACE INTO entities (collection, id, type, path, props, body, links, updated_at, hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(e.collection, e.id, e.type, e.path, JSON.stringify(e.props), e.body, JSON.stringify(e.links), e.updatedAt, e.hash);
    this.db.prepare('DELETE FROM links WHERE src = ?').run(key);
    const link = this.db.prepare('INSERT INTO links (src, kind, field, target) VALUES (?, ?, ?, ?)');
    for (const l of e.links) link.run(key, l.kind, l.field ?? null, l.target);
    this.db.prepare('DELETE FROM fts WHERE key = ?').run(key);
    this.db.prepare('INSERT INTO fts (key, text) VALUES (?, ?)').run(key, textOf(e));
  }

  remove(collection: string, id: string): void {
    const key = `${collection}/${id}`;
    this.db.prepare('DELETE FROM entities WHERE collection = ? AND id = ?').run(collection, id);
    this.db.prepare('DELETE FROM links WHERE src = ?').run(key);
    this.db.prepare('DELETE FROM fts WHERE key = ?').run(key);
  }

  /** Drop a collection's entities from the index, quietly (its files moved to the archive; nothing was deleted). */
  forgetCollection(collection: string): void {
    this.tx(() => {
      this.db.prepare("DELETE FROM links WHERE src LIKE ? ESCAPE '\\'").run(`${collection.replace(/[\\%_]/g, (c) => `\\${c}`)}/%`);
      this.db.prepare("DELETE FROM fts WHERE key LIKE ? ESCAPE '\\'").run(`${collection.replace(/[\\%_]/g, (c) => `\\${c}`)}/%`);
      this.db.prepare('DELETE FROM entities WHERE collection = ?').run(collection);
    });
  }

  get(collection: string, id: string): Entity | null {
    const r = this.db.prepare('SELECT * FROM entities WHERE collection = ? AND id = ?').get(collection, id) as Row | undefined;
    return r ? this.entity(r) : null;
  }

  /** Every indexed path with its hash, for diffing against the disk. */
  paths(): Map<string, { collection: string; id: string; hash: string }> {
    const rows = this.db.prepare('SELECT path, collection, id, hash FROM entities').all() as { path: string; collection: string; id: string; hash: string }[];
    return new Map(rows.map((r) => [r.path, r]));
  }

  list(collection: string, limit = 100, offset = 0): Entity[] {
    return (this.db.prepare('SELECT * FROM entities WHERE collection = ? ORDER BY updated_at DESC, id LIMIT ? OFFSET ?').all(collection, limit, offset) as Row[]).map((r) => this.entity(r));
  }

  /** Entities whose props equal every value in `where` (JSON equality), newest first. */
  query(collection: string, where: Record<string, unknown>, limit = 100): Entity[] {
    const want = Object.entries(where).map(([k, v]) => [k, JSON.stringify(v)] as const);
    const out: Entity[] = [];
    for (const r of this.db.prepare('SELECT * FROM entities WHERE collection = ? ORDER BY updated_at DESC, id').iterate(collection) as Iterable<Row>) {
      const props = JSON.parse(r.props) as Record<string, unknown>;
      if (want.every(([k, v]) => JSON.stringify(props[k]) === v)) out.push(this.entity(r));
      if (out.length >= limit) break;
    }
    return out;
  }

  search(q: string, readable: (collection: string) => boolean, limit = 20): { collection: string; id: string; snippet: string }[] {
    const fq = ftsQuery(q);
    if (!fq) return [];
    const out: { collection: string; id: string; snippet: string }[] = [];
    const rows = this.db.prepare("SELECT key, snippet(fts, 1, '', '', '…', 16) AS snippet FROM fts WHERE fts MATCH ? ORDER BY rank").iterate(fq) as Iterable<{ key: string; snippet: string }>;
    for (const r of rows) {
      const slash = r.key.indexOf('/');
      const collection = r.key.slice(0, slash);
      if (!readable(collection)) continue;
      out.push({ collection, id: r.key.slice(slash + 1), snippet: r.snippet.replace(/\s+/g, ' ').trim() });
      if (out.length >= limit) break;
    }
    return out;
  }

  /** Entities that link here. For a note, a [[Name]] that resolves to it counts, however it was written. */
  backlinks(collection: string, id: string): { src: string; kind: string; field: string | null }[] {
    const rows = this.db.prepare("SELECT src, kind, field, target FROM links WHERE kind != 'tag' AND (target = ? OR target LIKE ? ESCAPE '\\') ORDER BY src").all(`${collection}/${id}`, `${collection}/%${like(id.slice(id.lastIndexOf('/') + 1))}`) as {
      src: string;
      kind: string;
      field: string | null;
      target: string;
    }[];
    const key = `${collection}/${id}`;
    return rows.filter((r) => r.target === key || (collection === 'notes' && this.resolveNote(r.target.slice('notes/'.length)) === id)).map(({ target: _, ...r }) => r);
  }

  /**
   * The note a [[Name]] means, as Obsidian reads it: the note with that exact
   * path, else the one whose name it is (the shortest path wins). A link may
   * also leave out ".md". Null when there is none.
   */
  resolveNote(name: string): string | null {
    const n = name.replace(/\.md$/i, '').replace(/^\/+/, '');
    if (this.db.prepare("SELECT 1 FROM entities WHERE collection = 'notes' AND id = ?").get(n)) return n;
    const rows = this.db.prepare("SELECT id FROM entities WHERE collection = 'notes' AND id LIKE ? ESCAPE '\\'").all(`%/${like(n)}`) as { id: string }[];
    const match = rows.map((r) => r.id).filter((id) => id.toLowerCase().endsWith(`/${n.toLowerCase()}`));
    return match.sort((a, b) => a.length - b.length || a.localeCompare(b))[0] ?? null;
  }

  /** The notes and the [[links]] between them; a link to a note that does not exist yet is a node marked missing. */
  noteGraph(): { nodes: { id: string; missing: boolean }[]; edges: { from: string; to: string }[] } {
    const notes = (this.db.prepare("SELECT id FROM entities WHERE collection = 'notes'").all() as { id: string }[]).map((r) => r.id);
    const nodes = new Map(notes.map((id) => [id, { id, missing: false }]));
    const edges = new Map<string, { from: string; to: string }>();
    const rows = this.db.prepare("SELECT src, target FROM links WHERE kind = 'wiki' AND src LIKE 'notes/%'").all() as { src: string; target: string }[];
    for (const r of rows) {
      const from = r.src.slice('notes/'.length);
      const name = r.target.slice('notes/'.length);
      const to = this.resolveNote(name) ?? name;
      if (!nodes.has(to)) nodes.set(to, { id: to, missing: true });
      if (from !== to) edges.set(`${from}\u0000${to}`, { from, to });
    }
    return { nodes: [...nodes.values()], edges: [...edges.values()] };
  }

  /** Every tag with how many notes carry it, most used first. */
  tags(): { tag: string; count: number }[] {
    return (this.db.prepare("SELECT substr(target, 6) AS tag, COUNT(DISTINCT src) AS count FROM links WHERE kind = 'tag' GROUP BY target ORDER BY count DESC, tag").all() as { tag: string; count: number }[]);
  }

  /** Notes with a tag (or a tag nested under it: #project finds #project/drydock). */
  tagged(tag: string): string[] {
    const t = tag.replace(/^#/, '').toLowerCase();
    return (this.db.prepare("SELECT DISTINCT src FROM links WHERE kind = 'tag' AND (target = ? OR target LIKE ? ESCAPE '\\') ORDER BY src").all(`tags/${t}`, `tags/${like(t)}/%`) as { src: string }[]).map((r) => r.src.slice('notes/'.length));
  }

  private exists(key: string): boolean {
    const slash = key.indexOf('/');
    const collection = key.slice(0, slash);
    if (collection === 'notes') return this.resolveNote(key.slice(slash + 1)) !== null;
    return Boolean(this.db.prepare('SELECT 1 FROM entities WHERE collection = ? AND id = ?').get(collection, key.slice(slash + 1)));
  }

  private entity(r: Row): Entity {
    const links = (JSON.parse(r.links) as Link[]).map((l) => ({ ...l, resolved: l.kind === 'tag' || this.exists(l.target) }));
    return { id: r.id, collection: r.collection, type: r.type as Entity['type'], path: r.path, props: JSON.parse(r.props), body: r.body, links, updatedAt: r.updated_at, hash: r.hash };
  }

  // ── collections ──────────────────────────────────────────────────

  setCollection(name: string, schema: CollectionSchema | null, archived = false): void {
    this.db.prepare('INSERT OR REPLACE INTO collections (name, schema, archived) VALUES (?, ?, ?)').run(name, schema ? JSON.stringify(schema) : null, archived ? 1 : 0);
  }

  /** Register a collection that has no schema yet (its first record was just written). */
  ensureCollection(name: string): void {
    this.db.prepare('INSERT OR IGNORE INTO collections (name, schema, archived) VALUES (?, NULL, 0)').run(name);
  }

  removeCollection(name: string): void {
    this.db.prepare('DELETE FROM collections WHERE name = ?').run(name);
  }

  schemaOf(name: string): CollectionSchema | null {
    const r = this.db.prepare('SELECT schema FROM collections WHERE name = ?').get(name) as { schema: string | null } | undefined;
    return r?.schema ? JSON.parse(r.schema) : null;
  }

  collections(): { name: string; schema: CollectionSchema | null; archived: boolean }[] {
    return (this.db.prepare('SELECT * FROM collections ORDER BY name').all() as { name: string; schema: string | null; archived: number }[]).map((r) => ({ name: r.name, schema: r.schema ? JSON.parse(r.schema) : null, archived: Boolean(r.archived) }));
  }

  // ── quarantine ───────────────────────────────────────────────────

  quarantine(path: string, moved: string, error: string, at = Date.now()): void {
    this.db.prepare('INSERT OR REPLACE INTO quarantine (path, moved, error, at) VALUES (?, ?, ?, ?)').run(path, moved, error, at);
  }

  quarantined(): { path: string; moved: string; error: string; at: number }[] {
    return this.db.prepare('SELECT * FROM quarantine ORDER BY at DESC').all() as { path: string; moved: string; error: string; at: number }[];
  }

  // ── outbox ───────────────────────────────────────────────────────

  /** Queue an event; call inside the transaction of the change that caused it. */
  appendEvent(point: string, payload: unknown, now = Date.now()): number {
    return Number(this.db.prepare('INSERT INTO outbox (point, payload, created_at) VALUES (?, ?, ?)').run(point, JSON.stringify(payload), now).lastInsertRowid);
  }
}
