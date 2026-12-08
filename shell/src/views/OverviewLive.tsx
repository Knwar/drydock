// The overview you leave open (docs/plain-language-plan.md, R2): what is being
// done now, each task a large card with why it matters, its checklist and a live
// commentary from its agent's updates, sliding away when it is done; everything
// else Drydock does for the workspace ("Also running"); what comes next; and the
// finished tasks, newest first, a page at a time, each opening on what it changed.
import type { ActivityRun, Entity, Post, Process } from '@drydock/sdk';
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

/** The four numbers under "Where things stand". */
export function Counters({ cards, a, waiting }: { cards: Entity[]; a: { working: ActivityRun[]; recent: ActivityRun[] }; waiting: number }) {
  const now = Date.now();
  const done = cards.filter((c) => c.props.lane === 'done' && now - Date.parse(String(c.props.laneSince ?? '')) < WEEK).length;
  const today = new Date().setHours(0, 0, 0, 0);
  const ms = [...a.working, ...a.recent].reduce((sum, r) => {
    const from = Math.max(Date.parse(r.started ?? '') || now, today);
    const to = r.ended ? Date.parse(r.ended) : now;
    return sum + Math.max(0, to - from);
  }, 0);
  const h = Math.floor(ms / 3_600_000);
  const m = Math.round((ms % 3_600_000) / 60_000);
  const figures: [string, string, string][] = [
    [String(done), done === 1 ? 'task done this week' : 'tasks done this week', ''],
    [String(a.working.length), 'agents working', 'blue'],
    [String(waiting), 'waiting on you', waiting ? 'amber' : ''],
    [h ? `${h}h ${m}m` : `${m}m`, 'agent time today', ''],
  ];
  return (
    <div className="ol-counters">
      {figures.map(([n, label, tone]) => (
        <div key={label}><div className={`ol-figure ${tone}`}>{n}</div><div className="muted ol-label">{label}</div></div>
      ))}
    </div>
  );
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
  return (
    <section className="ol-section" aria-labelledby="ol-now">
      <div className="ol-head"><h2 id="ol-now">Happening now</h2>{onCards.length > 0 && <span className="ol-live"><span className="dot-live" aria-hidden /> Live</span>}</div>
      {shown.length === 0 && <div className="muted ol-quiet">No task is being worked on right now.</div>}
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
  const tick = useTick(10_000);
  const list = useQuery(() => api.call('workspaces.processes', { id: ws }), [ws, tick], ['sessions', 'posts', 'changesets', 'workspaces']).data;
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

/** The next tasks in the queue, in order. */
export function UpNext({ cards }: { cards: Entity[] }) {
  const next = cards.filter((c) => c.props.lane === 'queued').sort((a, b) => Number(a.props.order ?? 0) - Number(b.props.order ?? 0)).slice(0, 4);
  if (!next.length) return null;
  return (
    <section className="ol-section" aria-labelledby="ol-next">
      <div className="ol-head"><h2 id="ol-next">Up next</h2></div>
      <ol className="ol-next">
        {next.map((c, i) => (
          <li key={c.id}><span className="ol-num">{i + 1}</span><span><b>{String(c.props.title)}</b>{c.props.description ? <span className="muted ol-small"> {firstSentence(c.props.description)}</span> : null}</span>{c.props.size ? <span className="pill">{String(c.props.size)}</span> : null}</li>
        ))}
      </ol>
    </section>
  );
}

/** Finished tasks, newest first, three at a time; one opens on what it changed. */
export function DoneCarousel({ cards, sets }: { cards: Entity[]; sets: Entity[] }) {
  const done = cards.filter((c) => c.props.lane === 'done').sort((a, b) => String(b.props.laneSince ?? '').localeCompare(String(a.props.laneSince ?? '')));
  const [page, setPage] = useState(0);
  const [picked, setPicked] = useState<string | null>(null);
  if (!done.length) return null;
  const per = 3;
  const pages = Math.ceil(done.length / per);
  const p = Math.min(page, pages - 1);
  const pick = done.find((c) => c.id === picked) ?? null;
  const changesOf = (c: Entity) => sets.filter((s) => s.props.scope === `cards/${c.id}`);
  const fresh = (c: Entity) => Date.now() - Date.parse(String(c.props.laneSince ?? '')) < 10 * 60_000;
  return (
    <section className="ol-section" aria-labelledby="ol-done">
      <div className="ol-head">
        <h2 id="ol-done">Done</h2><span className="muted ol-small">Pick one to see what it changed</span>
        <span style={{ flex: 1 }} />
        <span className="muted ol-small">{p + 1} of {pages}</span>
        <button className="btn quiet" aria-label="Newer" disabled={p === 0} onClick={() => setPage(p - 1)}><ChevronLeft size={14} aria-hidden /></button>
        <button className="btn quiet" aria-label="Older" disabled={p >= pages - 1} onClick={() => setPage(p + 1)}><ChevronRight size={14} aria-hidden /></button>
      </div>
      <div className="ol-grid">
        {done.slice(p * per, p * per + per).map((c) => {
          const cs = changesOf(c);
          const crit = criteriaOf(c.props.criteria);
          return (
            <button key={c.id} className={`card ol-done${picked === c.id ? ' sel' : ''}${fresh(c) ? ' fresh' : ''}`} aria-pressed={picked === c.id} onClick={() => setPicked(picked === c.id ? null : c.id)}>
              <span className="ol-done-when">✓ {c.props.laneSince ? `${ago(String(c.props.laneSince))} ago` : 'Done'}</span>
              <b>{String(c.props.title)}</b>
              {c.props.description ? <span className="muted ol-small">{firstSentence(c.props.description)}</span> : null}
              {crit.slice(0, 2).map((x, i) => <span key={i} className="muted ol-small">· {x.text}</span>)}
              {cs.length > 0 && <span className="mono muted ol-small">{cs.length} change{cs.length === 1 ? '' : 's'} added</span>}
            </button>
          );
        })}
      </div>
      {pick && (
        <div className="card ol-pick">
          <div className="muted ol-small">{pick.props.laneSince ? `Finished ${ago(String(pick.props.laneSince))} ago` : 'Finished'}</div>
          <h3 className="ol-title">{String(pick.props.title)}</h3>
          {pick.props.description ? <p>{String(pick.props.description).replace(/[#*_`>]/g, '')}</p> : null}
          {criteriaOf(pick.props.criteria).length > 0 && <ul>{criteriaOf(pick.props.criteria).map((x, i) => <li key={i}>{x.text}</li>)}</ul>}
          <div className="row" style={{ gap: 8 }}>
            {changesOf(pick).map((s) => <a key={s.id} className="btn" href={routeOf(`pr/${s.id}`)}>See the changes{changesOf(pick).length > 1 ? ` (v${String(s.props.version)})` : ''}</a>)}
            <button className="btn quiet" onClick={() => setPicked(null)}>Close</button>
          </div>
        </div>
      )}
    </section>
  );
}
