// Who is calling, and what each caller may do. Every request passes the
// request gate first (request-gate.ts); this decides the rest.
//
// Callers:
// - user:    the web app, by an HttpOnly SameSite=Strict session cookie it gets
//            from the session handshake (only a same-origin browser request is
//            handed one);
// - local:   the CLI and the user's own tools, by the token in <home>/token
//            (readable by the user only; agents and packages are denied it);
// - package: one installed package's code in the extension host, by a token
//            minted when the package activates;
// - agent:   one agent session, by a token minted for that session and given
//            only to its processes.
// - none:    everything else.
//
// user and local are the owner: they may do anything. A package or an agent
// may do only what its grant names, and its token dies with its time-to-live.
// Each API method declares an access level: public (the handshake), granted
// (any caller with a token; the method then checks the grant), owner.
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/** What a package or an agent may touch. '*' in a list means all. */
export interface Grant {
  collections: { read: string[]; write: string[] };
  tools: string[];
  spawnAgents: boolean;
}

export type Principal =
  | { kind: 'user' }
  | { kind: 'local' }
  | { kind: 'package'; id: string; grant: Grant }
  | { kind: 'agent'; id: string; grant: Grant }
  | { kind: 'none' };

export type Scoped = Extract<Principal, { kind: 'package' | 'agent' }>;

export type Access = 'public' | 'granted' | 'owner';

export const SESSION_COOKIE = 'drydock_session';

/** A secret kept in a file only the user can read; made once and reused (several daemons may share a home). */
function secretFile(path: string): string {
  if (existsSync(path)) {
    const v = readFileSync(path, 'utf8').trim();
    if (v.length >= 32) return v;
  }
  mkdirSync(join(path, '..'), { recursive: true });
  const v = randomBytes(32).toString('base64url');
  writeFileSync(path, v + '\n', { mode: 0o600 });
  chmodSync(path, 0o600);
  return v;
}

const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

export class Auth {
  readonly localToken: string;
  readonly sessionKey: string;
  private scoped = new Map<string, { who: Scoped; expiresAt: number | null }>();

  /** `home` is the daemon's home (~/.drydock). DRYDOCK_TOKEN overrides the local token (tests). */
  constructor(home: string, env: NodeJS.ProcessEnv = process.env) {
    this.localToken = env.DRYDOCK_TOKEN || secretFile(join(home, 'token'));
    this.sessionKey = env.DRYDOCK_TOKEN ? `${env.DRYDOCK_TOKEN}-session` : secretFile(join(home, 'session.key'));
  }

  /** A token for one package or agent session; it lapses after `ttlMs` (never, when absent) or on revoke. */
  mint(who: Scoped, opts: { ttlMs?: number; now?: number } = {}): string {
    const t = `${who.kind === 'package' ? 'pkg' : 'agt'}_${randomBytes(24).toString('base64url')}`;
    this.scoped.set(t, { who, expiresAt: opts.ttlMs === undefined ? null : (opts.now ?? Date.now()) + opts.ttlMs });
    return t;
  }

  revoke(token: string): void {
    this.scoped.delete(token);
  }

  /** The caller behind these request headers (HTTP or a WebSocket handshake). */
  resolve(headers: { authorization?: string; cookie?: string }, now = Date.now()): Principal {
    const bearer = /^Bearer\s+(\S+)$/i.exec(headers.authorization ?? '')?.[1];
    if (bearer) {
      const s = this.scoped.get(bearer);
      if (s) {
        if (s.expiresAt !== null && now >= s.expiresAt) {
          this.scoped.delete(bearer);
          return { kind: 'none' };
        }
        return s.who;
      }
      if (same(bearer, this.localToken)) return { kind: 'local' };
      return { kind: 'none' };
    }
    const cookie = cookieValue(headers.cookie, SESSION_COOKIE);
    if (cookie && same(cookie, this.sessionKey)) return { kind: 'user' };
    return { kind: 'none' };
  }

  /** The cookie the web app gets from the session handshake. */
  sessionCookie(): string {
    return `${SESSION_COOKIE}=${this.sessionKey}; HttpOnly; SameSite=Strict; Path=/; Max-Age=31536000`;
  }
}

export function cookieValue(header: string | undefined, name: string): string | null {
  for (const part of (header ?? '').split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) return v.join('=');
  }
  return null;
}

const isOwner = (p: Principal) => p.kind === 'user' || p.kind === 'local';
const listed = (list: string[], name: string) => list.includes('*') || list.includes(name);

/** May this caller use a method at this access level? */
export function allowed(access: Access, p: Principal): boolean {
  if (access === 'public') return true;
  if (access === 'granted') return p.kind !== 'none';
  return isOwner(p);
}

export function canRead(p: Principal, collection: string): boolean {
  if (isOwner(p)) return true;
  if (p.kind === 'none') return false;
  // whoever may write a collection may read it
  return listed(p.grant.collections.read, collection) || listed(p.grant.collections.write, collection);
}

export function canWrite(p: Principal, collection: string): boolean {
  if (isOwner(p)) return true;
  return p.kind !== 'none' && listed(p.grant.collections.write, collection);
}

export function canCallTool(p: Principal, tool: string): boolean {
  if (isOwner(p)) return true;
  return p.kind !== 'none' && listed(p.grant.tools, tool);
}

export function canSpawnAgents(p: Principal): boolean {
  if (isOwner(p)) return true;
  return p.kind !== 'none' && p.grant.spawnAgents;
}
