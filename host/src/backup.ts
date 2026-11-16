// The library backed up to a remote of the user's: its history committed, then
// pushed (never forced) to that remote with the machine's own git sign-in, on
// demand and, when the user asks, daily. Nothing is pushed while no remote is set.
import type { BackupInfo } from '@drydock/sdk';
import { attempt, commitAll, isRepo } from './git.js';
import { readLibraryFile, writeLibraryFile, type LibraryPaths } from './library.js';

const REMOTE = 'drydock-backup';
const DAY = 24 * 3600_000;

export class BackupError extends Error {}

export class Backup {
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(
    private lib: LibraryPaths,
    private log: (msg: string, data?: object) => void,
  ) {}

  info(): BackupInfo {
    return readLibraryFile(this.lib).backup;
  }

  /** Where to back up (null: nowhere) and whether daily. */
  set(remote: string | null, daily: boolean): BackupInfo {
    const url = remote?.trim() || null;
    if (url?.startsWith('-')) throw new BackupError('that is not a git remote');
    if (url && !isRepo(this.lib.root)) throw new BackupError('this library has no git history to back up');
    if (url) {
      const has = attempt(this.lib.root, ['remote', 'get-url', REMOTE]).ok;
      const r = attempt(this.lib.root, ['remote', has ? 'set-url' : 'add', REMOTE, url]);
      if (!r.ok) throw new BackupError(r.err.split('\n')[0]);
    } else attempt(this.lib.root, ['remote', 'remove', REMOTE]);
    const file = readLibraryFile(this.lib);
    writeLibraryFile(this.lib, { ...file, backup: { ...file.backup, remote: url, daily: url ? daily : false } });
    return this.info();
  }

  /** Commit the library's history, then push it to the backup remote. The outcome is kept (and returned). */
  now(): BackupInfo {
    const file = readLibraryFile(this.lib);
    if (!file.backup.remote) throw new BackupError('set where to back up first');
    let last: BackupInfo['last'];
    try {
      const commit = commitAll(this.lib.root, 'Backup');
      const branch = attempt(this.lib.root, ['branch', '--show-current']).out || 'main';
      const r = attempt(this.lib.root, ['push', '--porcelain', REMOTE, `refs/heads/${branch}:refs/heads/${branch}`]);
      last = { at: new Date().toISOString(), ok: r.ok, message: r.ok ? `Backed up to ${file.backup.remote}` : (r.err.split('\n').find((l) => /rejected|error|fatal/i.test(l)) ?? r.err.split('\n')[0]).trim(), commit };
    } catch (e) {
      last = { at: new Date().toISOString(), ok: false, message: String((e as Error).message).split('\n')[0], commit: null };
    }
    const now = readLibraryFile(this.lib);
    writeLibraryFile(this.lib, { ...now, backup: { ...now.backup, last } });
    if (!last.ok) this.log('backup failed', { message: last.message });
    return this.info();
  }

  /** Daily backups: checked every hour, run when the last is a day old. */
  start(): void {
    const tick = () => {
      const b = this.info();
      if (b.daily && b.remote && (!b.last || Date.now() - Date.parse(b.last.at) >= DAY)) this.now();
    };
    this.timer = setInterval(tick, 3600_000);
    this.timer.unref?.();
    setTimeout(tick, 60_000).unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
  }
}
