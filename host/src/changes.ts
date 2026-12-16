// Changes held for review. An agent working on a card changes nothing live:
//   - code: the card's workspace folder is a git repository; the card gets its own
//     branch, from the workspace's target branch, in its own worktree
//     (<library>/data/worktrees/<scope>), landed on the target only when the user
//     approves: squashed or merged, without touching the user's working tree
//     (git.ts land);
//   - notes and records: by the collection's review rule (the package's, else
//     the core's: a new note is made at once, with undo; edits and deletions are
//     held), a held change is kept beside the live version until approved.
// The worker submits; the card's reviewer agent looks first; then the user, by
// the unit the package chose: the card, or every card of its phase together.
// A comment goes back to the same worker (the lead is told), and the next
// version shows what changed since the comment. Approving can be undone.
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import { CHANGESETS_SCHEMA, type CardRole, type Caller, type ChangeItem, type ChangeProgress, type ChecksRun, type ChecksSettings, type Entity } from '@drydock/sdk';
import { newId } from './files.js';
import { mainOf } from './checkout.js';
import { attempt, behind, conflicts, defaultTarget, GitError, identityOf, land, removeWorktree, revOf, run, unland, type Who } from './git.js';
import type { CardSize, Home } from './home.js';
import type { Packages } from './packages.js';
import type { Scopes } from './scopes.js';
import type { Store } from './store.js';

export class ChangeError extends Error {
  constructor(
    message: string,
    readonly kind: 'invalid' | 'not-found' | 'forbidden' | 'conflict' = 'invalid',
  ) {
    super(message);
  }
}

interface Held {
  collection: string;
  id: string;
  op: 'save' | 'delete';
  props: Record<string, unknown>;
  body: string | null;
}
interface Version {
  version: number;
  commit: string | null;
  summary: string;
  at: string;
}
interface Comment {
  at: string;
  text: string;
  anchor: string | null;
  version: number;
}
interface Undo {
  /** the commit that landed it on the target (before 16 Nov 2026: a merge made in the folder) */
  merge: string | null;
  target?: string;
  records: { collection: string; id: string; props: Record<string, unknown> | null; body: string | null }[];
}

/** A workspace's git settings (workspaces.setGit): the branch cards land on, and how. */
/** A phase's own branch, kept on its workspace: where it started (its pull request goes there), and whether it was pushed. */
export interface PhaseBranch {
  branch: string;
  from: string;
  name: string;
  at: string;
  pushed?: boolean;
}

export interface GitSettings {
  target?: string;
  landing?: 'squash' | 'merge';
  /** who approves agents' work once it is reviewed: the reviewer agent (it lands then, the default) or the user */
  approver?: 'reviewer' | 'you';
  checks?: ChecksSettings;
}

// a check runs at most this long; what it printed is kept to this many characters (its end)
const CHECK_MS = Number(process.env.DRYDOCK_CHECK_MS ?? 10 * 60_000);
const CHECK_OUTPUT = 4000;

/** Run a shell command in a folder: whether it passed, how long it took, and the end of what it printed. */
function sh(command: string, cwd: string): Promise<{ ok: boolean; ms: number; output: string }> {
  const started = Date.now();
  return new Promise((done) => {
    let out = '';
    const child = spawn('sh', ['-c', command], { cwd, env: { ...process.env, CI: '1', GIT_TERMINAL_PROMPT: '0' }, stdio: ['ignore', 'pipe', 'pipe'] });
    const keep = (b: Buffer) => (out = (out + b.toString()).slice(-CHECK_OUTPUT * 2));
    child.stdout.on('data', keep);
    child.stderr.on('data', keep);
    const timer = setTimeout(() => {
      out += `\n(stopped after ${Math.round(CHECK_MS / 60_000)} min)`;
      child.kill('SIGKILL');
    }, CHECK_MS);
    child.on('error', (e) => (clearTimeout(timer), done({ ok: false, ms: Date.now() - started, output: String(e.message) })));
    child.on('close', (code) => (clearTimeout(timer), done({ ok: code === 0, ms: Date.now() - started, output: out.slice(-CHECK_OUTPUT).trim() })));
  });
}

// closed change sets keep their branch this long, then housekeeping deletes it
const KEEP_BRANCH_MS = 7 * 24 * 3600_000;

const MEDIA = /\.(png|jpe?g|gif|webp|svg|ico|bmp|avif|mp4|mov|webm|mp3|wav|pdf)$/i;
const MIME: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.avif': 'image/avif', '.pdf': 'application/pdf' };

const git = (dir: string, args: string[]) => run(dir, args);

export interface ChangesDeps {
  store: Store;
  packages: Packages;
  scopes: () => Scopes;
  home: () => Home;
  log: (msg: string, data?: object) => void;
  /** the checks a workspace's project suggests (package.json scripts, Makefile, Flutter…) */
  suggestChecks?: (workspace: string) => ChecksSettings;
}

/** Files whose change is never reviewed lightly: dependencies, CI, containers, migrations, secrets, sign-in and permissions. */
const SENSITIVE = /(^|\/)(package(-lock)?\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?|Cargo\.(toml|lock)|go\.(mod|sum)|requirements[^/]*\.txt|pyproject\.toml|poetry\.lock|Gemfile(\.lock)?|Podfile(\.lock)?|pubspec\.(yaml|lock)|build\.gradle(\.kts)?|\.github\/|\.gitlab-ci|Dockerfile|docker-compose|migrations?\/|[^/]*\.sql$|\.env|[^/]*secret|[^/]*auth|[^/]*permission|[^/]*sandbox|[^/]*\.entitlements$)/i;

export class Changes {
  constructor(private d: ChangesDeps) {
    if ((d.store.schema('changesets')?.version ?? 0) < CHANGESETS_SCHEMA.version) d.store.defineCollection(CHANGESETS_SCHEMA);
    // a card done or gone, or the last run on it ended: a change set nothing was submitted to may go (after the write that told us)
    d.store.onChange((c) => {
      if (c.collection === 'changesets' || c.collection === 'posts') return;
      const scope = c.collection === 'sessions' ? this.d.store.index.get('sessions', c.id)?.props.scope : `${c.collection}/${c.id}`;
      if (typeof scope === 'string' && scope !== 'home' && !scope.startsWith('workspaces/')) setImmediate(() => {
        try {
          this.finished(scope);
        } catch (e) {
          this.d.log('could not tidy a finished change set', { scope, error: String(e) });
        }
      });
    });
  }

  /**
   * A change set opens when an agent first works on a card (for the card's
   * worktree and branch), and holds nothing until the first submission. When the
   * card is done, or gone, before anything was submitted, nothing ever will be:
   * that change set goes, with its worktree, and with its branch when the branch
   * has no commits of its own (one that has is kept, for the user to look at).
   * Without this they stayed "open" in Code forever. Returns the ids that went.
   */
  finished(scope?: string): string[] {
    const sets = (scope ? this.d.store.index.query('changesets', { scope }, 50) : this.d.store.index.list('changesets', 10_000, 0)).filter((cs) => !cs.props.pr && cs.props.status === 'open' && !Number(cs.props.version) && !((cs.props.held as Held[] | undefined) ?? []).length);
    if (!sets.length) return [];
    const live = new Set(this.d.store.index.list('sessions', 1000, 0).filter((s) => ['starting', 'running', 'waiting'].includes(String(s.props.status))).map((s) => String(s.props.scope)));
    const gone: string[] = [];
    for (const cs of sets) {
      const sc = String(cs.props.scope);
      const rec = this.record(sc);
      if ((rec && rec.props.lane !== 'done') || live.has(sc)) continue;
      const repo = cs.props.repo as string | undefined;
      // its folder is not there now (a drive not plugged in, a folder moved): its cards are not gone, they cannot be seen
      if (repo && !existsSync(repo)) continue;
      // edits an agent left in the worktree without committing are work: it stays, for the user to see in Code
      const tree = this.worktree(cs);
      if (repo && tree && attempt(tree, ['status', '--porcelain']).out.trim()) continue;
      if (repo) {
        const branch = cs.props.branch ? String(cs.props.branch) : null;
        const own = branch && cs.props.base ? Number(attempt(repo, ['rev-list', '--count', `${cs.props.base}..${branch}`]).out || 0) : 0;
        removeWorktree(repo, this.worktree(cs), branch && !own ? branch : null);
      }
      this.d.store.delete(cs, { kind: 'daemon' });
      gone.push(cs.id);
    }
    if (gone.length) this.d.log('closed change sets nothing was submitted to', { ids: gone });
    return gone;
  }

  private sessionOf(caller: Caller): Entity | null {
    const m = caller.kind === 'agent' ? /^session:(.+)$/.exec(caller.id) : null;
    return m ? (this.d.store.index.get('sessions', m[1]) ?? null) : null;
  }

  private rule(collection: string, op: 'create' | 'edit' | 'delete'): 'auto' | 'review' {
    for (const p of this.d.packages.list()) {
      const r = this.d.packages.active(p.name)?.manifest.provides.review.find((x) => x.collection === collection);
      if (r) return r[op];
    }
    if (collection === 'notes') return op === 'create' ? 'auto' : 'review';
    return op === 'delete' ? 'review' : 'auto';
  }

  private record(scope: string): Entity | null {
    const i = scope.indexOf('/');
    return i > 0 ? (this.d.store.index.get(scope.slice(0, i), scope.slice(i + 1)) ?? null) : null;
  }

  /** A scope's workspace folder, when it has one and it is there. */
  private folderOf(scope: string): string | null {
    const ws = this.d.scopes().workspaceOf(scope);
    const folder = ws ? this.d.store.index.get('workspaces', ws)?.props.folder : null;
    return typeof folder === 'string' && existsSync(folder) ? folder : null;
  }

  /** The repository code for a scope lives in: its workspace's folder, when that is a git repository. */
  private repoOf(scope: string): string | null {
    const folder = this.folderOf(scope);
    return folder && existsSync(join(folder, '.git')) ? folder : null;
  }

  /** The scope's change set: the open one, else a new one. */
  private open(scope: string, worker: string | null): Entity {
    // (a pull request the user started is never where an agent's work goes)
    const live = this.d.store.index.query('changesets', { scope }, 50).find((c) => !c.props.pr && !['applied', 'rejected', 'reverted'].includes(String(c.props.status)));
    if (live) return live;
    const ws = this.d.scopes().workspaceOf(scope);
    const id = newId();
    return this.d.store.write('changesets', id, { scope, ...(ws ? { workspace: `workspaces/${ws}` } : {}), status: 'open', version: 0, ...(worker ? { worker } : {}), held: [], items: [], versions: [], comments: [], openedAt: new Date().toISOString() }, null, { kind: 'daemon' });
  }

  private save(cs: Entity, patch: Record<string, unknown>): Entity {
    return this.d.store.write('changesets', cs.id, { ...cs.props, ...patch }, null, { kind: 'daemon' });
  }

  /**
   * Where an agent on a scope works: in its workspace's folder; on a card in a
   * git workspace, the card's own worktree and branch. Null outside workspaces.
   */
  workdir(scope: string, worker: string): string | null {
    const folder = this.folderOf(scope);
    const repo = this.repoOf(scope);
    if (!folder || !repo || scope.startsWith('workspaces/')) return folder;
    const cs = this.open(scope, worker);
    const slug = scope.replace(/[^\w-]+/g, '-');
    const dir = join(this.d.store.lib.data, 'worktrees', slug);
    const branch = `drydock/${slug}`;
    if (!existsSync(dir)) {
      mkdirSync(join(this.d.store.lib.data, 'worktrees'), { recursive: true });
      // a repository with no commits yet (a new workspace's) has nothing to branch from: start it with an empty one
      try {
        git(repo, ['rev-parse', '--verify', '-q', 'HEAD']);
      } catch {
        git(repo, ['commit', '-q', '--allow-empty', '-m', 'Start']);
      }
      // from the branch it will land on, not whatever is checked out: its phase's own branch, where the workspace has one for each
      const target = this.phaseTarget(scope, repo) ?? this.targetOf(scope, repo);
      const base = String(cs.props.base ?? revOf(repo, target) ?? git(repo, ['rev-parse', 'HEAD']));
      const exists = git(repo, ['branch', '--list', branch]);
      git(repo, exists ? ['worktree', 'add', dir, branch] : ['worktree', 'add', '-b', branch, dir, base]);
      this.save(cs, { repo, branch, base, target, worker });
    } else {
      // a worktree whose link to the repository was lost (pruned when another card landed): linked again before anyone works in it
      attempt(repo, ['worktree', 'repair', dir]);
    }
    // locked: `git worktree prune` (each landing runs one) leaves it alone; removeWorktree unlocks it
    attempt(repo, ['worktree', 'lock', '--reason', 'Drydock: a card is worked on here', dir]);
    return dir;
  }

  /** A scope's workspace and its git settings. */
  private workspaceOf(scope: string): Entity | null {
    const ws = this.d.scopes().workspaceOf(scope);
    return ws ? (this.d.store.index.get('workspaces', ws) ?? null) : null;
  }

  /** The branch a scope's cards land on: the workspace's, else set now from the repository (and kept, so it stays the same). */
  private targetOf(scope: string, repo: string): string {
    const ws = this.workspaceOf(scope);
    const set = (ws?.props.git as GitSettings | undefined)?.target;
    if (set) return set;
    const target = defaultTarget(repo);
    if (ws) this.d.store.write('workspaces', ws.id, { ...ws.props, git: { ...((ws.props.git as GitSettings) ?? {}), target } }, ws.body ?? null, { kind: 'daemon' });
    return target;
  }

  /**
   * A phase's own branch (phases/<name>), where the workspace works on a branch for
   * each phase: made when its first card starts, from the last phase's branch while
   * that one is not merged yet (stacked, so work does not wait on a merge), else
   * from the main branch as the remote has it. Kept on the workspace (git.phases),
   * with the branch it started from: its pull request goes there. A phase whose
   * cards already have a target keeps it. Null: no phase, or not this workspace.
   */
  private phaseTarget(scope: string, repo: string): string | null {
    const ws = this.workspaceOf(scope);
    const rec = this.record(scope);
    const field = rec ? this.phaseField(rec.collection) : null;
    const phase = rec && field && typeof rec.props[field] === 'string' ? String(rec.props[field]) : null;
    if (!ws || !phase) return null;
    const settings = (ws.props.git ?? {}) as GitSettings & { phaseBranches?: boolean; phases?: Record<string, PhaseBranch> };
    const remote = attempt(repo, ['remote', 'get-url', 'origin']).ok;
    if (!(settings.phaseBranches ?? remote)) return null;
    const phases = settings.phases ?? {};
    if (phases[phase] && revOf(repo, phases[phase].branch)) return phases[phase].branch;
    // a card of the phase already on its way keeps the phase where it began (before the setting was on, say)
    const siblings = new Set(this.phaseRecords(scope, rec!.collection, field!, phase).map((r) => `${r.collection}/${r.id}`));
    siblings.delete(scope);
    const begun = this.d.store.index.list('changesets', 10_000, 0).find((c) => siblings.has(String(c.props.scope)) && typeof c.props.target === 'string');
    if (begun) return String(begun.props.target);
    const label = String(this.d.store.index.get('phases', phase)?.props.name ?? phase);
    const slug = label.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'phase';
    let branch = `phases/${slug}`;
    for (let n = 2; revOf(repo, branch); n++) branch = `phases/${slug}-${n}`;
    const main = mainOf(repo) ?? this.targetOf(scope, repo);
    // the last phase still open: its branch exists and is not in the main branch yet (nor deleted on the server after it was pushed, as a merge on GitHub can)
    const open = Object.values(phases)
      .filter((p) => p.branch !== branch && revOf(repo, p.branch))
      .sort((a, b) => b.at.localeCompare(a.at))
      .find((p) => {
        const there = `refs/remotes/origin/${main}`;
        const into = attempt(repo, ['rev-parse', '--verify', '-q', there]).ok ? there : main;
        if (attempt(repo, ['merge-base', '--is-ancestor', p.branch, into]).ok) return false;
        return !(p.pushed && !attempt(repo, ['rev-parse', '--verify', '-q', `refs/remotes/origin/${p.branch}`]).ok);
      });
    const fromRef = open ? open.branch : attempt(repo, ['rev-parse', '--verify', '-q', `refs/remotes/origin/${main}`]).ok ? `origin/${main}` : main;
    const r = attempt(repo, ['branch', '--no-track', branch, fromRef]);
    if (!r.ok) return null;
    const fresh = this.d.store.index.get('workspaces', ws.id) ?? ws;
    const git = (fresh.props.git ?? {}) as Record<string, unknown>;
    this.d.store.write('workspaces', ws.id, { ...fresh.props, git: { ...git, phases: { ...((git.phases as object) ?? {}), [phase]: { branch, from: open ? open.branch : main, name: label, at: new Date().toISOString() } } } }, fresh.body ?? null, { kind: 'daemon' });
    this.d.home().post(`workspaces/${ws.id}`, { author: 'daemon', authorName: 'Drydock', kind: 'line', text: `${label}: its cards land on a branch of its own, ${branch} (from ${open ? open.branch : main})` });
    return branch;
  }

  /** Who an agent is in git: its name, marked as Drydock's, at an address that names it. */
  private agentWho(profile: string): Who {
    const name = this.name(profile);
    return { name: `${name} (Drydock)`, email: `agent+${name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'agent'}@drydock.local` };
  }

  /** An agent on a scope saves or deletes: held when the rule says review (the would-be entity is returned), else null (go on as usual). */
  hold(caller: Caller, op: 'save' | 'delete', collection: string, id: string, props: Record<string, unknown>, body: string | null | undefined): Entity | null {
    const s = this.sessionOf(caller);
    const scope = s?.props.scope;
    if (typeof scope !== 'string' || scope === 'home') return null;
    const live = this.d.store.index.get(collection, id);
    const rule = this.rule(collection, op === 'delete' ? 'delete' : live ? 'edit' : 'create');
    if (rule === 'auto') return null;
    const cs = this.open(scope, String(s!.props.profile ?? ''));
    const held = ((cs.props.held as Held[]) ?? []).filter((h) => !(h.collection === collection && h.id === id));
    held.push({ collection, id, op, props, body: body ?? null });
    this.save(cs, { held });
    return { id, type: collection === 'notes' ? 'note' : 'record', collection, path: `held/${collection}/${id}`, props, body: body ?? null, links: [], updatedAt: Date.now(), hash: 'held' } as Entity;
  }

  /** An agent made a note at once (no review): say so where it works, with undo. */
  added(caller: Caller, collection: string, id: string, existed: boolean): void {
    const s = this.sessionOf(caller);
    if (!s?.props.profile || existed || collection !== 'notes' || this.rule(collection, 'create') !== 'auto') return;
    const name = this.name(String(s.props.profile));
    this.d.home().post(String(s.props.scope ?? 'home'), { author: `agent:${s.props.profile}`, authorName: name, kind: 'card', summary: `${name} added the note ${id}`, card: { package: null, kind: 'applied', data: { collection, id } }, session: s.id });
  }

  // ── the worker submits, the reviewer looks ──

  private worktree(cs: Entity): string | null {
    const dir = typeof cs.props.worktree === 'string' ? cs.props.worktree : join(this.d.store.lib.data, 'worktrees', String(cs.props.scope).replace(/[^\w-]+/g, '-'));
    return cs.props.repo && existsSync(dir) ? dir : null;
  }

  private gather(cs: Entity, head: string | null): ChangeItem[] {
    const items: ChangeItem[] = [];
    const repo = cs.props.repo as string | undefined;
    if (repo && head && cs.props.base) {
      const status = new Map(git(repo, ['diff', '--name-status', `${cs.props.base}..${head}`]).split('\n').filter(Boolean).map((l) => { const [st, ...p] = l.split('\t'); return [p.at(-1)!, st[0]]; }));
      for (const line of git(repo, ['diff', '--numstat', `${cs.props.base}..${head}`]).split('\n').filter(Boolean)) {
        const [a, del, path] = line.split('\t');
        const st = status.get(path);
        items.push({ kind: MEDIA.test(path) || a === '-' ? 'media' : 'code', path, op: st === 'A' ? 'add' : st === 'D' ? 'delete' : 'edit', additions: a === '-' ? null : Number(a), deletions: del === '-' ? null : Number(del) });
      }
    }
    for (const h of (cs.props.held as Held[]) ?? []) {
      const live = this.d.store.index.get(h.collection, h.id);
      items.push({ kind: h.collection === 'notes' ? 'note' : 'record', path: `${h.collection}/${h.id}`, op: h.op === 'delete' ? 'delete' : live ? 'edit' : 'add', additions: null, deletions: null });
    }
    return items;
  }

  submit(caller: Caller, summary: string): { id: string; version: number; status: string } {
    const s = this.sessionOf(caller);
    const scope = s?.props.scope;
    if (typeof scope !== 'string' || scope === 'home') throw new ChangeError('only an agent working on a card submits', 'forbidden');
    let cs = this.open(scope, String(s!.props.profile ?? ''));
    const dir = this.worktree(cs);
    let head: string | null = null;
    if (dir) {
      git(dir, ['add', '-A']);
      // the agent's own commit, saying which card and session it is for
      if (git(dir, ['status', '--porcelain'])) run(dir, ['commit', '-q', '-m', `v${Number(cs.props.version) + 1}: ${summary.split('\n')[0].slice(0, 70)}`, '-m', summary, '-m', `Drydock-Card: ${scope}\nDrydock-Session: ${s!.id}`], { author: this.agentWho(String(s!.props.profile)) });
      head = git(dir, ['rev-parse', 'HEAD']);
      // kept fresh: a branch behind its target is brought up to date; one that conflicts with it is refused, saying where
      const repo = String(cs.props.repo);
      const target = String(cs.props.target ?? this.targetOf(scope, repo));
      const files = conflicts(repo, target, head);
      if (files.length) {
        this.save(cs, { fresh: { target, behind: behind(repo, head, target), conflicts: files, at: new Date().toISOString() } });
        throw new ChangeError(`your branch conflicts with ${target} in ${files.join(', ')}: merge ${target} into it in your worktree (\`git merge ${target}\`), resolve the conflicts and commit, then submit again`, 'conflict');
      }
      if (behind(repo, head, target) > 0) {
        run(dir, ['merge', '-q', '--no-edit', target], { author: this.agentWho(String(s!.props.profile)) });
        head = git(dir, ['rev-parse', 'HEAD']);
      }
      // what the card changes is measured from where it meets its target now
      cs = this.save(cs, { base: git(repo, ['merge-base', target, head]), fresh: { target, behind: 0, conflicts: [], at: new Date().toISOString() } });
    }
    const items = this.gather(cs, head);
    if (!items.length) throw new ChangeError('there is nothing to submit: no code changed and no edits are held');
    const version = Number(cs.props.version) + 1;
    const scopes = this.d.scopes();
    const worker = String(s!.props.profile);
    const reviewer = this.reviewerOf(scope, worker);
    // the workspace's checks run first, on the code as submitted; then the reviewer, or the user
    const checks = dir ? this.checksOf(scope) : null;
    // a bug is fixed when its reproduction fails without the fix and passes with it: Drydock runs it both ways
    const repro = dir ? this.reproOf(scope) : null;
    if (repro === 'missing') throw new ChangeError('this card is a bug: reproduce it first. Write a test that fails because of the bug, record it with board.repro (the command, and the test files), fix the bug, then submit');
    const status = checks || repro ? 'checking' : reviewer ? 'in_review' : 'ready';
    cs = this.save(cs, { items, version, status, summary, worker, versions: [...((cs.props.versions as Version[]) ?? []), { version, commit: head, summary, at: new Date().toISOString() }], ...(checks ? { checks: { version, status: 'running', results: [], at: new Date().toISOString() } satisfies ChecksRun } : {}) });
    this.d.home().post(scope, { author: `agent:${worker}`, authorName: this.name(worker), kind: 'card', summary: `v${version}: ${summary.split('\n')[0]}`, card: { package: null, kind: 'change', data: { changeset: cs.id, version } }, follows: `changesets/${cs.id}`, session: s!.id });
    if (checks || repro) void this.runChecks(cs.id, dir!, version, checks ?? { setup: null, checks: [], gate: 'block' }, repro ? { ...repro, repo: String(cs.props.repo), target: String(cs.props.target ?? this.targetOf(scope, String(cs.props.repo))) } : null).catch((e) => this.d.log('checks failed to run', { changeset: cs.id, error: String(e) }));
    else this.route(cs);
    this.d.scopes().submitted(scope, worker, summary);
    return { id: cs.id, version, status };
  }

  /** A bug card's reproduction: its command and the test files it runs; 'missing' when the bug has none yet; null for other work. */
  private reproOf(scope: string): { command: string; files: string[] } | 'missing' | null {
    if (!scope.startsWith('cards/')) return null;
    const card = this.d.store.index.get('cards', scope.slice('cards/'.length));
    if (card?.props.kind !== 'bug') return null;
    const r = card.props.repro as { command?: unknown; files?: unknown } | undefined;
    return typeof r?.command === 'string' && r.command.trim() ? { command: r.command, files: Array.isArray(r.files) ? r.files.map(String) : [] } : 'missing';
  }

  /** The reproduction on the target branch, with the fix's test files: in a worktree of its own, set up as the checks are. */
  private async reproWithout(r: { command: string; files: string[]; repo: string; target: string }, fixed: string, setup: string | null): Promise<{ ok: boolean; ms: number; output: string }> {
    const tmp = mkdtempSync(join(tmpdir(), 'drydock-repro-'));
    try {
      git(r.repo, ['worktree', 'add', '-q', '--detach', tmp, r.target]);
      if (r.files.length) run(tmp, ['checkout', fixed, '--', ...r.files]);
      if (setup) {
        const s = await sh(setup, tmp);
        if (!s.ok) return { ...s, ok: true, output: `The setup failed on ${r.target}, so the reproduction couldn't run there:\n${s.output}` };
      }
      return await sh(r.command, tmp);
    } catch (e) {
      return { ok: true, ms: 0, output: `The reproduction couldn't be put on ${r.target}: ${(e as Error).message}` };
    } finally {
      try {
        git(r.repo, ['worktree', 'remove', '--force', tmp]);
      } catch {
        // gone already
      }
      try {
        rmSync(tmp, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
      } catch {
        // something still writes there; the folder stays, Drydock does not stop
      }
    }
  }

  /**
   * Who reviews a scope's work: a reviewer or senior on the card, else the nearest one above it (the
   * workspace's team), else its lead; never the worker. One from above is put on the card as its
   * reviewer when `assign` (an agent runs only where it is assigned). Null: it goes to the user.
   */
  reviewerOf(scope: string, worker: string, assign = false): string | null {
    const scopes = this.d.scopes();
    const chain = [scope, ...scopes.chain(scope)].filter((s) => s !== 'home');
    const pick = (roles: string[]) => {
      for (const s of chain) {
        const a = scopes.assignmentsOf(s).find((x) => roles.includes(String(x.props.role)) && x.props.profile !== worker);
        if (a) return { profile: String(a.props.profile), at: s };
      }
      return null;
    };
    // a reviewer first, anywhere up the chain: the architect (a senior) reviews code only when the team has no reviewer
    const r = pick(['reviewer']) ?? pick(['senior']) ?? pick(['lead']);
    if (!r) return null;
    if (assign && r.at !== scope) {
      try {
        scopes.assign(scope, r.profile, 'reviewer');
      } catch (e) {
        this.d.log('could not put the reviewer on the card', { scope, error: String(e) });
        return null;
      }
    }
    return r.profile;
  }

  /**
   * The size and role a card's run is chosen a model for (Settings › AI accounts › Card work; agents.ts cardModel).
   * A reviewer reads a small card (XS, S) at its size, unless the diff is over 50 lines or 3 files, or touches
   * dependencies, CI, migrations, secrets, auth or permissions: then as an M. A developer whose change was sent back
   * twice or more moves up a size (an M to L): the cheaper model has not managed it. Null: not a card.
   */
  cardWork(scope: string, reviewer: boolean): { size: CardSize; role: CardRole } | null {
    const card = this.record(scope);
    if (!card || card.collection !== 'cards') return null;
    const given = String(card.props.size ?? (card.props.adhoc ? 'S' : 'M'));
    const size: CardSize = (['XS', 'S', 'M', 'L'] as const).find((x) => x === given) ?? 'M';
    const sets = this.d.store.index.query('changesets', { scope }, 50);
    if (reviewer) {
      if (size !== 'XS' && size !== 'S') return { size, role: 'reviewer' };
      const cs = sets.find((c) => ['checking', 'in_review'].includes(String(c.props.status)));
      const code = ((cs?.props.items as ChangeItem[] | undefined) ?? []).filter((i) => i.kind === 'code');
      const lines = code.reduce((n, i) => n + (i.additions ?? 0) + (i.deletions ?? 0), 0);
      const raise = code.length > 3 || lines > 50 || code.some((i) => SENSITIVE.test(String(i.path ?? '')));
      return { size: raise ? 'M' : size, role: 'reviewer' };
    }
    const open = sets.find((c) => !['applied', 'rejected', 'reverted'].includes(String(c.props.status)));
    const sentBack = Math.max(0, (((open?.props.versions as unknown[]) ?? []).length) - 1);
    const up: Record<CardSize, CardSize> = { XS: 'S', S: 'M', M: 'L', L: 'L' };
    return { size: sentBack >= 2 ? up[size] : size, role: 'developer' };
  }

  /** Who approves reviewed work in a scope's workspace: the reviewer agent (the default) or the user. */
  approverOf(scope: string): 'reviewer' | 'you' {
    return (this.workspaceOf(scope)?.props.git as GitSettings | undefined)?.approver === 'you' ? 'you' : 'reviewer';
  }

  /**
   * The workspace's checks, when it has any. The first time a change is checked in a workspace that never chose, the checks
   * the project suggests are saved and used (the user said they are safe to run on their own, 9 Dec 2026), and its chat says so once.
   */
  private checksOf(scope: string): ChecksSettings | null {
    const ws = this.workspaceOf(scope);
    if (ws && (ws.props.git as GitSettings | undefined)?.checks === undefined && this.d.suggestChecks) {
      try {
        const s = this.d.suggestChecks(ws.id);
        const checks = { setup: s.setup, checks: s.checks, gate: 'block' as const };
        const cur = this.d.store.index.get('workspaces', ws.id)!;
        this.d.store.write('workspaces', ws.id, { ...cur.props, git: { ...((cur.props.git as object) ?? {}), checks } }, cur.body ?? null, { kind: 'daemon' });
        const said = s.checks.length ? `Drydock tests agents' changes here with ${s.checks.map((c) => `${c.name.toLowerCase()} (\`${c.command}\`)`).join(', ')}, as the project suggests. Change them in Code › Settings.` : 'The project suggests no checks, so agents\' changes here are not tested before review. Add some in Code › Settings.';
        this.d.home().post(`workspaces/${ws.id}`, { author: 'daemon', authorName: 'Drydock', kind: 'line', text: said });
      } catch (e) {
        this.d.log('could not use the suggested checks', { workspace: ws.id, error: String(e) });
      }
    }
    const c = (this.workspaceOf(scope)?.props.git as GitSettings | undefined)?.checks;
    return c?.checks?.length ? { setup: c.setup ?? null, checks: c.checks, gate: c.gate ?? 'block' } : null;
  }

  /** A version that passed its checks (or has none) goes on: to the card's reviewer, else to the user. */
  private route(cs: Entity): void {
    const scope = String(cs.props.scope);
    const worker = String(cs.props.worker ?? '');
    const scopes = this.d.scopes();
    const reviewer = this.reviewerOf(scope, worker, true);
    const run = cs.props.checks as ChecksRun | undefined;
    const checked =
      run && run.version === cs.props.version
        ? ` Checks: ${run.results.map((r) => `${r.name} ${r.ok ? 'passed' : 'FAILED'}`).join(', ')}.${run.status === 'failed' ? ` The failures (the workspace only warns on them):\n${run.results.filter((r) => !r.ok).map((r) => `${r.name}: ${r.output.slice(-800)}`).join('\n')}` : ''} Do not run these checks again: run a test yourself only for what they do not cover.`
        : ' No checks ran: this workspace has none set up, so nothing has verified this change but you. Run the tests that cover it before you approve (only those, with short output), and send back any criterion whose evidence doesn’t show it.';
    if (reviewer) {
      cs = this.save(cs, { status: 'in_review' });
      const lands = !cs.props.pr && this.approverOf(scope) === 'reviewer';
      scopes.wake(reviewer, scope, `${cs.props.pr ? 'The user' : this.name(worker)} submitted v${cs.props.version} of ${this.titleOf(cs)} for your review: ${cs.props.summary}.${checked} Read it with \`changes_of\` (change set ${cs.id}), then \`review_changes\`: ${lands ? 'approve it (it lands then, and the card is done: you are the last to look, so check each criterion’s evidence first, and run a test only where the checks do not show it)' : 'approve it for the user'}, or send it back with comments.`, true);
    } else this.ready(this.save(cs, { status: 'ready' }));
  }

  /**
   * Run a version's checks in its worktree, one at a time (the setup first, once
   * per worktree). Passed: it goes on. Failed: back to the worker with the output
   * when the workspace blocks on failures, else on, marked.
   */
  private async runChecks(id: string, dir: string, version: number, c: ChecksSettings, repro: { command: string; files: string[]; repo: string; target: string } | null = null): Promise<void> {
    const results: ChecksRun['results'] = [];
    const current = () => {
      const cs = this.d.store.index.get('changesets', id);
      return cs && cs.props.version === version && cs.props.status === 'checking' ? cs : null;
    };
    const record = (status: ChecksRun['status']) => {
      const cs = current();
      return cs ? this.save(cs, { checks: { version, status, results, at: new Date().toISOString() } satisfies ChecksRun }) : null;
    };
    let cs = current();
    if (c.setup && cs && cs.props.setupDone !== dir) {
      const r = await sh(c.setup, dir);
      if (!r.ok) results.push({ name: 'setup', command: c.setup, ...r });
      else if ((cs = current())) this.save(cs, { setupDone: dir });
    }
    if (!results.length)
      for (const check of c.checks) {
        if (!current()) return; // submitted again, or closed, meanwhile
        results.push({ name: check.name, command: check.command, ...(await sh(check.command, dir)) });
        record('running');
      }
    // a bug: its reproduction passes with the fix, and fails on the target without it
    if (repro && !results.some((r) => r.name === 'setup') && current()) {
      const fixed = git(dir, ['rev-parse', 'HEAD']);
      const after = await sh(repro.command, dir);
      results.push({ name: 'Reproduction passes with the fix', command: repro.command, ...after });
      record('running');
      const before = await this.reproWithout(repro, fixed, c.setup);
      results.push({ name: `Reproduction fails on ${repro.target}`, command: repro.command, ok: !before.ok, ms: before.ms, output: before.ok ? `It passes on ${repro.target} too: the test doesn't show the bug.\n${before.output}` : before.output });
    }
    const failed = results.filter((r) => !r.ok);
    cs = record(failed.length ? 'failed' : 'passed');
    if (!cs) return;
    const scope = String(cs.props.scope);
    // a reproduction that doesn't hold always sends it back: it is the proof of the fix, whatever the workspace's gate
    if (failed.length && (c.gate === 'block' || failed.some((r) => r.name.startsWith('Reproduction')))) {
      this.save(cs, { status: 'changes_requested' });
      this.d.home().post(scope, { author: 'daemon', authorName: 'Drydock', kind: 'line', text: `Checks failed on v${version}: ${failed.map((r) => r.name).join(', ')}` });
      if (cs.props.worker) this.d.scopes().wake(String(cs.props.worker), scope, `The checks failed on v${version}:\n${failed.map((r) => `${r.name} (\`${r.command}\`):\n${r.output.slice(-1500)}`).join('\n\n')}\n\nFix it, then \`submit\` again.`, true);
      return;
    }
    this.route(cs);
  }

  review(caller: Caller, verdict: 'approve' | 'changes', comments: string): { status: string; ready?: string[]; lands?: boolean } {
    const s = this.sessionOf(caller);
    const scope = s?.props.scope;
    if (typeof scope !== 'string') throw new ChangeError('only a reviewer on a card reviews', 'forbidden');
    const cs = this.d.store.index.query('changesets', { scope }, 50).find((c) => c.props.status === 'in_review');
    if (!cs) throw new ChangeError('nothing on this card waits for review', 'not-found');
    const me = String(s!.props.profile);
    const home = this.d.home();
    home.post(scope, { author: `agent:${me}`, authorName: this.name(me), kind: 'text', text: verdict === 'approve' ? `Reviewed v${cs.props.version}: good to go.${comments ? ` ${comments}` : ''}` : `Changes requested on v${cs.props.version}: ${comments}`, session: s!.id });
    if (verdict === 'changes') {
      this.save(cs, { status: 'changes_requested' });
      this.d.scopes().wake(String(cs.props.worker), scope, `The reviewer sent v${cs.props.version} back: ${comments}. Make the changes, then \`submit\` again.`, true);
      return { status: 'changes_requested' };
    }
    const lands = !cs.props.pr && this.approverOf(scope) === 'reviewer';
    const ids = this.ready(this.save(cs, { status: 'ready' }), lands);
    return { status: 'ready', ...(ids ? { ready: ids } : {}), lands };
  }

  /** Reviewed work that could not land by itself (a check or a package held it): it goes to the user after all, with why. */
  toUser(ids: string[], why: string): void {
    const cs = this.d.store.index.get('changesets', ids[0]);
    if (!cs || cs.props.status !== 'ready') return;
    const workspace = cs.props.workspace as string | undefined;
    if (workspace) this.d.home().post(workspace, { author: 'daemon', authorName: 'Drydock', kind: 'line', text: `${this.titleOf(cs)} was approved by its reviewer but didn’t land: ${why}. It waits for you.` });
    this.ready(cs);
  }

  /** Ready for the user: by itself, or once every card of its phase is (the ids then; null while the phase waits). */
  private ready(cs: Entity, quiet = false): string[] | null {
    const scope = String(cs.props.scope);
    const scopes = this.d.scopes();
    const rec = this.record(scope);
    const phaseField = rec ? this.phaseField(rec.collection) : null;
    const phase = phaseField && typeof rec!.props[phaseField] === 'string' ? String(rec!.props[phaseField]) : null;
    const workspace = cs.props.workspace as string | undefined;
    if (workspace && !quiet) this.d.home().post(workspace, { author: 'daemon', authorName: 'Drydock', kind: 'line', text: `${this.titleOf(cs)}: v${cs.props.version} ready for review${phase ? ` (phase ${phase})` : ''}` });
    let ids = [cs.id];
    let title = this.titleOf(cs);
    // the card's change knows its phase: the milestone is reached when every card of the phase has landed
    if (phase) this.save(this.get(cs.id), { phase });
    // the reviewer lands each card when it approves it; only a user who approves every change themselves gets the phase's together
    if (phase && rec && !quiet) {
      const siblings = this.phaseRecords(scope, rec.collection, phaseField!, phase);
      const sets = siblings.map((r) => this.d.store.index.query('changesets', { scope: `${r.collection}/${r.id}` }, 50).find((c) => c.props.status === 'ready'));
      if (sets.some((x) => !x)) return null; // the phase waits for its other cards
      ids = sets.map((x) => x!.id);
      title = `${phase} (${ids.length} card${ids.length > 1 ? 's' : ''})`;
      // every card of the phase knows it: its milestone is reached when they have all landed
      for (const x of ids) this.save(this.get(x), { phase });
    }
    if (quiet) return ids; // the reviewer's approval lands it: nothing asks the user
    const items = ids.flatMap((id) => (this.d.store.index.get('changesets', id)!.props.items as ChangeItem[]) ?? []);
    const code = items.filter((i) => i.kind === 'code');
    const add = code.reduce((n, i) => n + (i.additions ?? 0), 0);
    const del = code.reduce((n, i) => n + (i.deletions ?? 0), 0);
    const counts = [code.length ? `${code.length} code file${code.length > 1 ? 's' : ''} +${add} −${del}` : '', items.filter((i) => i.kind === 'note').length ? `${items.filter((i) => i.kind === 'note').length} note(s)` : '', items.filter((i) => i.kind === 'record').length ? `${items.filter((i) => i.kind === 'record').length} record(s)` : '', items.filter((i) => i.kind === 'media').length ? `${items.filter((i) => i.kind === 'media').length} image(s)` : ''].filter(Boolean).join(' · ');
    const where = workspace ? scopes.title(workspace) : '';
    // in its project's chat (the project's line on Home asks for the review); Home for a change in no project
    this.d.home().post(workspace ? (this.d.home().workspaceOf(workspace) ?? 'home') : 'home', { author: 'daemon', authorName: 'Drydock', kind: 'card', summary: `Ready for review: ${title}${where ? ` · ${where}` : ''} (${counts})`, card: { package: null, kind: 'review', data: { ids, title, workspace: workspace ?? null, phase, counts } } });
    return ids;
  }

  /** The records of one phase beside a scope's (same parent): the cards that make up its milestone. */
  private phaseRecords(scope: string, collection: string, field: string, phase: string): Entity[] {
    const scopes = this.d.scopes();
    // in the board's order, else as they were made (ids grow with time)
    return this.d.store.index
      .query(collection, { [field]: phase }, 500)
      .filter((r) => scopes.parentOf(`${r.collection}/${r.id}`) === scopes.parentOf(scope))
      .sort((a, b) => Number(a.props.order ?? 0) - Number(b.props.order ?? 0) || a.id.localeCompare(b.id));
  }

  private phaseField(collection: string): string | null {
    for (const p of this.d.packages.list()) {
      const r = this.d.packages.active(p.name)?.manifest.provides.review.find((x) => x.collection === collection && x.phaseField);
      if (r) return r.phaseField!;
    }
    return null;
  }

  /** What a change set is called: its card's title, or a pull request's own. */
  private titleOf(cs: Entity): string {
    return cs.props.pr ? String(cs.props.title ?? cs.props.branch) : this.d.scopes().title(String(cs.props.scope));
  }

  private name(profile: string): string {
    return String(this.d.store.index.get('agent_profiles', profile)?.props.name ?? profile);
  }

  // ── the user looks, comments, approves ──

  private get(id: string): Entity {
    const cs = this.d.store.index.get('changesets', id);
    if (!cs) throw new ChangeError(`no change set ${id}`, 'not-found');
    return cs;
  }

  info(id: string) {
    const cs = this.sync(this.get(id));
    const versions = (cs.props.versions as Version[]) ?? [];
    // a pull request you started has no agent; a card's: its worker, a run on it now, and since when it has been worked on
    const sessions = cs.props.pr ? [] : this.d.store.index.query('sessions', { scope: String(cs.props.scope) }, 500);
    const live = sessions.filter((x) => ['starting', 'running', 'waiting'].includes(String(x.props.status))).sort((a, b) => b.updatedAt - a.updatedAt)[0];
    const first = sessions.map((x) => String(x.props.startedAt ?? '')).filter(Boolean).sort()[0];
    return {
      changeset: cs,
      items: (cs.props.items as ChangeItem[]) ?? [],
      versions,
      comments: (cs.props.comments as Comment[]) ?? [],
      title: this.titleOf(cs),
      worktree: cs.props.pr ? ((cs.props.repo as string | undefined) ?? null) : this.worktree(cs),
      worker: cs.props.worker ? this.name(String(cs.props.worker)) : null,
      run: live?.id ?? null,
      since: typeof cs.props.openedAt === 'string' ? cs.props.openedAt : (first ?? versions[0]?.at ?? null),
    };
  }

  /**
   * What the agent has in the card's worktree and has not submitted: the commits
   * since the last version (or since the branch started) and every file changed,
   * committed or not, with its diff. Read-only; it can still change.
   */
  progress(id: string): ChangeProgress {
    const cs = this.get(id);
    const none: ChangeProgress = { worktree: null, gone: false, from: null, fromCommit: null, commits: [], files: [], uncommitted: false, truncated: false };
    if (cs.props.pr || !cs.props.repo) return none;
    const dir = this.worktree(cs);
    if (!dir) return { ...none, gone: true };
    const last = ((cs.props.versions as Version[]) ?? []).at(-1);
    const from = last?.commit ?? (cs.props.base ? String(cs.props.base) : null);
    if (!from) return { ...none, worktree: dir };
    const out: ChangeProgress = { ...none, worktree: dir, from: last?.commit ? `v${last.version}` : 'base', fromCommit: from };
    const SEP = '\x1f';
    out.commits = attempt(dir, ['log', `${from}..HEAD`, '-n', '100', `--format=%H${SEP}%s${SEP}%an${SEP}%aI`]).out.split('\n').filter(Boolean).map((l) => {
      const [sha, subject, author, at] = l.split(SEP);
      return { sha, subject, author, at };
    });
    const dirty = attempt(dir, ['status', '--porcelain']).out.trim();
    out.uncommitted = dirty.length > 0;
    // what is committed on the branch since `from`, to tell committed files from ones only in the working tree
    const committed = new Set(attempt(dir, ['diff', '--name-only', `${from}..HEAD`]).out.split('\n').filter(Boolean));
    // the working tree against `from`: commits and edits not committed yet, together
    const status = new Map(attempt(dir, ['diff', '--no-renames', '--name-status', from]).out.split('\n').filter(Boolean).map((l) => {
      const [st, path] = l.split('\t');
      return [path, st[0]];
    }));
    const counts = attempt(dir, ['diff', '--no-renames', '--numstat', from]).out.split('\n').filter(Boolean).map((l) => l.split('\t'));
    const untracked = attempt(dir, ['ls-files', '--others', '--exclude-standard']).out.split('\n').filter(Boolean);
    const MAX = 1 << 20;
    let size = 0;
    const add = (path: string, st: string, a: number | null, d: number | null, diff: string, isCommitted: boolean) => {
      if (out.files.length >= 300) return void (out.truncated = true);
      const keep = size + diff.length > MAX ? '' : diff;
      if (!keep && diff) out.truncated = true;
      size += keep.length;
      out.files.push({ path, status: st, additions: a, deletions: d, diff: keep, committed: isCommitted });
    };
    for (const [a, d, path] of counts) add(path, status.get(path) ?? 'M', a === '-' ? null : Number(a), d === '-' ? null : Number(d), attempt(dir, ['diff', '--no-color', from, '--', path]).out, committed.has(path));
    for (const path of untracked) {
      const r = attempt(dir, ['diff', '--no-color', '--no-index', '--', '/dev/null', path]);
      add(path, 'A', r.out.split('\n').filter((l) => l.startsWith('+') && !l.startsWith('+++')).length, 0, r.out, false);
    }
    return out;
  }

  diff(id: string, path: string, since: 'base' | 'comment'): { kind: string; diff: string | null; before: string | null; after: string | null } {
    const cs = this.get(id);
    const held = ((cs.props.held as Held[]) ?? []).find((h) => `${h.collection}/${h.id}` === path);
    if (held) {
      const live = this.d.store.index.get(held.collection, held.id);
      const text = (e: { props: Record<string, unknown>; body: string | null } | null | undefined) => (e ? (e.body ?? JSON.stringify(e.props, null, 2)) : null);
      return { kind: held.collection === 'notes' ? 'note' : 'record', diff: null, before: text(live), after: held.op === 'delete' ? null : text(held) };
    }
    const repo = cs.props.repo as string | undefined;
    const versions = (cs.props.versions as Version[]) ?? [];
    const head = versions.at(-1)?.commit;
    if (!repo || !head) throw new ChangeError(`${path} is not part of this change set`, 'not-found');
    let from = String(cs.props.base);
    if (since === 'comment') {
      const c = ((cs.props.comments as Comment[]) ?? []).at(-1);
      const v = c ? versions.find((x) => x.version === c.version) : null;
      if (v?.commit) from = v.commit;
    }
    return { kind: MEDIA.test(path) ? 'media' : 'code', diff: git(repo, ['diff', `${from}..${head}`, '--', path]), before: null, after: null };
  }

  file(id: string, path: string): { data: string; mime: string } {
    const cs = this.get(id);
    const repo = cs.props.repo as string | undefined;
    const head = ((cs.props.versions as Version[]) ?? []).at(-1)?.commit;
    if (!repo || !head || path.includes('..')) throw new ChangeError('no such file in this change set', 'not-found');
    const buf = execFileSync('git', ['-C', repo, 'show', `${head}:${path}`], { maxBuffer: 16 << 20 });
    if (buf.length > 8 << 20) throw new ChangeError('too big to show');
    return { data: buf.toString('base64'), mime: MIME[extname(path).toLowerCase()] ?? 'application/octet-stream' };
  }

  comment(id: string, text: string, anchor: string | undefined): void {
    const cs = this.get(id);
    const scope = String(cs.props.scope);
    const version = Number(cs.props.version);
    // on a pull request the user started there is no worker to send it back to: the comment is kept, it stays as it is
    this.save(cs, { ...(cs.props.pr ? {} : { status: 'changes_requested' }), comments: [...((cs.props.comments as Comment[]) ?? []), { at: new Date().toISOString(), text, anchor: anchor ?? null, version }] });
    if (cs.props.pr) return;
    const home = this.d.home();
    const scopes = this.d.scopes();
    home.post(scope, { author: 'user', authorName: 'You', kind: 'text', text: `${anchor ? `On ${anchor}: ` : ''}${text}` });
    const workspace = cs.props.workspace as string | undefined;
    // the order stays: the lead is told, the same worker does it
    if (workspace) home.post(workspace, { author: 'user', authorName: 'You', kind: 'line', text: `Asked for changes on ${this.titleOf(cs)} v${version}: ${text.slice(0, 160)}` });
    if (cs.props.worker) scopes.wake(String(cs.props.worker), scope, `The user commented on v${version}${anchor ? ` (on ${anchor})` : ''}: ${text}. Make the change, then \`submit\` again.`, true);
  }

  approve(ids: string[]): string[] {
    const done: string[] = [];
    const repos = new Set<string>();
    try {
      // a phase lands in order, each card checked against the one before: one that fails stops there
      for (const id of ids) this.applyOne(id, done, repos);
    } catch (e) {
      if (!done.length) throw e;
      const titles = done.map((id) => this.d.scopes().title(String(this.get(id).props.scope)));
      throw new ChangeError(`${titles.join(', ')} ${titles.length === 1 ? 'was' : 'were'} applied; then ${(e as Error).message}`, e instanceof ChangeError ? e.kind : 'invalid');
    } finally {
      // the target moved: every open branch on it is checked against it again
      for (const repo of repos) this.recheck(repo);
      this.milestones(done);
    }
    return done;
  }

  // ── pull requests the user starts ──

  /**
   * Start a pull request from any branch of a workspace into its target: reviewed
   * and landed like a card's work. The branch is the user's: its own commits make
   * new versions as they come, and it is never deleted.
   */
  startPr(workspace: string, branch: string, title: string, description: string): Entity {
    const ws = this.d.store.index.get('workspaces', workspace);
    if (!ws) throw new ChangeError(`there is no workspace ${workspace}`, 'not-found');
    const scope = `workspaces/${ws.id}`;
    const repo = this.repoOf(scope);
    if (!repo) throw new ChangeError(`${ws.props.name} has no git repository`, 'conflict');
    const target = this.targetOf(scope, repo);
    if (branch === target) throw new ChangeError(`${branch} is the branch pull requests land on: pick another`);
    const head = revOf(repo, branch);
    if (!head || branch.startsWith('-')) throw new ChangeError(`there is no branch ${branch}`, 'not-found');
    const already = this.d.store.index.query('changesets', { scope }, 500).find((c) => c.props.pr && c.props.branch === branch && !['applied', 'rejected', 'reverted'].includes(String(c.props.status)));
    if (already) throw new ChangeError(`${branch} already has an open pull request`, 'conflict');
    const base = git(repo, ['merge-base', target, head]);
    const id = newId();
    let cs = this.d.store.write('changesets', id, { scope, workspace: scope, pr: true, title: title.trim(), status: 'open', version: 0, repo, branch, target, base, summary: description.trim(), held: [], items: [], versions: [], comments: [] }, null, { kind: 'user' });
    cs = this.newVersion(cs, head, description.trim() || title.trim());
    return cs;
  }

  /** A pull request's branch moved (the user committed): a new version. */
  private sync(cs: Entity): Entity {
    if (!cs.props.pr || ['applied', 'rejected', 'reverted'].includes(String(cs.props.status))) return cs;
    const head = revOf(String(cs.props.repo), String(cs.props.branch));
    const last = ((cs.props.versions as Version[]) ?? []).at(-1)?.commit;
    return head && head !== last ? this.newVersion(cs, head, `New commits on ${cs.props.branch}`) : cs;
  }

  /** A pull request's version at `head`: what it changes, checked (in a worktree of its own, at that commit) when the workspace has checks, then ready. */
  private newVersion(cs: Entity, head: string, summary: string): Entity {
    const repo = String(cs.props.repo);
    const target = String(cs.props.target);
    const files = conflicts(repo, target, head);
    const base = git(repo, ['merge-base', target, head]);
    const version = Number(cs.props.version) + 1;
    cs = this.save(cs, { base, fresh: { target, behind: behind(repo, head, target), conflicts: files, at: new Date().toISOString() } });
    const items = this.gather(cs, head);
    const checks = this.checksOf(String(cs.props.scope));
    cs = this.save(cs, { items, version, versions: [...((cs.props.versions as Version[]) ?? []), { version, commit: head, summary, at: new Date().toISOString() }], status: checks ? 'checking' : 'ready', ...(checks ? { checks: { version, status: 'running', results: [], at: new Date().toISOString() } satisfies ChecksRun } : {}) });
    if (checks) {
      const dir = join(this.d.store.lib.data, 'worktrees', `pr-${cs.id}`);
      if (existsSync(dir)) run(dir, ['checkout', '-q', '--detach', head]);
      else run(repo, ['worktree', 'add', '-q', '--detach', dir, head]);
      cs = this.save(cs, { worktree: dir });
      void this.runChecks(cs.id, dir, version, checks).catch((e) => this.d.log('checks failed to run', { changeset: cs.id, error: String(e) }));
    } else this.ready(cs);
    return cs;
  }

  // ── milestones ──

  /**
   * A phase whose every card has landed is a milestone: a digest in its workspace's
   * thread (each card and what it did, the commit range), a tag on the target
   * (phase/<name>), and release notes (the note Releases/<workspace>/<phase>).
   */
  private milestones(landed: string[]): void {
    const seen = new Set<string>();
    const ids = (c: Entity) => landed.indexOf(c.id);
    for (const id of landed) {
      const cs = this.d.store.index.get('changesets', id);
      const phase = cs?.props.phase as string | undefined;
      const workspace = cs?.props.workspace as string | undefined;
      if (!cs || !phase || !workspace || seen.has(`${workspace}|${phase}`)) continue;
      seen.add(`${workspace}|${phase}`);
      // in the order they landed
      const all = this.d.store.index
        .list('changesets', 10_000, 0)
        .filter((c) => c.props.workspace === workspace && c.props.phase === phase)
        .sort((a, b) => String(a.props.appliedAt ?? '').localeCompare(String(b.props.appliedAt ?? '')) || ids(a) - ids(b));
      if (!all.length || all.some((c) => c.props.status !== 'applied')) continue;
      // cards land one by one: every card of the phase must have landed, not only those marked so far
      const rec = this.record(String(cs.props.scope));
      const field = rec ? this.phaseField(rec.collection) : null;
      if (rec && field && this.phaseRecords(String(cs.props.scope), rec.collection, field, phase).some((r) => !all.some((c) => c.props.scope === `${r.collection}/${r.id}`))) continue;
      const ws = this.d.store.index.get('workspaces', workspace.slice('workspaces/'.length));
      const marks = ((ws?.props.git as { milestones?: Record<string, unknown> } | undefined)?.milestones ?? {}) as Record<string, unknown>;
      if (!ws || marks[phase]) continue;
      const scopes = this.d.scopes();
      // a card's phase is often a record's id (Plan's phases): its name is what people read
      const label = String(this.d.store.index.get('phases', phase)?.props.name ?? phase);
      const commits = all.map((c) => (c.props.undo as Undo | undefined)?.merge).filter(Boolean) as string[];
      const repo = all.find((c) => c.props.repo)?.props.repo as string | undefined;
      let tag: string | null = null;
      let range: string | null = null;
      if (repo && commits.length) {
        const order = commits.map((c) => ({ c, n: Number(attempt(repo, ['rev-list', '--count', c])) })).sort((a, b) => a.n - b.n);
        range = `${order[0].c.slice(0, 9)}^..${order.at(-1)!.c.slice(0, 9)}`;
        tag = `phase/${label.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'phase'}`;
        const t = attempt(repo, ['-c', `user.name=${this.you(repo).name}`, '-c', `user.email=${this.you(repo).email}`, 'tag', '-a', tag, order.at(-1)!.c, '-m', `${label}: ${all.length} card${all.length === 1 ? '' : 's'}`]);
        if (!t.ok) tag = null;
      }
      const lines = all.map((c) => `- **${scopes.title(String(c.props.scope))}**: ${String(c.props.summary ?? '').split('\n')[0]}`);
      const name = String(ws.props.name);
      const note = `Releases/${name.replace(/[\\/:*?"<>|#^[\]]+/g, ' ').trim()}/${label.replace(/[\\/:*?"<>|#^[\]]+/g, ' ').trim()}`;
      this.d.store.write('notes', note, {}, `# ${name}: ${label}\n\n${lines.join('\n')}\n${range ? `\nCommits: \`${range}\`${tag ? ` · tag \`${tag}\`` : ''}\n` : ''}`, { kind: 'daemon' });
      this.d.home().post(workspace, { author: 'daemon', authorName: 'Drydock', kind: 'card', summary: `${label} landed: ${all.length} card${all.length === 1 ? '' : 's'}`, card: { package: null, kind: 'text', data: { title: `${label} landed`, body: `${lines.join('\n')}\n\n${range ? `Commits \`${range}\`${tag ? `, tagged \`${tag}\`` : ''}. ` : ''}Release notes: [[${note}]]` } } });
      this.d.store.write('workspaces', ws.id, { ...ws.props, git: { ...((ws.props.git as object) ?? {}), milestones: { ...marks, [phase]: { tag, range, note, at: new Date().toISOString() } } } }, ws.body ?? null, { kind: 'daemon' });
      // a phase on its own branch: its last landing says so, and the git package opens the phase's pull request on the server
      const own = ((ws.props.git as { phases?: Record<string, PhaseBranch> } | undefined)?.phases ?? {})[phase];
      const last = all.at(-1)!;
      if (own && last.props.target === own.branch) this.save(this.get(last.id), { milestone: { phase, branch: own.branch, into: own.from, title: label, body: `${lines.join('\n')}\n${range ? `\nCommits \`${range}\`${tag ? `, tagged \`${tag}\`` : ''}.\n` : ''}\nReviewed and landed in Drydock, card by card.` } });
    }
  }

  /**
   * Check a repository's open branches against their targets: how far behind, and
   * which files conflict. One that now conflicts goes back to its worker to merge
   * the target in and resolve.
   */
  recheck(repo: string): void {
    for (const cs of this.d.store.index.list('changesets', 10_000, 0)) {
      if (cs.props.repo !== repo || !cs.props.branch || ['applied', 'rejected', 'reverted'].includes(String(cs.props.status))) continue;
      const head = revOf(repo, String(cs.props.branch));
      if (!head) continue;
      const scope = String(cs.props.scope);
      const target = String(cs.props.target ?? this.targetOf(scope, repo));
      let files: string[];
      try {
        files = conflicts(repo, target, head);
      } catch {
        continue;
      }
      const saved = this.save(cs, { fresh: { target, behind: behind(repo, head, target), conflicts: files, at: new Date().toISOString() } });
      if (!files.length || !['ready', 'in_review', 'checking'].includes(String(saved.props.status))) continue;
      this.save(saved, { status: 'changes_requested' });
      this.d.home().post(scope, { author: 'daemon', authorName: 'Drydock', kind: 'line', text: `${target} moved: this card now conflicts with it in ${files.join(', ')}` });
      if (saved.props.worker) this.d.scopes().wake(String(saved.props.worker), scope, `${target} moved, and your branch now conflicts with ${target} in ${files.join(', ')}: merge ${target} into your branch in your worktree (\`git merge ${target}\`), resolve the conflicts and commit, then \`submit\` again.`, true);
    }
  }

  private applyOne(id: string, done: string[], repos: Set<string>): void {
    {
      const cs = this.get(id);
      if (cs.props.status !== 'ready') throw new ChangeError(`${this.titleOf(cs)} is ${cs.props.status === 'checking' ? 'still being checked' : cs.props.status}, not ready for approval`, 'conflict');
      const undo: Undo = { merge: null, records: [] };
      const repo = cs.props.repo as string | undefined;
      const head = ((cs.props.versions as Version[]) ?? []).at(-1)?.commit;
      if (repo && head && head !== cs.props.base) {
        // landed on the workspace's target, squashed (or merged), without touching anyone's working tree
        const scope = String(cs.props.scope);
        const target = String(cs.props.target ?? this.targetOf(scope, repo));
        const mode = ((this.workspaceOf(scope)?.props.git as GitSettings | undefined)?.landing ?? 'squash') as 'squash' | 'merge';
        try {
          const landed = land(repo, { target, head, mode, message: this.landing(cs, mode), author: cs.props.pr ? this.you(repo) : this.agentWho(String(cs.props.worker ?? '')), committer: this.you(repo) });
          undo.merge = landed.commit;
          undo.target = target;
          repos.add(repo);
        } catch (e) {
          throw new ChangeError(`${this.d.scopes().title(scope)} was not applied: ${(e as Error).message}`, e instanceof GitError && e.kind === 'conflict' ? 'conflict' : 'invalid');
        }
        removeWorktree(repo, this.worktree(cs));
      }
      for (const h of (cs.props.held as Held[]) ?? []) {
        const live = this.d.store.index.get(h.collection, h.id);
        undo.records.push({ collection: h.collection, id: h.id, props: live?.props ?? null, body: live?.body ?? null });
        if (h.op === 'delete') {
          if (live) this.d.store.delete(live, { kind: 'user' });
        } else this.d.store.write(h.collection, h.id, h.props, h.body, { kind: 'user' });
      }
      this.save(cs, { status: 'applied', undo, appliedAt: new Date().toISOString() });
      const ws = typeof cs.props.workspace === 'string' ? this.d.home().workspaceOf(cs.props.workspace) : null;
      this.d.home().post(ws ?? 'home', { author: 'daemon', authorName: 'Drydock', kind: 'card', summary: `Applied: ${this.titleOf(cs)} v${cs.props.version}`, card: { package: null, kind: 'applied', data: { changeset: id } } });
      done.push(id);
    }
  }

  reject(ids: string[]): string[] {
    for (const id of ids) {
      const cs = this.get(id);
      // its worktree goes; its branch is kept a while (housekeeping deletes it after a week)
      if (cs.props.repo) removeWorktree(String(cs.props.repo), this.worktree(cs));
      this.save(cs, { status: 'rejected', held: [], closedAt: new Date().toISOString() });
    }
    return ids;
  }

  /** You, in git: the repository's own identity, else Drydock. */
  private you(repo: string): Who {
    return identityOf(repo) ?? { name: 'Drydock', email: 'drydock@drydock.local' };
  }

  /** The landing commit's message: the card, what it does, its versions and review, and trailers to find it by. */
  private landing(cs: Entity, mode: 'squash' | 'merge'): string {
    const scope = String(cs.props.scope);
    const title = this.titleOf(cs);
    const versions = (cs.props.versions as Version[]) ?? [];
    const reviewer = this.d.scopes().assignmentsOf(scope).find((a) => a.props.role === 'reviewer' || a.props.role === 'senior');
    const body = [
      String(cs.props.summary ?? versions.at(-1)?.summary ?? '').trim(),
      `${versions.length} version${versions.length === 1 ? '' : 's'}${cs.props.worker ? ` by ${this.name(String(cs.props.worker))}` : ''}${reviewer ? `, reviewed by ${this.name(String(reviewer.props.profile))}` : ''}.`,
    ].filter(Boolean);
    return [mode === 'merge' ? `Merge ${cs.props.branch}: ${title}` : title, ...body, `${cs.props.pr ? `Drydock-PR: ${cs.id}` : `Drydock-Card: ${scope}`}\nApproved-By: ${this.you(String(cs.props.repo)).name}`].join('\n\n');
  }

  /**
   * Tidy what work left behind: change sets of finished cards that nothing was
   * submitted to, the worktrees of closed change sets, and their branches a
   * week after they closed; worktrees git no longer finds are pruned.
   */
  housekeep(): void {
    this.finished();
    const repos = new Set<string>();
    for (const cs of this.d.store.index.list('changesets', 10_000, 0)) {
      const repo = cs.props.repo as string | undefined;
      if (!repo || !existsSync(repo)) continue;
      repos.add(repo);
      if (!['applied', 'rejected', 'reverted'].includes(String(cs.props.status))) continue;
      const closed = Date.parse(String(cs.props.closedAt ?? cs.props.appliedAt ?? '')) || cs.updatedAt;
      const old = Date.now() - closed > KEEP_BRANCH_MS;
      removeWorktree(repo, this.worktree(cs), old && cs.props.branch && !cs.props.pr && cs.props.status !== 'reverted' ? String(cs.props.branch) : null);
    }
    for (const repo of repos) removeWorktree(repo, null);
  }

  undo(id: string): void {
    const cs = this.get(id);
    if (cs.props.status !== 'applied') throw new ChangeError('only an applied change set can be undone', 'conflict');
    const u = cs.props.undo as Undo;
    if (u.merge && cs.props.repo) {
      // the reverse of what it changed, landed the same way: no working tree touched
      const repo = String(cs.props.repo);
      const target = u.target ?? String(cs.props.target ?? this.targetOf(String(cs.props.scope), repo));
      try {
        unland(repo, { target, commit: u.merge, message: `Undo: ${this.titleOf(cs)}\n\nDrydock-Card: ${cs.props.scope}\nReverts: ${u.merge}`, committer: this.you(repo) });
      } catch (e) {
        throw new ChangeError(`it was not undone: ${(e as Error).message}`, e instanceof GitError && e.kind === 'conflict' ? 'conflict' : 'invalid');
      }
      this.recheck(repo);
    }
    for (const r of u.records) {
      const live = this.d.store.index.get(r.collection, r.id);
      if (r.props === null) {
        if (live) this.d.store.delete(live, { kind: 'user' });
      } else this.d.store.write(r.collection, r.id, r.props, r.body, { kind: 'user' });
    }
    this.save(cs, { status: 'reverted', closedAt: new Date().toISOString() });
  }

  /** Undo a note an agent created without review. */
  undoAuto(postId: string): void {
    const post = this.d.store.index.get('posts', postId);
    const data = ((post?.props.card as { data?: { collection?: string; id?: string } }) ?? {}).data;
    const live = data?.collection && data.id ? this.d.store.index.get(data.collection, data.id) : null;
    if (!live) throw new ChangeError('there is nothing to undo there', 'not-found');
    this.d.store.delete(live, { kind: 'user' });
  }
}
