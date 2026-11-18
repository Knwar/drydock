// The first-party packages that ship with Drydock (the repo's packages/
// folder). A new library gets them installed and turned on, approved as
// they are (except one that pushes or reads a secret: installed, off, for the
// user to approve); the user can turn any of them off.
import { cpSync, existsSync, readdirSync } from 'node:fs';
import { basename, join } from 'node:path';
import { commitAll } from './git.js';
import { caps } from './package-manager.js';
import { readManifest } from './packages.js';
import { readLibraryFile, writeLibraryFile, type LibraryPaths } from './library.js';

export const BUNDLED_DIR = join(import.meta.dirname, '..', '..', 'packages');

const SKIP = new Set(['node_modules', '.git', '.DS_Store']);

/** Install every bundled package the library does not have yet. Returns their names. */
export function installBundled(lib: LibraryPaths, from = BUNDLED_DIR): string[] {
  if (!existsSync(from)) return [];
  const file = readLibraryFile(lib);
  const added: string[] = [];
  for (const name of readdirSync(from).sort()) {
    const dir = join(from, name);
    if (!existsSync(join(dir, 'package.yaml')) || file.packages[name] || existsSync(join(lib.packages, name))) continue;
    const { manifest, hash } = readManifest(dir);
    cpSync(dir, join(lib.packages, manifest.name), { recursive: true, filter: (src) => !SKIP.has(basename(src)) });
    // one that pushes, runs commands or reads a secret starts off: the user approves what it asks for when they turn it on
    const asks = manifest.capabilities.push || manifest.capabilities.processes || manifest.capabilities.secrets.length > 0;
    file.packages[manifest.name] = asks ? { enabled: false, source: `bundled:${manifest.name}`, manifestHash: hash } : { enabled: true, source: `bundled:${manifest.name}`, manifestHash: hash, approved: caps(manifest) };
    added.push(manifest.name);
  }
  if (added.length) {
    writeLibraryFile(lib, file);
    commitAll(lib.root, `Add the bundled packages: ${added.join(', ')}`);
  }
  return added;
}

/** The bundled packages this library does not have: what Settings › Packages offers to install. */
export function availableBundled(lib: LibraryPaths, from = BUNDLED_DIR): { name: string; version: string; description: string }[] {
  if (!existsSync(from)) return [];
  const file = readLibraryFile(lib);
  const out: { name: string; version: string; description: string }[] = [];
  for (const name of readdirSync(from).sort()) {
    const dir = join(from, name);
    if (!existsSync(join(dir, 'package.yaml'))) continue;
    try {
      const { manifest } = readManifest(dir);
      if (file.packages[manifest.name] || existsSync(join(lib.packages, manifest.name))) continue;
      out.push({ name: manifest.name, version: manifest.version, description: manifest.description ?? '' });
    } catch {}
  }
  return out;
}
