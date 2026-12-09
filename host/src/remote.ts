// Remote access (docs/remote-plan.md): the hostnames Drydock may be reached at
// through a tunnel the user runs, and pairing a device with a one-time code.
// The daemon still listens on loopback only; the tunnel (Tailscale serve,
// Cloudflare Tunnel, a reverse proxy) ends HTTPS and passes requests on. Under
// a remote hostname only a paired device's token counts (auth.ts, server.ts).
//
// Pairing: the user starts it on the computer (devices.pairBegin) and gets a
// code, good once for five minutes; the device trades it for its own token
// (devices.pair, the one call a remote hostname answers without a token). The
// code is 100 random bits. Wrong codes are counted: MAX_MISSES in a row end
// the code and stop pairing for LOCK_MS, since every request through a tunnel
// comes from the same loopback address and cannot be told apart.
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { RemoteHost } from '@drydock/sdk';
import type { Auth } from './auth.js';
import { readConfig, writeConfig } from './library.js';

export class RemoteError extends Error {
  constructor(
    message: string,
    readonly kind: 'invalid' | 'forbidden' = 'invalid',
  ) {
    super(message);
  }
}

const CODE_MS = 5 * 60_000;
const MAX_MISSES = 5;
const LOCK_MS = 15 * 60_000;
/** Crockford's base32: no I, L, O or U, so a code read aloud or typed is not mistaken. */
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

/** A code of 20 characters (100 bits), in groups of five: 7KQ2M-… */
function newCode(): string {
  const bytes = randomBytes(20);
  const chars = [...bytes].map((b) => ALPHABET[b & 31]).join('');
  return chars.match(/.{5}/g)!.join('-');
}

/** As typed: case, spaces and dashes do not matter; O, I and L read as 0, 1, 1. */
const normal = (code: string) => code.toUpperCase().replace(/[\s-]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1');

export class Remote {
  private code: { value: string; expiresAt: number } | null = null;
  private misses = 0;
  private lockedUntil = 0;
  /** asked when a device is unpaired: close its open connections */
  onRevoke: (device: string) => void = () => {};

  constructor(
    private auth: Auth,
    private env: NodeJS.ProcessEnv = process.env,
  ) {
    const list = readConfig(env).remote?.hosts;
    // a hostname that is not a plain one (edited in by hand) is left out
    this.list = Array.isArray(list) ? list.filter((h) => RemoteHost.safeParse(h).success) : [];
  }

  /** The remote hostnames, as set in config.json (remote.hosts) when Drydock started, and changed through the API since. */
  hosts(): string[] {
    return this.list;
  }

  private list: string[];

  addHost(host: string): string[] {
    const ok = RemoteHost.safeParse(host);
    if (!ok.success) throw new RemoteError(ok.error.issues[0].message);
    return this.save([...new Set([...this.list, ok.data])]);
  }

  removeHost(host: string): string[] {
    return this.save(this.list.filter((h) => h !== host));
  }

  private save(hosts: string[]): string[] {
    writeConfig({ remote: { ...readConfig(this.env).remote, hosts } }, this.env);
    this.list = hosts;
    return hosts;
  }

  /** A fresh one-time code, replacing any other, and the link to show for each remote hostname. */
  pairBegin(now = Date.now()): { code: string; expiresAt: string; links: string[] } {
    const value = newCode();
    this.code = { value, expiresAt: now + Number(this.env.DRYDOCK_PAIR_MS ?? CODE_MS) };
    // the user starting again on the computer lifts a lockout
    this.misses = 0;
    this.lockedUntil = 0;
    // the code rides in the fragment, which browsers and proxies do not send on
    return { code: value, expiresAt: new Date(this.code.expiresAt).toISOString(), links: this.hosts().map((h) => `https://${h}/pair#${value}`) };
  }

  /** A device trades the code for its token: once, before it expires, unless guessing locked pairing. */
  pair(code: string, name: string, now = Date.now()): { device: string; token: string } {
    if (now < this.lockedUntil) throw new RemoteError('pairing is locked after too many wrong codes: start again on your computer (Settings › Phones and remote access)', 'forbidden');
    const want = this.code;
    const given = Buffer.from(normal(code));
    const right = want && now < want.expiresAt && given.length === Buffer.from(normal(want.value)).length && timingSafeEqual(given, Buffer.from(normal(want.value)));
    if (!right) {
      if (++this.misses >= MAX_MISSES) {
        this.code = null;
        this.lockedUntil = now + LOCK_MS;
      }
      throw new RemoteError(want && now >= want.expiresAt ? 'that code has expired: start again on your computer' : 'that code is not right, or was used already', 'forbidden');
    }
    this.code = null;
    this.misses = 0;
    const out = this.auth.addDevice(name.trim().slice(0, 60));
    return { device: out.id, token: out.token };
  }

  revoke(id: string): boolean {
    const gone = this.auth.removeDevice(id);
    if (gone) this.onRevoke(id);
    return gone;
  }
}
