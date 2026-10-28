// Installed packages: what each one's package.yaml declares, whether it is
// enabled, and the grant its capabilities add up to. Loading a package reads
// only its manifest; its code runs later, in the extension host, the first
// time one of its triggers fires (a hook it declared, a tool, a view, a
// command).
//
// v0 loads packages that are already in the workspace's packages/ folder and
// enabled in workspace.yaml. Installing from a path or git URL, upgrades and
// migrations are the package manager's job (Phase 1).
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { CollectionSchema, HOST_API_VERSION, isHookPoint, Manifest, type Grant } from '@drydock/sdk';
import semver from 'semver';
import { parse } from 'yaml';
import type { HookBus } from './hook-bus.js';
import type { Store } from './store.js';
import { isInside, readWorkspaceFile, type WorkspacePaths } from './workspace.js';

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
  for (const h of m.hooks) if (!isHookPoint(h.point)) throw new PackageError(`"${h.point}" is not a hook point`);
  for (const t of m.tools) if (!t.name.startsWith(`${m.name}.`)) throw new PackageError(`tool ${t.name} must be named ${m.name}.<tool>`);
  for (const rel of [m.main, ...m.collections]) if (!isInside(dir, join(dir, rel))) throw new PackageError(`${rel} points outside the package`);
  return { manifest: m, hash: createHash('sha256').update(text).digest('hex') };
}

/** What a package may touch: exactly its declared capabilities, plus its own tools. */
export function grantOf(m: Manifest): Grant {
  return {
    collections: { read: [...m.capabilities.collections.read], write: [...m.capabilities.collections.write] },
    tools: m.tools.map((t) => t.name),
    spawnAgents: m.capabilities.spawnAgents,
  };
}

export class Packages {
  private loaded = new Map<string, LoadedPackage>();

  constructor(
    private ws: WorkspacePaths,
    private bus: HookBus,
    private store: Store,
    private log: (msg: string, data?: object) => void = () => {},
  ) {}

  /** (Re)load every package workspace.yaml lists, registering the hooks of the enabled ones. */
  load(): void {
    for (const name of this.loaded.keys()) this.bus.unregister(name);
    this.loaded.clear();
    const listed = readWorkspaceFile(this.ws).packages;
    for (const [name, entry] of Object.entries(listed)) {
      const dir = join(this.ws.packages, name);
      const pkg: LoadedPackage = { name, dir, manifest: null, manifestHash: null, enabled: entry.enabled, error: null };
      this.loaded.set(name, pkg);
      try {
        const { manifest, hash } = readManifest(dir);
        if (manifest.name !== name) throw new PackageError(`package.yaml names "${manifest.name}", but its folder is "${name}"`);
        if (entry.manifestHash && entry.manifestHash !== hash) this.log('package.yaml changed since install', { package: name });
        pkg.manifest = manifest;
        pkg.manifestHash = hash;
        if (!entry.enabled) continue;
        this.ensureCollections(pkg);
        this.bus.register(name, manifest.hooks);
      } catch (e) {
        pkg.error = e instanceof Error ? e.message : String(e);
        this.log('package not loaded', { package: name, error: pkg.error });
      }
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

  /** Enabled packages that loaded cleanly. */
  active(name: string): (LoadedPackage & { manifest: Manifest }) | null {
    const p = this.loaded.get(name);
    return p && p.enabled && p.manifest && !p.error ? (p as LoadedPackage & { manifest: Manifest }) : null;
  }

  list(): LoadedPackage[] {
    return [...this.loaded.values()];
  }
}
