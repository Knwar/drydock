// Installing, enabling, upgrading and removing packages. Everything here is
// the owner's to do; packages and agents cannot call it.
//
// - install: copy a folder or clone a git URL into packages/<name>. It starts
//   disabled, so the user sees what it asks for before any of its code runs.
// - enable: records the capabilities the user approved. An upgrade that asks
//   for more leaves the package disabled until it is enabled again.
// - upgrade: the package.upgrade.before filter may veto; migrations transform
//   the package's records in memory and must all pass the new schema before
//   anything is written; the library is committed before and after, and a
//   failure part-way resets the files to the commit before.
// - uninstall: the package's collections move to collections/_archived/<name>/.
//   Nothing a package owns is ever deleted by removing it.
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync } from 'node:fs';
import { basename, isAbsolute, join, resolve } from 'node:path';
import { CollectionSchema, ErrorCode, type Manifest, type PackageInfo } from '@drydock/sdk';
import { Fault } from './api.js';
import type { ExtensionHost } from './ext-host.js';
import { validate } from './files.js';
import { clone, commitAll, isGitUrl, isRepo, resetTo } from './git.js';

/** Where the first-party packages ship (also in bundled.ts, which imports this module). */
const BUNDLED_DIR = join(import.meta.dirname, '..', '..', 'packages');
import type { HookBus } from './hook-bus.js';
import { readManifest, type Packages } from './packages.js';
import { blockedReason, checkDir, type Skills } from './skills.js';
import type { Store } from './store.js';
import { readLibraryFile, writeLibraryFile, type LibraryPaths } from './library.js';

const SKIP = new Set(['.git', 'node_modules', '.DS_Store']);

/** Capabilities, normalized so two sets compare by content. */
export const caps = (m: Manifest) => ({
  collections: { read: [...m.capabilities.collections.read].sort(), write: [...m.capabilities.collections.write].sort() },
  network: m.capabilities.network,
  connectors: [...m.capabilities.connectors].sort(),
  spawnAgents: m.capabilities.spawnAgents,
  secrets: [...m.capabilities.secrets].sort(),
  tools: m.tools.map((t) => t.name).sort(),
  ...(m.capabilities.post ? { post: true } : {}),
  ...(m.capabilities.ask ? { ask: true } : {}),
  ...(m.capabilities.push ? { push: true } : {}),
  ...(m.capabilities.processes ? { processes: true } : {}),
  ...(m.capabilities.domains.length ? { domains: [...m.capabilities.domains].sort() } : {}),
  ...(m.schedule.length ? { schedule: m.schedule.map((s) => `${s.tool} every ${s.every_s} s`).sort() } : {}),
  // tools agents may use without asking each time
  ...(m.tools.some((t) => !t.ask) ? { unasked: m.tools.filter((t) => !t.ask).map((t) => t.name).sort() } : {}),
  // and those they use without asking inside their own workspace
  ...(m.tools.some((t) => t.ask === 'outside') ? { unaskedInside: m.tools.filter((t) => t.ask === 'outside').map((t) => t.name).sort() } : {}),
  // agent skills it ships, by folder name
  ...(m.skills.length ? { skills: m.skills.map((s) => basename(s)).sort() } : {}),
});

/** Does `next` ask for anything `approved` did not grant? */
export function asksForMore(approved: unknown, next: ReturnType<typeof caps>): boolean {
  if (!approved || typeof approved !== 'object') return true;
  const a = approved as ReturnType<typeof caps>;
  const missing = (want: string[], have: string[] | undefined) => want.some((x) => !(have ?? []).includes(x) && !(have ?? []).includes('*'));
  return (
    missing(next.collections.read, a.collections?.read) ||
    missing(next.collections.write, a.collections?.write) ||
    missing(next.connectors, a.connectors) ||
    missing(next.tools, a.tools) ||
    missing(next.unasked ?? [], a.unasked) ||
    missing(next.unaskedInside ?? [], a.unaskedInside) ||
    missing(next.skills ?? [], a.skills) ||
    missing(next.domains ?? [], a.domains) ||
    missing(next.schedule ?? [], a.schedule) ||
    next.secrets.some((x) => !(a.secrets ?? []).includes(x)) ||
    (next.spawnAgents && !a.spawnAgents) ||
    (Boolean(next.post) && !a.post) ||
    (Boolean(next.ask) && !a.ask) ||
    (Boolean(next.push) && !a.push) ||
    (Boolean(next.processes) && !a.processes) ||
    (next.network !== 'none' && a.network !== next.network)
  );
}

interface Migration {
  file: string;
  collection: string;
  version: number;
}

export class PackageManager {
  constructor(
    private lib: LibraryPaths,
    private store: Store,
    private packages: Packages,
    private bus: HookBus,
    private ext: ExtensionHost,
    private kick: () => void,
    private skills: Skills,
  ) {}

  /** The skills a package in `dir` ships, with their checks and whether one keeps it off. */
  private skillChecks(dir: string, m: Manifest) {
    return m.skills.map((rel) => {
      const c = { ...checkDir(join(dir, rel)), dir: rel };
      return { ...c, blocked: blockedReason(c) };
    });
  }

  /** Refuse a package whose skills fail their checks. */
  private refuseBadSkills(name: string, checks: ReturnType<PackageManager['skillChecks']>) {
    const bad = checks.filter((c) => c.blocked);
    if (bad.length) throw new Fault(ErrorCode.Forbidden, `${name} cannot be turned on: ${bad.map((c) => c.blocked).join('; ')}`, { skills: bad.map((c) => c.dir) });
  }

  /** The skill records follow the packages that are on. */
  private rescanSkills() {
    void this.skills.scan().catch(() => {});
  }

  info(name: string): PackageInfo {
    const p = this.packages.get(name);
    if (!p) throw new Fault(ErrorCode.NotFound, `no package ${name}`);
    const entry = readLibraryFile(this.lib).packages[name];
    return {
      name,
      version: p.manifest?.version ?? '?',
      description: p.manifest?.description ?? null,
      enabled: p.enabled,
      active: this.ext.isActive(name),
      capabilities: p.manifest ? caps(p.manifest) : null,
      needsApproval: Boolean(p.manifest && asksForMore(entry?.approved, caps(p.manifest))),
      source: entry?.source ?? null,
      error: p.error,
      requires: p.manifest?.requires ?? {},
      dependents: this.packages.dependents(name),
      hasUi: Boolean(p.manifest?.ui.length),
      skills: p.manifest ? this.skillChecks(p.dir, p.manifest) : [],
    };
  }

  list(): PackageInfo[] {
    return this.packages.list().map((p) => this.info(p.name));
  }

  /** Fetch a source into a temp folder inside the library's private data. */
  private fetch(source: string): { dir: string; commit: string | null; cleanup: () => void } {
    const tmpRoot = join(this.lib.data, 'tmp');
    mkdirSync(tmpRoot, { recursive: true });
    const dir = join(mkdtempSync(join(tmpRoot, 'pkg-')), 'pkg');
    const cleanup = () => rmSync(join(dir, '..'), { recursive: true, force: true });
    try {
      if (source.startsWith('bundled:')) source = join(BUNDLED_DIR, source.slice('bundled:'.length));
      if (isGitUrl(source)) {
        const commit = clone(source, dir);
        rmSync(join(dir, '.git'), { recursive: true, force: true });
        return { dir, commit, cleanup };
      }
      const from = resolve(source);
      if (!isAbsolute(source) || !existsSync(join(from, 'package.yaml'))) throw new Fault(ErrorCode.InvalidParams, `no package at ${source} (give an absolute folder path or a git URL)`);
      cpSync(from, dir, { recursive: true, filter: (src) => !SKIP.has(basename(src)) });
      return { dir, commit: null, cleanup };
    } catch (e) {
      cleanup();
      if (e instanceof Fault) throw e;
      throw new Fault(ErrorCode.InvalidParams, `could not fetch ${source}: ${(e as Error).message.split('\n')[0]}`);
    }
  }

  private checked(dir: string) {
    try {
      return readManifest(dir);
    } catch (e) {
      throw new Fault(ErrorCode.InvalidParams, (e as Error).message);
    }
  }

  async install(source: string): Promise<PackageInfo> {
    const got = this.fetch(source);
    try {
      const { manifest, hash } = this.checked(got.dir);
      const target = join(this.lib.packages, manifest.name);
      if (existsSync(target)) throw new Fault(ErrorCode.Conflict, `${manifest.name} is already installed; upgrade it instead`);
      renameSync(got.dir, target);
      const file = readLibraryFile(this.lib);
      file.packages[manifest.name] = { enabled: false, source, ...(got.commit ? { commit: got.commit } : {}), manifestHash: hash };
      writeLibraryFile(this.lib, file);
      this.packages.load();
      this.store.index.appendEvent('package.install.after', { package: manifest.name, version: manifest.version, source });
      this.kick();
      commitAll(this.lib.root, `Install ${manifest.name} ${manifest.version}`);
      this.store.libraryChanged();
      return this.info(manifest.name);
    } finally {
      got.cleanup();
    }
  }

  enable(name: string): PackageInfo {
    const p = this.packages.get(name);
    if (!p) throw new Fault(ErrorCode.NotFound, `no package ${name}`);
    if (!p.manifest) throw new Fault(ErrorCode.InvalidParams, `${name} cannot be enabled: ${p.error}`);
    // everything it requires must be on first; the caller can enable those and try again
    const needs = Object.keys(p.manifest.requires).filter((dep) => !this.packages.active(dep));
    if (needs.length) {
      const missing = needs.filter((dep) => !this.packages.get(dep));
      throw new Fault(ErrorCode.Conflict, missing.length ? `${name} needs ${missing.join(', ')}, which ${missing.length > 1 ? 'are' : 'is'} not installed` : `${name} needs ${needs.join(', ')} turned on first`, { needs, missing });
    }
    const skills = this.skillChecks(p.dir, p.manifest);
    this.refuseBadSkills(name, skills);
    const file = readLibraryFile(this.lib);
    file.packages[name] = { ...file.packages[name], enabled: true, approved: caps(p.manifest) };
    writeLibraryFile(this.lib, file);
    this.packages.load();
    // turning it on approves its skills as they were checked: a later change to them is flagged
    this.skills.approvePackage(skills.map((s) => ({ dir: join(p.dir, s.dir), hash: s.hash })));
    this.store.libraryChanged();
    return this.info(name);
  }

  /** Turn a package off. While enabled packages need it, refuse unless `cascade` turns those off too. */
  async disable(name: string, cascade = false): Promise<{ disabled: string[] }> {
    if (!this.packages.get(name)) throw new Fault(ErrorCode.NotFound, `no package ${name}`);
    const file = readLibraryFile(this.lib);
    const dependents = this.packages.dependents(name).filter((d) => file.packages[d]?.enabled);
    if (dependents.length && !cascade) throw new Fault(ErrorCode.Conflict, `${dependents.join(', ')} ${dependents.length > 1 ? 'need' : 'needs'} ${name}; turn ${dependents.length > 1 ? 'them' : 'it'} off too?`, { dependents });
    const disabled = [...dependents, name];
    for (const n of disabled) {
      file.packages[n] = { ...file.packages[n], enabled: false };
      await this.ext.deactivate(n);
    }
    writeLibraryFile(this.lib, file);
    this.packages.load();
    this.rescanSkills();
    this.store.libraryChanged();
    return { disabled };
  }

  async upgrade(name: string, source?: string): Promise<PackageInfo> {
    const current = this.packages.get(name);
    const entry = readLibraryFile(this.lib).packages[name];
    if (!current?.manifest || !entry) throw new Fault(ErrorCode.NotFound, `no package ${name}`);
    const from = source ?? entry.source;
    if (!from) throw new Fault(ErrorCode.InvalidParams, `${name} has no recorded source; give one`);
    const got = this.fetch(from);
    try {
      const { manifest, hash } = this.checked(got.dir);
      if (manifest.name !== name) throw new Fault(ErrorCode.InvalidParams, `that source is ${manifest.name}, not ${name}`);
      const veto = await this.bus.filter('package.upgrade.before', { package: name, from: current.manifest.version, to: manifest.version });
      if ('veto' in veto) throw new Fault(ErrorCode.Vetoed, veto.veto.message, veto.veto);
      // a package that is on stays on only with skills that pass their checks
      const skills = this.skillChecks(got.dir, manifest);
      if (entry.enabled) this.refuseBadSkills(`${name} ${manifest.version}`, skills);

      // work out every change before writing any of it
      const plan = await this.planMigrations(name, got.dir, manifest);
      const before = commitAll(this.lib.root, `Before upgrading ${name}`);
      await this.ext.deactivate(name);
      try {
        rmSync(join(this.lib.packages, name), { recursive: true, force: true });
        renameSync(got.dir, join(this.lib.packages, name));
        for (const s of plan.schemas) this.store.defineCollection(s);
        for (const r of plan.records) this.store.write(r.collection, r.id, r.props, null, { kind: 'daemon' });
        const file = readLibraryFile(this.lib);
        const stillApproved = !asksForMore(file.packages[name].approved, caps(manifest));
        file.packages[name] = { ...file.packages[name], enabled: file.packages[name].enabled && stillApproved, source: from, manifestHash: hash, ...(got.commit ? { commit: got.commit } : {}) };
        for (const s of plan.schemas) file.schemaVersions[s.name] = s.version;
        writeLibraryFile(this.lib, file);
      } catch (e) {
        if (before) {
          resetTo(this.lib.root, before);
          this.store.reconcileAll();
        }
        this.packages.load();
        throw new Fault(ErrorCode.Internal, `upgrade of ${name} failed and was rolled back: ${(e as Error).message}`);
      }
      this.packages.load();
      if (readLibraryFile(this.lib).packages[name].enabled) this.skills.approvePackage(skills.map((s) => ({ dir: join(this.lib.packages, name, s.dir), hash: s.hash })));
      else this.rescanSkills();
      this.kick();
      commitAll(this.lib.root, `Upgrade ${name} ${current.manifest.version} → ${manifest.version}`);
      return this.info(name);
    } finally {
      got.cleanup();
    }
  }

  /** The new schemas, and every record its migrations change, validated against the new schemas. Writes nothing. */
  private async planMigrations(name: string, dir: string, manifest: Manifest) {
    const versions = readLibraryFile(this.lib).schemaVersions;
    const schemas: CollectionSchema[] = [];
    const records: { collection: string; id: string; props: Record<string, unknown> }[] = [];
    const migrations = await this.migrations(dir);
    for (const rel of manifest.collections) {
      const next = CollectionSchema.parse({ ...JSON.parse(readFileSync(join(dir, rel), 'utf8')), owner: name });
      const existing = this.store.schema(next.name);
      if (existing && existing.owner !== name) continue; // the user's own schema; leave it alone
      schemas.push(next);
      const at = versions[next.name] ?? existing?.version ?? 1;
      const steps = migrations.filter((m) => m.collection === next.name && m.version > at && m.version <= next.version).sort((a, b) => a.version - b.version);
      if (!steps.length) continue;
      let rows = this.store.index.list(next.name, 1_000_000).map((e) => ({ id: e.id, props: e.props }));
      for (const step of steps) {
        const out = (await this.ext.migrate(dir, step.file, rows.map((r) => r.props))) as unknown[];
        if (!Array.isArray(out) || out.length !== rows.length) throw new Fault(ErrorCode.Internal, `${step.file} must return one record for each record it gets`);
        rows = rows.map((r, i) => ({ id: r.id, props: out[i] as Record<string, unknown> }));
      }
      for (const r of rows) {
        const errors = validate(r.props, next);
        if (errors.length) throw new Fault(ErrorCode.SchemaViolation, `after migrating, ${next.name}/${r.id}: ${errors.join('; ')}`, { errors });
        records.push({ collection: next.name, ...r });
      }
    }
    return { schemas, records };
  }

  /** migrations/*.ts|js, each declaring which collection and version it brings records to. */
  private async migrations(dir: string): Promise<Migration[]> {
    const mdir = join(dir, 'migrations');
    if (!existsSync(mdir)) return [];
    const out: Migration[] = [];
    for (const f of readdirSync(mdir).filter((f) => /\.(?:ts|js|mjs)$/.test(f)).sort()) {
      const meta = (await this.ext.migrationInfo(dir, `migrations/${f}`)) as { collection?: unknown; version?: unknown };
      if (typeof meta.collection !== 'string' || !Number.isInteger(meta.version)) throw new Fault(ErrorCode.InvalidParams, `migrations/${f} must export { collection, version, up }`);
      out.push({ file: `migrations/${f}`, collection: meta.collection, version: meta.version as number });
    }
    return out;
  }

  async uninstall(name: string): Promise<{ archived: string[] }> {
    const p = this.packages.get(name);
    if (!p) throw new Fault(ErrorCode.NotFound, `no package ${name}`);
    const dependents = this.packages.dependents(name);
    if (dependents.length) throw new Fault(ErrorCode.Conflict, `${dependents.join(', ')} ${dependents.length > 1 ? 'need' : 'needs'} ${name}; remove ${dependents.length > 1 ? 'them' : 'it'} first`, { dependents });
    await this.ext.deactivate(name);
    const archived: string[] = [];
    for (const c of this.store.index.collections()) {
      if (c.archived || c.schema?.owner !== name) continue;
      const to = join(this.lib.collections, '_archived', name, c.name);
      mkdirSync(join(to, '..'), { recursive: true });
      renameSync(join(this.lib.collections, c.name), to);
      this.store.index.forgetCollection(c.name);
      archived.push(c.name);
    }
    rmSync(p.dir, { recursive: true, force: true });
    const file = readLibraryFile(this.lib);
    delete file.packages[name];
    writeLibraryFile(this.lib, file);
    this.packages.load();
    this.rescanSkills();
    this.store.loadSchemas();
    if (isRepo(this.lib.root)) commitAll(this.lib.root, `Uninstall ${name}${archived.length ? ` (archived ${archived.join(', ')})` : ''}`);
    return { archived };
  }
}
