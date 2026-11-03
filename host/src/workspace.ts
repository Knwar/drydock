// The workspace: the one folder the user picks. Everything Drydock keeps lives
// inside it, as files; the only things outside it are in the daemon's home
// (~/.drydock): the pointer to the workspace, the local token, logs.
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { HOST_API_VERSION, WorkspaceFile } from '@drydock/sdk';
import { commitAll, git, hasGit, isRepo } from './git.js';
import { parse, stringify } from 'yaml';

export interface HomeConfig {
  workspace?: string;
  port?: number;
  /** the agent option runs use unless told otherwise */
  defaultAgent?: string | null;
}

export interface WorkspacePaths {
  root: string;
  notes: string;
  collections: string;
  packages: string;
  /** derived and private data: the index, logs */
  data: string;
  index: string;
  quarantine: string;
  file: string;
}

/** Folders created inside a new workspace. */
const LAYOUT = ['notes', 'collections', 'packages', '.drydock/log', '.drydock/quarantine'];

/** The daemon's home: config pointer, local token, logs. DRYDOCK_HOME overrides it (tests). */
export const drydockHome = (env: NodeJS.ProcessEnv = process.env): string => env.DRYDOCK_HOME ?? join(homedir(), '.drydock');

const configFile = (env: NodeJS.ProcessEnv) => join(drydockHome(env), 'config.json');

export function readConfig(env: NodeJS.ProcessEnv = process.env): HomeConfig {
  try {
    const parsed = JSON.parse(readFileSync(configFile(env), 'utf8'));
    return typeof parsed === 'object' && parsed ? parsed : {};
  } catch {
    return {};
  }
}

export function writeConfig(patch: HomeConfig, env: NodeJS.ProcessEnv = process.env): HomeConfig {
  const next = { ...readConfig(env), ...patch };
  mkdirSync(drydockHome(env), { recursive: true });
  writeFileSync(configFile(env), JSON.stringify(next, null, 2) + '\n');
  return next;
}

export function workspacePaths(root: string): WorkspacePaths {
  const data = join(root, '.drydock');
  return {
    root,
    notes: join(root, 'notes'),
    collections: join(root, 'collections'),
    packages: join(root, 'packages'),
    data,
    index: join(data, 'index.sqlite'),
    quarantine: join(data, 'quarantine'),
    file: join(root, 'workspace.yaml'),
  };
}

/** The configured workspace, if its folder still exists. */
export function currentWorkspace(env: NodeJS.ProcessEnv = process.env): WorkspacePaths | null {
  const root = readConfig(env).workspace;
  return root && existsSync(root) ? workspacePaths(root) : null;
}

/** True when `target` is `root` or inside it, after resolving symlinks on both. */
export function isInside(root: string, target: string): boolean {
  const r = realish(root);
  const t = realish(target);
  const rel = relative(r, t);
  return rel === '' || (!isAbsolute(rel) && rel.split(sep)[0] !== '..');
}

/** realpath of the longest existing prefix, with the missing tail re-appended. */
function realish(p: string): string {
  let head = resolve(p);
  const tail: string[] = [];
  while (!existsSync(head)) {
    const parent = dirname(head);
    if (parent === head) break;
    tail.unshift(head.slice(parent.length + 1));
    head = parent;
  }
  try {
    head = realpathSync(head);
  } catch {
    /* keep the resolved path */
  }
  return join(head, ...tail);
}

export function readWorkspaceFile(ws: WorkspacePaths): WorkspaceFile {
  return WorkspaceFile.parse(parse(readFileSync(ws.file, 'utf8')) ?? {});
}

export function writeWorkspaceFile(ws: WorkspacePaths, data: WorkspaceFile): void {
  writeFileSync(ws.file, stringify(WorkspaceFile.parse(data)));
}

/**
 * Create (or adopt) a workspace folder, lay out its structure and point the
 * config at it. Idempotent: existing files are never overwritten.
 */
export function setupWorkspace(folder: string, env: NodeJS.ProcessEnv = process.env): WorkspacePaths {
  if (!folder || !isAbsolute(folder)) throw new Error('workspace path must be absolute');
  const home = resolve(homedir());
  const target = resolve(folder);
  if (target === '/' || target === home) throw new Error('pick a dedicated folder, not / or your home folder');
  mkdirSync(target, { recursive: true });
  const root = realpathSync(target);
  for (const dir of LAYOUT) mkdirSync(join(root, dir), { recursive: true });
  const ws = workspacePaths(root);

  if (!existsSync(ws.file)) writeWorkspaceFile(ws, { id: randomUUID(), name: basename(root), hostApi: HOST_API_VERSION, packages: {}, theme: null, schemaVersions: {} });
  const gitignore = join(root, '.gitignore');
  if (!existsSync(gitignore)) writeFileSync(gitignore, '# derived data and logs; rebuilt from the files\n.drydock/\n');
  if (!isRepo(root) && hasGit()) {
    git(root, ['init', '-q', '-b', 'main']);
    commitAll(root, 'New Drydock workspace');
  }

  writeConfig({ workspace: root }, env);
  return ws;
}
