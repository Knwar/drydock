// Live updates, numbered: every notification the WebSocket sends to
// subscribers (entity.changed, agent.update, library.changed) gets a cursor,
// and the last few are kept, so a client that lost its connection (a phone
// asleep) asks what it missed (events.since) instead of reading everything
// again. A cursor names this run of the daemon: one from before a restart, or
// older than what is kept, answers "reset" (read home.summary again).
import { randomBytes } from 'node:crypto';
import type { LiveEvent } from '@drydock/sdk';

export class Live {
  private readonly run = randomBytes(4).toString('hex');
  private n = 0;
  private kept: { n: number; method: string; params: Record<string, unknown> }[] = [];

  constructor(private max = 1000) {}

  /** Number one notification; returns its cursor. */
  add(method: string, params: Record<string, unknown>): string {
    this.n++;
    this.kept.push({ n: this.n, method, params });
    if (this.kept.length > this.max) this.kept.shift();
    return this.cursorOf(this.n);
  }

  private cursorOf(n: number): string {
    return `${this.run}-${n}`;
  }

  /** Where updates stand now. */
  cursor(): string {
    return this.cursorOf(this.n);
  }

  /** What was sent after `cursor` that `sees` lets through; reset when it cannot be told. */
  since(cursor: string, sees: (method: string, params: Record<string, unknown>) => boolean): { cursor: string; reset: boolean; events: LiveEvent[] } {
    const m = /^([0-9a-f]+)-(\d+)$/.exec(cursor);
    const after = m && m[1] === this.run ? Number(m[2]) : null;
    const oldest = this.kept[0]?.n ?? this.n + 1;
    if (after === null || after > this.n || after < oldest - 1) return { cursor: this.cursor(), reset: true, events: [] };
    const events = this.kept.filter((e) => e.n > after && sees(e.method, e.params)).map((e) => ({ cursor: this.cursorOf(e.n), method: e.method, params: { ...e.params, cursor: this.cursorOf(e.n) } }));
    return { cursor: this.cursor(), reset: false, events };
  }
}
