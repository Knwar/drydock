// The library store: keeps the index in step with the files, and is the
// only code that writes entity files. Every change, whether the daemon made
// it or found it on disk, is indexed and queued as an event (entity.save.after
// or entity.delete.after) in one transaction, then announced to live
// subscribers as entity.changed.
//
// An outside edit (an agent, an editor, git) that breaks a record
// (bad JSON, or props its collection's schema rejects) is moved to
// .drydock/quarantine/ with the reason, and the record leaves the index. A
// note with broken frontmatter is kept and read as plain text.
//
// A workspace with a folder holds its own records there, under
// <folder>/.drydock/: the store "mounts" it, and their paths read
// @<workspace>/collections/…. Which records belong to a workspace is the
// daemon's call (placeOf). While a folder is missing its records stay in the
// index as they were, untouched.
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { CollectionSchema, entityPath, type Caller, type Entity, type EntityChanged } from '@drydock/sdk';
import { hashOf, locate, parseEntity, ParseError, serialize, tagLinks, validate, wikiLinks, writeAtomic } from './files.js';
import type { Index } from './index-db.js';
import type { LibraryPaths } from './library.js';

const DAEMON: Caller = { kind: 'daemon' };

export class SchemaError extends Error {
  constructor(readonly errors: string[]) {
    super(errors.join('; '));
  }
}

export class Store {
  private listeners = new Set<(c: EntityChanged) => void>();
  /** mounted workspaces: id → <folder>/.drydock */
  private mounts = new Map<string, string>();
  /** The workspace a record belongs in (its folder holds it), or null for the library. */
  placeOf: (collection: string, id: string, props: Record<string, unknown>) => string | null = () => null;
  private collectionListeners = new Set<() => void>();

  constructor(
    readonly lib: LibraryPaths,
    readonly index: Index,
  ) {
    this.loadSchemas();
  }

  /** Live notifications of every change (after it is committed). */
  onChange(fn: (c: EntityChanged) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  /** Live notice that packages, collections, schemas, UI contributions or the theme may have changed. */
  onLibrary(fn: () => void): () => void {
    this.collectionListeners.add(fn);
    return () => this.collectionListeners.delete(fn);
  }

  libraryChanged(): void {
    for (const fn of this.collectionListeners) fn();
  }

  private announce(c: EntityChanged): void {
    for (const fn of this.listeners) fn(c);
  }

  // ── collections ──────────────────────────────────────────────────

  schema(name: string): CollectionSchema | null {
    return this.index.schemaOf(name);
  }

  /** Read every collections/<name>/schema.json into the index, and the archived ones under collections/_archived/<package>/<name>/. */
  loadSchemas(): void {
    if (!existsSync(this.lib.collections)) return;
    const dirs = (dir: string) => (existsSync(dir) ? readdirSync(dir).filter((n) => !n.startsWith('_') && !n.startsWith('.') && statSync(join(dir, n)).isDirectory()) : []);
    const live = new Set(dirs(this.lib.collections));
    const archived = new Map<string, string>();
    const archive = join(this.lib.collections, '_archived');
    for (const pkg of dirs(archive)) for (const name of dirs(join(archive, pkg))) if (!live.has(name)) archived.set(name, join(archive, pkg, name));
    for (const name of live) this.index.setCollection(name, this.readSchema(join(this.lib.collections, name), name));
    for (const [name, dir] of archived) this.index.setCollection(name, this.readSchema(dir, name), true);
    for (const c of this.index.collections()) if (!live.has(c.name) && !archived.has(c.name)) this.index.removeCollection(c.name);
    this.libraryChanged();
  }

  private readSchema(dir: string, name: string): CollectionSchema | null {
    const file = join(dir, 'schema.json');
    if (!existsSync(file)) return null;
    try {
      return CollectionSchema.parse({ ...JSON.parse(readFileSync(file, 'utf8')), name });
    } catch {
      return null; // a broken schema file means "no schema" until it is fixed
    }
  }

  /** Create or replace a collection's schema file. */
  defineCollection(schema: CollectionSchema): CollectionSchema {
    const s = CollectionSchema.parse(schema);
    writeAtomic(join(this.lib.collections, s.name, 'schema.json'), JSON.stringify(s, null, 2) + '\n');
    this.index.setCollection(s.name, s);
    this.libraryChanged();
    return s;
  }

  // ── workspace folders ────────────────────────────────────────────

  mount(id: string, dir: string): void {
    this.mounts.set(id, dir);
  }

  unmount(id: string): void {
    this.mounts.delete(id);
  }

  mounted(id: string): string | null {
    return this.mounts.get(id) ?? null;
  }

  /** Where a path is on disk: in the library, or in a mounted workspace's folder (null while that is missing). */
  abs(rel: string): string | null {
    const m = /^@([^/]+)\/(.*)$/.exec(rel);
    if (!m) return join(this.lib.root, rel);
    const dir = this.mounts.get(m[1]);
    return dir ? join(dir, m[2]) : null;
  }

  /** Where a record goes: its workspace's folder when it belongs to one that is mounted, else the library. */
  private placed(collection: string, id: string, props: Record<string, unknown>): string {
    const rel = entityPath(collection, id);
    const ws = collection === 'notes' ? null : this.placeOf(collection, id, props);
    return ws && this.mounts.has(ws) ? `@${ws}/${rel}` : rel;
  }

  /** Drop an entity from the index, leaving its file where it is (a workspace removed from Drydock keeps its folder). */
  forget(rel: string): void {
    const at = this.index.paths().get(rel);
    if (!at) return;
    this.index.remove(at.collection, at.id);
    this.announce({ op: 'delete', collection: at.collection, id: at.id, hash: null });
  }

  /** Index everything in a mounted workspace's folder. */
  reconcileMount(id: string): number {
    let changed = 0;
    for (const rel of this.walkMount(id)) if (this.reconcile(rel)) changed++;
    for (const rel of this.index.paths().keys()) if (rel.startsWith(`@${id}/`) && !existsSync(this.abs(rel) ?? '') && this.reconcile(rel)) changed++;
    return changed;
  }

  private walkMount(id: string): string[] {
    const dir = this.mounts.get(id);
    const cols = dir ? join(dir, 'collections') : '';
    if (!dir || !existsSync(cols)) return [];
    const out: string[] = [];
    for (const c of readdirSync(cols)) {
      const d = join(cols, c);
      if (!c.startsWith('_') && !c.startsWith('.') && statSync(d).isDirectory()) out.push(...readdirSync(d).map((f) => `@${id}/collections/${c}/${f}`));
    }
    return out.filter((rel) => locate(rel));
  }

  // ── reconciling the index with the disk ──────────────────────────

  /** Every entity file on disk, library-relative. */
  private walk(): string[] {
    const out: string[] = [];
    const files = (dir: string, rel: string) => (existsSync(dir) ? readdirSync(dir).map((f) => `${rel}/${f}`) : []);
    // notes: the whole tree under notes/, skipping hidden folders (.obsidian, .trash)
    const notes = (dir: string, rel: string): string[] =>
      existsSync(dir)
        ? readdirSync(dir, { withFileTypes: true }).flatMap((d) => (d.name.startsWith('.') ? [] : d.isDirectory() ? notes(join(dir, d.name), `${rel}/${d.name}`) : [`${rel}/${d.name}`]))
        : [];
    out.push(...notes(this.lib.notes, 'notes'));
    if (existsSync(this.lib.collections))
      for (const c of readdirSync(this.lib.collections)) {
        const dir = join(this.lib.collections, c);
        if (!c.startsWith('_') && statSync(dir).isDirectory()) out.push(...files(dir, `collections/${c}`));
      }
    for (const id of this.mounts.keys()) out.push(...this.walkMount(id));
    return out.filter((rel) => locate(rel));
  }

  /** Bring the whole index in line with the disk (start-up, or after the index was deleted). Returns how many entities changed. */
  reconcileAll(): number {
    this.loadSchemas();
    const indexed = this.index.paths();
    let changed = 0;
    for (const rel of this.walk()) {
      indexed.delete(rel);
      if (this.reconcile(rel)) changed++;
    }
    for (const rel of indexed.keys()) if (this.reconcile(rel)) changed++;
    return changed;
  }

  /** Bring one path in line with the disk. Returns whether anything changed. */
  reconcile(rel: string): boolean {
    if (/^collections\/[^/]+\/schema\.json$/.test(rel)) {
      this.loadSchemas();
      return false;
    }
    const at = locate(rel);
    if (!at) return false;
    const abs = this.abs(rel);
    if (!abs) return false; // its workspace's folder is missing: leave it as it was
    const previous = this.index.get(at.collection, at.id);
    let bytes: Buffer;
    let mtime: number;
    try {
      bytes = readFileSync(abs);
      mtime = statSync(abs).mtimeMs;
    } catch {
      if (!previous) return false;
      this.commitDelete(previous, DAEMON);
      return true;
    }
    if (previous && previous.hash === hashOf(bytes)) return false;

    const schema = at.collection === 'notes' ? null : this.schema(at.collection);
    let entity: Entity;
    try {
      entity = parseEntity(rel, bytes, mtime, schema);
      const errors = schema ? validate(entity.props, schema) : [];
      if (errors.length) throw new SchemaError(errors);
    } catch (e) {
      if (at.collection === 'notes' && e instanceof ParseError) {
        // keep the note; read it as plain text until its frontmatter is fixed
        const body = bytes.toString('utf8');
        entity = { ...parseEntity(rel, Buffer.from(''), mtime, null), body, links: [...wikiLinks(body), ...tagLinks(body, {})], hash: hashOf(bytes) };
      } else {
        this.quarantine(rel, e instanceof Error ? e.message : String(e), previous);
        return true;
      }
    }
    this.commitSave(entity, previous, DAEMON);
    return true;
  }

  private quarantine(rel: string, error: string, previous: Entity | null): void {
    const movedRel = `.drydock/quarantine/${rel}`;
    const moved = join(this.lib.root, movedRel);
    mkdirSync(dirname(moved), { recursive: true });
    try {
      renameSync(this.abs(rel)!, moved);
    } catch {
      // a workspace's folder on another disk
      copyFileSync(this.abs(rel)!, moved);
      rmSync(this.abs(rel)!, { force: true });
    }
    writeFileSync(`${moved}.error.txt`, `${error}\n`);
    this.index.tx(() => {
      this.index.quarantine(rel, movedRel, error);
      if (previous) {
        this.index.remove(previous.collection, previous.id);
        this.index.appendEvent('entity.delete.after', { entity: previous, caller: DAEMON });
      }
    });
    if (previous) this.announce({ op: 'delete', collection: previous.collection, id: previous.id, hash: null });
  }

  // ── notes as a vault ─────────────────────────────────────────────

  /** Every folder under notes/ (hidden ones skipped), as paths like "Projects/Drydock". */
  noteFolders(): string[] {
    const out: string[] = [];
    const walk = (dir: string, rel: string) => {
      if (!existsSync(dir)) return;
      for (const d of readdirSync(dir, { withFileTypes: true })) {
        if (!d.isDirectory() || d.name.startsWith('.')) continue;
        const path = rel ? `${rel}/${d.name}` : d.name;
        out.push(path);
        walk(join(dir, d.name), path);
      }
    };
    walk(this.lib.notes, '');
    return out.sort((a, b) => a.localeCompare(b));
  }

  /**
   * Rename or move a note. Its bytes move as they are; every [[link]] to it in
   * other notes is rewritten to its new name (to its new path when the link
   * was written with one). Returns how many notes had links rewritten.
   */
  moveNote(from: string, to: string): number {
    const note = this.index.get('notes', from);
    if (!note) throw new Error(`there is no note ${from}`);
    if (from === to) return 0;
    const toRel = entityPath('notes', to);
    if (this.index.get('notes', to) || existsSync(join(this.lib.root, toRel))) throw new Error(`there is already a note ${to}`);
    const linking = this.index.backlinks('notes', from).filter((b) => b.kind === 'wiki' && b.src.startsWith('notes/'));
    mkdirSync(dirname(join(this.lib.root, toRel)), { recursive: true });
    renameSync(join(this.lib.root, note.path), join(this.lib.root, toRel));
    this.reconcile(note.path);
    this.reconcile(toRel);
    const oldName = from.slice(from.lastIndexOf('/') + 1);
    const newName = to.slice(to.lastIndexOf('/') + 1);
    const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    let updated = 0;
    for (const b of linking) {
      const id = b.src === `notes/${from}` ? to : b.src.slice('notes/'.length);
      const rel = entityPath('notes', id);
      const text = readFileSync(join(this.lib.root, rel), 'utf8');
      const next = text.replace(new RegExp(`\\[\\[(${escape(from)}|${escape(oldName)})(?=[\\]|#])`, 'gi'), (_m, written: string) => `[[${written.includes('/') ? to : newName}`);
      if (next === text) continue;
      writeAtomic(join(this.lib.root, rel), next);
      this.reconcile(rel);
      updated++;
    }
    return updated;
  }

  // ── writes ───────────────────────────────────────────────────────

  /**
   * Write an entity's file and index it, queuing entity.save.after. The caller
   * has already run the filters; this validates against the schema last.
   */
  write(collection: string, id: string, props: Record<string, unknown>, body: string | null | undefined, caller: Caller): Entity {
    const schema = collection === 'notes' ? null : this.schema(collection);
    if (schema) {
      const errors = validate(props, schema);
      if (errors.length) throw new SchemaError(errors);
    }
    const rel = this.placed(collection, id, props);
    const bytes = Buffer.from(serialize(collection, props, collection === 'notes' ? (body ?? '') : null));
    const previous = this.index.get(collection, id);
    const abs = this.abs(rel)!;
    writeAtomic(abs, bytes);
    // it moved (into its workspace's folder, or to another workspace): the old file goes
    if (previous && previous.path !== rel) {
      const old = this.abs(previous.path);
      if (old) rmSync(old, { force: true });
    }
    const entity = parseEntity(rel, bytes, statSync(abs).mtimeMs, schema);
    this.commitSave(entity, previous, caller);
    return this.index.get(collection, id)!;
  }

  /** Delete an entity's file and drop it from the index, queuing entity.delete.after. */
  delete(entity: Entity, caller: Caller): void {
    const abs = this.abs(entity.path);
    if (abs) rmSync(abs, { force: true });
    this.commitDelete(entity, caller);
  }

  private commitSave(entity: Entity, previous: Entity | null, caller: Caller): void {
    this.index.tx(() => {
      if (entity.type === 'record') this.index.ensureCollection(entity.collection);
      this.index.upsert(entity);
      this.index.appendEvent('entity.save.after', { entity: this.index.get(entity.collection, entity.id), previous, caller });
    });
    this.announce({ op: 'save', collection: entity.collection, id: entity.id, hash: entity.hash });
  }

  private commitDelete(entity: Entity, caller: Caller): void {
    this.index.tx(() => {
      this.index.remove(entity.collection, entity.id);
      this.index.appendEvent('entity.delete.after', { entity, caller });
    });
    this.announce({ op: 'delete', collection: entity.collection, id: entity.id, hash: null });
  }
}
