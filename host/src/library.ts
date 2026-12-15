// The library: the one folder the user picks. Everything Drydock keeps lives
// inside it, as files; the only things outside it are in the daemon's home
// (~/.drydock): the pointer to the library, the local token, logs.
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { HOST_API_VERSION, LibraryFile, type CardModels, type LevelTable } from '@drydock/sdk';
import { commitAll, git, hasGit, isRepo } from './git.js';
import { parse, stringify } from 'yaml';

export interface HomeConfig {
  library?: string;
  port?: number;
  /** the agent option runs use unless told otherwise */
  defaultAgent?: string | null;
  /** each agent option's model for each level (high, moderate, light) */
  levels?: Record<string, LevelTable>;
  /** where new workspaces' folders are made (and repositories cloned), on this machine: chosen once, at onboarding */
  projects?: string;
  /** must agents run sandboxed? required (the default): a session that cannot be is refused; preferred: it runs and says so; off */
  sandbox?: 'required' | 'preferred' | 'off';
  /** does Drydock move work on by itself (the keeper waking a PM about stalled work)? On unless false; the user pauses it in Settings */
  background?: boolean;
  /** how many agent runs Drydock starts at once (in a workspace, in all), and at what share of the plan's 5-hour limit it stops starting new cards (scopes.ts) */
  runs?: { perWorkspace?: number; total?: number; holdAtPercent?: number };
  /** each agent option's model for card work, by the card's size and who works on it (agents.ts cardModel) */
  cardModels?: Record<string, CardModels>;
  /** does the safety check read each permission before the user does, and let harmless ones through (safety-check.ts)? On unless false */
  safetyCheck?: boolean;
  /** must automated runs have two separate providers (providers.ts)? Off by default: they run on what there is */
  requireTwoProviders?: boolean;
  /** remote access (remote.ts): the hostnames Drydock may be reached at through a tunnel; none by default */
  remote?: { hosts?: string[] };
}

export interface LibraryPaths {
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

/** Folders created inside a new library. */
const LAYOUT = ['notes', 'collections', 'packages', '.drydock/log', '.drydock/quarantine'];

/** The daemon's home: config pointer, local token, logs. DRYDOCK_HOME overrides it (tests). */
export const drydockHome = (env: NodeJS.ProcessEnv = process.env): string => env.DRYDOCK_HOME ?? join(homedir(), '.drydock');

const configFile = (env: NodeJS.ProcessEnv) => join(drydockHome(env), 'config.json');

export function readConfig(env: NodeJS.ProcessEnv = process.env): HomeConfig {
  try {
    const parsed = JSON.parse(readFileSync(configFile(env), 'utf8'));
    if (!parsed || typeof parsed !== 'object') return {};
    // before 5 Nov 2026 the library was called the workspace
    if (!parsed.library && typeof parsed.workspace === 'string') parsed.library = parsed.workspace;
    delete parsed.workspace;
    return parsed;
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

export function libraryPaths(root: string): LibraryPaths {
  const data = join(root, '.drydock');
  // before 5 Nov 2026 the library's file was workspace.yaml
  if (!existsSync(join(root, 'library.yaml')) && existsSync(join(root, 'workspace.yaml'))) renameSync(join(root, 'workspace.yaml'), join(root, 'library.yaml'));
  return {
    root,
    notes: join(root, 'notes'),
    collections: join(root, 'collections'),
    packages: join(root, 'packages'),
    data,
    index: join(data, 'index.sqlite'),
    quarantine: join(data, 'quarantine'),
    file: join(root, 'library.yaml'),
  };
}

/** The configured library, if its folder still exists. */
export function currentLibrary(env: NodeJS.ProcessEnv = process.env): LibraryPaths | null {
  const root = readConfig(env).library;
  return root && existsSync(root) ? libraryPaths(root) : null;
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

export function readLibraryFile(lib: LibraryPaths): LibraryFile {
  return LibraryFile.parse(parse(readFileSync(lib.file, 'utf8')) ?? {});
}

export function writeLibraryFile(lib: LibraryPaths, data: LibraryFile): void {
  writeFileSync(lib.file, stringify(LibraryFile.parse(data)));
}

/**
 * Create (or adopt) a library folder, lay out its structure and point the
 * config at it. Idempotent: existing files are never overwritten.
 */
export function setupLibrary(folder: string, env: NodeJS.ProcessEnv = process.env): LibraryPaths {
  if (!folder || !isAbsolute(folder)) throw new Error('library path must be absolute');
  const home = resolve(homedir());
  const target = resolve(folder);
  if (target === '/' || target === home) throw new Error('pick a dedicated folder, not / or your home folder');
  mkdirSync(target, { recursive: true });
  const root = realpathSync(target);
  for (const dir of LAYOUT) mkdirSync(join(root, dir), { recursive: true });
  const lib = libraryPaths(root);

  if (!existsSync(lib.file)) writeLibraryFile(lib, { id: randomUUID(), name: basename(root), hostApi: HOST_API_VERSION, packages: {}, theme: null, schemaVersions: {}, backup: { remote: null, daily: false, last: null } });
  const gitignore = join(root, '.gitignore');
  if (!existsSync(gitignore)) writeFileSync(gitignore, '# derived data and logs; rebuilt from the files\n.drydock/\n');
  if (!isRepo(root) && hasGit()) {
    git(root, ['init', '-q', '-b', 'main']);
    commitAll(root, 'New Drydock library');
  }

  writeConfig({ library: root }, env);
  return lib;
}
