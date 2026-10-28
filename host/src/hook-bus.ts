// The hook bus: who hooks what, and how each kind of point runs.
//
// Filters run here, in priority order (lower first, package id breaks ties).
// Each handler gets the previous handler's output. A handler that times out,
// throws or returns a value its point's schema rejects is skipped and logged;
// the pipeline goes on. The first veto ends it.
//
// Events do not run here: they are queued in the outbox with the change that
// caused them, and the dispatcher delivers them (dispatcher.ts).
//
// Streams are live and lossy: a subscriber whose queue fills is dropped.
import { FILTER_TIMEOUT_MAX_MS, FILTER_TIMEOUT_MS, HOOK_POINTS, isHookPoint, type FilterResult, type HookEvent, type HookKind, type HookPoint, type Veto } from '@drydock/sdk';

export interface Registration {
  point: HookPoint;
  package: string;
  priority: number;
  timeoutMs: number;
}

/** How the bus reaches package code: the extension host, or a fake in tests. */
export interface Invoker {
  /** Load a package's code if it is not loaded yet. Filters await it before their timeout starts. */
  ready?(pkg: string): Promise<void>;
  /** Run a filter handler. Resolve with its result; reject if it throws. The bus enforces the timeout. */
  filter(pkg: string, point: HookPoint, payload: unknown): Promise<FilterResult>;
  /** Deliver an event. Reject (or throw) to have it retried. */
  event(pkg: string, event: HookEvent): Promise<void>;
  /** Push one stream item; resolve once the handler accepted it. */
  stream(pkg: string, point: HookPoint, payload: unknown): Promise<void>;
}

export interface Stats {
  calls: number;
  timeouts: number;
  vetoes: number;
  errors: number;
  /** recent durations in ms, newest last */
  recent: number[];
}

const RECENT = 200;
export const STREAM_QUEUE = 100;

export class TimeoutError extends Error {}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout;
  return Promise.race([p, new Promise<T>((_, reject) => (timer = setTimeout(() => reject(new TimeoutError(`timed out after ${ms} ms`)), ms)))]).finally(() => clearTimeout(timer));
}

const percentile = (xs: number[], p: number) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))];
};

export class HookBus {
  private regs: Registration[] = [];
  private stats = new Map<string, Stats>();
  private streams = new Map<string, { queued: number }>();

  constructor(
    private invoker: Invoker,
    private log: (msg: string, data?: object) => void = () => {},
  ) {}

  /** Replace one package's registrations (on enable, upgrade, or reload). */
  register(pkg: string, decls: { point: string; priority?: number; timeout_ms?: number }[]): void {
    this.unregister(pkg);
    for (const d of decls) {
      if (!isHookPoint(d.point)) throw new Error(`${pkg}: "${d.point}" is not a hook point`);
      this.regs.push({ point: d.point, package: pkg, priority: d.priority ?? 100, timeoutMs: Math.min(d.timeout_ms ?? FILTER_TIMEOUT_MS, FILTER_TIMEOUT_MAX_MS) });
    }
    this.regs.sort((a, b) => a.priority - b.priority || a.package.localeCompare(b.package));
  }

  unregister(pkg: string): void {
    this.regs = this.regs.filter((r) => r.package !== pkg);
    for (const key of this.streams.keys()) if (key.startsWith(`${pkg} `)) this.streams.delete(key);
  }

  handlers(point: HookPoint): Registration[] {
    return this.regs.filter((r) => r.point === point);
  }

  /** Packages that receive a point's events. */
  subscribers(point: string): string[] {
    return isHookPoint(point) ? this.handlers(point).map((r) => r.package) : [];
  }

  kind(point: HookPoint): HookKind {
    return HOOK_POINTS[point].kind;
  }

  private stat(point: string, pkg: string): Stats {
    const key = `${point} ${pkg}`;
    let s = this.stats.get(key);
    if (!s) this.stats.set(key, (s = { calls: 0, timeouts: 0, vetoes: 0, errors: 0, recent: [] }));
    return s;
  }

  record(point: string, pkg: string, ms: number, outcome: 'ok' | 'timeout' | 'veto' | 'error'): void {
    const s = this.stat(point, pkg);
    s.calls++;
    if (outcome === 'timeout') s.timeouts++;
    if (outcome === 'veto') s.vetoes++;
    if (outcome === 'error') s.errors++;
    s.recent.push(ms);
    if (s.recent.length > RECENT) s.recent.shift();
  }

  /** Every registration with its stats, for the inspector. */
  registered() {
    return this.regs.map((r) => {
      const s = this.stat(r.point, r.package);
      return { point: r.point, package: r.package, priority: r.priority, calls: s.calls, timeouts: s.timeouts, vetoes: s.vetoes, errors: s.errors, p50Ms: percentile(s.recent, 50), p95Ms: percentile(s.recent, 95) };
    });
  }

  /** Run a filter point's pipeline over `payload`. */
  async filter<T>(point: HookPoint, payload: T): Promise<{ value: T } | { veto: Veto & { package: string } }> {
    if (this.kind(point) !== 'filter') throw new Error(`${point} is not a filter`);
    const schema = HOOK_POINTS[point].payload;
    let value = payload;
    for (const r of this.handlers(point)) {
      try {
        await this.invoker.ready?.(r.package);
      } catch (e) {
        this.record(point, r.package, 0, 'error');
        this.log('filter package failed to activate, skipped', { point, package: r.package, error: String(e) });
        continue;
      }
      const started = performance.now();
      let result: FilterResult;
      try {
        result = await withTimeout(this.invoker.filter(r.package, point, value), r.timeoutMs);
      } catch (e) {
        const timeout = e instanceof TimeoutError;
        this.record(point, r.package, performance.now() - started, timeout ? 'timeout' : 'error');
        this.log(`filter ${timeout ? 'timed out' : 'failed'}, skipped`, { point, package: r.package, error: String(e) });
        continue;
      }
      const ms = performance.now() - started;
      if (result && 'veto' in result) {
        this.record(point, r.package, ms, 'veto');
        return { veto: { ...result.veto, package: r.package } };
      }
      if (result && 'value' in result) {
        const parsed = schema.safeParse(result.value);
        if (!parsed.success) {
          this.record(point, r.package, ms, 'error');
          this.log('filter returned an invalid value, skipped', { point, package: r.package, error: parsed.error.message });
          continue;
        }
        value = result.value as T;
      }
      this.record(point, r.package, ms, 'ok');
    }
    return { value };
  }

  /** Push a stream item to every subscriber; one whose queue is full is dropped. */
  publish(point: HookPoint, payload: unknown): void {
    if (this.kind(point) !== 'stream') throw new Error(`${point} is not a stream`);
    for (const r of this.handlers(point)) {
      const key = `${r.package} ${point}`;
      const q = this.streams.get(key) ?? { queued: 0 };
      this.streams.set(key, q);
      if (q.queued >= STREAM_QUEUE) {
        this.regs = this.regs.filter((x) => x !== r);
        this.streams.delete(key);
        this.log('stream subscriber too slow, dropped', { point, package: r.package });
        continue;
      }
      q.queued++;
      const started = performance.now();
      this.invoker
        .stream(r.package, point, payload)
        .then(
          () => this.record(point, r.package, performance.now() - started, 'ok'),
          () => this.record(point, r.package, performance.now() - started, 'error'),
        )
        .finally(() => q.queued--);
    }
  }
}
