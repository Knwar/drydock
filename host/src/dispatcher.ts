/**
 * The event worker: drains the outbox and delivers each event to every package
 * hooked on its point, with a per-delivery state machine
 * (pending → delivered | failed → dead) and exponential backoff.
 *
 * Correctness contract (load-bearing):
 * - IDEMPOTENT FAN-OUT: delivery rows are INSERT OR IGNORE against
 *   UNIQUE(outbox_id, package), and the (insert + mark-processed) for one
 *   outbox row is a single transaction. A crash between them leaves the row
 *   'pending' and re-fans on the next runOnce, harmlessly. AT-LEAST-ONCE:
 *   handlers dedupe on the event id.
 * - Deliveries survive a restart: they are rows, not promises.
 * - The worker owns no timers; the daemon drives runOnce(now). `now` is
 *   injected so tests are deterministic.
 */
import { EVENT_MAX_ATTEMPTS, type HookEvent, type HookPoint } from '@drydock/sdk';
import type { HookBus, Invoker } from './hook-bus.js';
import type { DB } from './index-db.js';

/** First retry delay (ms); each later retry doubles it, up to MAX_BACKOFF_MS. */
export const BASE_BACKOFF_MS = 2000;
export const MAX_BACKOFF_MS = 300_000;
/** How many due deliveries one runOnce attempts, bounding a single tick's work. */
const DELIVER_BATCH = 50;

interface DueDelivery {
  id: number;
  outbox_id: number;
  package: string;
  attempts: number;
}

export class Dispatcher {
  /**
   * RE-ENTRANCY GUARD. runOnce awaits deliveries, which can take a while; an
   * overlapping run would re-select the same not-yet-updated rows and deliver
   * them twice. A call that starts while one is in flight no-ops.
   */
  private running = false;

  constructor(
    private db: DB,
    private bus: HookBus,
    private invoker: Invoker,
    private log: (msg: string, data?: object) => void = () => {},
  ) {}

  async runOnce(now: number = Date.now()): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      this.fanOut(now);
      await this.deliver(now);
    } finally {
      this.running = false;
    }
  }

  /** STEP 1: one delivery row per (pending event x package hooked on its point), then mark the event processed. */
  private fanOut(now: number): void {
    const events = this.db.prepare(`SELECT id, point FROM outbox WHERE status = 'pending' ORDER BY id`).all() as { id: number; point: string }[];
    const insert = this.db.prepare(`INSERT OR IGNORE INTO deliveries (outbox_id, package, status, attempts, next_attempt_at, created_at, updated_at) VALUES (?, ?, 'pending', 0, ?, ?, ?)`);
    const processed = this.db.prepare(`UPDATE outbox SET status = 'processed' WHERE id = ?`);
    for (const e of events)
      this.db.transaction(() => {
        for (const pkg of this.bus.subscribers(e.point)) insert.run(e.id, pkg, now, now, now);
        processed.run(e.id);
      })();
  }

  /** STEP 2: attempt every delivery that is due. */
  private async deliver(now: number): Promise<void> {
    const due = this.db
      .prepare(`SELECT id, outbox_id, package, attempts FROM deliveries WHERE status IN ('pending', 'failed') AND (next_attempt_at IS NULL OR next_attempt_at <= ?) ORDER BY id LIMIT ?`)
      .all(now, DELIVER_BATCH) as DueDelivery[];
    const load = this.db.prepare(`SELECT id, point, payload FROM outbox WHERE id = ?`);
    for (const d of due) {
      const row = load.get(d.outbox_id) as { id: number; point: string; payload: string } | undefined;
      if (!row) {
        this.mark(d, now, 'dead', 'event missing', d.attempts + 1);
        continue;
      }
      const event: HookEvent = { id: row.id, point: row.point as HookPoint, payload: JSON.parse(row.payload), attempt: d.attempts + 1 };
      const started = performance.now();
      try {
        await this.invoker.event(d.package, event);
        this.bus.record(row.point, d.package, performance.now() - started, 'ok');
        this.mark(d, now, 'delivered', null, d.attempts + 1);
      } catch (e) {
        this.bus.record(row.point, d.package, performance.now() - started, 'error');
        const attempts = d.attempts + 1;
        const dead = attempts >= EVENT_MAX_ATTEMPTS;
        this.mark(d, now, dead ? 'dead' : 'failed', e instanceof Error ? e.message : String(e), attempts);
        if (dead) this.log('event parked in the dead-letter list', { event: row.id, point: row.point, package: d.package });
      }
    }
  }

  private mark(d: DueDelivery, now: number, status: 'delivered' | 'failed' | 'dead', error: string | null, attempts: number): void {
    const next = status === 'failed' ? now + Math.min(MAX_BACKOFF_MS, BASE_BACKOFF_MS * 2 ** (attempts - 1)) : null;
    this.db.prepare(`UPDATE deliveries SET status = ?, attempts = ?, last_error = ?, next_attempt_at = ?, updated_at = ? WHERE id = ?`).run(status, attempts, error, next, now, d.id);
  }

  deadLetters(): { id: number; event: number; point: string; package: string; attempts: number; lastError: string | null }[] {
    return this.db
      .prepare(`SELECT d.id, d.outbox_id AS event, o.point, d.package, d.attempts, d.last_error AS lastError FROM deliveries d JOIN outbox o ON o.id = d.outbox_id WHERE d.status = 'dead' ORDER BY d.id DESC`)
      .all() as { id: number; event: number; point: string; package: string; attempts: number; lastError: string | null }[];
  }

  /** Give a dead delivery a fresh set of attempts. */
  retry(id: number, now = Date.now()): boolean {
    return this.db.prepare(`UPDATE deliveries SET status = 'pending', attempts = 0, next_attempt_at = ?, updated_at = ? WHERE id = ? AND status = 'dead'`).run(now, now, id).changes > 0;
  }

  /** Deliveries still waiting (for status and tests). */
  pending(): number {
    const fanned = (this.db.prepare(`SELECT COUNT(*) AS n FROM deliveries WHERE status IN ('pending', 'failed')`).get() as { n: number }).n;
    const unfanned = (this.db.prepare(`SELECT COUNT(*) AS n FROM outbox WHERE status = 'pending'`).get() as { n: number }).n;
    return fanned + unfanned;
  }
}
