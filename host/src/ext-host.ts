// The daemon's side of the extension host: starts the child process, activates
// packages in it lazily (the first time one of their triggers fires), and
// carries filter, event and stream calls to it. It is the hook bus's Invoker.
//
// If the child dies, every call in flight fails (filters are skipped, events
// retried by the dispatcher), each package's token is revoked, and the next
// call starts a new child, after a backoff that grows while it keeps dying.
import { fork, type ChildProcess } from 'node:child_process';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import type { Auth } from './auth.js';
import type { Invoker } from './hook-bus.js';
import { grantOf, type LoadedPackage } from './packages.js';
import type { FilterResult, HookEvent, Manifest, ToolCaller } from '@drydock/sdk';

const MAIN = join(import.meta.dirname, '..', '..', 'ext-host', 'src', 'main.ts');
const TSX = createRequire(import.meta.url).resolve('tsx');

export const ACTIVATE_TIMEOUT_MS = 15_000;
export const CALL_TIMEOUT_MS = 30_000;
const MIN_BACKOFF_MS = 250;
const MAX_BACKOFF_MS = 30_000;
/** A child that stayed up this long resets the backoff. */
const STABLE_MS = 60_000;

interface Pending {
  resolve: (v: unknown) => void;
  reject: (e: Error) => void;
  timer: NodeJS.Timeout;
}

export class ExtensionHost implements Invoker {
  private child: ChildProcess | null = null;
  private starting: Promise<ChildProcess> | null = null;
  private pending = new Map<number, Pending>();
  private next = 1;
  private active = new Map<string, Promise<void>>();
  private tokens = new Map<string, string>();
  private crashes = 0;
  private startedAt = 0;
  private notBefore = 0;
  private stopped = false;
  /** how many times the child has been started (for status and tests) */
  starts = 0;

  constructor(
    /** an enabled, cleanly loaded package by name, or null */
    private lookup: (pkg: string) => (LoadedPackage & { manifest: Manifest }) | null,
    private auth: Auth,
    private daemonUrl: () => string,
    private log: (msg: string, data?: object) => void = () => {},
  ) {}

  get pid(): number | null {
    return this.child?.pid ?? null;
  }

  isActive(pkg: string): boolean {
    return this.active.has(pkg);
  }

  private spawn(): Promise<ChildProcess> {
    if (this.child) return Promise.resolve(this.child);
    if (this.stopped) return Promise.reject(new Error('extension host stopped'));
    if (Date.now() < this.notBefore) return Promise.reject(new Error('extension host is restarting'));
    this.starting ??= new Promise<ChildProcess>((resolve, reject) => {
      const child = fork(MAIN, [], { execArgv: ['--import', TSX], stdio: ['ignore', 'inherit', 'inherit', 'ipc'], env: { ...process.env, DRYDOCK_TOKEN: '' } });
      this.starts++;
      this.startedAt = Date.now();
      child.on('message', (m: any) => {
        if (m?.ready) {
          this.child = child;
          this.starting = null;
          resolve(child);
        } else if (m?.log) this.log(m.log.message, { package: m.log.package, ...m.log.data });
        else if (typeof m?.id === 'number') {
          const p = this.pending.get(m.id);
          if (!p) return;
          this.pending.delete(m.id);
          clearTimeout(p.timer);
          if (m.error) p.reject(new Error(m.error.message));
          else p.resolve(m.result);
        }
      });
      child.on('exit', (code, signal) => {
        const wasReady = this.child === child;
        this.child = null;
        this.starting = null;
        for (const p of this.pending.values()) {
          clearTimeout(p.timer);
          p.reject(new Error('extension host exited'));
        }
        this.pending.clear();
        this.active.clear();
        for (const t of this.tokens.values()) this.auth.revoke(t);
        this.tokens.clear();
        if (this.stopped) return;
        this.crashes = Date.now() - this.startedAt > STABLE_MS ? 1 : this.crashes + 1;
        this.notBefore = Date.now() + Math.min(MAX_BACKOFF_MS, MIN_BACKOFF_MS * 2 ** (this.crashes - 1));
        this.log('extension host exited', { code, signal, restartInMs: this.notBefore - Date.now() });
        if (!wasReady) reject(new Error('extension host failed to start'));
      });
    });
    return this.starting;
  }

  private async request<T>(method: string, params: object, timeoutMs = CALL_TIMEOUT_MS): Promise<T> {
    const child = await this.spawn();
    const id = this.next++;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`${method} timed out after ${timeoutMs} ms`));
      }, timeoutMs);
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject, timer });
      child.send({ id, method, params });
    });
  }

  /** Activate a package if it is not active yet. Concurrent callers share one activation. */
  ready(pkg: string): Promise<void> {
    let p = this.active.get(pkg);
    if (!p) {
      p = this.activate(pkg);
      this.active.set(pkg, p);
      p.catch(() => this.active.delete(pkg));
    }
    return p;
  }

  private async activate(pkg: string): Promise<void> {
    const loaded = this.lookup(pkg);
    if (!loaded) throw new Error(`${pkg} is not enabled`);
    const token = this.auth.mint({ kind: 'package', id: pkg, grant: grantOf(loaded.manifest) });
    this.tokens.set(pkg, token);
    try {
      const got = await this.request<{ hooks: string[] }>('activate', { package: pkg, dir: loaded.dir, main: loaded.manifest.main, token, daemonUrl: this.daemonUrl(), rev: loaded.manifestHash ?? 'x' }, ACTIVATE_TIMEOUT_MS);
      const missing = loaded.manifest.hooks.map((h) => h.point).filter((p) => !got.hooks.includes(p));
      if (missing.length) this.log('package declares hooks its code does not handle', { package: pkg, missing });
    } catch (e) {
      this.auth.revoke(token);
      this.tokens.delete(pkg);
      throw e;
    }
  }

  /** Forget a package (disable, reload): it re-activates on its next trigger. */
  async deactivate(pkg: string): Promise<void> {
    const t = this.tokens.get(pkg);
    if (t) this.auth.revoke(t);
    this.tokens.delete(pkg);
    if (this.active.delete(pkg) && this.child) await this.request('deactivate', { package: pkg }).catch(() => {});
  }

  async filter(pkg: string, point: string, payload: unknown): Promise<FilterResult> {
    const r = await this.request<FilterResult | null>('filter', { package: pkg, point, payload });
    return r ?? undefined;
  }

  async event(pkg: string, event: HookEvent): Promise<void> {
    await this.ready(pkg);
    await this.request('event', { package: pkg, event });
  }

  async stream(pkg: string, point: string, payload: unknown): Promise<void> {
    await this.ready(pkg);
    await this.request('stream', { package: pkg, point, payload });
  }

  /** Run one of a package's tools. */
  async tool(pkg: string, tool: string, args: unknown, caller?: ToolCaller): Promise<unknown> {
    await this.ready(pkg);
    return this.request('tool', { package: pkg, tool, args, ...(caller ? { caller } : {}) });
  }

  /** What a migration file declares ({ collection, version }). */
  migrationInfo(dir: string, file: string): Promise<unknown> {
    return this.request('migrationInfo', { dir, file });
  }

  /** Run a migration's up() over plain records, in the extension host. */
  migrate(dir: string, file: string, records: unknown[]): Promise<unknown> {
    return this.request('migrate', { dir, file, records }, 120_000);
  }

  stop(): void {
    this.stopped = true;
    this.child?.kill();
  }
}
