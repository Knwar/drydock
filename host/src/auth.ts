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
//            only to its processes; or one MCP connection (Claude Code, Codex,
//            …), by a token made when the user adds it. Connection tokens
//            survive restarts: only their SHA-256 is kept, in
//            <home>/connections.json.
// - none:    everything else.
//
// user and local are the owner: they may do anything. A package or an agent
// may do only what its grant names, and its token dies with its time-to-live.
// Each API method declares an access level: public (the handshake), granted
// (any caller with a token; the method then checks the grant), owner.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Access, Grant } from '@drydock/sdk';

export type { Access, Grant };

export type Principal =
  | { kind: 'user' }
  | { kind: 'local' }
  | { kind: 'package'; id: string; grant: Grant }
  | { kind: 'agent'; id: string; grant: Grant }
  | { kind: 'none' };

export type Scoped = Extract<Principal, { kind: 'package' | 'agent' }>;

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
const sha = (t: string) => createHash('sha256').update(t).digest('hex');

/** A lasting connection for an outside agent (an MCP client). */
export interface Connection {
  name: string;
  grant: Grant;
  createdAt: string;
  /** sha-256 of its token; the token itself is never stored */
  hash: string;
}

export const CONNECTION_NAME = /^[a-z0-9][a-z0-9-]{0,39}$/;

export class Auth {
  readonly localToken: string;
  readonly sessionKey: string;
  private scoped = new Map<string, { who: Scoped; expiresAt: number | null }>();
  private connectionsFile: string;
  private connections: Connection[];

  /** `home` is the daemon's home (~/.drydock). DRYDOCK_TOKEN overrides the local token (tests). */
  constructor(home: string, env: NodeJS.ProcessEnv = process.env) {
    this.localToken = env.DRYDOCK_TOKEN || secretFile(join(home, 'token'));
    this.sessionKey = env.DRYDOCK_TOKEN ? `${env.DRYDOCK_TOKEN}-session` : secretFile(join(home, 'session.key'));
    this.connectionsFile = join(home, 'connections.json');
    try {
      this.connections = JSON.parse(readFileSync(this.connectionsFile, 'utf8'));
    } catch {
      this.connections = [];
    }
  }

  private saveConnections(): void {
    mkdirSync(join(this.connectionsFile, '..'), { recursive: true });
    writeFileSync(this.connectionsFile, JSON.stringify(this.connections, null, 2) + '\n', { mode: 0o600 });
    chmodSync(this.connectionsFile, 0o600);
  }

  listConnections(): Omit<Connection, 'hash'>[] {
    return this.connections.map(({ hash: _, ...c }) => c);
  }

  /** Add (or replace) a connection; returns its token, which is shown once and never stored. */
  addConnection(name: string, grant: Grant, now = new Date()): string {
    if (!CONNECTION_NAME.test(name)) throw new Error('a connection name is lowercase letters, digits and -');
    const token = `con_${randomBytes(24).toString('base64url')}`;
    this.connections = [...this.connections.filter((c) => c.name !== name), { name, grant, createdAt: now.toISOString(), hash: sha(token) }];
    this.saveConnections();
    return token;
  }

  removeConnection(name: string): boolean {
    const before = this.connections.length;
    this.connections = this.connections.filter((c) => c.name !== name);
    if (this.connections.length === before) return false;
    this.saveConnections();
    return true;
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
      if (bearer.startsWith('con_')) {
        const h = sha(bearer);
        const c = this.connections.find((x) => same(x.hash, h));
        if (c) return { kind: 'agent', id: `mcp:${c.name}`, grant: c.grant };
      }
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

export function canManageSkills(p: Principal): boolean {
  if (isOwner(p)) return true;
  return p.kind !== 'none' && (p.grant.manageSkills ?? false);
}

/** Only a package or agent whose grant names the secret may read it: not the owner, and never through '*'. */
export function canReadSecret(p: Principal, name: string): boolean {
  return (p.kind === 'package' || p.kind === 'agent') && (p.grant.secrets ?? []).includes(name);
}
