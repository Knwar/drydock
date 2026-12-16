// Git in your own folder (a workspace's checkout), for Code's Source control,
// quick open and search: what the user does in an IDE, done for them by the
// daemon. Only what they ask for runs: never --force, reset --hard, clean or
// stash. Paths reach git only after `--`, already checked to be inside the
// folder (workspaces.ts). Commits use the user's own git identity and hooks.
import { execFile, spawnSync } from 'node:child_process';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { isAbsolute, join, relative } from 'node:path';
import { promisify } from 'node:util';
import type { CommitDetail, CommitLine, GitFile, RepoStatus } from '@drydock/sdk';

const exec = promisify(execFile);
const ENV = { ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never', GIT_OPTIONAL_LOCKS: '0' };

export class CheckoutError extends Error {
  constructor(
    message: string,
    readonly kind: 'invalid' | 'conflict' = 'conflict',
  ) {
    super(message);
  }
}

/** What git said, as it said it (its last lines when it said a lot). */
const said = (err: string, out = '') => {
  const text = (err.trim() || out.trim() || 'git failed').split('\n');
  return (text.length > 30 ? text.slice(-30) : text).join('\n').slice(0, 4000);
};

/** Run git in the folder; a non-zero exit is an answer. */
export function g(dir: string, args: string[], o: { input?: string; timeoutMs?: number; maxBuffer?: number } = {}): { ok: boolean; status: number | null; out: string; err: string } {
  const r = spawnSync('git', ['-C', dir, ...args], { encoding: 'utf8', env: ENV, input: o.input, timeout: o.timeoutMs ?? 60_000, maxBuffer: o.maxBuffer ?? 32 << 20 });
  return { ok: r.status === 0, status: r.status, out: r.stdout ?? '', err: r.error ? r.error.message : (r.stderr ?? '') };
}

/**
 * A hard rule: Drydock never pushes to a project's main branch (main, master, or
 * the remote's default branch). Work reaches it through a pull request.
 */
export function isMainBranch(dir: string, branch: string): boolean {
  const b = branch.replace(/^refs\/heads\//, '');
  if (b === 'main' || b === 'master') return true;
  const repo = repoOf(dir);
  if (repo && defaults.get(repo) === b) return true;
  const head = g(dir, ['symbolic-ref', '-q', '--short', 'refs/remotes/origin/HEAD']);
  return head.ok && head.out.trim() === `origin/${b}`;
}

/** Each repository's default branch, as its server named it (GitHub, asked with the token): by git's common folder, so worktrees share it. */
const defaults = new Map<string, string>();
const repoOf = (dir: string) => {
  const r = g(dir, ['rev-parse', '--path-format=absolute', '--git-common-dir']);
  return r.ok ? r.out.trim() : null;
};
export function rememberDefault(dir: string, branch: string): void {
  const repo = repoOf(dir);
  if (repo && branch) defaults.set(repo, branch);
}
/** The remote's default branch, as git hears it from the server (no token needed): null when it cannot be reached. */
export async function remoteDefault(dir: string): Promise<string | null> {
  try {
    const { stdout } = await exec('git', ['-C', dir, 'ls-remote', '--symref', 'origin', 'HEAD'], { env: ENV, timeout: 20_000 });
    return /^ref: refs\/heads\/(\S+)\s+HEAD/m.exec(stdout)?.[1] ?? null;
  } catch {
    return null;
  }
}
/** The project's main branch: the default branch its server named, else origin's HEAD, else main or master if there is one. */
export function mainOf(dir: string): string | null {
  const repo = repoOf(dir);
  const known = repo ? defaults.get(repo) : undefined;
  if (known) return known;
  const head = g(dir, ['symbolic-ref', '-q', '--short', 'refs/remotes/origin/HEAD']);
  if (head.ok && head.out.trim().startsWith('origin/')) return head.out.trim().slice('origin/'.length);
  for (const b of ['main', 'master']) if (g(dir, ['rev-parse', '--verify', '-q', `refs/heads/${b}`]).ok) return b;
  return null;
}
export const neverMain = (branch: string) => `Drydock never pushes to ${branch}: put the work on its own branch, push that, and merge it through a pull request`;

/** Run git; refuse with git's own words when it fails. */
function must(dir: string, args: string[], o: { input?: string; timeoutMs?: number } = {}): string {
  const r = g(dir, args, o);
  if (!r.ok) throw new CheckoutError(said(r.err, r.out));
  return r.out;
}

const hasHead = (dir: string) => g(dir, ['rev-parse', '--verify', '-q', 'HEAD']).ok;

/** What git is in the middle of, if anything. */
export function busyOf(dir: string): string | null {
  const at = (p: string) => {
    const r = g(dir, ['rev-parse', '--git-path', p]);
    const path = r.out.trim();
    return r.ok && existsSync(isAbsolute(path) ? path : join(dir, path));
  };
  if (at('rebase-merge') || at('rebase-apply')) return 'rebasing';
  if (at('MERGE_HEAD')) return 'merging';
  if (at('CHERRY_PICK_HEAD')) return 'cherry-picking';
  if (at('REVERT_HEAD')) return 'reverting';
  return null;
}

/** Nothing changes while git is in the middle of something: the user finishes it (or aborts it) in a terminal. */
function notBusy(dir: string): void {
  const busy = busyOf(dir);
  if (busy) throw new CheckoutError(`Your folder is in the middle of ${busy === 'merging' ? 'a merge' : busy === 'rebasing' ? 'a rebase' : busy === 'cherry-picking' ? 'a cherry-pick' : 'a revert'}. Finish it, or abort it, in a terminal (git ${busy === 'merging' ? 'merge' : busy === 'rebasing' ? 'rebase' : busy === 'cherry-picking' ? 'cherry-pick' : 'revert'} --continue, or --abort); then come back.`);
}

const LIMIT = 2000;
const CONFLICT = new Set(['DD', 'AU', 'UD', 'UA', 'DU', 'AA', 'UU']);
const letter = (c: string) => (c === 'T' ? 'M' : c);

export function status(dir: string): RepoStatus {
  const out: RepoStatus = { git: true, branch: null, head: null, upstream: null, ahead: 0, behind: 0, remote: false, busy: busyOf(dir), staged: [], changes: [], untracked: [], conflicted: [], branches: [], remoteBranches: [], main: mainOf(dir), pushed: false, stashes: 0, truncated: false };
  out.branch = g(dir, ['branch', '--show-current']).out.trim() || null;
  const head = g(dir, ['rev-parse', '--short', '--verify', '-q', 'HEAD']);
  out.head = head.ok ? head.out.trim() : null;
  const up = g(dir, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}']);
  if (up.ok) {
    out.upstream = up.out.trim();
    const [behind, ahead] = g(dir, ['rev-list', '--left-right', '--count', '@{u}...HEAD']).out.trim().split(/\s+/).map(Number);
    out.ahead = ahead || 0;
    out.behind = behind || 0;
  }
  out.remote = g(dir, ['remote']).out.trim().length > 0;
  out.branches = g(dir, ['for-each-ref', '--format=%(refname:short)', '--sort=refname', 'refs/heads']).out.split('\n').filter(Boolean).slice(0, 500);
  const local = new Set(out.branches);
  out.remoteBranches = g(dir, ['for-each-ref', '--format=%(refname:short)', '--sort=refname', 'refs/remotes/origin'])
    .out.split('\n')
    .filter((b) => b.startsWith('origin/') && b !== 'origin/HEAD' && !local.has(b.slice('origin/'.length)))
    .slice(0, 500);
  out.pushed = !!out.head && g(dir, ['for-each-ref', '--count=1', '--contains', 'HEAD', '--format=%(refname)', 'refs/remotes']).out.trim().length > 0;
  out.stashes = g(dir, ['stash', 'list']).out.split('\n').filter(Boolean).length;
  const parts = g(dir, ['status', '--porcelain=v1', '-z', '--untracked-files=all']).out.split('\0');
  let n = 0;
  for (let i = 0; i < parts.length; i++) {
    const e = parts[i];
    if (!e) continue;
    const xy = e.slice(0, 2);
    const path = e.slice(3);
    // a rename or copy: the old path follows
    const from = xy[0] === 'R' || xy[0] === 'C' ? parts[++i] : undefined;
    if (++n > LIMIT) {
      out.truncated = true;
      break;
    }
    if (xy === '??') out.untracked.push({ path, status: 'U' });
    else if (CONFLICT.has(xy)) out.conflicted.push({ path, status: '!' });
    else {
      if (xy[0] !== ' ') out.staged.push({ path, status: letter(xy[0]), ...(from ? { from } : {}) });
      if (xy[1] !== ' ') out.changes.push({ path, status: letter(xy[1]) });
    }
  }
  return out;
}

/** Staging marks a conflict resolved: it works while git is in the middle of a merge or rebase. */
export function stage(dir: string, paths: string[]): void {
  must(dir, ['add', '-A', '--', ...paths]);
}

export function unstage(dir: string, paths: string[]): void {
  // before the first commit there is nothing to go back to: they leave the index
  must(dir, hasHead(dir) ? ['restore', '--staged', '--', ...paths] : ['rm', '-q', '-r', '--cached', '--', ...paths]);
}

/** Unstaged changes go: each file back to what is staged. New files git does not track are left alone. */
export function discard(dir: string, paths: string[]): void {
  notBusy(dir);
  const st = status(dir);
  const untracked = new Set(st.untracked.map((f) => f.path));
  const tracked = paths.filter((p) => !untracked.has(p));
  if (!tracked.length) throw new CheckoutError('Only changes to files git tracks can be discarded here; a new file stays until you delete it.', 'invalid');
  must(dir, ['restore', '--worktree', '--', ...tracked]);
}

export function commit(dir: string, message: string, all: boolean, amend = false): string {
  // a merge, cherry-pick or revert in progress is finished by committing it, once nothing is in conflict
  const busy = busyOf(dir);
  if (busy === 'rebasing' || (busy && amend)) notBusy(dir);
  if (busy && status(dir).conflicted.length) throw new CheckoutError('Some files are still in conflict: resolve each one and stage it, then commit.', 'invalid');
  if (amend) notPushed(dir, 'amended');
  if (all) must(dir, ['add', '-A']);
  // your identity, your hooks; the message on stdin, as written
  must(dir, ['commit', '-q', ...(amend ? ['--amend'] : []), '-F', '-'], { input: message, timeoutMs: 5 * 60_000 });
  return must(dir, ['rev-parse', 'HEAD']).trim();
}

const isBranch = (dir: string, b: string) => g(dir, ['rev-parse', '--verify', '-q', `refs/heads/${b}`]).ok;
const isRef = (dir: string, r: string) => !r.startsWith('-') && g(dir, ['rev-parse', '--verify', '-q', `${r}^{commit}`]).ok;
const branchName = (dir: string, b: string) => {
  if (b.startsWith('-') || !g(dir, ['check-ref-format', '--branch', b]).ok) throw new CheckoutError(`${b} is not a name git accepts for a branch`, 'invalid');
};

/**
 * Switch to a branch. A remote one (origin/x) with no local branch becomes a local
 * x that tracks it. A new branch starts from `from` (any branch, local or remote;
 * else the commit checked out) and never tracks it, so it is published under its own name.
 */
export function switchTo(dir: string, branch: string, create: boolean, from?: string): void {
  notBusy(dir);
  if (!create && branch.startsWith('origin/') && !isBranch(dir, branch.slice(7)) && g(dir, ['rev-parse', '--verify', '-q', `refs/remotes/${branch}`]).ok) {
    must(dir, ['switch', '-q', '--track', '-c', branch.slice(7), branch]);
    return;
  }
  branchName(dir, branch);
  if (!create && !isBranch(dir, branch)) {
    if (g(dir, ['rev-parse', '--verify', '-q', `refs/remotes/origin/${branch}`]).ok) return void must(dir, ['switch', '-q', '--track', '-c', branch, `origin/${branch}`]);
    throw new CheckoutError(`there is no branch ${branch} here`, 'invalid');
  }
  if (create && isBranch(dir, branch)) throw new CheckoutError(`${branch} is already a branch: switch to it instead`, 'invalid');
  if (create && from && !isRef(dir, from)) throw new CheckoutError(`there is no branch ${from} to start from`, 'invalid');
  must(dir, create ? ['switch', '-q', '--no-track', '-c', branch, ...(from ? [from] : [])] : ['switch', '-q', branch]);
}

export function renameBranch(dir: string, from: string, to: string): void {
  notBusy(dir);
  if (!isBranch(dir, from)) throw new CheckoutError(`there is no branch ${from} here`, 'invalid');
  branchName(dir, to);
  if (isBranch(dir, to)) throw new CheckoutError(`${to} is already a branch`, 'invalid');
  must(dir, ['branch', '-m', from, to]);
}

/** Delete a local branch (never the remote's): one not merged anywhere is deleted only when `force` says so. */
export function deleteBranch(dir: string, branch: string, force: boolean): void {
  if (!isBranch(dir, branch)) throw new CheckoutError(`there is no branch ${branch} here`, 'invalid');
  if (g(dir, ['branch', '--show-current']).out.trim() === branch) throw new CheckoutError(`${branch} is checked out: switch to another branch first`, 'invalid');
  const r = g(dir, ['branch', force ? '-D' : '-d', branch]);
  if (!r.ok) throw new CheckoutError(/not fully merged/.test(r.err) ? `${branch} has commits that are on no other branch: deleting it loses them` : said(r.err, r.out), /not fully merged/.test(r.err) ? 'conflict' : 'invalid');
}

/** Merge a branch (local or remote) into the one checked out. Conflicts leave git merging: resolve, stage, commit; or abort. */
export function merge(dir: string, from: string): { conflicts: string[] } {
  notBusy(dir);
  if (!isRef(dir, from)) throw new CheckoutError(`there is no branch ${from}`, 'invalid');
  const r = g(dir, ['merge', '--no-edit', from], { timeoutMs: 5 * 60_000 });
  if (r.ok) return { conflicts: [] };
  const st = status(dir);
  if (st.busy === 'merging' && st.conflicted.length) return { conflicts: st.conflicted.map((f) => f.path) };
  throw new CheckoutError(said(r.err, r.out));
}

/** Stop what git is in the middle of (a merge, rebase, cherry-pick or revert): the folder goes back to where it was. */
export function abort(dir: string): void {
  const busy = busyOf(dir);
  if (!busy) throw new CheckoutError('git is not in the middle of anything', 'invalid');
  must(dir, [busy === 'merging' ? 'merge' : busy === 'rebasing' ? 'rebase' : busy === 'cherry-picking' ? 'cherry-pick' : 'revert', '--abort']);
}

/** Carry on with what git is in the middle of, once every conflict is resolved and staged: a merge is committed with its own message. */
export function conclude(dir: string): void {
  const busy = busyOf(dir);
  if (!busy) throw new CheckoutError('git is not in the middle of anything', 'invalid');
  if (status(dir).conflicted.length) throw new CheckoutError('Some files are still in conflict: resolve each one and stage it first.', 'invalid');
  const editor = { ...ENV, GIT_EDITOR: 'true' };
  const args = busy === 'merging' ? ['commit', '-q', '--no-edit'] : [busy === 'rebasing' ? 'rebase' : busy === 'cherry-picking' ? 'cherry-pick' : 'revert', '--continue'];
  const r = spawnSync('git', ['-C', dir, ...args], { encoding: 'utf8', env: editor, timeout: 5 * 60_000 });
  if (r.status !== 0) {
    if (busyOf(dir) && status(dir).conflicted.length) return; // the next commit of a rebase conflicts too: resolve those
    throw new CheckoutError(said(r.stderr ?? '', r.stdout ?? ''));
  }
}

/** A commit already on the remote is never rewritten here. */
function notPushed(dir: string, what: string): void {
  if (!hasHead(dir)) throw new CheckoutError('There is no commit yet.', 'invalid');
  if (g(dir, ['for-each-ref', '--count=1', '--contains', 'HEAD', '--format=%(refname)', 'refs/remotes']).out.trim()) throw new CheckoutError(`The last commit is already pushed, so it is not ${what} here: make a new commit instead.`, 'invalid');
}

/** Undo the last commit: its changes stay, staged. Refused once it is pushed, and for the first commit. */
export function undoCommit(dir: string): void {
  notBusy(dir);
  notPushed(dir, 'undone');
  if (!g(dir, ['rev-parse', '--verify', '-q', 'HEAD~1']).ok) throw new CheckoutError('The first commit cannot be undone here.', 'invalid');
  must(dir, ['reset', '-q', '--soft', 'HEAD~1']);
}

export interface Stash {
  index: number;
  message: string;
  at: string;
}

export function stashes(dir: string): Stash[] {
  return g(dir, ['stash', 'list', '--format=%gd%x00%gs%x00%cI'])
    .out.split('\n')
    .filter(Boolean)
    .map((l) => {
      const [ref, message, at] = l.split('\0');
      return { index: Number(/\{(\d+)\}/.exec(ref)?.[1] ?? 0), message: message.replace(/^On [^:]+: /, '').replace(/^WIP on [^:]+: /, ''), at };
    });
}

/** Put your changes aside (new files too): the folder goes back to the last commit. */
export function stash(dir: string, message: string): void {
  notBusy(dir);
  const st = status(dir);
  if (!st.staged.length && !st.changes.length && !st.untracked.length) throw new CheckoutError('There are no changes to stash.', 'invalid');
  must(dir, ['stash', 'push', '-q', '--include-untracked', ...(message.trim() ? ['-m', message.trim()] : [])]);
}

const stashRef = (dir: string, index: number) => {
  if (!Number.isInteger(index) || index < 0 || !stashes(dir).some((s) => s.index === index)) throw new CheckoutError(`there is no stash ${index}`, 'invalid');
  return `stash@{${index}}`;
};

/** Bring a stash's changes back; `pop` drops it once they are back. Git refuses over changes it would lose. */
export function unstash(dir: string, index: number, pop: boolean): void {
  notBusy(dir);
  must(dir, ['stash', pop ? 'pop' : 'apply', '-q', '--index', stashRef(dir, index)]);
}

export function dropStash(dir: string, index: number): void {
  must(dir, ['stash', 'drop', '-q', stashRef(dir, index)]);
}

/** Pull and push talk to the remote: async, so the daemon is not held while they do. */
async function remote(dir: string, args: string[]): Promise<void> {
  try {
    await exec('git', ['-C', dir, ...args], { env: ENV, timeout: 3 * 60_000, maxBuffer: 8 << 20 });
  } catch (e) {
    const x = e as { stderr?: string; stdout?: string; message: string; killed?: boolean };
    // push --porcelain says which refs were rejected on stdout
    const rejected = (x.stdout ?? '').split('\n').filter((l) => l.startsWith('!')).join('\n');
    throw new CheckoutError(x.killed ? `git ${args[0]} took over 3 minutes and was stopped` : [rejected, said(x.stderr ?? x.message, x.stdout)].filter(Boolean).join('\n'));
  }
}

/** What the remote has now, branches it deleted gone too: ahead and behind are then true. */
export async function fetch(dir: string): Promise<void> {
  if (!g(dir, ['remote']).out.trim()) throw new CheckoutError('This folder has no remote to fetch from: set one under Settings.');
  await remote(dir, ['fetch', '--prune', '--quiet', 'origin']);
}

/**
 * Pull the current branch from its upstream: fast-forward only (ff), or, when both
 * sides moved, with a merge or a rebase. Conflicts leave git in the middle of it:
 * resolve, stage, and carry on (or abort).
 */
export async function pull(dir: string, how: 'ff' | 'merge' | 'rebase' = 'ff'): Promise<void> {
  notBusy(dir);
  const st = status(dir);
  if (!st.branch) throw new CheckoutError('No branch is checked out (a detached HEAD): switch to a branch first.');
  if (!st.upstream) throw new CheckoutError(`${st.branch} has no upstream to pull from: push it first to publish it.`);
  try {
    await remote(dir, how === 'ff' ? ['pull', '--ff-only'] : how === 'merge' ? ['pull', '--no-rebase', '--no-edit'] : ['pull', '--rebase']);
  } catch (e) {
    if (how !== 'ff' && busyOf(dir) && status(dir).conflicted.length) return; // in conflict: shown, to resolve
    if (how === 'ff' && /Not possible to fast-forward|diverg/i.test((e as Error).message)) throw new CheckoutError(`${st.branch} and ${st.upstream} have both moved on: pull with a merge or a rebase.`, 'conflict');
    throw e;
  }
}

export async function push(dir: string): Promise<void> {
  notBusy(dir);
  const st = status(dir);
  if (!st.branch) throw new CheckoutError('No branch is checked out (a detached HEAD): switch to a branch first.');
  if (!st.remote) throw new CheckoutError('This folder has no remote to push to: set one under Settings.');
  if (isMainBranch(dir, st.branch)) throw new CheckoutError(neverMain(st.branch), 'invalid');
  // never forced: a remote that moved on refuses it. A branch whose upstream has
  // another name (made from origin/main, say) goes to its own name, not there.
  const own = !!st.upstream && st.upstream.slice(st.upstream.indexOf('/') + 1) === st.branch;
  await remote(dir, own ? ['push', '--porcelain'] : ['push', '--porcelain', '-u', 'origin', `refs/heads/${st.branch}:refs/heads/${st.branch}`]);
}

const DIFF_MAX = 2 << 20;

export function diff(dir: string, path: string, mode: 'staged' | 'unstaged' | 'untracked' | 'head' | 'commit', sha?: string): { diff: string; truncated: boolean } {
  let r;
  if (mode === 'untracked') r = g(dir, ['diff', '--no-color', '--no-index', '--', '/dev/null', path]);
  else if (mode === 'staged') r = g(dir, ['diff', '--no-color', '--cached', '--', path]);
  else if (mode === 'unstaged') r = g(dir, ['diff', '--no-color', '--', path]);
  else if (mode === 'head') r = g(dir, hasHead(dir) ? ['diff', '--no-color', 'HEAD', '--', path] : ['diff', '--no-color', '--cached', '--', path]);
  else {
    if (!sha) throw new CheckoutError('which commit?', 'invalid');
    r = g(dir, ['show', '--no-color', '--format=', '--diff-merges=first-parent', sha, '--', path]);
  }
  // diff --no-index answers 1 when the files differ
  if (r.status !== 0 && !(mode === 'untracked' && r.status === 1)) throw new CheckoutError(said(r.err, r.out), 'invalid');
  return { diff: r.out.slice(0, DIFF_MAX), truncated: r.out.length > DIFF_MAX };
}

const SEP = '\x1f';
/** git log's format for a commit line, with the trailers that say which card or pull request it landed from. */
export const LOG_FORMAT = `--format=%H${SEP}%s${SEP}%an${SEP}%aI${SEP}%(trailers:key=Drydock-Card,valueonly,separator=)${SEP}%(trailers:key=Drydock-PR,valueonly,separator=)`;

/** Commit lines from `git log` output in LOG_FORMAT; `title` names a card. */
export function commitLines(out: string, title: (card: string) => string | null): CommitLine[] {
  return out
    .split('\n')
    .filter(Boolean)
    .map((l) => {
      const [sha, subject, author, at, card, pr] = l.split(SEP);
      let cardTitle: string | null = null;
      if (card?.trim()) {
        try {
          cardTitle = title(card.trim());
        } catch {}
      }
      return { sha, subject, author, at, card: card?.trim() || null, cardTitle, pr: pr?.trim() || null };
    });
}

export function log(dir: string, ref: string, limit: number, skip: number, title: (card: string) => string | null): { commits: CommitLine[]; more: boolean } {
  if (ref.startsWith('-')) throw new CheckoutError(`${ref} is not a branch or commit`, 'invalid');
  if (!hasHead(dir)) return { commits: [], more: false };
  const r = g(dir, ['log', ref, '-n', String(limit + 1), '--skip', String(skip), LOG_FORMAT, '--']);
  if (!r.ok) throw new CheckoutError(said(r.err), 'invalid');
  const commits = commitLines(r.out, title);
  return { commits: commits.slice(0, limit), more: commits.length > limit };
}

export function show(dir: string, sha: string, title: (card: string) => string | null): CommitDetail {
  const head = g(dir, ['show', '-s', LOG_FORMAT, sha, '--']);
  if (!head.ok) throw new CheckoutError(`there is no commit ${sha} here`, 'invalid');
  const [line] = commitLines(head.out, title);
  const [body, email, parents] = must(dir, ['show', '-s', `--format=%b${SEP}%ae${SEP}%P`, sha, '--']).split(SEP);
  const names = must(dir, ['show', '--format=', '--no-renames', '--name-status', '-z', '--diff-merges=first-parent', sha, '--']).split('\0').filter(Boolean);
  const counts = new Map<string, [number | null, number | null]>();
  for (const l of must(dir, ['show', '--format=', '--no-renames', '--numstat', '-z', '--diff-merges=first-parent', sha, '--']).split('\0').filter(Boolean)) {
    const [a, d, path] = l.replace(/^\n/, '').split('\t');
    counts.set(path, [a === '-' ? null : Number(a), d === '-' ? null : Number(d)]);
  }
  const files: CommitDetail['files'] = [];
  for (let i = 0; i + 1 < names.length && files.length < 1000; i += 2) {
    const path = names[i + 1];
    const [additions, deletions] = counts.get(path) ?? [null, null];
    files.push({ path, status: letter(names[i].replace(/^\n/, '')[0]), additions, deletions });
  }
  return { ...line, body: body.trim(), email, parents: parents.trim().split(' ').filter(Boolean), files };
}

const FIND_MAX = 20_000;
const SKIP = new Set(['node_modules', '.git', '.drydock', 'dist', 'build', 'out', 'target', '.next', '.nuxt', '.venv', 'venv', '__pycache__', 'Pods', '.gradle', '.dart_tool', 'coverage', '.cache', '.turbo', 'vendor']);

/** Every file in the folder: what git tracks (still there) and new files it does not ignore; without git, a bounded walk. */
export function findFiles(dir: string, repo: boolean): { files: string[]; truncated: boolean; git: boolean } {
  if (repo) {
    const r = g(dir, ['ls-files', '-z', '--cached', '--others', '--exclude-standard']);
    const deleted = new Set(g(dir, ['ls-files', '-z', '--deleted']).out.split('\0'));
    const all = [...new Set(r.out.split('\0').filter((p) => p && !deleted.has(p)))];
    return { files: all.slice(0, FIND_MAX), truncated: all.length > FIND_MAX, git: true };
  }
  const files: string[] = [];
  let truncated = false;
  const walk = (at: string, depth: number) => {
    if (depth > 20 || truncated) return;
    let entries;
    try {
      entries = readdirSync(at, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (e.name === '.DS_Store' || SKIP.has(e.name)) continue;
      const p = join(at, e.name);
      if (e.isDirectory()) walk(p, depth + 1);
      else if (e.isFile() || (e.isSymbolicLink() && statSafe(p))) {
        if (files.length >= FIND_MAX) return void (truncated = true);
        files.push(relative(dir, p));
      }
    }
  };
  walk(dir, 0);
  return { files, truncated, git: false };
}

const statSafe = (p: string) => {
  try {
    return statSync(p).isFile();
  } catch {
    return false;
  }
};

const MATCHES = 2000;
const FILES = 300;

/** git grep over the folder (tracked files and new ones git does not ignore). */
export function search(dir: string, query: string, matchCase: boolean, regex: boolean): { results: { path: string; lines: { line: number; text: string }[] }[]; truncated: boolean } {
  const r = g(dir, ['grep', '-n', '-I', '-z', '--no-color', '--untracked', ...(matchCase ? [] : ['-i']), regex ? '-E' : '-F', '-e', query], { timeoutMs: 30_000, maxBuffer: 16 << 20 });
  // 1: nothing found; a search that found too much to keep is cut short (what was read is used)
  let truncated = r.status === null && r.out.length > 0;
  if (!r.ok && r.status !== 1 && !truncated) throw new CheckoutError(regex ? `That is not a pattern git can search for: ${said(r.err)}` : said(r.err), 'invalid');
  const byFile = new Map<string, { line: number; text: string }[]>();
  let n = 0;
  for (const rec of r.out.split('\n')) {
    if (!rec) continue;
    const [path, line, ...rest] = rec.split('\0');
    if (!byFile.has(path)) {
      if (byFile.size >= FILES) {
        truncated = true;
        break;
      }
      byFile.set(path, []);
    }
    if (++n > MATCHES) {
      truncated = true;
      break;
    }
    byFile.get(path)!.push({ line: Number(line), text: rest.join('\0').slice(0, 400) });
  }
  return { results: [...byFile].map(([path, lines]) => ({ path, lines })), truncated };
}
