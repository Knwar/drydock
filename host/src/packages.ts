// Installed packages: what each one's package.yaml declares, whether it is
// enabled, and the grant its capabilities add up to. Loading a package reads
// only its manifest; its code runs later, in the extension host, the first
// time one of its triggers fires (a hook it declared, a tool, a view, a
// command).
//
// A package is on when it is enabled and every package it requires is on, at
// a version its range accepts. Packages load in dependency order, so a
// package's hook points and slots exist before anything that uses them.
// Hooks and UI contributions may only target the core's points and slots, the
// package's own, or those of packages it requires.
//
// Installing, upgrades and migrations are the package manager's job.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { Ajv } from 'ajv';
import { CatalogView, CollectionSchema, HOST_API_VERSION, Manifest, type Contribution, type Grant } from '@drydock/sdk';
import semver from 'semver';
import { parse } from 'yaml';
import type { HookBus } from './hook-bus.js';
import type { Store } from './store.js';
import { isInside, readLibraryFile, type LibraryPaths } from './library.js';

export interface LoadedPackage {
  name: string;
  dir: string;
  manifest: Manifest | null;
  manifestHash: string | null;
  enabled: boolean;
  /** why it could not load, when it could not */
  error: string | null;
}

export class PackageError extends Error {}

/** Read and check one package folder's manifest. */
export function readManifest(dir: string): { manifest: Manifest; hash: string } {
  const file = join(dir, 'package.yaml');
  if (!existsSync(file)) throw new PackageError('no package.yaml');
  const text = readFileSync(file, 'utf8');
  const parsed = Manifest.safeParse(parse(text));
  if (!parsed.success) throw new PackageError(`package.yaml: ${parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`);
  const m = parsed.data;
  if (!semver.validRange(m.hostApi)) throw new PackageError(`hostApi "${m.hostApi}" is not a version range`);
  if (!semver.satisfies(HOST_API_VERSION, m.hostApi, { includePrerelease: true })) throw new PackageError(`needs host API ${m.hostApi}; this host is ${HOST_API_VERSION}`);
  if (m.trust === 'registry') throw new PackageError('registry-tier packages need the isolated runtime, which this host does not have yet');
  for (const t of m.tools) if (!t.name.startsWith(`${m.name}.`)) throw new PackageError(`tool ${t.name} must be named ${m.name}.<tool>`);
  for (const s of m.schedule) if (!m.tools.some((t) => t.name === s.tool)) throw new PackageError(`schedule names the tool ${s.tool}, which it does not have`);
  if (m.name in m.requires) throw new PackageError('a package cannot require itself');
  for (const [dep, range] of Object.entries(m.requires)) if (!semver.validRange(range)) throw new PackageError(`requires ${dep} "${range}", which is not a version range`);
  for (const h of m.provides.hooks) if (!h.point.startsWith(`${m.name}.`)) throw new PackageError(`provided hook ${h.point} must be named ${m.name}.<name>`);
  for (const sl of m.provides.slots) if (!sl.id.startsWith(`${m.name}.`)) throw new PackageError(`provided slot ${sl.id} must be named ${m.name}.<name>`);
  for (const c of m.provides.credentials) for (const sec of c.secrets) if (!m.capabilities.secrets.includes(sec.name)) throw new PackageError(`credentials ${c.id} lists the secret ${sec.name}, which capabilities.secrets does not`);
  for (const r of m.provides.repositories) for (const t of [r.sources, r.list]) if (!m.tools.some((x) => x.name === t)) throw new PackageError(`repositories names the tool ${t}, which it does not have`);
  const ids = new Set<string>();
  for (const c of m.ui) {
    if (ids.has(c.id)) throw new PackageError(`two ui entries are named "${c.id}"`);
    ids.add(c.id);
    if (c.view && c.view.kind !== 'collection') {
      if (!c.view.source.startsWith('ui/')) throw new PackageError(`ui ${c.id}: a view's source must be in the package's ui/ folder`);
      if (!existsSync(join(dir, c.view.source))) throw new PackageError(`ui ${c.id}: ${c.view.source} does not exist`);
    }
  }
  for (const c of m.provides.cards)
    for (const v of [c.compact, c.expanded]) {
      if (!v || v.kind === 'collection') continue;
      if (!v.source.startsWith('ui/')) throw new PackageError(`card ${c.kind}: a view's source must be in the package's ui/ folder`);
      if (!existsSync(join(dir, v.source))) throw new PackageError(`card ${c.kind}: ${v.source} does not exist`);
    }
  const files = [m.main, ...m.collections, ...m.provides.cards.flatMap((c) => [c.schema, c.compact.kind !== 'collection' ? c.compact.source : undefined, c.expanded && c.expanded.kind !== 'collection' ? c.expanded.source : undefined].filter((x): x is string => !!x)), ...m.provides.hooks.flatMap((h) => (h.payload ? [h.payload] : [])), ...m.ui.flatMap((c) => (c.view && c.view.kind !== 'collection' ? [c.view.source] : []))];
  for (const rel of files) if (!isInside(dir, join(dir, rel))) throw new PackageError(`${rel} points outside the package`);
  for (const rel of m.skills) {
    if (!isInside(dir, join(dir, rel))) throw new PackageError(`skill ${rel} points outside the package`);
    if (!existsSync(join(dir, rel, 'SKILL.md'))) throw new PackageError(`skill ${rel}: it has no SKILL.md`);
  }
  const skillNames = m.skills.map((rel) => basename(rel));
  if (new Set(skillNames).size !== skillNames.length) throw new PackageError('two of its skills have the same folder name');
  return { manifest: m, hash: createHash('sha256').update(text).digest('hex') };
}

/** What a package may touch: exactly its declared capabilities, plus its own tools. */
export function grantOf(m: Manifest): Grant {
  return {
    collections: { read: [...m.capabilities.collections.read], write: [...m.capabilities.collections.write] },
    tools: m.tools.map((t) => t.name),
    spawnAgents: m.capabilities.spawnAgents,
    secrets: [...m.capabilities.secrets],
    post: m.capabilities.post,
    ask: m.capabilities.ask,
    push: m.capabilities.push,
    processes: m.capabilities.processes,
    files: m.capabilities.files,
  };
}

/** The core's slots. Packages add their own with provides.slots. */
export const CORE_SLOTS: Slot[] = [
  { id: 'shell.sidebar', accepts: 'link', description: 'An entry in the sidebar', provider: null },
  { id: 'shell.pages', accepts: 'view', description: 'A page of its own, at #/p/<package>/<id>', provider: null },
  { id: 'shell.commands', accepts: 'command', description: 'An entry in the command palette (⌘K)', provider: null },
  { id: 'shell.settings', accepts: 'view', description: 'A section on the Settings page', provider: null },
  { id: 'workspace.tabs', accepts: 'view', description: 'A page of a workspace, under "More from packages" in its sidebar; with place (board, docs, code), a view of that place instead. The view gets context.workspace, the workspace’s id.', provider: null },
  { id: 'workspace.widgets', accepts: 'view', description: 'A summary on a workspace’s Overview, labelled with the package. The view gets context.workspace.', provider: null },
  { id: 'workspace.brief', accepts: 'view', description: 'Shown on a workspace’s Brief, above its text (a diagram of it). The view gets context.workspace. With none placed, the Brief is its text alone.', provider: null },
  { id: 'workspace.settings', accepts: 'view', description: 'A section of a workspace’s settings (git’s go with Code, the rest with how work gets done). The view gets context.workspace.', provider: null },
  { id: 'workspace.overview.cards', accepts: 'view', description: 'The old name of workspace.settings: a section of a workspace’s settings.', provider: null },
  { id: 'review.panels', accepts: 'view', description: 'A panel on a pull request’s page (a change set), under its header. The view gets context.changeset, its id.', provider: null },
];

export interface Slot {
  id: string;
  accepts: 'link' | 'view' | 'command';
  description: string;
  /** the package that provides it; null for the core's */
  provider: string | null;
}

export type PlacedContribution = Contribution & { package: string };

type Active = LoadedPackage & { manifest: Manifest };

export class Packages {
  private loaded = new Map<string, LoadedPackage>();
  private slots = new Map<string, Slot>();

  constructor(
    private lib: LibraryPaths,
    private bus: HookBus,
    private store: Store,
    private log: (msg: string, data?: object) => void = () => {},
  ) {}

  /** (Re)load every package library.yaml lists, and switch on the enabled ones whose requirements are met. */
  load(): void {
    for (const name of this.loaded.keys()) {
      this.bus.unregister(name);
      this.bus.undefinePoints(name);
    }
    this.loaded.clear();
    this.slots = new Map(CORE_SLOTS.map((sl) => [sl.id, sl]));
    const listed = readLibraryFile(this.lib).packages;
    for (const [name, entry] of Object.entries(listed)) {
      const dir = join(this.lib.packages, name);
      const pkg: LoadedPackage = { name, dir, manifest: null, manifestHash: null, enabled: entry.enabled, error: null };
      this.loaded.set(name, pkg);
      try {
        const { manifest, hash } = readManifest(dir);
        if (manifest.name !== name) throw new PackageError(`package.yaml names "${manifest.name}", but its folder is "${name}"`);
        if (entry.manifestHash && entry.manifestHash !== hash) this.log('package.yaml changed since install', { package: name });
        pkg.manifest = manifest;
        pkg.manifestHash = hash;
      } catch (e) {
        pkg.error = e instanceof Error ? e.message : String(e);
        this.log('package not loaded', { package: name, error: pkg.error });
      }
    }
    for (const name of this.dependencyOrder()) this.switchOn(this.loaded.get(name)! as Active);
  }

  /** Enabled packages whose requirements are met, each after the packages it requires. Records why the others are off. */
  private dependencyOrder(): string[] {
    const order: string[] = [];
    const state = new Map<string, 'visiting' | 'on' | 'off'>();
    const visit = (name: string): boolean => {
      const s = state.get(name);
      if (s === 'on') return true;
      if (s === 'off') return false;
      const pkg = this.loaded.get(name);
      if (!pkg || !pkg.enabled || !pkg.manifest || pkg.error) {
        state.set(name, 'off');
        return false;
      }
      if (s === 'visiting') {
        pkg.error = 'its requirements form a cycle';
        return false;
      }
      state.set(name, 'visiting');
      for (const [dep, range] of Object.entries(pkg.manifest.requires)) {
        const d = this.loaded.get(dep);
        const why = !d
          ? `needs ${dep}, which is not installed`
          : !d.manifest
            ? `needs ${dep}, which is broken`
            : !semver.satisfies(d.manifest.version, range, { includePrerelease: true })
              ? `needs ${dep} ${range}; ${d.manifest.version} is installed`
              : !d.enabled
                ? `needs ${dep}, which is turned off`
                : !visit(dep)
                  ? `needs ${dep}, which could not start`
                  : null;
        if (why) {
          pkg.error ??= why;
          state.set(name, 'off');
          return false;
        }
      }
      if (pkg.error) {
        state.set(name, 'off');
        return false;
      }
      state.set(name, 'on');
      order.push(name);
      return true;
    };
    for (const name of this.loaded.keys()) visit(name);
    return order;
  }

  /**
   * Everything that would stop a package folder from installing and starting,
   * without installing it: the manifest, its files, and whether the hook points
   * and slots it uses exist (the core's, its own, or those of the installed
   * packages it requires). Its code is not run here; turning it on loads it.
   */
  check(dir: string): { manifest: Manifest | null; problems: string[] } {
    let m: Manifest;
    try {
      m = readManifest(dir).manifest;
    } catch (e) {
      return { manifest: null, problems: [(e as Error).message] };
    }
    const problems: string[] = [];
    const json = (rel: string): unknown => {
      try {
        return JSON.parse(readFileSync(join(dir, rel), 'utf8'));
      } catch (e) {
        problems.push(`${rel}: ${existsSync(join(dir, rel)) ? `not valid JSON (${(e as Error).message})` : 'does not exist'}`);
        return undefined;
      }
    };
    if (!existsSync(join(dir, m.main))) problems.push(`main: ${m.main} does not exist`);
    for (const rel of m.collections) {
      const raw = json(rel);
      if (raw === undefined) continue;
      const s = CollectionSchema.safeParse(raw);
      if (!s.success) problems.push(`${rel}: ${s.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`);
      else {
        const owner = this.store.schema(s.data.name)?.owner;
        if (owner && owner !== m.name) problems.push(`${rel}: the collection ${s.data.name} belongs to ${owner}`);
      }
    }
    for (const h of m.provides.hooks) if (h.payload) json(h.payload);
    for (const t of m.tools) if (t.schema) json(t.schema);

    const deps = Object.keys(m.requires).map((d) => this.loaded.get(d));
    for (const [i, d] of deps.entries()) if (!d?.manifest) problems.push(`needs ${Object.keys(m.requires)[i]}, which is not installed`);
    const depManifests = deps.flatMap((d) => (d?.manifest ? [d.manifest] : []));

    const points = new Map<string, string | null>(this.bus.catalog().map((p) => [p.point, p.provider]));
    for (const dm of [...depManifests, m]) for (const h of dm.provides.hooks) points.set(h.point, dm.name);
    for (const h of m.hooks) {
      if (!points.has(h.point)) problems.push(`hooks "${h.point}", which neither the core nor a package it requires provides`);
      else if (!this.reachable(m, points.get(h.point)!)) problems.push(`hooks "${h.point}" of ${points.get(h.point)}, which it does not require`);
    }

    const slots = new Map(this.slots);
    for (const dm of [...depManifests, m]) for (const sl of dm.provides.slots) slots.set(sl.id, { id: sl.id, accepts: sl.accepts, description: sl.description, provider: dm.name });
    for (const c of m.ui) {
      const slot = slots.get(c.slot);
      if (!slot) {
        problems.push(`ui ${c.id} goes into "${c.slot}", which neither the core nor a package it requires provides`);
        continue;
      }
      if (!this.reachable(m, slot.provider)) problems.push(`ui ${c.id} goes into ${c.slot} of ${slot.provider}, which it does not require`);
      const missing = slot.accepts === 'link' ? (!c.label ? 'label' : !c.page ? 'page' : null) : slot.accepts === 'view' ? (!c.view ? 'view' : null) : !c.label ? 'label' : !c.action ? 'action' : null;
      if (missing) problems.push(`ui ${c.id}: ${c.slot} takes a ${slot.accepts}, which needs a ${missing}`);
      if (c.page && !c.page.includes('/') && !m.ui.some((x) => x.slot === 'shell.pages' && x.id === c.page)) problems.push(`ui ${c.id}: its page "${c.page}" is not one of its shell.pages`);
      if (c.view?.kind === 'catalog') {
        const raw = json(c.view.source);
        const v = raw === undefined ? null : CatalogView.safeParse(raw);
        if (v && !v.success) problems.push(`${c.view.source}: ${v.error.issues.map((i) => `${i.path.join('.') || 'root'}: ${i.message}`).join('; ')}`);
      }
      const v = c.view;
      if (v?.kind === 'collection' && !grantOf(m).collections.read.concat(grantOf(m).collections.write).some((x) => x === '*' || x === v.collection)) problems.push(`ui ${c.id} shows ${v.collection}, which its capabilities do not let it read`);
    }
    for (const c of m.provides.cards) {
      if (c.schema) json(c.schema);
      for (const v of [c.compact, c.expanded]) {
        if (v?.kind !== 'catalog') continue;
        const raw = json(v.source);
        const parsed = raw === undefined ? null : CatalogView.safeParse(raw);
        if (parsed && !parsed.success) problems.push(`${v.source}: ${parsed.error.issues.map((i) => `${i.path.join('.') || 'root'}: ${i.message}`).join('; ')}`);
      }
    }
    return { manifest: m, problems };
  }

  private cardChecks = new Map<string, ((data: unknown) => string | null) | null>();

  /** Can a started package's card kind be shown with this data? null when it can, else why not. */
  checkCard(pkg: string, kind: string, data: unknown): string | null {
    const a = this.active(pkg);
    if (!a) return `no started package ${pkg}`;
    const card = a.manifest.provides.cards.find((c) => c.kind === kind);
    if (!card) return `${pkg} has no card kind ${kind}`;
    const key = `${pkg}/${kind}/${a.manifest.version}`;
    if (!this.cardChecks.has(key)) {
      const ajv = new Ajv({ allErrors: true, strict: false });
      const validate = card.schema ? ajv.compile(JSON.parse(readFileSync(join(a.dir, card.schema), 'utf8'))) : null;
      this.cardChecks.set(key, validate ? (v) => (validate(v) ? null : ajv.errorsText(validate.errors, { dataVar: 'data' })) : null);
    }
    return this.cardChecks.get(key)?.(data) ?? null;
  }

  /** What a package may hook or fill: the core's, its own, and those of packages it requires (directly). */
  private reachable(m: Manifest, provider: string | null): boolean {
    return provider === null || provider === m.name || provider in m.requires;
  }

  private switchOn(pkg: Active): void {
    const m = pkg.manifest;
    try {
      for (const dep of Object.keys(m.requires)) if (!this.active(dep)) throw new PackageError(`needs ${dep}, which could not start`);
      this.bus.definePoints(
        m.name,
        m.provides.hooks.map((h) => ({ point: h.point, kind: h.kind, description: h.description, schema: h.payload ? JSON.parse(readFileSync(join(pkg.dir, h.payload), 'utf8')) : undefined })),
        m.version,
      );
      for (const h of m.hooks) {
        const info = this.bus.point(h.point);
        if (!info) throw new PackageError(`hooks "${h.point}", which no enabled package provides`);
        if (!this.reachable(m, info.provider)) throw new PackageError(`hooks "${h.point}" of ${info.provider}, which it does not require`);
      }
      const mine: Slot[] = m.provides.slots.map((sl) => ({ id: sl.id, accepts: sl.accepts, description: sl.description, provider: m.name }));
      for (const sl of mine) this.slots.set(sl.id, sl);
      for (const c of m.ui) {
        const slot = this.slots.get(c.slot);
        if (!slot) throw new PackageError(`ui ${c.id} goes into "${c.slot}", which no enabled package provides`);
        if (!this.reachable(m, slot.provider)) throw new PackageError(`ui ${c.id} goes into ${c.slot} of ${slot.provider}, which it does not require`);
        const missing = slot.accepts === 'link' ? (!c.label ? 'label' : !c.page ? 'page' : null) : slot.accepts === 'view' ? (!c.view ? 'view' : null) : !c.label ? 'label' : !c.action ? 'action' : null;
        if (missing) throw new PackageError(`ui ${c.id}: ${c.slot} takes a ${slot.accepts}, which needs a ${missing}`);
        if (c.list && c.slot !== 'shell.sidebar' && c.slot !== 'workspace.tabs') throw new PackageError(`ui ${c.id}: only sidebar links and workspace sections can list items`);
        if (c.chat && c.slot !== 'shell.pages') throw new PackageError(`ui ${c.id}: only a page has a conversation beside it`);
        const v = c.view;
        if (v?.kind === 'collection' && !grantOf(m).collections.read.concat(grantOf(m).collections.write).some((x) => x === '*' || x === v.collection))
          throw new PackageError(`ui ${c.id} shows ${v.collection}, which its capabilities do not let it read`);
      }
      this.ensureCollections(pkg);
      this.bus.register(m.name, m.hooks);
    } catch (e) {
      pkg.error = e instanceof Error ? e.message : String(e);
      this.bus.unregister(m.name);
      this.bus.undefinePoints(m.name);
      for (const sl of m.provides.slots) if (this.slots.get(sl.id)?.provider === m.name) this.slots.delete(sl.id);
      this.log('package not started', { package: m.name, error: pkg.error });
    }
  }

  /** A package's collections get its schema when they have none yet. Never overwrites the user's. */
  private ensureCollections(pkg: LoadedPackage): void {
    for (const rel of pkg.manifest!.collections) {
      const schema = CollectionSchema.parse({ ...JSON.parse(readFileSync(join(pkg.dir, rel), 'utf8')), owner: pkg.name });
      if (!this.store.schema(schema.name)) this.store.defineCollection(schema);
    }
  }

  get(name: string): LoadedPackage | undefined {
    return this.loaded.get(name);
  }

  /** Enabled packages that started cleanly. */
  active(name: string): Active | null {
    const p = this.loaded.get(name);
    return p && p.enabled && p.manifest && !p.error ? (p as Active) : null;
  }

  list(): LoadedPackage[] {
    return [...this.loaded.values()];
  }

  /** Installed packages that require `name`, directly or through others (each listed once). */
  dependents(name: string): string[] {
    const out: string[] = [];
    const walk = (n: string) => {
      for (const p of this.loaded.values()) if (p.manifest && n in p.manifest.requires && !out.includes(p.name)) {
        out.push(p.name);
        walk(p.name);
      }
    };
    walk(name);
    return out;
  }

  /** Every slot that exists now, and what the started packages placed in them, in order. */
  ui(): { slots: Slot[]; items: PlacedContribution[]; cards: (Manifest['provides']['cards'][number] & { package: string })[]; credentials: (Manifest['provides']['credentials'][number] & { package: string })[]; repositories: (Manifest['provides']['repositories'][number] & { package: string })[] } {
    const items: PlacedContribution[] = [];
    const cards: (Manifest['provides']['cards'][number] & { package: string })[] = [];
    const credentials: (Manifest['provides']['credentials'][number] & { package: string })[] = [];
    const repositories: (Manifest['provides']['repositories'][number] & { package: string })[] = [];
    for (const p of this.loaded.values())
      if (this.active(p.name)) {
        for (const c of p.manifest!.ui) items.push({ ...c, package: p.name });
        for (const c of p.manifest!.provides.cards) cards.push({ ...c, package: p.name });
        for (const c of p.manifest!.provides.credentials) credentials.push({ ...c, package: p.name });
        for (const r of p.manifest!.provides.repositories) repositories.push({ ...r, package: p.name });
      }
    items.sort((a, b) => a.order - b.order || a.package.localeCompare(b.package) || a.id.localeCompare(b.id));
    return { slots: [...this.slots.values()], items, cards, credentials, repositories };
  }
}
