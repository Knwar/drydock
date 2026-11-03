// The first-party packages that ship with Drydock (the repo's packages/
// folder). A new workspace gets them installed and turned on, approved as
// they are; the user can turn any of them off.
import { cpSync, existsSync, readdirSync } from 'node:fs';
import { basename, join } from 'node:path';
import { commitAll } from './git.js';
import { caps } from './package-manager.js';
import { readManifest } from './packages.js';
import { readWorkspaceFile, writeWorkspaceFile, type WorkspacePaths } from './workspace.js';

export const BUNDLED_DIR = join(import.meta.dirname, '..', '..', 'packages');

const SKIP = new Set(['node_modules', '.git', '.DS_Store']);

/** Install every bundled package the workspace does not have yet. Returns their names. */
export function installBundled(ws: WorkspacePaths, from = BUNDLED_DIR): string[] {
  if (!existsSync(from)) return [];
  const file = readWorkspaceFile(ws);
  const added: string[] = [];
  for (const name of readdirSync(from).sort()) {
    const dir = join(from, name);
    if (!existsSync(join(dir, 'package.yaml')) || file.packages[name] || existsSync(join(ws.packages, name))) continue;
    const { manifest, hash } = readManifest(dir);
    cpSync(dir, join(ws.packages, manifest.name), { recursive: true, filter: (src) => !SKIP.has(basename(src)) });
    file.packages[manifest.name] = { enabled: true, source: `bundled:${manifest.name}`, manifestHash: hash, approved: caps(manifest) };
    added.push(manifest.name);
  }
  if (added.length) {
    writeWorkspaceFile(ws, file);
    commitAll(ws.root, `Add the bundled packages: ${added.join(', ')}`);
  }
  return added;
}
