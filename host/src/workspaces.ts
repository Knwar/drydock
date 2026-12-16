// Workspaces, built in: each one a folder on the machine. The record is kept in
// the library (the list of workspaces); everything that belongs to a workspace
// (records whose scope is in it: Board's cards, its feed, assignments, change
// sets) is kept in <folder>/.drydock/, which the store mounts. That folder is
// Drydock's, not the project's: it is listed in the repository's
// .git/info/exclude and never committed.
//
// A folder comes from disk, is made new, or is cloned from a git link. Git is
// set up by default; a remote can be added at any time. Drydock never pushes.
import { onDisk } from './on-disk.js';
import { isIP } from 'node:net';
import { execFile, spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { promisify } from 'node:util';
import { ChecksSettings, TEAMS_SCHEMA, WORKSPACES_SCHEMA, type Caller, type CodeInfo, type CommitDetail, type RepoStatus, type PlannedFolder, type SetupStatus, type DirEntry, type Entity, type FileContent, type FileEntry, type FolderChoice, type FolderInfo, type WorkspaceDraft } from '@drydock/sdk';
import { newId } from './files.js';
import * as co from './checkout.js';
import { attempt, conflicts, defaultTarget, git, isRepo, revOf } from './git.js';
import type { HookBus } from './hook-bus.js';
import { isInside } from './library.js';
import type { PackageManager } from './package-manager.js';
import type { Pm } from './pm.js';
import { FLUTTER_VERSION } from './toolchains.js';
import type { Scopes } from './scopes.js';
import type { Store } from './store.js';
import type { Watcher } from './watcher.js';

const run = promisify(execFile);
const DAEMON: Caller = { kind: 'daemon' };
/** records that stay in the library even when their scope is in a workspace: sessions are this machine's */
const LIBRARY_ONLY = new Set(['workspaces', 'sessions', 'agent_profiles', 'agent_proposals', 'skills']);
/** the core collections whose `scope` named a project before workspaces */
const SCOPED = ['posts', 'assignments', 'changesets', 'sessions'];

/**
 * The host in an entry of a workspace's sandbox list: a domain (*.example.com for every name under
 * it) or an IPv4 address, also when pasted as an address (https://host:8080/path keeps the host:
 * the proxy goes by host, on any port). null when it is neither.
 */
export function hostOf(entry: string): string | null {
  const x = entry
    .trim()
    .toLowerCase()
    .replace(/^[a-z][a-z0-9+.-]*:\/\//, '')
    .replace(/[/?#].*$/, '')
    .replace(/^[^@]*@/, '')
    .replace(/:\d{1,5}$/, '');
  if (isIP(x) === 4) return x;
  if (/^[\d.]+$/.test(x)) return null; // numbers that are no address
  return /^(\*\.)?[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/.test(x) ? x : null;
}

export class WorkspaceError extends Error {
  constructor(
    message: string,
    readonly kind: 'invalid' | 'not-found' | 'conflict' | 'vetoed' | 'forbidden' = 'invalid',
  ) {
    super(message);
  }
}

export interface WorkspacesDeps {
  store: Store;
  bus: HookBus;
  scopes: () => Scopes;
  watcher: () => Watcher | null;
  manager: () => PackageManager;
  pm: () => Pm;
  kick: () => void;
  log: (msg: string, data?: object) => void;
  /** the GitHub token (Settings › Code hosting), to ask GitHub for a repository's default branch */
  githubToken?: () => string | null;
  /** this machine's workspaces folder (config), and setting it */
  projects: () => string | null;
  setProjects: (path: string) => void;
}

/** A folder name from a workspace's or a repository's name: lower case, words joined by dashes. */
export const folderNameOf = (s: string) =>
  s
    .trim()
    .replace(/\.git$/, '')
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^[-.]+|-+$/g, '')
    .slice(0, 80) || 'workspace';

/** A repository's name from its address (https, ssh, scp-like). */
export const repoNameOf = (url: string) => url.replace(/\/+$/, '').replace(/\.git$/, '').split(/[/:]/).pop() ?? ''

/** Git's refusals in your folder, as the caller's errors. */
function checked<T>(fn: () => T): T {
  try {
    return fn();
  } catch (e) {
    throw e instanceof co.CheckoutError ? new WorkspaceError(e.message, e.kind) : e;
  }
}
async function checkedAsync<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    throw e instanceof co.CheckoutError ? new WorkspaceError(e.message, e.kind) : e;
  }
}

const today = () => new Date().toISOString().slice(0, 10);
const expand = (p: string) => resolve(p.replace(/^~(?=$|\/)/, homedir()));
const draftOf = (e: Entity): WorkspaceDraft => ({ id: e.id, ...(e.props as WorkspaceDraft) });

export class Workspaces {
  constructor(private d: WorkspacesDeps) {
    if ((d.store.schema('workspaces')?.version ?? 0) < WORKSPACES_SCHEMA.version) d.store.defineCollection(WORKSPACES_SCHEMA);
    if ((d.store.schema('teams')?.version ?? 0) < TEAMS_SCHEMA.version) d.store.defineCollection(TEAMS_SCHEMA);
    d.store.placeOf = (collection, _id, props) => this.placeOf(collection, props);
  }

  /** The workspace a record belongs in: by its scope's parent field (a card's workspace), or its `scope` (posts, change sets). */
  private placeOf(collection: string, props: Record<string, unknown>): string | null {
    if (LIBRARY_ONLY.has(collection)) return null;
    const spec = this.d.scopes().spec(collection);
    const scope = spec?.parent && typeof props[spec.parent.field] === 'string' ? `${spec.parent.collection}/${props[spec.parent.field]}` : typeof props.scope === 'string' ? props.scope : null;
    return scope ? this.d.scopes().workspaceOf(scope) : null;
  }

  private get(id: string): Entity {
    const w = this.d.store.index.get('workspaces', id);
    if (!w) throw new WorkspaceError(`there is no workspace ${id}`, 'not-found');
    return w;
  }

  /** Mount every workspace whose folder is there (on start). */
  mountAll(): void {
    for (const w of this.d.store.index.list('workspaces', 10_000, 0)) if (typeof w.props.folder === 'string') this.mount(w.id, w.props.folder);
  }

  private mount(id: string, folder: string): boolean {
    if (!existsSync(folder)) {
      this.d.store.unmount(id);
      this.d.watcher()?.unwatchMount(id);
      this.d.log('workspace folder missing', { id, folder });
      return false;
    }
    const dir = join(folder, '.drydock');
    mkdirSync(join(dir, 'collections'), { recursive: true });
    this.d.store.mount(id, dir);
    this.d.watcher()?.watchMount(id, dir);
    this.d.store.reconcileMount(id);
    return true;
  }

  // ── folders ──

  /** A folder for a workspace: must be absolute, not / or home, and not inside the library. */
  private checkPath(p: string): string {
    if (!p.startsWith('~') && !isAbsolute(p)) throw new WorkspaceError('give the folder as a full path');
    const path = expand(p);
    if (path === '/' || path === resolve(homedir())) throw new WorkspaceError('pick a folder of its own, not / or your home folder');
    if (isInside(this.d.store.lib.root, path)) throw new WorkspaceError('a workspace cannot sit inside the Drydock library');
    return path;
  }

  private async prepare(choice: FolderChoice): Promise<string> {
    const path = this.checkPath(choice.path!);
    if (choice.mode === 'existing') {
      if (!existsSync(path) || !statSync(path).isDirectory()) throw new WorkspaceError(`there is no folder ${path}`, 'not-found');
    } else if (choice.mode === 'new') {
      if (existsSync(path) && readdirSync(path).length) throw new WorkspaceError(`${path} is already there and not empty: open it as an existing folder`, 'conflict');
      // a new folder inside an existing project is almost always the project meant
      const repo = repoAbove(dirname(path));
      if (repo) throw new WorkspaceError(`${repo} is a project already (a git repository): to work on it, open it as an existing folder rather than making a new one inside it`, 'conflict');
      mkdirSync(path, { recursive: true });
    } else {
      if (existsSync(path)) throw new WorkspaceError(`${path} is already there: clone into a new folder`, 'conflict');
      const repo = repoAbove(dirname(path));
      if (repo) throw new WorkspaceError(`${repo} is a git repository: clone into a folder outside it`, 'conflict');
      if (choice.url.startsWith('-')) throw new WorkspaceError('that is not a git link');
      if (!existsSync(dirname(path))) throw new WorkspaceError(`there is no folder ${dirname(path)}`, 'not-found');
      try {
        // no prompts (a private repository uses the machine's own git sign-in, or fails), and no ext:: transport
        await run('git', ['-c', 'protocol.ext.allow=never', 'clone', '-q', '--', choice.url, path], { env: { ...process.env, GIT_TERMINAL_PROMPT: '0' }, timeout: 10 * 60_000, maxBuffer: 8 << 20 });
      } catch (e) {
        const msg = String((e as { stderr?: string }).stderr || (e as Error).message).trim().split('\n').filter(Boolean).at(-1) ?? 'git clone failed';
        throw new WorkspaceError(`could not clone ${choice.url}: ${msg}`);
      }
    }
    return path;
  }

  /** Git in the folder (unless asked not to), with .drydock/ kept out of it. */
  private setupGit(folder: string, init: boolean): void {
    if (!isRepo(folder) && init) git(folder, ['init', '-q', '-b', 'main']);
    if (!isRepo(folder)) return;
    const exclude = resolve(folder, git(folder, ['rev-parse', '--git-path', 'info/exclude']));
    const now = existsSync(exclude) ? readFileSync(exclude, 'utf8') : '';
    if (!now.split('\n').some((l) => l.trim() === '.drydock/' || l.trim() === '.drydock')) {
      mkdirSync(dirname(exclude), { recursive: true });
      appendFileSync(exclude, `${now && !now.endsWith('\n') ? '\n' : ''}# Drydock's records for this workspace\n.drydock/\n`);
    }
  }

  /** The folder remembers which workspace it is, so opening it again finds the same one. */
  private stamp(folder: string, id: string, name: string): void {
    mkdirSync(join(folder, '.drydock'), { recursive: true });
    writeFileSync(join(folder, '.drydock', 'workspace.json'), JSON.stringify({ id, name }, null, 2) + '\n');
  }

  private stamped(folder: string): string | null {
    try {
      const id = JSON.parse(readFileSync(join(folder, '.drydock', 'workspace.json'), 'utf8')).id;
      return typeof id === 'string' && /^[\w-]{1,64}$/.test(id) ? id : null;
    } catch {
      return null;
    }
  }

  folderInfo(id: string): FolderInfo {
    const folder = this.get(id).props.folder;
    const settings = (this.get(id).props.git ?? {}) as { target?: string; landing?: 'squash' | 'merge'; push?: boolean; approver?: 'reviewer' | 'you'; phaseBranches?: boolean };
    const landing = settings.landing ?? 'squash';
    const approver = settings.approver === 'you' ? 'you' : 'reviewer';
    const push = settings.push === true;
    if (typeof folder !== 'string') return { path: null, exists: false, git: false, branch: null, remote: null, target: null, landing, push, approver, phaseBranches: false };
    const exists = existsSync(folder);
    const repo = exists && isRepo(folder);
    const quiet = (args: string[]) => {
      try {
        return git(folder, args) || null;
      } catch {
        return null;
      }
    };
    const remote = repo ? quiet(['remote', 'get-url', 'origin']) : null;
    // a branch for each phase: on where there is a remote, unless turned off
    return { path: folder, exists, git: repo, branch: repo ? quiet(['branch', '--show-current']) : null, remote, target: settings.target ?? (repo ? defaultTarget(folder) : null), landing, push, approver, phaseBranches: settings.phaseBranches ?? !!remote };
  }

  /** A workspace's code: the target and how cards land, your folder's branch and uncommitted files, every branch (its card or pull request, ahead/behind, conflicts), and the target's last commits. */
  code(id: string): CodeInfo {
    const info = this.folderInfo(id);
    const out: CodeInfo = { git: info.git, folder: info.path, target: info.target, landing: info.landing, push: info.push, approver: info.approver, phaseBranches: info.phaseBranches, remote: info.remote, current: info.branch, dirty: [], branches: [], log: [] };
    if (!info.git || !info.path || !info.target) return out;
    const repo = info.path;
    const target = info.target;
    const lines = (args: string[]) => attempt(repo, args).out.split('\n').filter(Boolean);
    out.dirty = lines(['status', '--porcelain=v1']).slice(0, 200).map((l) => ({ status: l.slice(0, 2).trim(), path: l.slice(3) }));
    const sets = this.d.store.index.list('changesets', 10_000, 0).filter((c) => c.props.repo === repo);
    const SEP = '\x1f';
    const refs = lines(['for-each-ref', '--sort=-committerdate', '--count=60', `--format=%(refname:short)${SEP}%(objectname)${SEP}%(subject)${SEP}%(authorname)${SEP}%(committerdate:iso-strict)`, 'refs/heads']);
    for (const r of refs) {
      const [name, sha, subject, author, at] = r.split(SEP);
      if (name === target) continue;
      const ahead = Number(attempt(repo, ['rev-list', '--count', `${target}..${sha}`]).out || 0);
      const cs = sets.filter((c) => c.props.branch === name).sort((a, b) => b.updatedAt - a.updatedAt)[0];
      let files: string[] = [];
      try {
        files = ahead ? conflicts(repo, target, sha) : [];
      } catch {}
      out.branches.push({
        name,
        ahead,
        behind: Number(attempt(repo, ['rev-list', '--count', `${sha}..${target}`]).out || 0),
        conflicts: files,
        last: { sha, subject, author, at },
        changeset: cs ? { id: cs.id, title: cs.props.pr ? String(cs.props.title ?? name) : this.d.scopes().title(String(cs.props.scope)), status: String(cs.props.status), pr: !!cs.props.pr, version: Number(cs.props.version ?? 0), items: ((cs.props.items as unknown[] | undefined) ?? []).length, worker: cs.props.worker ? String(this.d.store.index.get('agent_profiles', String(cs.props.worker))?.props.name ?? '') || null : null, worktree: typeof cs.props.worktree === 'string' ? cs.props.worktree : existsSync(join(this.d.store.lib.data, 'worktrees', String(cs.props.scope).replace(/[^\w-]+/g, '-'))) ? join(this.d.store.lib.data, 'worktrees', String(cs.props.scope).replace(/[^\w-]+/g, '-')) : null } : null,
      });
    }
    out.log = co.commitLines(attempt(repo, ['log', target, '-n', '40', co.LOG_FORMAT]).out, (card) => this.d.scopes().title(card));
    return out;
  }

  /** The checks a workspace runs on each version of a card (none until the user saves them). */
  checks(id: string): ChecksSettings {
    return ChecksSettings.parse(((this.get(id).props.git ?? {}) as { checks?: unknown }).checks ?? {});
  }

  setChecks(id: string, c: ChecksSettings): ChecksSettings {
    const w = this.get(id);
    const checks = ChecksSettings.parse(c);
    this.d.store.write('workspaces', w.id, { ...w.props, git: { ...((w.props.git as object) ?? {}), checks } }, w.body ?? null, { kind: 'user' });
    return checks;
  }

  /**
   * Checks the project suggests, read from its files: package.json scripts, a
   * Makefile, Python, Rust, Go, Flutter and Dart. Only suggested: nothing runs until the user saves it.
   */
  suggestChecks(id: string): ChecksSettings {
    const folder = this.get(id).props.folder;
    const out: ChecksSettings = { setup: null, checks: [], gate: 'block' };
    if (typeof folder !== 'string' || !existsSync(folder)) return out;
    const has = (f: string) => existsSync(join(folder, f));
    const read = (f: string) => {
      try {
        return readFileSync(join(folder, f), 'utf8');
      } catch {
        return '';
      }
    };
    if (has('package.json')) {
      const pm = has('pnpm-lock.yaml') ? 'pnpm' : has('yarn.lock') ? 'yarn' : has('bun.lockb') || has('bun.lock') ? 'bun' : 'npm';
      out.setup = pm === 'npm' ? (has('package-lock.json') ? 'npm ci' : 'npm install') : pm === 'pnpm' ? 'pnpm install --frozen-lockfile' : pm === 'yarn' ? 'yarn install --frozen-lockfile' : 'bun install';
      let scripts: Record<string, string> = {};
      try {
        scripts = JSON.parse(read('package.json')).scripts ?? {};
      } catch {}
      for (const [name, script] of [['Type check', 'typecheck'], ['Lint', 'lint'], ['Tests', 'test']] as const) if (scripts[script]) out.checks.push({ name, command: `${pm} run ${script}` });
    }
    const make = read('Makefile');
    for (const [name, target] of [['Lint', 'lint'], ['Tests', 'test']] as const) if (new RegExp(`^${target}:`, 'm').test(make) && !out.checks.some((c) => c.name === name)) out.checks.push({ name, command: `make ${target}` });
    if ((has('pyproject.toml') || has('pytest.ini') || has('setup.py')) && !out.checks.some((c) => c.name === 'Tests')) out.checks.push({ name: 'Tests', command: 'python -m pytest -q' });
    if (has('Cargo.toml')) out.checks.push({ name: 'Rust tests', command: 'cargo test --quiet' });
    if (has('go.mod')) out.checks.push({ name: 'Go tests', command: 'go test ./...' });
    if (has('pubspec.yaml')) {
      // Flutter when it depends on the Flutter SDK, else plain Dart
      const tool = /^\s*flutter:\s*\n\s*sdk:\s*flutter/m.test(read('pubspec.yaml')) ? 'flutter' : 'dart';
      out.setup ??= `${tool} pub get`;
      out.checks.push({ name: 'Analyze', command: `${tool} analyze` });
      if (has('test')) out.checks.push({ name: 'Tests', command: `${tool} test` });
    }
    return out;
  }

  /** Auto mode: the agents working here run what they ask for without asking, but for what the command guard stops. */
  setAuto(id: string, on: boolean): Entity {
    const w = this.get(id);
    return this.d.store.write('workspaces', w.id, { ...w.props, auto: on }, w.body ?? null, { kind: 'user' });
  }

  /** What the sandbox adds for this workspace's agents: domains they may reach, and folders outside it they may write. */
  setSandbox(id: string, domains: string[], folders: string[]): Entity {
    const w = this.get(id);
    const given = domains.map((x) => x.trim()).filter(Boolean);
    const bad = given.find((x) => !hostOf(x));
    if (bad) throw new WorkspaceError(`${bad} is not a domain or an IP address (use example.com, *.example.com for every name under it, or an address such as 100.64.0.5)`);
    const names = [...new Set(given.map((x) => hostOf(x)!))];
    const dirs = [...new Set(folders.map((f) => f.trim()).filter(Boolean).map(expand))];
    for (const dir of dirs) {
      if (dir === '/' || dir === resolve(homedir())) throw new WorkspaceError('a folder of its own, not / or your home folder');
      if (!existsSync(dir) || !statSync(dir).isDirectory()) throw new WorkspaceError(`${dir} is not a folder on the computer Drydock runs on`);
    }
    return this.d.store.write('workspaces', w.id, { ...w.props, sandboxDomains: names, sandboxFolders: dirs }, w.body ?? null, { kind: 'user' });
  }

  /** The Flutter version this workspace's agents run (toolchains.ts), or null to follow the project's pin and the one installed. */
  setFlutter(id: string, version: string | null): { setting: string | null } {
    const w = this.get(id);
    const v = version?.trim() || null;
    if (v && !FLUTTER_VERSION.test(v)) throw new WorkspaceError(`${v} is not a Flutter release: give one such as 3.44.9`);
    this.d.store.write('workspaces', w.id, { ...w.props, flutterVersion: v }, w.body ?? null, { kind: 'user' });
    return { setting: v };
  }

  /** The commands the command guard lets run here without asking (each a command's start). */
  setGuardAllow(id: string, allow: string[]): Entity {
    const w = this.get(id);
    const list = [...new Set(allow.map((a) => a.trim()).filter(Boolean))];
    return this.d.store.write('workspaces', w.id, { ...w.props, guardAllow: list }, w.body ?? null, { kind: 'user' });
  }

  /** The branch a workspace's cards land on, and how: squashed into one commit per card, or merged. */
  setGit(id: string, s: { target?: string; landing?: 'squash' | 'merge'; push?: boolean; approver?: 'reviewer' | 'you'; phaseBranches?: boolean }): FolderInfo {
    const w = this.get(id);
    const folder = w.props.folder;
    if (s.target !== undefined) {
      if (typeof folder !== 'string' || !isRepo(folder)) throw new WorkspaceError('this workspace has no git repository yet', 'conflict');
      if (!revOf(folder, s.target) || s.target.startsWith('-')) throw new WorkspaceError(`there is no branch ${s.target} in ${folder}`, 'not-found');
    }
    this.d.store.write('workspaces', w.id, { ...w.props, git: { ...((w.props.git as object) ?? {}), ...(s.target ? { target: s.target } : {}), ...(s.landing ? { landing: s.landing } : {}), ...(s.push !== undefined ? { push: s.push } : {}), ...(s.approver ? { approver: s.approver } : {}), ...(s.phaseBranches !== undefined ? { phaseBranches: s.phaseBranches } : {}) } }, w.body ?? null, { kind: 'user' });
    return this.folderInfo(id);
  }

  private asked = new Map<string, number>();
  /**
   * The workspace's default branch (its main branch, whatever it is called),
   * remembered so no push reaches it: GitHub's own answer, asked with the token,
   * or the remote's HEAD as git hears it. Asked again after ten minutes.
   */
  async learnDefault(id: string): Promise<string | null> {
    const info = this.folderInfo(id);
    if (!info.path || !info.git || !info.remote) return null;
    if (Date.now() - (this.asked.get(id) ?? 0) < 10 * 60_000) return null;
    this.asked.set(id, Date.now());
    let name: string | null = null;
    const gh = /github\.com[/:]([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/.exec(info.remote);
    const token = gh ? (this.d.githubToken?.() ?? null) : null;
    if (gh && token) {
      try {
        const r = await fetch(`https://api.github.com/repos/${gh[1]}/${gh[2]}`, { headers: { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28' }, signal: AbortSignal.timeout(10_000) });
        if (r.ok) name = String(((await r.json()) as { default_branch?: string }).default_branch ?? '') || null;
      } catch {
        // offline, or the token cannot read it: git's answer below
      }
    }
    name ??= await co.remoteDefault(info.path);
    if (name) co.rememberDefault(info.path, name);
    else this.asked.delete(id);
    return name;
  }

  /**
   * Push a branch of a workspace to its remote (origin), with the machine's own git
   * sign-in: for a package with the push capability, only where the workspace
   * allows pushing. Never forced: a remote that moved on refuses it.
   */
  async push(id: string, branch: string): Promise<{ remote: string; commit: string }> {
    const info = this.folderInfo(id);
    if (info.path && info.git) await this.learnDefault(id);
    if (!info.push) throw new WorkspaceError(`${this.get(id).props.name} does not allow pushing: turn it on in its Code tab`, 'forbidden');
    if (!info.git || !info.path || !info.remote) throw new WorkspaceError('this workspace has no remote to push to: set one in its Settings', 'conflict');
    const commit = revOf(info.path, branch);
    if (!commit || branch.startsWith('-')) throw new WorkspaceError(`there is no branch ${branch}`, 'not-found');
    if (co.isMainBranch(info.path, branch)) throw new WorkspaceError(co.neverMain(branch), 'forbidden');
    const r = attempt(info.path, ['push', '--porcelain', 'origin', `refs/heads/${branch}:refs/heads/${branch}`]);
    if (!r.ok) throw new WorkspaceError(`${branch} was not pushed: ${(r.err.split('\n').find((l) => /rejected|error|fatal/i.test(l)) ?? r.err.split('\n')[0]).trim()}`, 'conflict');
    // a phase's own branch, once pushed: a later phase can tell it was merged when the server deletes it
    const w = this.get(id);
    const phases = ((w.props.git as { phases?: Record<string, { branch: string; pushed?: boolean }> } | undefined)?.phases ?? {}) as Record<string, { branch: string; pushed?: boolean }>;
    const key = Object.keys(phases).find((k) => phases[k].branch === branch && !phases[k].pushed);
    if (key) this.d.store.write('workspaces', w.id, { ...w.props, git: { ...((w.props.git as object) ?? {}), phases: { ...phases, [key]: { ...phases[key], pushed: true } } } }, w.body ?? null, { kind: 'daemon' });
    return { remote: info.remote, commit };
  }

  // ── its files (read-only) ──

  /** A path inside the workspace's folder, or an error: nothing outside it is shown, through `..` or a link. (`exists` false: it may be gone, as a deleted file git still lists.) */
  private inFolder(id: string, path: string, exists = true): { folder: string; abs: string; rel: string } {
    const folder = this.get(id).props.folder;
    if (typeof folder !== 'string' || !existsSync(folder)) throw new WorkspaceError('this workspace has no folder on disk', 'not-found');
    const abs = resolve(folder, path.replace(/^\/+/, ''));
    if (!isInside(folder, abs)) throw new WorkspaceError('that is outside the workspace’s folder');
    if (exists && !existsSync(abs)) throw new WorkspaceError(`there is no ${path}`, 'not-found');
    return { folder, abs, rel: relative(folder, abs) };
  }

  // ── your folder, as git sees it (Code: Source control, go to file, search) ──

  /** The workspace's folder, which must be a git repository. */
  private checkout(id: string): string {
    const folder = this.get(id).props.folder;
    if (typeof folder !== 'string' || !existsSync(folder)) throw new WorkspaceError('this workspace has no folder on disk', 'not-found');
    if (!isRepo(folder)) throw new WorkspaceError('this workspace’s folder is not a git repository yet', 'conflict');
    return folder;
  }

  /** Paths for git: each checked to be inside the folder, relative to it. */
  private rels(id: string, paths: string[]): string[] {
    return paths.map((p) => this.inFolder(id, p, false).rel || '.');
  }

  findFiles(id: string): { files: string[]; truncated: boolean; git: boolean } {
    const { folder } = this.inFolder(id, '');
    return co.findFiles(folder, isRepo(folder));
  }

  search(id: string, query: string, matchCase: boolean, regex: boolean) {
    const { folder } = this.inFolder(id, '');
    if (!isRepo(folder)) return { git: false, results: [], truncated: false };
    return { git: true, ...checked(() => co.search(folder, query, matchCase, regex)) };
  }

  gitStatus(id: string): RepoStatus {
    const folder = this.inFolder(id, '').folder;
    if (!isRepo(folder)) return { git: false, branch: null, head: null, upstream: null, ahead: 0, behind: 0, remote: false, busy: null, staged: [], changes: [], untracked: [], conflicted: [], branches: [], remoteBranches: [], main: null, pushed: false, stashes: 0, truncated: false };
    return co.status(folder);
  }

  gitDiff(id: string, path: string, mode: 'staged' | 'unstaged' | 'untracked' | 'head' | 'commit', sha?: string) {
    const dir = this.checkout(id);
    const [rel] = this.rels(id, [path]);
    return checked(() => co.diff(dir, rel, mode, sha));
  }

  gitStage(id: string, paths: string[]): RepoStatus {
    const dir = this.checkout(id);
    checked(() => co.stage(dir, this.rels(id, paths)));
    return co.status(dir);
  }

  gitUnstage(id: string, paths: string[]): RepoStatus {
    const dir = this.checkout(id);
    checked(() => co.unstage(dir, this.rels(id, paths)));
    return co.status(dir);
  }

  gitDiscard(id: string, paths: string[]): RepoStatus {
    const dir = this.checkout(id);
    checked(() => co.discard(dir, this.rels(id, paths)));
    return co.status(dir);
  }

  gitCommit(id: string, message: string, all: boolean, amend = false): { commit: string; status: RepoStatus } {
    const dir = this.checkout(id);
    const commit = checked(() => co.commit(dir, message, all, amend));
    return { commit, status: co.status(dir) };
  }

  gitSwitch(id: string, branch: string, create: boolean, from?: string): RepoStatus {
    const dir = this.checkout(id);
    checked(() => co.switchTo(dir, branch, create, from));
    return co.status(dir);
  }

  gitRenameBranch(id: string, from: string, to: string): RepoStatus {
    const dir = this.checkout(id);
    if (this.openWork(dir, from)) throw new WorkspaceError(`${from} holds an agent’s work in progress: it keeps its name`, 'conflict');
    checked(() => co.renameBranch(dir, from, to));
    return co.status(dir);
  }

  gitDeleteBranch(id: string, branch: string, force: boolean): RepoStatus {
    const dir = this.checkout(id);
    if (this.openWork(dir, branch)) throw new WorkspaceError(`${branch} holds an agent’s work in progress: turn that down first`, 'conflict');
    checked(() => co.deleteBranch(dir, branch, force));
    return co.status(dir);
  }

  /** A branch an open change set (an agent's work, or a pull request in Drydock) is on. */
  private openWork(dir: string, branch: string): boolean {
    return this.d.store.index.list('changesets', 10_000, 0).some((c) => c.props.branch === branch && c.props.repo === dir && !['applied', 'rejected', 'reverted'].includes(String(c.props.status)));
  }

  gitMerge(id: string, from: string): { conflicts: string[]; status: RepoStatus } {
    const dir = this.checkout(id);
    const r = checked(() => co.merge(dir, from));
    return { ...r, status: co.status(dir) };
  }

  gitAbort(id: string): RepoStatus {
    const dir = this.checkout(id);
    checked(() => co.abort(dir));
    return co.status(dir);
  }

  gitContinue(id: string): RepoStatus {
    const dir = this.checkout(id);
    checked(() => co.conclude(dir));
    return co.status(dir);
  }

  gitUndoCommit(id: string): RepoStatus {
    const dir = this.checkout(id);
    checked(() => co.undoCommit(dir));
    return co.status(dir);
  }

  gitStashes(id: string): co.Stash[] {
    return co.stashes(this.checkout(id));
  }

  gitStash(id: string, message: string): RepoStatus {
    const dir = this.checkout(id);
    checked(() => co.stash(dir, message));
    return co.status(dir);
  }

  gitUnstash(id: string, index: number, pop: boolean): RepoStatus {
    const dir = this.checkout(id);
    checked(() => co.unstash(dir, index, pop));
    return co.status(dir);
  }

  gitDropStash(id: string, index: number): RepoStatus {
    const dir = this.checkout(id);
    checked(() => co.dropStash(dir, index));
    return co.status(dir);
  }

  private fetched = new Map<string, number>();
  /** Fetch from the remote; `ifStale`: only when the last fetch is over 3 minutes old (the Code tab opening). */
  async gitFetch(id: string, ifStale = false): Promise<RepoStatus> {
    const dir = this.checkout(id);
    if (ifStale && Date.now() - (this.fetched.get(id) ?? 0) < 3 * 60_000) return co.status(dir);
    this.fetched.set(id, Date.now());
    await this.learnDefault(id);
    await checkedAsync(() => co.fetch(dir));
    await this.catchUpMain(id).catch(() => {});
    return co.status(dir);
  }

  async gitPull(id: string, how: 'ff' | 'merge' | 'rebase' = 'ff'): Promise<RepoStatus> {
    const dir = this.checkout(id);
    await checkedAsync(() => co.pull(dir, how));
    return co.status(dir);
  }

  /** Sync, as an IDE does: pull, then push; on the main branch, pull only (Drydock never pushes to it). */
  async gitSync(id: string, how: 'ff' | 'merge' | 'rebase' = 'ff'): Promise<RepoStatus> {
    const dir = this.checkout(id);
    await this.learnDefault(id);
    let st = co.status(dir);
    if (st.upstream) {
      await checkedAsync(() => co.pull(dir, how));
      st = co.status(dir);
      if (st.busy) return st; // in conflict: resolve first
    }
    if (st.branch && !co.isMainBranch(dir, st.branch)) await checkedAsync(() => co.push(dir));
    return co.status(dir);
  }

  /**
   * The main branch here brought up to what the remote has, fast-forward only:
   * moved without touching your files when it is not checked out, or pulled when
   * it is checked out and nothing is changed. Never a merge; nothing is pushed.
   */
  async catchUpMain(id: string): Promise<boolean> {
    const info = this.folderInfo(id);
    if (!info.path || !info.git || !info.remote) return false;
    const dir = info.path;
    const main = co.mainOf(dir);
    if (!main) return false;
    const there = `refs/remotes/origin/${main}`;
    if (!co.g(dir, ['rev-parse', '--verify', '-q', there]).ok || !co.g(dir, ['rev-parse', '--verify', '-q', `refs/heads/${main}`]).ok) return false;
    const [here, theirs] = [co.g(dir, ['rev-parse', `refs/heads/${main}`]).out.trim(), co.g(dir, ['rev-parse', there]).out.trim()];
    if (here === theirs || !co.g(dir, ['merge-base', '--is-ancestor', here, theirs]).ok) return false;
    const st = co.status(dir);
    if (st.branch === main) {
      if (st.busy || st.staged.length || st.changes.length || st.conflicted.length) return false;
      return co.g(dir, ['merge', '-q', '--ff-only', there]).ok;
    }
    // not checked out: the ref moves, only if it is still where it was
    return co.g(dir, ['update-ref', `refs/heads/${main}`, theirs, here]).ok;
  }

  async gitPush(id: string): Promise<RepoStatus> {
    const dir = this.checkout(id);
    await this.learnDefault(id);
    await checkedAsync(() => co.push(dir));
    return co.status(dir);
  }

  gitLog(id: string, ref: string | undefined, limit: number, skip: number) {
    const dir = this.checkout(id);
    return checked(() => co.log(dir, ref ?? 'HEAD', limit, skip, (card) => this.d.scopes().title(card)));
  }

  gitShow(id: string, sha: string): CommitDetail {
    const dir = this.checkout(id);
    return checked(() => co.show(dir, sha, (card) => this.d.scopes().title(card)));
  }

  files(id: string, path: string): { path: string; entries: FileEntry[] } {
    const { folder, abs, rel } = this.inFolder(id, path);
    if (!statSync(abs).isDirectory()) throw new WorkspaceError(`${path} is not a folder`);
    const entries: FileEntry[] = [];
    for (const d of readdirSync(abs, { withFileTypes: true })) {
      if (d.name === '.git' || d.name === '.DS_Store') continue;
      const p = rel ? `${rel}/${d.name}` : d.name;
      let dir = d.isDirectory();
      let size: number | undefined;
      try {
        const st = statSync(join(abs, d.name));
        dir = st.isDirectory();
        if (!dir) size = st.size;
      } catch {
        continue; // a broken link
      }
      entries.push({ name: d.name, path: p, dir, ignored: d.name === '.drydock', ...(size !== undefined ? { size } : {}) });
    }
    // what git ignores shows dimmed, as in an editor
    if (isRepo(folder) && entries.length) {
      const out = spawnSync('git', ['check-ignore', '--stdin'], { cwd: folder, input: entries.map((e) => e.path).join('\n'), encoding: 'utf8' });
      const ignored = new Set((out.stdout ?? '').split('\n').filter(Boolean));
      for (const e of entries) if (ignored.has(e.path)) e.ignored = true;
    }
    entries.sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
    return { path: rel, entries };
  }

  readFile(id: string, path: string): FileContent {
    const { abs, rel } = this.inFolder(id, path);
    const st = statSync(abs);
    if (st.isDirectory()) throw new WorkspaceError(`${path} is a folder`);
    if (st.size > 1_000_000) return { path: rel, size: st.size, text: null, binary: false, tooBig: true };
    const buf = readFileSync(abs);
    // a NUL byte in the first 8 KB: binary, as git decides
    const binary = buf.subarray(0, 8000).includes(0);
    return { path: rel, size: st.size, text: binary ? null : buf.toString('utf8'), binary, tooBig: false };
  }

  // ── the workspace itself ──

  // ── where workspaces go ──

  setup(): SetupStatus {
    const home = homedir();
    const projects = join(home, 'Projects');
    return { projects: this.d.projects(), suggested: existsSync(projects) ? projects : join(home, 'Drydock Projects') };
  }

  /** Choose this machine's workspaces folder: made if it is not there; not /, your home folder, or inside the library. */
  setProjects(p: string): SetupStatus {
    const path = this.checkPath(p.trim());
    if (existsSync(path) && !statSync(path).isDirectory()) throw new WorkspaceError(`${path} is a file, not a folder`);
    const repo = repoAbove(path);
    if (repo) throw new WorkspaceError(`${repo} is a git repository: put the workspaces folder outside any project`, 'conflict');
    mkdirSync(path, { recursive: true });
    this.d.setProjects(path);
    return this.setup();
  }

  /** Where a new workspace's folder would be made: in the workspaces folder, named after it (or the repository), free. */
  planFolder(name: string, folderName?: string, url?: string): PlannedFolder {
    const projects = this.d.projects();
    const base = folderNameOf(folderName || (url ? repoNameOf(url) : '') || name);
    if (!projects) return { projects: null, folderName: base, path: null };
    let n = base;
    for (let i = 2; existsSync(join(projects, n)); i++) n = `${base}-${i}`;
    return { projects, folderName: n, path: join(projects, n) };
  }

  /** A choice with its path: given, or made in the workspaces folder. */
  private place(choice: FolderChoice, name: string): FolderChoice & { path: string } {
    if (choice.path) return choice as FolderChoice & { path: string };
    const planned = this.planFolder(name, choice.mode === 'existing' ? undefined : choice.folderName, choice.mode === 'clone' ? choice.url : undefined);
    if (!planned.path) throw new WorkspaceError('choose where workspaces go first (the workspaces folder, at onboarding or in Settings › Storage and backup)', 'conflict');
    // (a name already taken there gets -2, -3: the form shows the path before it starts)
    return { ...choice, path: planned.path };
  }

  async create(input: { name: string; description?: string; folder?: FolderChoice; git: boolean; pm?: boolean; context?: string }, caller: Caller): Promise<Entity> {
    if (input.folder) input = { ...input, folder: this.place(input.folder, input.name) };
    if (input.folder) this.checkPath(input.folder.path!);
    const draft: WorkspaceDraft = { name: input.name.trim(), ...(input.description?.trim() ? { description: input.description.trim() } : {}), status: 'active', started: today(), ...(input.folder ? { folder: expand(input.folder.path!) } : {}) };
    const out = await this.d.bus.filter('workspace.create.before', { workspace: draft, caller });
    if ('veto' in out) throw new WorkspaceError(out.veto.message, 'vetoed');
    // a filter may change its fields, not where its folder is
    const { id: _ignored, folder: _f, ...fields } = out.value.workspace;
    let folder: string | null = null;
    if (input.folder) {
      // kept as the disk spells it (Projects and projects are one folder on a Mac)
      folder = onDisk(await this.prepare(input.folder));
      this.setupGit(folder, input.git);
    }
    const again = folder ? this.stamped(folder) : null;
    const id = again && !this.d.store.index.get('workspaces', again) ? again : newId();
    // a folder with work in it is discovered first; anything else starts with Kickoff
    const phase = this.d.pm().firstPhase(folder);
    // what a conversation already settled (a workspace the main agent proposed) goes to its PM
    const startedFrom = input.context?.trim();
    const saved = this.d.store.write('workspaces', id, { ...fields, name: fields.name || draft.name, status: fields.status ?? 'active', phase, ...(folder ? { folder } : {}), ...(startedFrom ? { startedFrom } : {}) }, null, caller);
    if (folder) {
      this.stamp(folder, id, String(saved.props.name));
      this.mount(id, folder);
      this.d.scopes().prune();
    }
    this.d.store.index.appendEvent('workspace.create.after', { workspace: draftOf(saved), caller });
    this.d.kick();
    if (input.pm !== false) {
      // its PM, who opens the first phase in the workspace's thread
      const pm = this.d.pm();
      try {
        pm.ensure(id);
        void pm.begin(id).catch((e) => this.d.log('the PM could not start', { workspace: id, error: String(e) }));
      } catch (e) {
        this.d.log('could not give the workspace its PM', { workspace: id, error: String(e) });
      }
    }
    return saved;
  }

  /** The user starts a workspace the main agent proposed, as they filled in its card. */
  async startProposed(postId: string, input: { name: string; description?: string; folder: FolderChoice; git: boolean }, caller: Caller): Promise<Entity> {
    const post = this.d.store.index.get('posts', postId);
    const card = post?.props.card as { kind?: string; data?: { status?: string; context?: string } } | undefined;
    if (!post || card?.kind !== 'new-workspace' || !card.data) throw new WorkspaceError('that is not a proposed workspace', 'not-found');
    if (card.data.status !== 'proposed') throw new WorkspaceError(`it was ${card.data.status} already`, 'conflict');
    const w = await this.create({ ...input, ...(card.data.context ? { context: card.data.context } : {}) }, caller);
    this.d.store.write('posts', post.id, { ...post.props, card: { ...card, data: { ...card.data, status: 'started', workspace: w.id } } }, null, DAEMON);
    return w;
  }

  declineProposed(postId: string): void {
    const post = this.d.store.index.get('posts', postId);
    const card = post?.props.card as { kind?: string; data?: { status?: string } } | undefined;
    if (!post || card?.kind !== 'new-workspace' || !card.data) throw new WorkspaceError('that is not a proposed workspace', 'not-found');
    if (card.data.status === 'proposed') this.d.store.write('posts', post.id, { ...post.props, card: { ...card, data: { ...card.data, status: 'declined' } } }, null, DAEMON);
  }

  update(id: string, patch: { name?: string; description?: string }, caller: Caller): Entity {
    const w = this.get(id);
    const saved = this.d.store.write('workspaces', id, { ...w.props, ...(patch.name ? { name: patch.name.trim() } : {}), ...(patch.description !== undefined ? { description: patch.description.trim() } : {}) }, null, caller);
    if (typeof saved.props.folder === 'string' && existsSync(saved.props.folder)) this.stamp(saved.props.folder, id, String(saved.props.name));
    return saved;
  }

  async archive(id: string, caller: Caller): Promise<Entity> {
    const w = this.get(id);
    const out = await this.d.bus.filter('workspace.archive.before', { workspace: draftOf(w), caller });
    if ('veto' in out) throw new WorkspaceError(out.veto.message, 'vetoed');
    const saved = this.d.store.write('workspaces', id, { ...w.props, status: 'archived' }, null, caller);
    this.d.store.index.appendEvent('workspace.archive.after', { workspace: draftOf(saved), caller });
    this.d.kick();
    return saved;
  }

  /**
   * Forget an archived workspace: its record, its PM and the team's
   * assignments go from Drydock (the team's agents stay: they are shared
   * with other workspaces); its folder stays on disk as it is (with its
   * .drydock/ records, unless it was Drydock that made the folder and it holds
   * nothing else). Agents never do this: it is the user's.
   */
  remove(id: string): { removed: true; folder: string | null } {
    const w = this.get(id);
    if (w.props.status !== 'archived') throw new WorkspaceError('archive the workspace first; only an archived one can be removed', 'conflict');
    const folder = typeof w.props.folder === 'string' ? w.props.folder : null;
    // its PM, and the PM's places on teams (kept in the folder, they would come back with it)
    for (const p of this.d.store.index.query('agent_profiles', { pm: id }, 10)) {
      for (const a of this.d.store.index.query('assignments', { profile: p.id }, 10_000)) this.d.store.delete(a, DAEMON);
      this.d.store.delete(p, DAEMON);
    }
    // what lives in its folder stays there (the index forgets it); what the library kept for it goes
    const kept: Entity[] = [];
    for (const c of this.d.store.index.collections()) {
      if (c.archived || c.name === 'notes' || LIBRARY_ONLY.has(c.name)) continue;
      for (const e of this.d.store.index.list(c.name, 100_000, 0)) if (!e.path.startsWith('@') && this.placeOf(c.name, e.props) === id) kept.push(e);
    }
    this.d.store.unmount(id);
    this.d.watcher()?.unwatchMount(id);
    for (const rel of this.d.store.index.paths().keys()) if (rel.startsWith(`@${id}/`)) this.d.store.forget(rel);
    for (const e of kept) this.d.store.delete(e, DAEMON);
    this.d.store.delete(w, DAEMON);
    return { removed: true, folder };
  }

  /** Give a workspace a folder, or point it at where its folder went. Its records move into the folder. */
  setFolder(id: string, path: string, create: boolean, caller: Caller): Entity {
    const w = this.get(id);
    const folder = this.checkPath(path);
    if (create) mkdirSync(folder, { recursive: true });
    if (!existsSync(folder)) throw new WorkspaceError(`there is no folder ${folder}`, 'not-found');
    const other = this.stamped(folder);
    if (other && other !== id && this.d.store.index.get('workspaces', other)) throw new WorkspaceError(`${folder} is already the folder of ${this.d.store.index.get('workspaces', other)!.props.name}`, 'conflict');
    const saved = this.d.store.write('workspaces', id, { ...w.props, folder }, null, caller);
    this.setupGit(folder, false);
    this.stamp(folder, id, String(saved.props.name));
    this.mount(id, folder);
    // what is still in the library (or the old folder's index entries) moves into the folder
    for (const c of this.d.store.index.collections()) {
      if (c.archived || c.name === 'notes' || LIBRARY_ONLY.has(c.name)) continue;
      for (const e of this.d.store.index.list(c.name, 100_000, 0)) {
        if (e.path.startsWith(`@${id}/`) || this.placeOf(c.name, e.props) !== id) continue;
        this.d.store.write(c.name, e.id, e.props, e.body, DAEMON);
      }
    }
    return saved;
  }

  setRemote(id: string, url: string): FolderInfo {
    const folder = this.get(id).props.folder;
    if (typeof folder !== 'string' || !existsSync(folder)) throw new WorkspaceError('this workspace has no folder yet', 'conflict');
    if (url.startsWith('-')) throw new WorkspaceError('that is not a git link');
    this.setupGit(folder, true);
    const has = (() => {
      try {
        git(folder, ['remote', 'get-url', 'origin']);
        return true;
      } catch {
        return false;
      }
    })();
    git(folder, ['remote', has ? 'set-url' : 'add', 'origin', url]);
    return this.folderInfo(id);
  }

  // ── before workspaces: projects ──

  /**
   * Projects were a package before 5 Nov 2026. Its records become workspaces
   * (same ids; a project's `repo` becomes its folder), scopes that named a
   * project name its workspace, Board is upgraded (it asks again for approval:
   * it now reads workspaces), and the Projects package is removed, its
   * collection archived.
   */
  async migrateProjects(): Promise<void> {
    const projects = this.d.store.schema('projects') && !this.d.store.index.collections().find((c) => c.name === 'projects')?.archived ? this.d.store.index.list('projects', 100_000, 0) : [];
    if (!projects.length && !this.d.manager().list().some((p) => p.name === 'projects')) return;
    this.d.log('moving projects to workspaces', { projects: projects.length });
    for (const p of projects) {
      if (this.d.store.index.get('workspaces', p.id)) continue;
      const { repo, ...props } = p.props;
      this.d.store.write('workspaces', p.id, { ...props, status: ['active', 'paused', 'archived'].includes(String(props.status)) ? props.status : 'active' }, null, DAEMON);
      if (typeof repo === 'string' && existsSync(repo)) this.setFolder(p.id, repo, false, DAEMON);
    }
    for (const c of SCOPED) {
      if (!this.d.store.schema(c)) continue;
      for (const e of this.d.store.index.list(c, 100_000, 0)) {
        const fix = (v: unknown) => (typeof v === 'string' && v.startsWith('projects/') ? `workspaces/${v.slice('projects/'.length)}` : v);
        const props: Record<string, unknown> = { ...e.props, scope: fix(e.props.scope) };
        if (c === 'changesets' && 'project' in props) {
          props.workspace = fix(props.project);
          delete props.project;
        }
        if (JSON.stringify(props) !== JSON.stringify(e.props)) this.d.store.write(c, e.id, props, e.body, DAEMON);
      }
    }
    const manager = this.d.manager();
    for (const p of manager.list()) {
      if (p.name === 'projects' || !p.requires.projects) continue;
      if (!String(p.source ?? '').startsWith('bundled:')) {
        this.d.log('a package still needs projects; upgrade it to use workspaces', { package: p.name });
        continue;
      }
      try {
        await manager.upgrade(p.name);
      } catch (e) {
        this.d.log('could not upgrade a bundled package to workspaces', { package: p.name, error: String(e) });
      }
    }
    if (manager.list().some((p) => p.name === 'projects')) {
      try {
        await manager.uninstall('projects');
      } catch (e) {
        this.d.log('could not remove the Projects package', { error: String(e) });
      }
    }
  }
}

// ── the folder browser (owner only) ──

export function listDirs(path?: string): { path: string; parent: string | null; home: string; dirs: DirEntry[]; repo: string | null; empty: boolean } {
  const home = resolve(homedir());
  const at = path ? expand(path) : home;
  if (!existsSync(at) || !statSync(at).isDirectory()) throw new WorkspaceError(`there is no folder ${at}`, 'not-found');
  const dirs: DirEntry[] = [];
  for (const d of readdirSync(at, { withFileTypes: true })) {
    if (d.name.startsWith('.') || !(d.isDirectory() || (d.isSymbolicLink() && statSafe(join(at, d.name))))) continue;
    const p = join(at, d.name);
    dirs.push({ name: d.name, path: p, git: existsSync(join(p, '.git')), workspace: existsSync(join(p, '.drydock', 'workspace.json')) });
    if (dirs.length >= 1000) break;
  }
  dirs.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
  const empty = !readdirSync(at).some((n) => n !== '.git' && n !== '.drydock' && n !== '.DS_Store');
  return { path: at, parent: dirname(at) === at ? null : dirname(at), home, dirs, repo: repoAbove(at), empty };
}

const statSafe = (p: string) => {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
};

export function makeDir(path: string): { path: string } {
  const at = expand(path);
  if (!isAbsolute(at)) throw new WorkspaceError('give the folder as a full path');
  mkdirSync(at, { recursive: true });
  return { path: at };
}

/** The git repository a folder is in (it or a folder above it), if any. */
function repoAbove(dir: string): string | null {
  for (let d = resolve(dir); ; d = dirname(d)) {
    if (existsSync(join(d, '.git'))) return d;
    if (dirname(d) === d || d === resolve(homedir())) return null;
  }
}

/**
 * The computer's own folder dialog, run by the daemon (which runs on that
 * computer as the user): a web page is never told a folder's path, so it
 * asks here. macOS: Finder's dialog through osascript (it has New Folder);
 * Linux: zenity or kdialog when installed. DRYDOCK_PICKER names a command
 * that prints the chosen path instead (tests).
 */
export async function pickFolder(prompt: string, start: string | undefined, env: NodeJS.ProcessEnv = process.env): Promise<{ supported: boolean; path: string | null }> {
  const from = start && existsSync(expand(start)) ? expand(start) : resolve(homedir());
  const quote = (s: string) => s.replace(/["\\]/g, '\\$&');
  let cmd: [string, string[]] | null = null;
  if (env.DRYDOCK_PICKER) cmd = [env.DRYDOCK_PICKER, [prompt, from]];
  else if (process.platform === 'darwin') cmd = ['osascript', ['-e', 'activate', '-e', `POSIX path of (choose folder with prompt "${quote(prompt)}" default location (POSIX file "${quote(from)}"))`]];
  else if (process.platform === 'linux' && which('zenity')) cmd = ['zenity', ['--file-selection', '--directory', `--title=${prompt}`, `--filename=${from}/`]];
  else if (process.platform === 'linux' && which('kdialog')) cmd = ['kdialog', ['--getexistingdirectory', from, '--title', prompt]];
  if (!cmd) return { supported: false, path: null };
  try {
    const { stdout } = await run(cmd[0], cmd[1], { timeout: 15 * 60_000, env });
    const path = stdout.trim().replace(/\/$/, '');
    return { supported: true, path: path || null };
  } catch {
    // cancelled (osascript: error -128; zenity and kdialog exit 1)
    return { supported: true, path: null };
  }
}

function which(bin: string): boolean {
  return (process.env.PATH ?? '').split(':').some((d) => d && existsSync(join(d, bin)));
}
