// Git, for the library and for workspaces. The library's history: the daemon
// commits around the operations that must be able to roll back (package
// upgrades) and records what each package was installed from. A workspace's
// repository: cards work on branches in worktrees of their own, and land on the
// workspace's target branch without touching the user's working tree (see
// docs/git-plan.md). Git never prompts here: a call that needs a sign-in fails.
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

const ID = ['-c', 'user.name=Drydock', '-c', 'user.email=drydock@localhost', '-c', 'commit.gpgsign=false'];
const ENV = { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: 'echo', GCM_INTERACTIVE: 'never' };

export function git(cwd: string, args: string[]): string {
  return execFileSync('git', [...ID, ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: ENV }).trim();
}

export const hasGit = (): boolean => {
  try {
    execFileSync('git', ['--version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
};

export const isRepo = (root: string) => existsSync(join(root, '.git'));

/** Commit everything that changed (no-op when nothing did). Returns the new HEAD, or null when there is no repo. */
export function commitAll(root: string, message: string): string | null {
  if (!isRepo(root)) return null;
  git(root, ['add', '-A']);
  if (git(root, ['status', '--porcelain'])) git(root, ['commit', '-q', '-m', message]);
  return git(root, ['rev-parse', 'HEAD']);
}

/** Put the working tree back to `rev`: tracked files restored, new files removed. */
export function resetTo(root: string, rev: string): void {
  git(root, ['reset', '-q', '--hard', rev]);
  git(root, ['clean', '-q', '-fd', '--', 'notes', 'collections', 'packages']);
}

/** Clone a git URL's default branch into `dir`; returns the commit. */
export function clone(url: string, dir: string): string {
  execFileSync('git', ['clone', '-q', '--depth', '1', url, dir], { stdio: ['ignore', 'pipe', 'pipe'], env: ENV });
  return git(dir, ['rev-parse', 'HEAD']);
}

export const isGitUrl = (s: string) => /^(?:https?|ssh|git|file):\/\/|^[\w.-]+@[\w.-]+:|\.git$/.test(s);

// ── a workspace's repository ──

export class GitError extends Error {
  constructor(
    message: string,
    readonly kind: 'conflict' | 'failed' = 'failed',
    readonly files: string[] = [],
  ) {
    super(message);
  }
}

export interface Who {
  name: string;
  email: string;
}

/** Run git in a repository (or a worktree of it); `who` signs the commit it makes. Throws a GitError with git's own words. */
export function run(dir: string, args: string[], opts: { author?: Who; committer?: Who; timeoutMs?: number } = {}): string {
  const env: NodeJS.ProcessEnv = { ...ENV };
  if (opts.author) Object.assign(env, { GIT_AUTHOR_NAME: opts.author.name, GIT_AUTHOR_EMAIL: opts.author.email });
  const c = opts.committer ?? opts.author;
  if (c) Object.assign(env, { GIT_COMMITTER_NAME: c.name, GIT_COMMITTER_EMAIL: c.email });
  const r = spawnSync('git', ['-C', dir, '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8', env, timeout: opts.timeoutMs ?? 120_000, maxBuffer: 64 << 20 });
  if (r.error) throw new GitError(`git ${args[0]}: ${r.error.message}`);
  if (r.status !== 0) throw new GitError(`git ${args[0]}: ${(r.stderr || r.stdout || '').trim().split('\n')[0] || `exit ${r.status}`}`);
  return r.stdout.trim();
}

/** Like run, but a non-zero exit is an answer, not an error. */
export function attempt(dir: string, args: string[]): { ok: boolean; out: string; err: string } {
  const r = spawnSync('git', ['-C', dir, ...args], { encoding: 'utf8', env: ENV, timeout: 120_000, maxBuffer: 64 << 20 });
  return { ok: r.status === 0, out: (r.stdout ?? '').trim(), err: (r.stderr ?? '').trim() };
}

export const revOf = (repo: string, ref: string): string | null => {
  const r = attempt(repo, ['rev-parse', '--verify', '-q', `${ref}^{commit}`]);
  return r.ok ? r.out : null;
};

/** The repository's own git identity (user.name and user.email), if it has one. */
export function identityOf(repo: string): Who | null {
  const name = attempt(repo, ['config', 'user.name']).out;
  const email = attempt(repo, ['config', 'user.email']).out;
  return name && email ? { name, email } : null;
}

/** The branch a workspace's cards land on, when none is set: the remote's default, else main, else the branch checked out. */
export function defaultTarget(repo: string): string {
  const remote = attempt(repo, ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD']);
  if (remote.ok && remote.out.startsWith('origin/') && revOf(repo, remote.out.slice(7))) return remote.out.slice(7);
  if (revOf(repo, 'main')) return 'main';
  const head = attempt(repo, ['branch', '--show-current']);
  return head.ok && head.out ? head.out : 'main';
}

/** The folder that has `branch` checked out (the repository itself or one of its worktrees), if any. */
export function checkedOutAt(repo: string, branch: string): string | null {
  let at: string | null = null;
  for (const line of run(repo, ['worktree', 'list', '--porcelain']).split('\n')) {
    if (line.startsWith('worktree ')) at = line.slice(9);
    else if (line === `branch refs/heads/${branch}`) return at;
  }
  return null;
}

/** The files that conflict when `theirs` is merged into `ours` (none: it merges cleanly). */
export function conflicts(repo: string, ours: string, theirs: string): string[] {
  const r = attempt(repo, ['merge-tree', '--write-tree', '--name-only', '--no-messages', ours, theirs]);
  if (r.ok) return [];
  const lines = r.out.split('\n').slice(1).filter(Boolean);
  if (!lines.length) throw new GitError(`git merge-tree: ${r.err.split('\n')[0] || 'failed'}`);
  return [...new Set(lines)];
}

/** How far `branch` is behind `target`: commits on the target it does not have. */
export const behind = (repo: string, branch: string, target: string): number => Number(attempt(repo, ['rev-list', '--count', `${branch}..${target}`]).out || 0);

/**
 * Move `target` from `from` to `to` without disturbing anyone's working tree: a
 * checkout that has it is fast-forwarded (git keeps uncommitted edits to other
 * files); if its edits touch the same files, nothing moves. Otherwise the ref is
 * moved, checked against `from`.
 */
function advance(repo: string, target: string, from: string, to: string): { checkout: string | null } {
  const at = checkedOutAt(repo, target);
  if (at) {
    const r = attempt(at, ['merge', '--ff-only', '-q', to]);
    if (!r.ok) {
      const files = r.err.split('\n').filter((l) => /^\t/.test(l)).map((l) => l.trim());
      throw new GitError(`${target} is checked out in ${at} with uncommitted changes to ${files.length ? files.join(', ') : 'the same files'}: commit or stash them, then try again`, 'conflict', files);
    }
    return { checkout: at };
  }
  run(repo, ['update-ref', '-m', 'Drydock: land', `refs/heads/${target}`, to, from]);
  return { checkout: null };
}

export interface Landed {
  /** the commit now at the tip of the target */
  commit: string;
  /** where the target was before */
  previous: string;
  /** the folder that has the target checked out and was brought along, if any */
  checkout: string | null;
}

/**
 * Land `head` on `target`: squash (one commit, authored by `author`) or merge (a
 * merge commit). Computed with merge-tree, so no working tree is used; refused
 * with the conflicting files when it does not merge cleanly.
 */
export function land(repo: string, o: { target: string; head: string; mode: 'squash' | 'merge'; message: string; author: Who; committer: Who }): Landed {
  const previous = revOf(repo, o.target) ?? (() => { throw new GitError(`there is no branch ${o.target}`); })();
  const files = conflicts(repo, previous, o.head);
  if (files.length) throw new GitError(`it does not merge cleanly into ${o.target}: ${files.join(', ')} changed there too`, 'conflict', files);
  const tree = run(repo, ['merge-tree', '--write-tree', '--no-messages', previous, o.head]).split('\n')[0];
  const parents = o.mode === 'merge' ? ['-p', previous, '-p', o.head] : ['-p', previous];
  const commit = run(repo, ['commit-tree', tree, ...parents, '-m', o.message], { author: o.mode === 'merge' ? o.committer : o.author, committer: o.committer });
  return { commit, previous, ...advance(repo, o.target, previous, commit) };
}

/** Undo a landed commit on `target`: a commit that reverses exactly what it changed, landed the same way. */
export function unland(repo: string, o: { target: string; commit: string; message: string; committer: Who }): Landed {
  const previous = revOf(repo, o.target) ?? (() => { throw new GitError(`there is no branch ${o.target}`); })();
  // a three-way merge with the landed commit as base and its parent as theirs takes away exactly what it added
  const r = attempt(repo, ['merge-tree', '--write-tree', '--name-only', '--no-messages', `--merge-base=${o.commit}`, previous, `${o.commit}^1`]);
  if (!r.ok) throw new GitError(`it cannot be undone cleanly: ${r.out.split('\n').slice(1).join(', ') || r.err}`, 'conflict', r.out.split('\n').slice(1));
  const commit = run(repo, ['commit-tree', r.out.split('\n')[0], '-p', previous, '-m', o.message], { author: o.committer, committer: o.committer });
  return { commit, previous, ...advance(repo, o.target, previous, commit) };
}

/** Remove a worktree and, when asked, its branch; quiet when either is already gone. */
export function removeWorktree(repo: string, dir: string | null, branch?: string | null): void {
  // Drydock locks a card's worktree (changes.ts workdir), so a prune when another card lands cannot unlink it
  if (dir) attempt(repo, ['worktree', 'unlock', dir]);
  if (dir && existsSync(dir)) attempt(repo, ['worktree', 'remove', '--force', dir]);
  attempt(repo, ['worktree', 'prune']);
  if (branch) attempt(repo, ['branch', '-D', branch]);
}
