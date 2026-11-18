// Password managers as where keys come from (docs/deploy-plan.md 11.6): a
// secret may hold a reference instead of a value ("ref:bws://<id>"), read
// from the manager when a command or request uses it, held in memory for that
// use only, never written anywhere.
//   Bitwarden                  bw://<item id>/<field>   the bw CLI, unlocked from Settings (the session key in memory only)
//   Bitwarden Secrets Manager  bws://<secret id>        the bws CLI, with a machine account's access token (stored encrypted)
//   1Password                  op://<vault>/<item>/<field>  the op CLI: the 1Password app (Touch ID), or a service account token
import { execFile } from 'node:child_process';
import type { Secrets } from './secrets.js';

export type Manager = 'bitwarden' | 'bws' | 'onepassword';
export class PasswordsError extends Error {}

/** Bitwarden locks again after this long unused (it can be changed with DRYDOCK_BW_IDLE_MS) */
const IDLE_MS = 15 * 60_000;
const TOKEN: Record<'bws' | 'onepassword', string> = { bws: 'passwords:bws', onepassword: 'passwords:onepassword' };

/** Is this a reference a manager can resolve? */
export const isReference = (s: string) => /^(bw:\/\/[^/\s]+\/[^\s]+|bws:\/\/[0-9a-f-]{8,}|op:\/\/[^/\s]+\/[^/\s]+\/[^\s]+)$/i.test(s);

export interface PasswordsDeps {
  secrets: Secrets;
  env: NodeJS.ProcessEnv;
  log: (msg: string, data?: object) => void;
}

export class Passwords {
  private session: string | null = null;
  private locksAt = 0;
  private timer: NodeJS.Timeout | null = null;
  private idle: number;

  constructor(private d: PasswordsDeps) {
    this.idle = Number(d.env.DRYDOCK_BW_IDLE_MS ?? IDLE_MS);
  }

  /** A CLI run with a minimal environment plus `env`; its stdout, or a failure with what it said. */
  private run(cmd: string, args: string[], env: Record<string, string> = {}): Promise<string> {
    const base: Record<string, string> = {};
    for (const k of ['PATH', 'HOME', 'USER', 'LANG', 'TMPDIR', 'XDG_CONFIG_HOME', 'BITWARDENCLI_APPDATA_DIR']) if (this.d.env[k]) base[k] = this.d.env[k]!;
    return new Promise((resolve, reject) =>
      execFile(cmd, args, { env: { ...base, ...env }, timeout: 30_000, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
        if (err) reject(new PasswordsError((stderr || err.message).trim().split('\n').pop() ?? err.message));
        else resolve(stdout.trim());
      }),
    );
  }

  private installed = async (cmd: string) => this.run(cmd, ['--version']).then(() => true, () => false);

  async status() {
    const [bw, bws, op] = await Promise.all([this.installed('bw'), this.installed('bws'), this.installed('op')]);
    return {
      bitwarden: { installed: bw, unlocked: Boolean(this.session), locksAt: this.session ? new Date(this.locksAt).toISOString() : null },
      bws: { installed: bws, connected: this.d.secrets.has(TOKEN.bws) },
      onepassword: { installed: op, connected: this.d.secrets.has(TOKEN.onepassword) },
    };
  }

  private touch() {
    this.locksAt = Date.now() + this.idle;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => this.lock(), this.idle);
    this.timer.unref();
  }

  /** Unlock Bitwarden with the master password: it goes to bw in that one process's environment, never stored or logged. */
  async unlock(password: string): Promise<void> {
    if (!password) throw new PasswordsError('the master password is required');
    const session = await this.run('bw', ['unlock', '--passwordenv', 'BW_PASSWORD', '--raw'], { BW_PASSWORD: password }).catch((e) => {
      throw new PasswordsError(/not logged in/i.test(e.message) ? 'sign in to Bitwarden first, in a terminal: bw login' : `Bitwarden did not unlock: ${e.message}`);
    });
    if (!session) throw new PasswordsError('Bitwarden did not unlock');
    this.useSession(session);
  }

  /** A session key from `bw unlock --raw` run by the user in their own terminal. */
  useSession(session: string): void {
    this.session = session.trim();
    this.touch();
    this.d.log('Bitwarden unlocked', { locksInMin: Math.round(this.idle / 60_000) });
  }

  lock(): void {
    this.session = null;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  /** A machine account's or service account's token, stored encrypted; null removes it. */
  connect(manager: 'bws' | 'onepassword', token: string | null): void {
    if (token) this.d.secrets.set(TOKEN[manager], token);
    else this.d.secrets.delete(TOKEN[manager]);
  }

  /** The value a reference points to. In memory for the caller's use only. */
  async resolve(ref: string): Promise<string> {
    if (ref.startsWith('bw://')) {
      if (!this.session) throw new PasswordsError('Bitwarden is locked: unlock it to deploy (Settings › Deployment providers)');
      this.touch();
      const [, id, field] = /^bw:\/\/([^/]+)\/(.+)$/.exec(ref) ?? [];
      const item = JSON.parse(await this.run('bw', ['get', 'item', id], { BW_SESSION: this.session }));
      const v = field === 'password' ? item.login?.password : field === 'username' ? item.login?.username : field === 'notes' ? item.notes : item.fields?.find((f: any) => f.name === field)?.value;
      if (typeof v !== 'string' || !v) throw new PasswordsError(`${item.name ?? id} has no ${field}`);
      return v;
    }
    if (ref.startsWith('bws://')) {
      const token = this.d.secrets.get(TOKEN.bws);
      if (!token) throw new PasswordsError('Bitwarden Secrets Manager is not connected (Settings › Deployment providers)');
      const out = JSON.parse(await this.run('bws', ['secret', 'get', ref.slice('bws://'.length), '--output', 'json'], { BWS_ACCESS_TOKEN: token }));
      if (typeof out.value !== 'string') throw new PasswordsError(`${ref} has no value`);
      return out.value;
    }
    if (ref.startsWith('op://')) {
      const token = this.d.secrets.get(TOKEN.onepassword);
      return this.run('op', ['read', ref], token ? { OP_SERVICE_ACCOUNT_TOKEN: token } : {});
    }
    throw new PasswordsError(`${ref} is not a reference Drydock reads (bw://, bws://, op://)`);
  }

  /** Whether a reference can be read, and what it is, without its value. */
  async check(ref: string): Promise<{ found: boolean; name?: string; problem?: string }> {
    if (!isReference(ref)) return { found: false, problem: 'not a reference (bw://<item>/<field>, bws://<secret id>, op://<vault>/<item>/<field>)' };
    try {
      const v = await this.resolve(ref);
      return { found: Boolean(v), name: ref.split('/').slice(2).join('/') };
    } catch (e) {
      return { found: false, problem: (e as Error).message };
    }
  }
}
