// Home in one call (home.summary), and the detail behind one thing on it
// (home.item), for any client: a phone first (docs/remote-plan.md).
//
// What a line says is decided as the web Home decides it: these are ports of
// shell/src/lib/home.ts and the parts of shell/src/lib/overview.ts it uses
// (what counts as waiting, the order, the desk button's words). The web Home
// still assembles its own from the same calls; keep the two in step.
import { accessWords, actionOf, ITEM_KINDS, type Entity, type HomeItem, type HomeLine, type HomeSummary, type ItemAction, type MemberCard, type Post, type Question, type QuestionAnswer, type StatusItem, type WaitItem, type WaitKind, type WorkspaceActivity, type WorkspaceState } from '@drydock/sdk';
import { createHash } from 'node:crypto';
import type { Services } from './api.js';
import { HomeError } from './home.js';
import { askOf, stepOf } from './pm.js';

type S = Pick<Services, 'store' | 'pm' | 'home' | 'agents' | 'scopes' | 'changes' | 'live' | 'workspaces'>;

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const LIVE = ['starting', 'running', 'waiting'];
const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

// ── ported from shell/src/lib/overview.ts ──

type Kind = 'Review' | 'Permission' | 'Approve' | 'Answer' | 'Decide' | 'Stuck';
const kindOf = (item: StatusItem): Kind => (item.href?.startsWith('pr/') ? 'Review' : /permission/i.test(item.text) ? 'Permission' : /stuck on the Board/.test(item.text) ? 'Stuck' : /approv/i.test(item.text) ? 'Approve' : /ask(s|ed) you|answer/i.test(item.text) ? 'Answer' : 'Decide');
const ORDER: Kind[] = ['Approve', 'Review', 'Permission', 'Answer', 'Decide', 'Stuck'];
const isBrief = (i: StatusItem, ws: string) => i.href === `workspaces/${ws}/brief`;

function ranked(you: StatusItem[], ws: string): StatusItem[] {
  const rank = (i: StatusItem) => (isBrief(i, ws) ? -1 : ORDER.indexOf(kindOf(i))) * 2 + (i.href === `workspaces/${ws}/chat` ? 1 : 0);
  return you.map((i, n) => ({ i, n })).sort((a, b) => rank(a.i) - rank(b.i) || a.n - b.n).map((x) => x.i);
}

function starterSteps(s: NonNullable<WorkspaceState['starter']>): { label: string; done: boolean; current: boolean }[] {
  const all: [boolean | null, string][] = [
    [s.brief, 'The Brief is approved'],
    [s.team, 'The team is added'],
    [s.spec, 'The first tech spec is approved'],
    [s.card, 'The first card is done'],
  ];
  const on = all.filter(([d]) => d !== null);
  const at = on.findIndex(([d]) => !d);
  return on.map(([d, label], n) => ({ label, done: !!d, current: n === at }));
}

// ── ported from shell/src/lib/home.ts ──

interface RunIn { agent: string; title: string; where: string; status: string; started: string | null; ended: string | null }
interface PostIn { author: string; authorName: string; kind: string; text: string | null; summary: string | null; at: string }
interface LineIn { id: string; name: string; pm: string; ws: string; items: (StatusItem & { stalled?: boolean })[]; working: RunIn[]; recent: RunIn[]; posts: PostIn[]; starter: WorkspaceState['starter'] | null; queued: string[] }
type Chip = { who: string; what: string; when: string; you: boolean };
type Next = { text: string; live: boolean };
interface Line { id: string; name: string; state: 'stopped' | 'moving' | 'quiet'; status: string; busy: number; happened: Chip[]; desk: StatusItem[]; gate: string | null; waitedMs: number | null; waited: string | null; next: Next[] }

const short = (ms: number) => {
  const s = Math.max(0, Math.round(ms / 1000));
  return s < 60 ? `${s}s` : s < 3600 ? `${Math.round(s / 60)} min` : s < 48 * 3600 ? `${Math.round(s / 3600)} h` : `${Math.round(s / 86400)} d`;
};

const long = (ms: number) => {
  const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;
  if (ms < MIN) return 'a moment';
  if (ms < HOUR) return plural(Math.round(ms / MIN), 'minute');
  if (ms < 2 * DAY) return plural(Math.round(ms / HOUR), 'hour');
  return plural(Math.round(ms / DAY), 'day');
};

export function gateOf(i: StatusItem, ws: string, pm: string): string {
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

function said(p: PostIn): string {
  const raw = p.kind === 'card' ? (p.summary ?? '') : (p.text ?? p.summary ?? '');
  const first = raw.replace(/[#*_`>]/g, '').split('\n').map((s) => s.trim()).find(Boolean) ?? '';
  const name = p.authorName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const bare = first.replace(new RegExp(`^${name}(?: \\([^)]*\\))?: `), '');
  return bare.length > 90 ? `${bare.slice(0, 89)}…` : bare;
}

export function happened(l: Pick<LineIn, 'posts' | 'recent'>, now: number, n = 3): Chip[] {
  const events = [
    ...l.posts.map((p) => ({ who: p.author === 'user' ? 'You' : p.authorName, what: said(p), at: p.at, you: p.author === 'user' })),
    ...l.recent.filter((r) => r.where !== 'Chat' && r.ended).map((r) => ({ who: r.agent, what: `${r.status === 'failed' ? 'stopped on' : 'worked on'} ${r.where}`, at: r.ended!, you: false })),
  ]
    .filter((e) => e.what)
    .sort((a, b) => a.at.localeCompare(b.at));
  return events.slice(-n).map((e) => ({ who: e.who, what: e.what, when: `${short(now - Date.parse(e.at))} ago`, you: e.you }));
}

function workers(runs: RunIn[]): string | null {
  const names = [...new Set(runs.map((r) => r.agent))];
  if (!names.length) return null;
  return names.length === 1 ? `${names[0]} working` : names.length === 2 ? `${names[0]} and ${names[1]} working` : `${names.length} agents working`;
}

const AFTER: Record<string, (pm: string) => string> = {
  'The team is added': (pm) => `${pm} proposes the team`,
  'The first tech spec is approved': () => 'The first tech spec is written',
  'The first card is done': () => 'The team builds the first card',
};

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

export function ordered<T extends Pick<Line, 'state' | 'waitedMs' | 'desk'>>(lines: T[]): T[] {
  const rank = { stopped: 0, moving: 1, quiet: 2 };
  return lines
    .map((l, n) => ({ l, n }))
    .sort((a, b) => rank[a.l.state] - rank[b.l.state] || (a.l.state === 'stopped' ? (b.l.waitedMs ?? -1) - (a.l.waitedMs ?? -1) || b.l.desk.length - a.l.desk.length : 0) || a.n - b.n)
    .map((x) => x.l);
}

function headline(lines: Line[], projects: Set<string>): { desk: string; work: string } {
  const n = (k: number, one: string, many: string) => `${k} ${k === 1 ? one : many}`;
  const total = lines.reduce((s, l) => s + l.desk.length, 0);
  const stopped = lines.filter((l) => l.state === 'stopped' && projects.has(l.id)).length;
  const working = lines.filter((l) => projects.has(l.id) && l.busy > 0).length;
  return {
    desk: total ? `${n(total, 'decision', 'decisions')} waiting on you${stopped ? `, holding up ${n(stopped, 'project', 'projects')}` : ''}` : 'Nothing is waiting on you',
    work: working ? `${n(working, 'project has', 'projects have')} an agent working` : 'No agent is working',
  };
}

function finishedToday(cards: { updatedAt: number }[], now: number): number {
  const d = new Date(now);
  const midnight = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  return cards.filter((c) => c.updatedAt >= midnight && c.updatedAt <= now).length;
}

// ── what each waiting thing is, for home.item ──

const LEARNINGS = 'learnings';
/** The project a proposal came from (before `project` was kept: the workspace its memory is for). */
const projectOf = (pr: Entity) => String(pr.props.project ?? pr.props.workspace ?? '');

/**
 * What Home's own line shows as having happened: the main agent's work, the
 * user's, and Drydock's notices in no project. A project's agents post in their
 * project (older posts of theirs on Home are left out too), so the main agent's
 * line never seems to say what they did.
 */
export function ownPosts(feed: Post[], ix: S['store']['index']): Post[] {
  const main = ix.list('agent_profiles', 500, 0).find((p) => p.props.main)?.id;
  return feed.filter((p) => p.author === 'user' || p.author === 'daemon' || (main !== undefined && p.author === `agent:${main}`));
}

/** A waiting item's kind and an id that stays the same while it waits. */
function keyOf(s: S, i: StatusItem, ws: string): { kind: WaitKind; id: string } {
  const h = i.href ?? '';
  let m: RegExpExecArray | null;
  if (ws && isBrief(i, ws)) return { kind: 'brief', id: ws };
  if ((m = /^pr\/(.+)$/.exec(h))) return { kind: 'change', id: m[1] };
  if ((m = /^agents\/(.+)$/.exec(h)) && /permission/i.test(i.text)) return { kind: 'permission', id: m[1] };
  if ((m = /^(?:workspaces\/[^/]+\/chat|home)\/(.+)$/.exec(h))) return { kind: /asks you/.test(i.text) ? 'question' : /asks to (connect to|change files in) /.test(i.text) ? 'access' : /team member/i.test(i.text) ? 'team' : /vertical/i.test(i.text) ? 'vertical' : 'other', id: m[1] };
  if (/^workspaces\/[^/]+\/chat$/.test(h)) return { kind: 'chat', id: ws };
  if (/^workspaces\/[^/]+\/(code|checks)$/.test(h)) return { kind: 'checks', id: ws };
  if ((m = /^p\/techspec\/spec\/(.+)$/.exec(h))) return { kind: 'spec', id: m[1] };
  if ((m = /^learnings(?:\/(.+))?$/.exec(h))) return { kind: 'memories', id: m[1] ?? LEARNINGS };
  if (i.source === 'board') return { kind: 'stuck', id: ws };
  if (i.source === 'plan' && ws) {
    const title = /plan “(.+)” waits for your approval/.exec(i.text)?.[1];
    const plan = title ? s.store.index.query('plans', { workspace: ws, status: 'proposed' }, 50).find((p) => p.props.title === title) : null;
    if (plan) return { kind: 'plan', id: plan.id };
    const name = /^(.+?) is (ready|in review):/.exec(i.text)?.[1];
    const phase = name ? s.store.index.query('phases', { workspace: ws }, 500).find((p) => p.props.name === name) : null;
    if (phase) return { kind: 'phase', id: phase.id };
  }
  return { kind: 'other', id: `${i.source}:${createHash('sha256').update(`${ws}|${i.text}`).digest('hex').slice(0, 12)}` };
}

function waitItem(s: S, i: StatusItem, ws: string, pm: string, now: number): WaitItem {
  const { kind, id } = keyOf(s, i, ws);
  const t = Date.parse(i.since ?? '');
  return {
    kind,
    id,
    title: i.text,
    gate: gateOf(i, ws, pm),
    who: /^(.+?) (?:asks|asked)\b/.exec(i.text)?.[1] ?? i.agent ?? null,
    since: i.since ?? null,
    waited: Number.isNaN(t) ? null : long(Math.max(0, now - t)),
    source: i.source,
    detail: (ITEM_KINDS as readonly string[]).includes(kind),
  };
}

// ── home.summary ──

const nameOf = (s: S, session: Entity) => {
  const p = session.props.profile ? s.store.index.get('agent_profiles', String(session.props.profile)) : null;
  return p ? String(p.props.name) : String(session.props.label ?? 'An agent').split(' · ')[0];
};
const workspaceOf = (s: S, scope: string) => {
  try {
    return scope === 'home' ? null : s.scopes.workspaceOf(scope);
  } catch {
    return null;
  }
};
const whereOf = (s: S, scope: string) => {
  try {
    return s.scopes.title(scope);
  } catch {
    return scope;
  }
};

/** A run's last step in words: the permission it asks for, else what it did last. */
/** What a waiting run asks, in words, for its line: " to run a command"; empty when it cannot be read. */
function permissionOf(s: S, session: string): string {
  try {
    const p = s.agents.transcript(session, 0).pending[0];
    return p ? ` to ${actionOf(p)}` : '';
  } catch {
    return '';
  }
}

function doingOf(s: S, session: string): string | null {
  try {
    const t = s.agents.transcript(session, 0);
    return t.pending[0] ? askOf(t.pending[0]) : stepOf([...t.entries].reverse().find((e) => ['tool', 'text', 'thought'].includes(e.kind)));
  } catch {
    return null;
  }
}

export async function homeSummary(s: S, now = Date.now()): Promise<HomeSummary> {
  const cursor = s.live.cursor();
  const ix = s.store.index;
  const list = ix.query('workspaces', { status: 'active' }, 100);
  const per = new Map<string, { activity: WorkspaceActivity | null; state: WorkspaceState | null; posts: Post[] }>();
  await Promise.all(
    list.map(async (w) => {
      const [activity, state] = await Promise.all([s.pm.activity(w.id).catch(() => null), Promise.resolve().then(() => s.pm.state(w.id)).catch(() => null)]);
      per.set(w.id, { activity, state, posts: s.home.feed(`workspaces/${w.id}`, 4) });
    }),
  );
  const sessions = ix.list('sessions', 200, 0);
  const learn = ix.query('agent_proposals', { status: 'proposed' }, 200);
  const ready = ix.query('changesets', { status: 'ready' }, 200);
  const cardsOf = (lane: string) => ix.query('cards', { lane }, 200);
  const queued = cardsOf('queued');
  const feed = s.home.feed('home', 200);
  const main = String(ix.list('agent_profiles', 500, 0).find((p) => p.props.main)?.props.name ?? 'Drydock');
  const runOf = (x: Entity) => ({ agent: String(x.props.label ?? 'An agent').split(' · ')[0], title: String(x.props.title ?? ''), where: 'Chat', status: String(x.props.status), started: x.props.startedAt ? String(x.props.startedAt) : null, ended: x.props.endedAt ? String(x.props.endedAt) : null });

  const inputs: LineIn[] = list.map((w) => {
    const p = per.get(w.id)!;
    return {
      id: w.id,
      name: String(w.props.name),
      pm: p.state?.pm?.name ?? 'the PM',
      ws: w.id,
      items: p.activity?.items ?? [],
      working: p.activity?.working ?? [],
      recent: p.activity?.recent ?? [],
      posts: p.posts,
      starter: p.state?.starter ?? null,
      queued: queued.filter((c) => c.props.workspace === w.id).map((c) => String(c.props.title)),
    };
  });
  // what a project's agents want to remember is that project's to decide
  for (const l of inputs) {
    const n = learn.filter((pr) => projectOf(pr) === l.ws).length;
    if (n) l.items = [...l.items, { text: `Agents want to remember ${n} thing${n === 1 ? '' : 's'}: keep or turn down each`, waiting: 'you', href: `${LEARNINGS}/${l.ws}`, source: 'core' }];
  }

  // what waits on the user outside any project: the main agent's questions, reviews of changes in no project, a run asking that no project lists, memories
  const inProjects = new Set([...per.values()].flatMap((p) => p.activity?.working.map((r) => r.session) ?? []));
  const readyIds = new Set(ready.filter((c) => !c.props.workspace).map((c) => c.id));
  const mine: StatusItem[] = [];
  for (const p of feed) {
    const q = p.card?.kind === 'question' ? (p.card.data as { status?: string; questions?: Question[] }) : null;
    if (q?.status === 'open') mine.push({ text: `${p.authorName} asks you: ${q.questions?.[0]?.question ?? 'a question'}${(q.questions?.length ?? 0) > 1 ? ` (and ${q.questions!.length - 1} more)` : ''}`, waiting: 'you', href: `home/${p.id}`, since: p.at, source: 'core' });
    const r = p.card?.kind === 'review' ? (p.card.data as { ids: string[]; title: string }) : null;
    if (r && r.ids.length && r.ids.every((id) => readyIds.has(id))) mine.push({ text: `Changes on “${r.title}” are ready for your review`, waiting: 'you', href: `pr/${r.ids.join(',')}`, since: p.at, source: 'core' });
  }
  for (const x of sessions.filter((x) => x.props.status === 'waiting' && !inProjects.has(x.id))) mine.push({ text: `${String(x.props.label).split(' · ')[0]} asks your permission${permissionOf(s, x.id)}`, waiting: 'you', href: `agents/${x.id}`, since: new Date(x.updatedAt).toISOString(), source: 'core' });
  const projectIds = new Set(list.map((w) => w.id));
  const outside = learn.filter((pr) => !projectIds.has(projectOf(pr))).length;
  if (outside) mine.push({ text: `Agents want to remember ${outside} thing${outside === 1 ? '' : 's'}: keep or turn down each`, waiting: 'you', href: LEARNINGS, source: 'core' });
  const homeIn: LineIn = { id: 'home', name: main, pm: main, ws: '', items: mine, working: sessions.filter((x) => x.props.scope === 'home' && LIVE.includes(String(x.props.status))).map(runOf), recent: [], posts: ownPosts(feed, ix).slice(-4), starter: null, queued: [] };

  const projects = new Set(list.map((w) => w.id));
  const homeLine = lineOf(homeIn, now);
  const lines = ordered([...(mine.length ? [homeLine] : []), ...inputs.map((l) => lineOf(l, now))]);
  const inOf = new Map([...inputs, homeIn].map((l) => [l.id, l]));
  const run = (r: { session: string; agent: string; title: string; status: string; where: string; doing: string | null; started: string | null }, workspace: string | null) => ({ session: r.session, agent: r.agent, title: r.title, status: r.status, where: r.where, workspace, doing: r.doing, since: r.started });

  const out: HomeLine[] = lines.map((l) => {
    const li = inOf.get(l.id)!;
    const p = per.get(l.id);
    const pmId = p?.state?.pm?.id;
    const cards: Record<string, number> = {};
    if (li.ws) for (const c of ix.query('cards', { workspace: li.ws }, 5000)) cards[String(c.props.lane)] = (cards[String(c.props.lane)] ?? 0) + 1;
    return {
      id: l.id,
      name: l.name,
      workspace: li.ws || null,
      state: l.state,
      status: l.status,
      phase: p?.state?.phase ?? null,
      starter: p?.state?.starter ? starterSteps(p.state.starter) : null,
      cards,
      pm: li.pm,
      busy: l.busy,
      happened: l.happened,
      waiting: l.desk.map((i) => waitItem(s, i, li.ws, li.pm, now)),
      gate: l.gate,
      waitedMs: l.waitedMs,
      waited: l.waited,
      working: li.ws
        ? (p?.activity?.working ?? []).map((r) => run(r, li.ws))
        : sessions.filter((x) => x.props.scope === 'home' && LIVE.includes(String(x.props.status))).map((x) => run({ session: x.id, agent: nameOf(s, x), title: String(x.props.title ?? ''), status: String(x.props.status), where: 'Chat', doing: doingOf(s, x.id), started: x.props.startedAt ? String(x.props.startedAt) : null }, null)),
      next: l.next,
      messages: pmId
        ? s.home
            .feed(`workspaces/${li.ws}`, 40)
            .filter((x) => x.author === `agent:${pmId}` && x.kind === 'text' && x.text)
            .slice(-3)
            .map((x) => ({ at: x.at, text: cut(x.text!, 600), attention: x.attention }))
        : [],
    };
  });

  const running = ix
    .list('sessions', 500, 0)
    .filter((x) => LIVE.includes(String(x.props.status)))
    .map((x) => {
      const scope = String(x.props.scope ?? 'home');
      return run({ session: x.id, agent: nameOf(s, x), title: String(x.props.title ?? ''), status: String(x.props.status), where: scope === 'home' ? 'Home' : whereOf(s, scope), doing: doingOf(s, x.id), started: x.props.startedAt ? String(x.props.startedAt) : null }, workspaceOf(s, scope));
    });
  return {
    at: new Date(now).toISOString(),
    cursor,
    main,
    headline: headline(lines, projects),
    counts: {
      decisions: lines.reduce((n, l) => n + l.desk.length, 0),
      stopped: lines.filter((l) => l.state === 'stopped' && projects.has(l.id)).length,
      working: lines.filter((l) => projects.has(l.id) && l.busy > 0).length,
      running: running.length,
      doneToday: finishedToday(cardsOf('done'), now),
    },
    lines: out,
    outside: homeLine.desk.map((i) => waitItem(s, i, '', main, now)),
    running,
  };
}

// ── home.item ──

const tool = (label: string, name: string, args: Record<string, unknown>, fill: string[] = []): ItemAction => ({ label, method: 'tools.call', params: { tool: name, args }, fill });

/** The "## Open questions" section of a spec, as written. */
function section(text: string, heading: string): string | null {
  const lines = text.split('\n');
  const at = lines.findIndex((l) => new RegExp(`^#{1,6}\\s+${heading}\\s*$`, 'i').test(l.trim()));
  if (at < 0) return null;
  const level = /^#+/.exec(lines[at].trim())![0].length;
  const end = lines.findIndex((l, n) => n > at && /^#+\s/.test(l.trim()) && /^#+/.exec(l.trim())![0].length <= level);
  return lines.slice(at + 1, end < 0 ? undefined : end).join('\n').trim() || null;
}

export function homeItem(s: S, kind: string, id: string): HomeItem {
  const ix = s.store.index;
  switch (kind) {
    case 'permission': {
      const p = s.home.waiting().find((x) => x.session === id || `${x.session}:${x.id}` === id);
      if (!p) throw new HomeError('nothing waits on your permission there now', 'not-found');
      const answer = (label: string, optionId: string | null): ItemAction => ({ label, method: 'agents.permit', params: { session: p.session, request: p.id, optionId }, fill: [] });
      return { kind, id, session: p.session, request: p.id, agent: p.agent, project: p.project, on: p.on, title: p.title, command: p.detail || p.title, toolKind: p.kind, guard: p.guard, at: p.at, options: p.options, actions: [...p.options.map((o) => answer(o.name, o.optionId)), answer('Refuse', null)] };
    }
    case 'question': {
      const post = ix.get('posts', id);
      const card = post?.props.card as { kind?: string; data?: { questions: Question[]; status: string; answers?: QuestionAnswer[] } } | undefined;
      if (!post || card?.kind !== 'question' || !card.data) throw new HomeError('that is not a question card', 'not-found');
      const open = card.data.status === 'open';
      return { kind, id, agent: String(post.props.authorName), status: card.data.status, questions: card.data.questions, answers: card.data.answers ?? null, actions: open ? [{ label: 'Answer', method: 'home.answer', params: { post: id }, fill: ['answers'] }] : [] };
    }
    case 'change': {
      const ids = id.split(',').filter(Boolean);
      const changes = ids.map((cid) => {
        let info: ReturnType<S['changes']['info']>;
        try {
          info = s.changes.info(cid);
        } catch {
          throw new HomeError(`no change ${cid}`, 'not-found');
        }
        const cs = info.changeset;
        const scope = String(cs.props.scope ?? '');
        const review = scope
          ? ix
              .query('posts', { scope }, 500)
              .filter((p) => /^(Reviewed v\d+|Changes requested on v\d+)/.test(String(p.props.text ?? '')))
              .sort((a, b) => String(a.props.at).localeCompare(String(b.props.at)))
              .map((p) => ({ at: String(p.props.at), by: String(p.props.authorName), text: String(p.props.text) }))
          : [];
        const checks = cs.props.checks as { status: string; version: number; results: { name: string; ok: boolean }[] } | undefined;
        return {
          id: cs.id,
          title: info.title,
          status: String(cs.props.status),
          version: typeof cs.props.version === 'number' ? cs.props.version : null,
          worker: info.worker,
          files: info.items.map((i) => ({ kind: i.kind, path: i.path, additions: i.additions ?? null, deletions: i.deletions ?? null })),
          review,
          comments: info.comments,
          checks: checks ? { status: checks.status, version: checks.version, results: (checks.results ?? []).map((r) => ({ name: r.name, ok: r.ok })) } : null,
          conflicts: (cs.props.fresh as { conflicts?: string[] } | undefined)?.conflicts ?? [],
        };
      });
      const ready = changes.every((c) => c.status === 'ready');
      const actions: ItemAction[] = ready
        ? [
            { label: ids.length > 1 ? 'Approve all' : 'Approve', method: 'changes.approve', params: { ids }, fill: [] },
            { label: 'Turn down', method: 'changes.reject', params: { ids }, fill: [] },
          ]
        : [];
      for (const c of changes) actions.push({ label: ids.length > 1 ? `Ask for changes on “${c.title}”` : 'Ask for changes', method: 'changes.comment', params: { id: c.id }, fill: ['text'] });
      return { kind, id, changes, actions };
    }
    case 'plan': {
      const plan = ix.get('plans', id);
      if (!plan) throw new HomeError(`no plan ${id}`, 'not-found');
      const p = plan.props;
      const draft = (Array.isArray(p.draft) ? p.draft : []) as { key?: string; name?: string; goal?: string; dependsOn?: string[]; cards?: { title?: string; size?: string; agent?: string }[] }[];
      const names = Object.fromEntries(draft.map((d) => [d.key, d.name]));
      const proposed = p.status === 'proposed';
      return {
        kind,
        id,
        title: String(p.title ?? ''),
        status: String(p.status),
        by: typeof p.by === 'string' ? p.by : null,
        points: typeof p.points === 'number' ? p.points : null,
        revision: p.revision === true,
        why: typeof p.why === 'string' ? p.why : null,
        phases: draft.map((d) => ({ name: String(d.name ?? ''), goal: d.goal ?? null, after: (d.dependsOn ?? []).map((k) => String(names[k] ?? k)), cards: (d.cards ?? []).map((c) => ({ title: String(c.title ?? ''), size: c.size ?? null, agent: c.agent ?? null })) })),
        actions: proposed ? [tool('Approve', 'plan.approve', { plan: id }), tool('Send back', 'plan.send_back', { plan: id }, ['args.comments'])] : [],
      };
    }
    case 'spec': {
      const spec = ix.get('specs', id);
      if (!spec) throw new HomeError(`no spec ${id}`, 'not-found');
      const p = spec.props;
      const open = ['awaiting_user', 'in_review'].includes(String(p.status));
      const str = (v: unknown) => (typeof v === 'string' && v ? v : null);
      return {
        kind,
        id,
        title: String(p.title ?? ''),
        status: String(p.status),
        by: str(p.by),
        summary: str(p.summary),
        questions: typeof p.text === 'string' ? section(p.text, 'Open questions') : null,
        findings: ((p.findings as { id?: string; severity?: string; what?: string; where?: string; status?: string }[] | undefined) ?? []).map((f) => ({ id: String(f.id ?? ''), severity: String(f.severity ?? ''), what: String(f.what ?? ''), where: f.where ?? null, status: String(f.status ?? '') })),
        decisions: ix
          .query('spec_decisions', { spec: id }, 500)
          .sort((a, b) => Number(a.props.number) - Number(b.props.number))
          .map((d) => ({ number: Number(d.props.number), title: String(d.props.title ?? ''), decision: String(d.props.decision ?? ''), status: String(d.props.status ?? '') })),
        reviewer: { by: str(p.reviewer), verdict: str(p.verdict), comments: str(p.reviewComments) },
        actions: open ? [tool('Approve', 'techspec.approve', { spec: id }), tool('Send back', 'techspec.send_back', { spec: id }, ['args.comments'])] : [],
      };
    }
    case 'agent': {
      const x = ix.get('sessions', id);
      if (!x) throw new HomeError(`no run ${id}`, 'not-found');
      const scope = String(x.props.scope ?? 'home');
      const live = LIVE.includes(String(x.props.status));
      let waitsOn: string[] = [];
      try {
        waitsOn = s.agents.transcript(id, 0).pending.map((p) => p.id);
      } catch {
        waitsOn = [];
      }
      return {
        kind,
        id,
        agent: nameOf(s, x),
        title: String(x.props.title ?? ''),
        status: String(x.props.status),
        where: scope === 'home' ? 'Home' : whereOf(s, scope),
        workspace: workspaceOf(s, scope),
        started: x.props.startedAt ? String(x.props.startedAt) : null,
        doing: live ? doingOf(s, id) : null,
        waitsOn,
        actions: live ? [{ label: 'Stop this turn', method: 'agents.cancel', params: { session: id }, fill: [] }, { label: 'End the run', method: 'agents.close', params: { session: id }, fill: [] }] : [],
      };
    }
    case 'team': {
      const post = ix.get('posts', id);
      const card = post?.props.card as { kind?: string; data?: { workspace: string; vertical?: string; team?: string; why?: string; members: MemberCard[] } } | undefined;
      if (!post || card?.kind !== 'team' || !card.data) throw new HomeError('that is not a team card', 'not-found');
      const { data } = card;
      const decide = (label: string, add: boolean, index?: number): ItemAction => ({ label, method: 'workspaces.decideMember', params: { post: id, ...(index === undefined ? {} : { index }), add }, fill: [] });
      const open = data.members.flatMap((m, i) => (m.status === 'proposed' ? [i] : []));
      return {
        kind,
        id,
        workspace: data.workspace,
        by: post.props.authorName ? String(post.props.authorName) : null,
        vertical: data.vertical ?? null,
        team: data.team ?? null,
        why: data.why || null,
        members: data.members.map((m) => ({ name: m.name, role: m.role, reportsTo: m.reportsTo, soul: m.soul, why: m.why ?? '', status: m.status })),
        actions: [...open.flatMap((i) => [decide(`Add ${data.members[i].name}`, true, i), decide(`Turn down ${data.members[i].name}`, false, i)]), ...(open.length > 1 ? [decide('Add all', true)] : [])],
      };
    }
    case 'vertical': {
      const post = ix.get('posts', id);
      const card = post?.props.card as { kind?: string; data?: { workspace: string; name: string; why?: string; status: string } } | undefined;
      if (!post || card?.kind !== 'vertical' || !card.data) throw new HomeError('that is not a vertical card', 'not-found');
      const { data } = card;
      const decide = (label: string, add: boolean): ItemAction => ({ label, method: 'workspaces.decideVertical', params: { post: id, add }, fill: [] });
      return {
        kind,
        id,
        workspace: data.workspace,
        by: post.props.authorName ? String(post.props.authorName) : null,
        name: data.name,
        why: data.why || null,
        status: data.status,
        actions: data.status === 'proposed' ? [decide(`Add ${data.name}`, true), decide('Turn down', false)] : [],
      };
    }
    case 'access': {
      const post = ix.get('posts', id);
      const card = post?.props.card as { kind?: string; data?: { workspace: string; folder: string | null; domain: string | null; why: string; say?: string; status: string } } | undefined;
      if (!post || card?.kind !== 'access' || !card.data) throw new HomeError('that is not an access card', 'not-found');
      const { data } = card;
      const decide = (label: string, allow: boolean): ItemAction => ({ label, method: 'workspaces.decideAccess', params: { post: id, allow }, fill: [] });
      return { kind, id, workspace: data.workspace, by: post.props.authorName ? String(post.props.authorName) : null, folder: data.folder, domain: data.domain, why: data.why, ...accessWords({ agent: post.props.authorName ? String(post.props.authorName) : 'The agent', folder: data.folder, domain: data.domain, say: data.say ?? null, why: data.why }), status: data.status, actions: data.status === 'asked' ? [decide('Allow', true), decide('Refuse', false)] : [] };
    }
    case 'brief': {
      const w = ix.get('workspaces', id);
      if (!w) throw new HomeError('no such workspace', 'not-found');
      const st = s.pm.state(id);
      // approving the Brief is what makes a workspace active (pm.approveBrief)
      const approved = st.phase === 'active';
      return {
        kind,
        id,
        workspace: id,
        name: String(w.props.name),
        by: st.pm?.name ?? null,
        text: st.brief,
        approved,
        actions:
          approved || !st.brief.trim()
            ? []
            : [
                { label: 'Approve', method: 'workspaces.approveBrief', params: { id }, fill: [] },
                // changes are asked of the PM, who writes the Brief: the client fills the message
                { label: 'Ask for changes', method: 'workspaces.send', params: { id }, fill: ['text'] },
              ],
      };
    }
    case 'checks': {
      const w = ix.get('workspaces', id);
      if (!w) throw new HomeError('no such workspace', 'not-found');
      const saved = (w.props.git as { checks?: unknown } | undefined)?.checks !== undefined;
      const suggested = s.workspaces.suggestChecks(id);
      const decide = (label: string, use: boolean): ItemAction => ({ label, method: 'workspaces.decideChecks', params: { id, use }, fill: [] });
      return {
        kind,
        id,
        workspace: id,
        name: String(w.props.name),
        decided: saved,
        suggested,
        actions: saved ? [] : [...(suggested.checks.length ? [decide('Use these', true)] : []), decide('No checks', false)],
      };
    }
    case 'memories': {
      // one project's (id is its workspace), or those in no project (learnings)
      const projectIds = new Set(ix.query('workspaces', { status: 'active' }, 100).map((w) => w.id));
      const proposals = ix.query('agent_proposals', { status: 'proposed' }, 200).filter((pr) => (id === LEARNINGS ? !projectIds.has(projectOf(pr)) : projectOf(pr) === id)).map((pr) => {
        const decide = (label: string, approve: boolean): ItemAction => ({ label, method: 'profiles.decide', params: { proposal: pr.id, approve }, fill: [] });
        const ws = typeof pr.props.workspace === 'string' ? pr.props.workspace : null;
        return {
          id: pr.id,
          agent: String(ix.get('agent_profiles', String(pr.props.profile))?.props.name ?? 'An agent'),
          kind: pr.props.kind === 'learning' ? ('learning' as const) : ('memory' as const),
          text: String(pr.props.text),
          why: typeof pr.props.why === 'string' ? pr.props.why : null,
          workspace: ws ? String(ix.get('workspaces', ws)?.props.name ?? ws) : null,
          risk: String(pr.props.risk ?? 'none'),
          findings: Array.isArray(pr.props.findings) ? pr.props.findings.map(String) : [],
          at: new Date(pr.updatedAt).toISOString(),
          actions: [decide('Keep', true), decide('Turn down', false)],
        };
      });
      return { kind, id, proposals, actions: [] };
    }
    default:
      throw new HomeError(`home.item explains ${ITEM_KINDS.join(', ')}; ${kind} is not one of them${['chat', 'stuck', 'phase', 'other'].includes(kind) ? ' (decide it on your computer, or answer in Chat)' : ''}`);
  }
}
