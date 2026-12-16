// What Home's lines say, decided from what the daemon says. Every project is one
// line: what happened on it, your desk (what waits on you there, if anything),
// and what comes next. Lines that wait on you come first, the longest waiting
// first; then lines on the move; then quiet ones.
import { waitButton, type StatusItem, type WorkspaceState } from '@drydock/sdk';
import { isBrief, kindOf, ranked, starterSteps } from './overview';

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

/** A run, as the line needs it. */
export interface RunIn { agent: string; title: string; where: string; status: string; started: string | null; ended: string | null }
/** A post in the project's chat, as the line needs it. */
export interface PostIn { author: string; authorName: string; kind: string; text: string | null; summary: string | null; at: string }

export interface LineIn {
  id: string;
  name: string;
  /** the PM by name ("the PM" when it has none); on the main agent's line, the main agent */
  pm: string;
  /** the workspace, for the Overview's rules (the Brief first); empty on the main agent's line */
  ws: string;
  /** what waits on the user, what waits on an agent (stalled: nobody is on it) */
  items: (StatusItem & { stalled?: boolean })[];
  working: RunIn[];
  recent: RunIn[];
  /** the last few posts of its chat, oldest first */
  posts: PostIn[];
  starter: WorkspaceState['starter'] | null;
  /** cards queued in it, by title */
  queued: string[];
}

export type Chip = { who: string; what: string; when: string; you: boolean };
export type Next = { text: string; live: boolean };
export interface Line {
  id: string;
  name: string;
  state: 'stopped' | 'moving' | 'quiet';
  status: string;
  /** how many agents work on it now */
  busy: number;
  happened: Chip[];
  /** what waits on you, most important first */
  desk: StatusItem[];
  /** the desk button's words, for the first of them */
  gate: string | null;
  waitedMs: number | null;
  /** "2 hours", or null when no item says since when */
  waited: string | null;
  next: Next[];
}

/** A span, short: "40s", "12 min", "3 h", "2 d". */
export const short = (ms: number) => {
  const s = Math.max(0, Math.round(ms / 1000));
  return s < 60 ? `${s}s` : s < 3600 ? `${Math.round(s / 60)} min` : s < 48 * 3600 ? `${Math.round(s / 3600)} h` : `${Math.round(s / 86400)} d`;
};

/** A span in words: "a moment", "5 minutes", "2 hours", "16 days". */
export const long = (ms: number) => {
  const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;
  if (ms < MIN) return 'a moment';
  if (ms < HOUR) return plural(Math.round(ms / MIN), 'minute');
  if (ms < 2 * DAY) return plural(Math.round(ms / HOUR), 'hour');
  return plural(Math.round(ms / DAY), 'day');
};

/** How wide the waiting stretch is drawn: it grows with the wait, slower as it gets long. */
export const waitWidth = (ms: number | null) => (ms === null ? 72 : Math.min(240, Math.round(56 + 36 * Math.log2(1 + ms / HOUR))));

/** The desk button: what the user does with the item, in a few words. */
export function gateOf(i: StatusItem, ws: string, pm: string): string {
  const said = waitButton(i, pm);
  if (said) return said;
  if (ws && isBrief(i, ws)) return 'Approve the Brief';
  switch (kindOf(i)) {
    case 'Review': return 'Review the change';
    case 'Approve': return /tech spec/i.test(i.text) ? 'Approve the spec' : /\bplan\b/i.test(i.text) ? 'Approve the plan' : 'Read and approve';
    case 'Permission': return 'Allow or refuse';
    case 'Stuck': return 'Unblock stuck tasks';
    case 'Answer': {
      const more = Number(/\(and (\d+) more\)/.exec(i.text)?.[1] ?? 0);
      if (more) return `Answer ${more + 1} questions`;
      const who = /^(.+?) (?:asks|asked) you\b/.exec(i.text)?.[1] ?? /answer (.+?) in Chat/i.exec(i.text)?.[1];
      return `Answer ${who ?? pm}`;
    }
    default:
      if (/asks to (connect to|change files in) /i.test(i.text)) return 'Allow access';
      if (/team member/i.test(i.text)) return 'Decide on the team';
      if (/vertical/i.test(i.text)) return 'Decide on a new part';
      if (/checks/i.test(i.text)) return 'Choose how changes are tested';
      if (/remember/i.test(i.text)) return 'Review what agents learned';
      if (/changes wait/i.test(i.text)) return 'Review the changes';
      if (/start it/i.test(i.text)) return 'Start it';
      if (/\bis down\b|deploy/i.test(i.text)) return 'See the deploy';
      return 'Take a look';
  }
}

/** What a post says happened, in a few words: a one-line report without its author's name in front, else its first line. */
function said(p: PostIn): string {
  const raw = p.kind === 'card' ? (p.summary ?? '') : (p.text ?? p.summary ?? '');
  const first = raw.replace(/[#*_`>]/g, '').split('\n').map((s) => s.trim()).find(Boolean) ?? '';
  const name = p.authorName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const bare = first.replace(new RegExp(`^${name}(?: \\([^)]*\\))?: `), '');
  return bare.length > 90 ? `${bare.slice(0, 89)}…` : bare;
}

/** The last few things that happened, oldest first (the newest nearest the desk): what was said or reported in its chat, and runs on its cards and specs. */
export function happened(l: Pick<LineIn, 'posts' | 'recent'>, now: number, n = 3): Chip[] {
  const events = [
    ...l.posts.map((p) => ({ who: p.author === 'user' ? 'You' : p.authorName, what: said(p), at: p.at, you: p.author === 'user' })),
    // a run in Chat says what it did there; a run on a card or a spec is told here
    ...l.recent.filter((r) => r.where !== 'Chat' && r.ended).map((r) => ({ who: r.agent, what: `${r.status === 'failed' ? 'stopped on' : 'worked on'} ${r.where}`, at: r.ended!, you: false })),
  ]
    .filter((e) => e.what)
    .sort((a, b) => a.at.localeCompare(b.at));
  return events.slice(-n).map((e) => ({ who: e.who, what: e.what, when: `${short(now - Date.parse(e.at))} ago`, you: e.you }));
}

/** Who is at work on the line, in a phrase. */
function workers(runs: RunIn[]): string | null {
  const names = [...new Set(runs.map((r) => r.agent))];
  if (!names.length) return null;
  return names.length === 1 ? `${names[0]} working` : names.length === 2 ? `${names[0]} and ${names[1]} working` : `${names.length} agents working`;
}

/** What the starter list says comes after the step at hand, in words. */
const AFTER: Record<string, (pm: string) => string> = {
  'The team is added': (pm) => `${pm} proposes the team`,
  'The first tech spec is approved': () => 'The first tech spec is written',
  'The first card is done': () => 'The team builds the first card',
};

/** What comes next: when moving, who works now (live) and what is queued; when stopped, what an agent has and what the starter list says follows. Only what the system knows. */
function nextOf(l: LineIn, state: Line['state'], active: RunIn[]): Next[] {
  const out: Next[] = active.slice(0, 2).map((r) => ({ text: `${r.agent}: ${r.where === 'Chat' ? r.title || 'in Chat' : r.where}`, live: true }));
  for (const i of l.items.filter((x) => x.waiting === 'agent')) out.push({ text: i.text, live: false });
  if (state === 'stopped' && l.starter) {
    const steps = starterSteps(l.starter);
    const at = steps.findIndex((s) => s.current);
    const after = at >= 0 ? steps[at + 1] : undefined;
    if (after && AFTER[after.label]) out.push({ text: AFTER[after.label](l.pm), live: false });
  }
  for (const q of l.queued) out.push({ text: q, live: false });
  if (!out.length && state === 'stopped' && l.ws) out.push({ text: `${l.pm} picks it up`, live: false });
  return out.slice(0, 2);
}

export function lineOf(l: LineIn, now: number): Line {
  const desk = ranked(l.items.filter((i) => i.waiting === 'you'), l.ws);
  const active = l.working.filter((r) => r.status !== 'waiting');
  const moving = active.length > 0 || l.items.some((i) => i.waiting === 'agent' && !i.stalled);
  const state: Line['state'] = desk.length ? 'stopped' : moving ? 'moving' : 'quiet';
  const since = desk.map((i) => Date.parse(i.since ?? '')).filter((t) => !Number.isNaN(t));
  const waitedMs = since.length ? Math.max(0, now - Math.min(...since)) : null;
  return {
    id: l.id,
    name: l.name,
    state,
    status: workers(active) ?? (state === 'stopped' ? 'Nobody working' : state === 'moving' ? 'Moving' : 'Quiet'),
    busy: active.length,
    happened: happened(l, now),
    desk,
    gate: desk[0] ? gateOf(desk[0], l.ws, l.pm) : null,
    waitedMs,
    waited: waitedMs === null ? null : long(waitedMs),
    next: nextOf(l, state, active),
  };
}

/** Stopped lines first, the longest waiting (then the most waiting) first; then those on the move; then quiet ones. Otherwise as given. */
export function ordered(lines: Line[]): Line[] {
  const rank = { stopped: 0, moving: 1, quiet: 2 };
  return lines
    .map((l, n) => ({ l, n }))
    .sort((a, b) => rank[a.l.state] - rank[b.l.state] || (a.l.state === 'stopped' ? (b.l.waitedMs ?? -1) - (a.l.waitedMs ?? -1) || b.l.desk.length - a.l.desk.length : 0) || a.n - b.n)
    .map((x) => x.l);
}

/** The line over the page: how many decisions wait at your desk and how many projects they stop, and how many have an agent at work. */
export function summary(lines: Line[], projects: Set<string>): { desk: string; work: string } {
  const n = (k: number, one: string, many: string) => `${k} ${k === 1 ? one : many}`;
  const total = lines.reduce((s, l) => s + l.desk.length, 0);
  const stopped = lines.filter((l) => l.state === 'stopped' && projects.has(l.id)).length;
  const working = lines.filter((l) => projects.has(l.id) && l.busy > 0).length;
  return {
    desk: total ? `${n(total, 'decision', 'decisions')} waiting on you${stopped ? `, holding up ${n(stopped, 'project', 'projects')}` : ''}` : 'Nothing is waiting on you',
    work: working ? `${n(working, 'project has', 'projects have')} an agent working` : 'No agent is working',
  };
}

/** The line on a phone: what happened as one sentence. */
export const trail = (chips: Chip[]) => chips.map((c) => `${c.who}: ${c.what} (${c.when})`).join(' · ');

/** Cards in the Done lane last changed since midnight (local): the Board keeps no time of finishing, so this is when the card last changed. */
export function finishedToday(cards: { updatedAt: number }[], now: number): number {
  const d = new Date(now);
  const midnight = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  return cards.filter((c) => c.updatedAt >= midnight && c.updatedAt <= now).length;
}

/** How long one item has waited, in words, when it says since when. */
export function waitOf(i: StatusItem, now: number): string | null {
  const t = Date.parse(i.since ?? '');
  return Number.isNaN(t) ? null : long(Math.max(0, now - t));
}
