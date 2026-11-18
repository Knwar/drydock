// The secrets store: ~/.drydock/secrets.sqlite, each value encrypted with
// AES-256-GCM (its name bound in as associated data, so a value cannot be moved
// to another name). The key is 32 random bytes held in the OS keychain (macOS
// Keychain, or the Secret Service on Linux), made the first time a secret is
// set, and read only when one is used. Never in the library, never logged.
// DRYDOCK_SECRETS_KEY (64 hex digits) replaces the keychain, for tests and
// machines without one; DRYDOCK_SECRETS_KEY_FILE names a file holding it (a
// Docker secret, which `docker inspect` doesn't show, unlike an environment
// variable).
import Database from 'better-sqlite3';
import { execFileSync } from 'node:child_process';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const SERVICE = 'Drydock';
const ACCOUNT = 'secrets-key';

export class SecretsError extends Error {}

/** Run a command with `input` on stdin (so a key never shows in argv); its stdout, or null if it failed. */
function run(cmd: string, args: string[], input = ''): string | null {
  try {
    return execFileSync(cmd, args, { input, stdio: ['pipe', 'pipe', 'ignore'], encoding: 'utf8', timeout: 30_000 }).trim();
  } catch {
    return null;
  }
}

/** The key from the OS keychain; made and stored there when `create` and there is none. */
export function keychainKey(env: NodeJS.ProcessEnv, create: boolean): Buffer | null {
  if (env.DRYDOCK_SECRETS_KEY_FILE) {
    const text = existsSync(env.DRYDOCK_SECRETS_KEY_FILE) ? readFileSync(env.DRYDOCK_SECRETS_KEY_FILE, 'utf8').trim() : '';
    if (!/^[0-9a-f]{64}$/i.test(text)) throw new SecretsError(`${env.DRYDOCK_SECRETS_KEY_FILE} must hold 64 hex digits`);
    return Buffer.from(text, 'hex');
  }
  const fixed = env.DRYDOCK_SECRETS_KEY;
  if (fixed) {
    if (!/^[0-9a-f]{64}$/i.test(fixed)) throw new SecretsError('DRYDOCK_SECRETS_KEY must be 64 hex digits');
    return Buffer.from(fixed, 'hex');
  }
  const read = (): string | null =>
    process.platform === 'darwin'
      ? run('/usr/bin/security', ['find-generic-password', '-s', SERVICE, '-a', ACCOUNT, '-w'])
      : process.platform === 'linux'
        ? run('secret-tool', ['lookup', 'service', SERVICE, 'account', ACCOUNT])
        : null;
  const got = read();
  if (got && /^[0-9a-f]{64}$/.test(got)) return Buffer.from(got, 'hex');
  if (!create) return null;

  const hex = randomBytes(32).toString('hex');
  if (process.platform === 'darwin') {
    // `security -i` reads the command from stdin, which keeps the key out of the process list
    run('/usr/bin/security', ['-i'], `add-generic-password -U -s ${SERVICE} -a ${ACCOUNT} -w ${hex}\n`);
  } else if (process.platform === 'linux') {
    run('secret-tool', ['store', '--label=Drydock secrets', 'service', SERVICE, 'account', ACCOUNT], hex);
  }
  if (read() !== hex) throw new SecretsError('could not store the secrets key in the OS keychain. On a machine without one, set DRYDOCK_SECRETS_KEY to 64 hex digits.');
  return Buffer.from(hex, 'hex');
}

export class Secrets {
  private db: Database.Database;
  private key: Buffer | null = null;

  constructor(
    home: string,
    private env: NodeJS.ProcessEnv = process.env,
  ) {
    const file = join(home, 'secrets.sqlite');
    mkdirSync(home, { recursive: true });
    const fresh = !existsSync(file);
    this.db = new Database(file);
    if (fresh) chmodSync(file, 0o600);
    this.db.exec('CREATE TABLE IF NOT EXISTS secrets (name TEXT PRIMARY KEY, iv BLOB NOT NULL, tag BLOB NOT NULL, data BLOB NOT NULL, updated_at TEXT NOT NULL)');
  }

  private keyFor(create: boolean): Buffer {
    this.key ??= keychainKey(this.env, create);
    if (!this.key) throw new SecretsError('the secrets key is not in the OS keychain (it was removed, or this is another machine): set the secrets again');
    return this.key;
  }

  list(): { name: string; updatedAt: string }[] {
    return this.db.prepare<[], { name: string; updatedAt: string }>('SELECT name, updated_at AS updatedAt FROM secrets ORDER BY name').all();
  }

  has(name: string): boolean {
    return Boolean(this.db.prepare('SELECT 1 FROM secrets WHERE name = ?').get(name));
  }

  set(name: string, value: string, now = new Date()): void {
    const iv = randomBytes(12);
    const c = createCipheriv('aes-256-gcm', this.keyFor(true), iv).setAAD(Buffer.from(name));
    const data = Buffer.concat([c.update(value, 'utf8'), c.final()]);
    this.db.prepare('INSERT OR REPLACE INTO secrets (name, iv, tag, data, updated_at) VALUES (?, ?, ?, ?, ?)').run(name, iv, c.getAuthTag(), data, now.toISOString());
  }

  /** The value, or null if there is no such secret. */
  get(name: string): string | null {
    const row = this.db.prepare<[string], { iv: Buffer; tag: Buffer; data: Buffer }>('SELECT iv, tag, data FROM secrets WHERE name = ?').get(name);
    if (!row) return null;
    try {
      const d = createDecipheriv('aes-256-gcm', this.keyFor(false), row.iv).setAAD(Buffer.from(name)).setAuthTag(row.tag);
      return Buffer.concat([d.update(row.data), d.final()]).toString('utf8');
    } catch (e) {
      if (e instanceof SecretsError) throw e;
      throw new SecretsError(`${name} cannot be decrypted with the key in the keychain: set it again`);
    }
  }

  delete(name: string): boolean {
    return this.db.prepare('DELETE FROM secrets WHERE name = ?').run(name).changes > 0;
  }

  close(): void {
    this.db.close();
  }
}
