// What agent runs Drydock started, by kind and by day: Settings › Background
// work shows it, so the user sees where their plan's usage goes. Counted from
// the runs' records (sessions): who started each, and what it was for.
import type { Entity } from '@drydock/sdk';

export type RunKind = 'yours' | 'work' | 'woken' | 'safety' | 'specs' | 'learning' | 'other';

/** What a run was for, from who started it and its title. */
export function kindOfRun(s: Entity): RunKind {
  const by = String(s.props.startedBy ?? '');
  const title = String(s.props.title ?? '');
  if (by === 'user') return 'yours';
  if (title === 'Safety check') return 'safety';
  if (by.startsWith('agent:')) return 'work';
  if (/ (catches up|hears back from Drydock)$/.test(title)) return 'woken';
  if (/^techspec:/.test(title)) return 'specs';
  if (/^(Scoring what agents learned|Skill (review|improvement):)/.test(title)) return 'learning';
  return 'other';
}

export interface RunDay {
  /** the day, YYYY-MM-DD, local time */
  date: string;
  total: number;
  kinds: Partial<Record<RunKind, number>>;
  /** minutes agents ran that day, all kinds together */
  minutes: number;
}

const day = (t: number) => {
  const d = new Date(t);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

/** The last `days` days, newest first, each with its runs counted by kind. */
export function runsByDay(sessions: Entity[], days: number, now = Date.now()): RunDay[] {
  const out = new Map<string, RunDay>();
  for (let i = 0; i < days; i++) {
    const d = day(now - i * 86_400_000);
    out.set(d, { date: d, total: 0, kinds: {}, minutes: 0 });
  }
  for (const s of sessions) {
    const start = Date.parse(String(s.props.startedAt ?? ''));
    if (!start) continue;
    const row = out.get(day(start));
    if (!row) continue;
    const k = kindOfRun(s);
    row.total++;
    row.kinds[k] = (row.kinds[k] ?? 0) + 1;
    const end = Date.parse(String(s.props.endedAt ?? '')) || Math.min(now, start + 3600_000);
    row.minutes += Math.max(0, (end - start) / 60_000);
  }
  return [...out.values()].map((r) => ({ ...r, minutes: Math.round(r.minutes) }));
}
