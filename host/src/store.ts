// The workspace store: keeps the index in step with the files, and is the
// only code that writes entity files. Every change, whether the daemon made
// it or found it on disk, is indexed and queued as an event (entity.save.after
// or entity.delete.after) in one transaction, then announced to live
// subscribers as entity.changed.
//
// An outside edit (an agent, an editor, git) that breaks a record or board
// (bad JSON, or props its collection's schema rejects) is moved to
// .drydock/quarantine/ with the reason, and the record leaves the index. A
// note with broken frontmatter is kept and read as plain text.
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { CollectionSchema, entityPath, type Caller, type Entity, type EntityChanged } from '@drydock/sdk';
import { hashOf, locate, parseEntity, ParseError, serialize, tagLinks, validate, wikiLinks, writeAtomic } from './files.js';
import type { Index } from './index-db.js';
import type { WorkspacePaths } from './workspace.js';

const DAEMON: Caller = { kind: 'daemon' };

export class SchemaError extends Error {
  constructor(readonly errors: string[]) {
    super(errors.join('; '));
  }
}

export class Store {
  private listeners = new Set<(c: EntityChanged) => void>();
  private collectionListeners = new Set<() => void>();

  constructor(
    readonly ws: WorkspacePaths,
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
  onWorkspace(fn: () => void): () => void {
    this.collectionListeners.add(fn);
    return () => this.collectionListeners.delete(fn);
  }

  workspaceChanged(): void {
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
    if (!existsSync(this.ws.collections)) return;
    const dirs = (dir: string) => (existsSync(dir) ? readdirSync(dir).filter((n) => !n.startsWith('_') && !n.startsWith('.') && statSync(join(dir, n)).isDirectory()) : []);
    const live = new Set(dirs(this.ws.collections));
    const archived = new Map<string, string>();
    const archive = join(this.ws.collections, '_archived');
    for (const pkg of dirs(archive)) for (const name of dirs(join(archive, pkg))) if (!live.has(name)) archived.set(name, join(archive, pkg, name));
    for (const name of live) this.index.setCollection(name, this.readSchema(join(this.ws.collections, name), name));
    for (const [name, dir] of archived) this.index.setCollection(name, this.readSchema(dir, name), true);
    for (const c of this.index.collections()) if (!live.has(c.name) && !archived.has(c.name)) this.index.removeCollection(c.name);
    this.workspaceChanged();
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
    writeAtomic(join(this.ws.collections, s.name, 'schema.json'), JSON.stringify(s, null, 2) + '\n');
    this.index.setCollection(s.name, s);
    this.workspaceChanged();
    return s;
  }

  // ── reconciling the index with the disk ──────────────────────────

  /** Every entity file on disk, workspace-relative. */
  private walk(): string[] {
    const out: string[] = [];
    const files = (dir: string, rel: string) => (existsSync(dir) ? readdirSync(dir).map((f) => `${rel}/${f}`) : []);
    // notes: the whole tree under notes/, skipping hidden folders (.obsidian, .trash)
    const notes = (dir: string, rel: string): string[] =>
      existsSync(dir)
        ? readdirSync(dir, { withFileTypes: true }).flatMap((d) => (d.name.startsWith('.') ? [] : d.isDirectory() ? notes(join(dir, d.name), `${rel}/${d.name}`) : [`${rel}/${d.name}`]))
        : [];
    out.push(...notes(this.ws.notes, 'notes'), ...files(this.ws.boards, 'boards'));
    if (existsSync(this.ws.collections))
      for (const c of readdirSync(this.ws.collections)) {
        const dir = join(this.ws.collections, c);
        if (!c.startsWith('_') && statSync(dir).isDirectory()) out.push(...files(dir, `collections/${c}`));
      }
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
    const abs = join(this.ws.root, rel);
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

    const schema = at.collection === 'notes' || at.collection === 'boards' ? null : this.schema(at.collection);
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
    const moved = join(this.ws.root, movedRel);
    mkdirSync(dirname(moved), { recursive: true });
    renameSync(join(this.ws.root, rel), moved);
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
    walk(this.ws.notes, '');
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
    if (this.index.get('notes', to) || existsSync(join(this.ws.root, toRel))) throw new Error(`there is already a note ${to}`);
    const linking = this.index.backlinks('notes', from).filter((b) => b.kind === 'wiki' && b.src.startsWith('notes/'));
    mkdirSync(dirname(join(this.ws.root, toRel)), { recursive: true });
    renameSync(join(this.ws.root, note.path), join(this.ws.root, toRel));
    this.reconcile(note.path);
    this.reconcile(toRel);
    const oldName = from.slice(from.lastIndexOf('/') + 1);
    const newName = to.slice(to.lastIndexOf('/') + 1);
    const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    let updated = 0;
    for (const b of linking) {
      const id = b.src === `notes/${from}` ? to : b.src.slice('notes/'.length);
      const rel = entityPath('notes', id);
      const text = readFileSync(join(this.ws.root, rel), 'utf8');
      const next = text.replace(new RegExp(`\\[\\[(${escape(from)}|${escape(oldName)})(?=[\\]|#])`, 'gi'), (_m, written: string) => `[[${written.includes('/') ? to : newName}`);
      if (next === text) continue;
      writeAtomic(join(this.ws.root, rel), next);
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
    const schema = collection === 'notes' || collection === 'boards' ? null : this.schema(collection);
    if (schema) {
      const errors = validate(props, schema);
      if (errors.length) throw new SchemaError(errors);
    }
    const rel = entityPath(collection, id);
    const bytes = Buffer.from(serialize(collection, props, collection === 'notes' ? (body ?? '') : null));
    const previous = this.index.get(collection, id);
    writeAtomic(join(this.ws.root, rel), bytes);
    const entity = parseEntity(rel, bytes, statSync(join(this.ws.root, rel)).mtimeMs, schema);
    this.commitSave(entity, previous, caller);
    return this.index.get(collection, id)!;
  }

  /** Delete an entity's file and drop it from the index, queuing entity.delete.after. */
  delete(entity: Entity, caller: Caller): void {
    rmSync(join(this.ws.root, entity.path), { force: true });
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
