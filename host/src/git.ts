// The workspace's history. Git gives undo for everything on disk; the daemon
// commits around the operations that must be able to roll back (package
// upgrades) and records what each package was installed from.
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

const ID = ['-c', 'user.name=Drydock', '-c', 'user.email=drydock@localhost', '-c', 'commit.gpgsign=false'];

export function git(cwd: string, args: string[]): string {
  return execFileSync('git', [...ID, ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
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
  git(root, ['clean', '-q', '-fd', '--', 'notes', 'boards', 'collections', 'packages']);
}

/** Clone a git URL's default branch into `dir`; returns the commit. */
export function clone(url: string, dir: string): string {
  execFileSync('git', ['clone', '-q', '--depth', '1', url, dir], { stdio: ['ignore', 'pipe', 'pipe'] });
  return git(dir, ['rev-parse', 'HEAD']);
}

export const isGitUrl = (s: string) => /^(?:https?|ssh|git|file):\/\/|^[\w.-]+@[\w.-]+:|\.git$/.test(s);
