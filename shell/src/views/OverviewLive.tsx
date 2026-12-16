// The overview you leave open (docs/plain-language-plan.md, R2): what is being
// done now, each task a large card with why it matters, its checklist and a live
// commentary from its agent's updates, sliding away when it is done; everything
// else Drydock does for the workspace ("Also running"); what comes next; and the
// finished tasks, newest first, a page at a time, each opening on what it changed.
import type { ActivityRun, Entity, Post, Process, TaskLine, WorkspaceTasks } from '@drydock/sdk';
import { useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { api, useQuery } from '../lib/api';
import { GlossaryLink } from '../components/Term';
import { href } from '../lib/router';
import { ago, routeOf, when } from '../lib/when';

const DAY = 86_400_000;
const WEEK = 7 * DAY;

type Criterion = { text: string; done: boolean };
const criteriaOf = (v: unknown): Criterion[] => (Array.isArray(v) ? v.map((c) => (typeof c === 'string' ? { text: c, done: false } : { text: String((c as Criterion).text ?? ''), done: Boolean((c as Criterion).done) })).filter((c) => c.text) : []);
const firstSentence = (s: unknown) => {
  const t = String(s ?? '').replace(/[#*_`>]/g, '').replace(/\s+/g, ' ').trim();
  return (/^[^.!?]+[.!?]/.exec(t)?.[0] ?? t).slice(0, 200);
};

/**
 * One line under "Where things stand": the tasks done this week. (It was four numbers: agents working repeated
 * "Happening now", waiting on you repeated the badge and the list, and agent time today was for nobody.)
 */
export function Counters({ cards }: { cards: Entity[]; a?: { working: ActivityRun[]; recent: ActivityRun[] }; waiting?: number }) {
  const now = Date.now();
  const done = cards.filter((c) => c.props.lane === 'done' && now - Date.parse(String(c.props.laneSince ?? '')) < WEEK).length;
  if (!done) return null;
  return <div className="muted ol-label">{done} {done === 1 ? 'task' : 'tasks'} done this week</div>;
}

/** A task being done now: why it matters, its checklist, and what its agent says as it goes. */
function TaskCard({ run, card, leaving }: { run: ActivityRun; card: Entity | null; leaving: boolean }) {
  const scope = run.scope;
  const feed = useQuery(() => api.call('home.feed', { scope, limit: 40 }), [scope], ['posts']).data ?? [];
  const said = feed.filter((p: Post) => p.author !== 'user' && p.attention !== 'needs-you' && (p.kind === 'line' || p.kind === 'text')).slice(-4).reverse();
  const criteria = criteriaOf(card?.props.criteria);
  const next = criteria.findIndex((c) => !c.done);
  const asks = run.status === 'waiting';
  return (
    <article className={`card ol-task${leaving ? ' leaving' : ' entering'}`} aria-label={`${run.agent} on ${card?.props.title ?? run.where}`}>
      <div className="ol-task-main">
        <div className="muted ol-meta"><span className="ol-avatar" aria-hidden>{run.agent.slice(0, 1)}</span><b>{run.agent}</b>{run.started && <span>started {ago(run.started)} ago</span>}</div>
        <h3 className="ol-title">{String(card?.props.title ?? run.where)}</h3>
        {card?.props.description ? <p className="ol-why">{firstSentence(card.props.description)}</p> : null}
        <div className={`ol-now${asks ? ' asks' : ''}`}><span className="dot-live" aria-hidden /> {asks ? 'Waits for your answer' : (run.doing ?? 'Working')}</div>
        {criteria.length > 0 && (
          <div className="ol-plan">
            <div className="muted ol-small">What “done” means · {criteria.filter((c) => c.done).length} of {criteria.length}</div>
            <ol>
              {criteria.map((c, i) => (
                <li key={i} className={c.done ? 'done' : i === next ? 'now' : 'todo'}><span className="ol-mark" aria-hidden>{c.done ? '✓' : i === next ? '●' : ''}</span>{c.text}</li>
              ))}
            </ol>
          </div>
        )}
      </div>
      <div className="ol-task-side">
        <div className="muted ol-small">What it says</div>
        {said.length === 0 && <div className="muted ol-quiet">Nothing yet: its updates show here as it goes.</div>}
        <ul className="ol-feed">
          {said.map((p, i) => (
            <li key={p.id} className={i === 0 ? 'new' : ''}><span className="mono ol-time">{when(p.at)}</span><span>{(p.text ?? p.summary ?? '').split('\n')[0]}</span></li>
          ))}
        </ul>
        <div className="ol-links"><a href={href('agents', run.session)}>Watch it work</a>{card && <a href={href('workspaces', String(card.props.workspace ?? '').replace(/^workspaces\//, ''), 'chat')}>Ask the PM about it</a>}</div>
      </div>
    </article>
  );
}

/** The tasks being done now, each a large card; one that finishes slides away. */
export function HappeningNow({ runs, cards }: { runs: ActivityRun[]; cards: Entity[] }) {
  const onCards = runs.filter((r) => r.scope.startsWith('cards/'));
  // a run that just ended stays a moment, leaving, so the eye sees it go
  const [gone, setGone] = useState<ActivityRun[]>([]);
  const last = useRef<ActivityRun[]>([]);
  useEffect(() => {
    const ended = last.current.filter((r) => !onCards.some((x) => x.session === r.session));
    last.current = onCards;
    if (!ended.length) return;
    setGone((g) => [...g, ...ended]);
    const t = setTimeout(() => setGone((g) => g.filter((x) => !ended.some((e) => e.session === x.session))), 700);
    return () => clearTimeout(t);
  }, [onCards.map((r) => r.session).join()]);
  const cardOf = (r: ActivityRun) => cards.find((c) => `cards/${c.id}` === r.scope) ?? null;
  const shown = [...onCards.map((r) => ({ r, leaving: false })), ...gone.map((r) => ({ r, leaving: true }))];
  // nothing being done: no panel to say so
  if (!shown.length) return null;
  return (
    <section className="ol-section" aria-labelledby="ol-now">
      <div className="ol-head"><h2 id="ol-now">Happening now</h2>{onCards.length > 0 && <span className="ol-live"><span className="dot-live" aria-hidden /> Live</span>}</div>
      {shown.map(({ r, leaving }) => <TaskCard key={r.session} run={r} card={cardOf(r)} leaving={leaving} />)}
    </section>
  );
}

/** A number that goes up every `ms`: in a query's keys, it looks again. */
export function useTick(ms: number): number {
  const [n, setN] = useState(0);
  useEffect(() => {
    const t = setInterval(() => setN((x) => x + 1), ms);
    return () => clearInterval(t);
  }, [ms]);
  return n;
}

export const TONE: Record<Process['state'], string> = { running: 'blue', waiting: 'amber', failed: 'red', done: 'green', idle: '' };
export const STATE: Record<Process['state'], string> = { running: 'Running', waiting: 'Waits for you', failed: 'Failed', done: 'Done', idle: 'Ready' };
export const KIND: Record<Process['kind'], string> = { agent: 'An agent', checks: 'Tests', toolchain: 'Download', device: 'Your device', access: 'Permission' };

/** Everything else Drydock does for the workspace, beside the board's tasks. */
export function AlsoRunning({ ws }: { ws: string }) {
  // what is made or downloaded says nothing while it runs: look again now and then
  useTick(10_000); // times like "2 min ago" move on
  const list = useQuery(() => api.call('workspaces.processes', { id: ws }), [ws], ['sessions', 'posts', 'changesets', 'workspaces'], 10_000).data;
  const [open, setOpen] = useState<string | null>(null);
  if (!list || list.length === 0) return null;
  return (
    <section className="ol-section" aria-labelledby="ol-also">
      <div className="ol-head"><h2 id="ol-also">Also running</h2><span className="muted ol-small">Everything else Drydock is doing for this workspace</span></div>
      <div className="ol-grid">
        {list.map((p) => (
          <div key={p.id} className="card ol-proc">
            <div className="ol-proc-top"><span className="muted ol-small">{KIND[p.kind]}</span><span className={`ol-state ${TONE[p.state]}`}>{STATE[p.state]}</span></div>
            <div className="ol-proc-title">{p.href ? <a href={routeOf(p.href)}>{p.title}</a> : p.title}</div>
            {p.figure && <div className="ol-figure">{p.figure}</div>}
            {p.progress && p.progress.total > 0 && <div className="ol-bar"><div className={TONE[p.state]} style={{ width: `${Math.round((p.progress.done / p.progress.total) * 100)}%` }} /></div>}
            {p.state === 'running' && !p.progress && <div className="ol-bar busy"><div className="blue" /></div>}
            <div className="muted ol-say">{p.say}</div>
            {p.detail && (
              <>
                <button className="link" aria-expanded={open === p.id} onClick={() => setOpen(open === p.id ? null : p.id)}>{open === p.id ? 'Hide the technical details' : 'Technical details'}</button>
                {open === p.id && (
                  <>
                    <pre className="post-detail-pre">{p.detail}</pre>
                    <GlossaryLink />
                  </>
                )}
              </>
            )}
          </div>
        ))}
      </div>
    </section>
  );
}

/** A workspace's queue and finished tasks, from the daemon (workspaces.tasks), as a phone's widget reads them. */
export function useTasks(ws: string, before?: string) {
  return useQuery(() => api.call('workspaces.tasks', { id: ws, next: 4, done: 3, ...(before ? { before } : {}) }), [ws, before ?? ''], ['cards', 'changesets', 'sessions']).data as WorkspaceTasks | undefined;
}

/** The next tasks in the queue, in order. */
export function UpNext({ ws }: { ws: string }) {
  const next = useTasks(ws)?.next ?? [];
  if (!next.length) return null;
  return (
    <section className="ol-section" aria-labelledby="ol-next">
      <div className="ol-head"><h2 id="ol-next">Up next</h2></div>
      <ol className="ol-next">
        {next.map((c, i) => (
          <li key={c.card}><span className="ol-num">{i + 1}</span><span><b>{c.title}</b>{c.why ? <span className="muted ol-small"> {c.why}</span> : null}</span>{c.size ? <span className="pill">{c.size}</span> : null}</li>
        ))}
      </ol>
    </section>
  );
}

/** Finished tasks, newest first, three at a time; one opens on what it changed. */
export function DoneCarousel({ ws }: { ws: string }) {
  // the pages walked so far: each starts after the last task of the one before
  const [starts, setStarts] = useState<(string | undefined)[]>([undefined]);
  const p = starts.length - 1;
  const t = useTasks(ws, starts[p]);
  const [picked, setPicked] = useState<string | null>(null);
  if (!t || !t.doneTotal) return null;
  const per = 3;
  const pages = Math.ceil(t.doneTotal / per);
  const pick = t.done.find((c) => c.card === picked) ?? null;
  const fresh = (c: TaskLine) => !!c.finished && Date.now() - Date.parse(c.finished) < 10 * 60_000;
  const older = t.done.at(-1)?.finished;
  return (
    <section className="ol-section" aria-labelledby="ol-done">
      <div className="ol-head">
        <h2 id="ol-done">Done</h2><span className="muted ol-small">Pick one to see what it changed</span>
        <span style={{ flex: 1 }} />
        <span className="muted ol-small">{p + 1} of {pages}</span>
        <button className="btn quiet" aria-label="Newer" disabled={p === 0} onClick={() => setStarts(starts.slice(0, -1))}><ChevronLeft size={14} aria-hidden /></button>
        <button className="btn quiet" aria-label="Older" disabled={p >= pages - 1 || !older} onClick={() => older && setStarts([...starts, older])}><ChevronRight size={14} aria-hidden /></button>
      </div>
      <div className="ol-grid">
        {t.done.map((c) => (
          <button key={c.card} className={`card ol-done${picked === c.card ? ' sel' : ''}${fresh(c) ? ' fresh' : ''}`} aria-pressed={picked === c.card} onClick={() => setPicked(picked === c.card ? null : c.card)}>
            <span className="ol-done-when">✓ {c.finished ? `${ago(c.finished)} ago` : 'Done'}</span>
            <b>{c.title}</b>
            {/* its title and why, closed: what it checked and changed open on a click */}
            {c.why ? <span className="muted ol-small">{c.why}</span> : null}
          </button>
        ))}
      </div>
      {pick && (
        <div className="card ol-pick">
          <div className="muted ol-small">{pick.finished ? `Finished ${ago(pick.finished)} ago` : 'Finished'}</div>
          <h3 className="ol-title">{pick.title}</h3>
          {pick.why ? <p>{pick.why}</p> : null}
          {pick.criteria.length > 0 && <ul>{pick.criteria.map((x, i) => <li key={i}>{x.text}</li>)}</ul>}
          <div className="row" style={{ gap: 8 }}>
            {pick.changes.map((s) => <a key={s.id} className="btn" href={routeOf(`pr/${s.id}`)}>See the changes{pick.changes.length > 1 && s.version !== null ? ` (v${s.version})` : ''}</a>)}
            <button className="btn quiet" onClick={() => setPicked(null)}>Close</button>
          </div>
        </div>
      )}
    </section>
  );
}

interface RoadStep { id: string; name: string; goal: string | null; status: 'planned' | 'ready' | 'active' | 'done'; done: number; total: number; after: string[] }
interface RoadWait { kind: 'plan' | 'phase'; id: string; title: string; revision?: boolean; starts?: string[]; tasks: number; dropping?: string[] }
interface RoadMap { steps: RoadStep[]; waiting: RoadWait[]; askToStart: boolean }

const list = (xs: string[]) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}`);
const tasks = (n: number) => `${n} task${n === 1 ? '' : 's'}`;

/**
 * The project's roadmap in one line under "Where things stand" (docs/flow-plan.md §5): its steps in order, where it is,
 * and what comes next by itself. When a plan, or changes to it, waits on you, the line says so, what it holds back
 * and what approving starts, with the buttons right there. Nothing without a plan (no empty frame).
 */
export function Roadmap({ ws }: { ws: string }) {
  const r = useQuery(() => api.call('tools.call', { tool: 'plan.roadmap', args: { workspace: ws } }).then((x) => x.result as RoadMap).catch(() => null), [ws], ['phases', 'plans', 'cards']).data;
  if (!r || (!r.steps.length && !r.waiting.length)) return null;
  const plan = r.waiting.find((w) => w.kind === 'plan');
  const ready = r.waiting.find((w) => w.kind === 'phase');
  const active = r.steps.filter((s) => s.status === 'active');
  const next = r.steps.find((s) => s.status === 'planned');
  let line: string;
  if (plan) {
    // what to do about it is "Your next step" (or what else waits on you): here, only that the roadmap waits, and what it holds back
    line = `${plan.revision ? 'Changes to the plan wait' : 'The plan waits'} for you: nothing new starts until you decide.${plan.dropping?.length ? ` They drop ${list(plan.dropping)}.` : ''}`;
  } else if (ready) line = `“${ready.title}” can start (${tasks(ready.tasks)}) when you start it.`;
  else if (active.length) line = `Now: ${list(active.map((s) => s.name))}.${next ? ` Next: ${next.name}${r.askToStart ? ' waits for you to start it' : ' starts by itself'} when ${next.after.length ? list(next.after) : 'this'} ${next.after.length > 1 ? 'are' : 'is'} done.` : ''}`;
  else if (r.steps.every((s) => s.status === 'done')) line = 'Every step of the roadmap is done.';
  else line = next ? `Next: ${next.name}.` : '';
  const mark = (s: RoadStep) => (s.status === 'done' ? '✓' : s.status === 'active' ? '●' : s.status === 'ready' ? '◐' : '○');
  return (
    <div className={`rm${plan || ready ? ' rm-wait' : ''}`} aria-label="Roadmap">
      {r.steps.length > 0 && (
        <ol className="rm-steps">
          <li className="rm-label">Roadmap</li>
          {r.steps.map((s) => (
            <li key={s.id} className={`rm-step ${s.status}`} title={s.goal ?? undefined}>
              <span className="rm-mark" aria-hidden>{mark(s)}</span>
              {s.name}
              {s.status === 'active' && s.total > 0 && <span className="muted"> {s.done} of {s.total}</span>}
              <span className="sr-only">: {s.status === 'done' ? 'done' : s.status === 'active' ? 'under way' : s.status === 'ready' ? 'can start' : 'later'}</span>
            </li>
          ))}
        </ol>
      )}
      {line && <p className="rm-line">{line}</p>}
    </div>
  );
}
