// A workspace's overview, the one place for what needs you: where the work is
// (Brief → Tech spec → Plan → Build → Review → Ship, each opening the page that
// shows it), what needs you (an item opens here, beside the list, where it is
// acted on: its changes, its spec, the Brief, the run that asks, the card that
// asks), who is at work and what changed today (or, when all is quiet, where
// things stand and the last week in a line), the team, packages' summaries
// (workspace.widgets), and the PM docked beside it.
import type { ActivityRun, Entity, Post, StatusItem } from '@drydock/sdk';
import { useState } from 'react';
import { View } from '../components/Catalog';
import { LiveReplies, useLiveRuns } from '../components/LiveReply';
import { api, message, useQuery } from '../lib/api';
import { useFeed } from '../lib/feed';
import { href } from '../lib/router';
import { inSlot, useUi } from '../lib/ui';
import { SessionView } from './AgentsView';
import { Composer, Older, PostView } from './HomeView';
import { PackagePage } from './PackagePage';
import { ReviewSheet } from './ReviewSheet';
import { BriefView } from './WorkspacesView';
import { ago } from '../lib/when';

type Tone = 'done' | 'now' | 'you' | 'later';
interface Step { label: string; note: string; tone: Tone; to: string; fill?: number }

const none = <T,>(p: Promise<T[]>) => p.catch(() => [] as T[]);
const DAY = 86_400_000;

/** What an item is keyed by in the address (#/workspaces/<id>/overview/<key>). */
const keyOf = (i: StatusItem) => i.href ?? i.text;

export function WorkspaceOverview({ ws, pick }: { ws: Entity; pick?: string }) {
  const id = ws.id;
  const ui = useUi();
  const watch = ['sessions', 'posts', 'workspaces', 'cards', 'changesets', 'specs', 'phases', 'plans', 'assignments'];
  const activity = useQuery(() => api.call('workspaces.activity', { id }), [id], watch);
  const state = useQuery(() => api.call('workspaces.state', { id }), [id], ['workspaces', 'agent_profiles']);
  const specs = useQuery(() => none(api.call('entities.query', { collection: 'specs', where: { workspace: id }, limit: 200 })), [id], ['specs']);
  const phases = useQuery(() => none(api.call('entities.query', { collection: 'phases', where: { workspace: id }, limit: 200 })), [id], ['phases']);
  const cards = useQuery(() => none(api.call('entities.query', { collection: 'cards', where: { workspace: id }, limit: 1000 })), [id], ['cards']);
  const sets = useQuery(() => none(api.call('entities.query', { collection: 'changesets', where: { workspace: `workspaces/${id}` }, limit: 500 })), [id], ['changesets']);
  const posts = useQuery(() => none(api.call('home.feed', { scope: `workspaces/${id}`, limit: 200 })), [id], ['posts']);
  const [error, setError] = useState<string | null>(null);
  const tabs = new Set(inSlot(ui.data, 'workspace.tabs').map((p) => `${p.package}.${p.id}`));
  const tab = (key: string) => (tabs.has(key) ? href('workspaces', id, key) : undefined);

  const a = activity.data;
  const you = a?.items.filter((i) => i.waiting === 'you') ?? [];
  const widgets = inSlot(ui.data, 'workspace.widgets');
  const steps = lifecycle(ws, state.data?.brief ?? '', specs.data ?? [], phases.data ?? [], cards.data ?? [], you, id, tab);
  // the item open beside the list: the one picked, or what its address names when it no longer waits (a review just approved)
  const open = pick ? (you.find((i) => keyOf(i) === pick) ?? (pick.includes('/') ? { text: '', waiting: 'you' as const, href: pick, source: 'core' } : undefined)) : undefined;
  const quiet = a && a.working.length === 0 && a.recent.length === 0;

  return (
    <div className={`ov${open ? ' has-pick' : ''}`}>
      <div className="ov-main">
        <section className="card ov-steps" aria-label="Where the work is">
          {steps.map((s) => (
            <a key={s.label} className="ov-step" href={s.to}>
              <span className={`ov-bar ${s.tone}`}>{s.fill !== undefined && <span style={{ width: `${Math.round(s.fill * 100)}%` }} />}</span>
              <b>{s.label}</b>
              <span className={`ov-note ${s.tone}`}>{s.note}</span>
            </a>
          ))}
        </section>

        <section className="card ov-list" aria-labelledby="ov-you">
          <div className="ov-head"><h2 id="ov-you">Needs you</h2>{you.length > 0 && <span className="pill a">{you.length}</span>}</div>
          {a && you.length === 0 && <div className="muted ov-empty">Nothing waits on you. The PM and the team carry on.</div>}
          {you.map((i) => <NeedsYou key={keyOf(i)} item={i} ws={id} on={!!open && keyOf(open) === keyOf(i)} onError={setError} />)}
          {error && <div className="error">{error}</div>}
        </section>

        {quiet ? (
          <Standing a={a} you={you} posts={posts.data ?? []} cards={cards.data ?? []} sets={sets.data ?? []} />
        ) : (
          <div className="ov-two">
            <section className="card ov-list" aria-labelledby="ov-work">
              <div className="ov-head"><h2 id="ov-work">Working now</h2>{(a?.working.length ?? 0) > 0 && <span className="pill g"><span className="dot-live" aria-hidden /> {a!.working.length}</span>}</div>
              {a && a.working.length === 0 && <div className="muted ov-empty">Nobody is at work right now.</div>}
              {a?.working.map((r) => <Run key={r.session} r={r} />)}
            </section>
            <section className="card ov-list" aria-labelledby="ov-recent">
              <div className="ov-head"><h2 id="ov-recent">What changed today</h2></div>
              {a && a.recent.length === 0 && <div className="muted ov-empty">No runs ended in the last day.</div>}
              {a?.recent.map((r) => (
                <a key={r.session} className="ov-row" href={href('agents', r.session)}>
                  <span className={`ov-mark ${r.status === 'failed' ? 'bad' : 'ok'}`} aria-hidden>{r.status === 'failed' ? '✕' : '✓'}</span>
                  <span className="ov-text"><span><b>{r.agent}</b> · {r.where === 'Chat' ? r.title : r.where}</span><span className="muted ov-sub">{r.error ? `${r.error} · ` : ''}{r.ended ? `${ago(r.ended)} ago` : ''}</span></span>
                </a>
              ))}
            </section>
          </div>
        )}

        <TeamPanel ws={ws} posts={posts.data ?? []} />

        {widgets.length > 0 && (
          <div className="ov-two">
            {widgets.map((p) => (
              <section key={`${p.package}:${p.id}`} className="card ov-widget" aria-label={`${p.label ?? p.id}, from ${p.package}`}>
                <div className="ov-src">{p.package}</div>
                <View pkg={p.package} view={p.view!} context={{ workspace: id }} />
              </section>
            ))}
          </div>
        )}
      </div>
      {open ? (
        <section className="ov-detail" aria-label="The item">
          <div className="ov-detail-head">
            <b>{open.text || 'Opened from Needs you'}</b>
            <a className="btn quiet" href={href('workspaces', id)} aria-label="Close">✕</a>
          </div>
          <Detail item={open} ws={ws} pm={state.data?.pm ?? null} />
        </section>
      ) : (
        <PmDock ws={ws} pm={state.data?.pm ?? null} />
      )}
    </div>
  );
}

/** Brief → Tech spec → Plan → Build → Review → Ship, from what is in the workspace; each opens the page that shows it. */
function lifecycle(ws: Entity, brief: string, specs: Entity[], phases: Entity[], cards: Entity[], you: StatusItem[], id: string, tab: (k: string) => string | undefined): Step[] {
  const active = ws.props.phase === 'active';
  const live = specs.filter((s) => s.props.status !== 'dropped');
  const toApprove = live.filter((s) => s.props.status === 'awaiting_user').length;
  const approved = live.filter((s) => s.props.status === 'approved').length;
  const done = cards.filter((c) => c.props.lane === 'done').length;
  const review = cards.filter((c) => c.props.lane === 'in_review').length;
  const forYou = you.filter((i) => i.href?.startsWith('pr/')).length;
  const shipped = phases.filter((p) => p.props.status === 'done').length;
  const board = tab('board.board');
  const roadmap = tab('plan.plan');
  return [
    { label: 'Brief', note: active ? 'Approved' : brief.trim() ? 'To approve' : 'Being written', tone: active ? 'done' : brief.trim() ? 'you' : 'now', to: href('workspaces', id, 'docs', 'brief') },
    { label: 'Tech spec', note: toApprove ? `${toApprove} to approve` : live.length ? `${approved} of ${live.length} approved` : 'None yet', tone: toApprove ? 'you' : live.length && approved === live.length ? 'done' : live.length ? 'now' : 'later', to: href('workspaces', id, 'docs') },
    { label: 'Plan', note: phases.length ? `${phases.length} phase${phases.length === 1 ? '' : 's'}` : 'Not yet', tone: phases.length ? 'done' : active ? 'now' : 'later', to: roadmap ?? board ?? href('workspaces', id, 'docs') },
    { label: 'Build', note: cards.length ? `${done} of ${cards.length} cards` : 'No cards yet', tone: cards.length ? (done === cards.length ? 'done' : 'now') : 'later', to: board ?? href('workspaces', id, 'code'), fill: cards.length ? done / cards.length : undefined },
    { label: 'Review', note: forYou ? `${forYou} for you` : review ? `${review} with the reviewer` : 'Nothing waiting', tone: forYou ? 'you' : review ? 'now' : 'later', to: href('workspaces', id, 'code') },
    { label: 'Ship', note: phases.length ? `${shipped} of ${phases.length} phases done` : 'After the plan', tone: phases.length && shipped === phases.length ? 'done' : 'later', to: roadmap ?? href('workspaces', id, 'code', 'history'), fill: phases.length ? shipped / phases.length : undefined },
  ];
}

export type Kind = 'Review' | 'Permission' | 'Approve' | 'Answer' | 'Decide' | 'Stuck';
/** What an item asks of you, from what it links to and says. */
export const kindOf = (item: StatusItem): Kind => (item.href?.startsWith('pr/') ? 'Review' : /permission/i.test(item.text) ? 'Permission' : /stuck on the Board/.test(item.text) ? 'Stuck' : /approv/i.test(item.text) ? 'Approve' : /ask(s|ed) you|answer/i.test(item.text) ? 'Answer' : 'Decide');
export const TONE: Record<Kind, string> = { Review: 'v', Approve: 'b', Permission: 'a', Answer: 'a', Decide: 'a', Stuck: 'r' };
/** What a workspace that has stalled waits on, in words. */
const WAITS: Record<Kind, string> = { Review: 'your review', Approve: 'your approval', Permission: 'your permission', Answer: 'your answer', Decide: 'your decision', Stuck: 'you: cards are stuck on the Board' };

/** One thing that waits on you: opened here, beside the list. */
function NeedsYou({ item, ws, on, onError }: { item: StatusItem; ws: string; on: boolean; onError: (e: string) => void }) {
  const [busy, setBusy] = useState(false);
  const kind = kindOf(item);
  const brief = item.href === `workspaces/${ws}/brief`;
  return (
    <div className={`ov-row${on ? ' on' : ''}`}>
      <span className={`pill ${TONE[kind]}`}>{kind}</span>
      <span className="ov-text">{item.text}{item.since && <span className="muted ov-sub">{item.agent ? `${item.agent} · ` : ''}{ago(item.since)} ago</span>}</span>
      {brief && (
        <button className="btn primary" disabled={busy} onClick={() => (setBusy(true), api.call('workspaces.approveBrief', { id: ws }).catch((e) => onError(message(e))).finally(() => setBusy(false)))}>Approve the Brief</button>
      )}
      {item.href && <a className={`btn${brief ? '' : ' primary'}`} aria-current={on ? 'true' : undefined} href={href('workspaces', ws, 'overview', keyOf(item))}>{kind === 'Review' ? 'Review' : kind === 'Answer' ? 'Answer' : 'Open'}</a>}
    </div>
  );
}

/** Where an item is acted on, shown beside the list: its changes, its spec, the Brief, the run that asks, or the card in the conversation. */
function Detail({ item, ws, pm }: { item: StatusItem; ws: Entity; pm: { id: string; name: string } | null }) {
  const to = (item.href ?? '').split('/');
  if (to[0] === 'pr' && to[1]) return <ReviewSheet key={to[1]} ids={to[1].split(',')} title={item.text} />;
  if (to[0] === 'p' && to[1] && to[2]) return <PackagePage key={item.href} pkg={to[1]} id={to[2]} params={to.slice(3)} />;
  if (to[0] === 'agents' && to[1]) return <SessionView key={to[1]} id={to[1]} />;
  if (to[0] === 'workspaces' && to[2] === 'brief') return <div className="ib-pad"><BriefView id={ws.id} /></div>;
  if (to[0] === 'workspaces' && to[2] === 'chat') return <>{to[3] && <PostDetail key={to[3]} ws={ws.id} id={to[3]} />}<PmDock ws={ws} pm={pm} /></>;
  return (
    <div className="ib-pad">
      <p>{item.text}</p>
      {item.href && <a className="btn primary" href={href(...to)}>Open</a>}
    </div>
  );
}

/** A post in the workspace's chat that waits on you (a question, a proposed team), shown on its own with its buttons. */
function PostDetail({ ws, id }: { ws: string; id: string }) {
  const post = useQuery(() => api.call('home.feed', { scope: `workspaces/${ws}`, from: id, limit: 1 }).then((r) => r.find((p) => p.id === id) ?? null), [ws, id], ['posts']).data;
  if (!post) return null;
  return <div className="ib-pad ov-post"><PostView post={post} open={() => {}} working={false} /></div>;
}

/** When nobody works and nothing ran today: where things stand in a line, and the last week in another. */
function Standing({ a, you, posts, cards, sets }: { a: { items: StatusItem[] }; you: StatusItem[]; posts: Post[]; cards: Entity[]; sets: Entity[] }) {
  const now = Date.now();
  const last = posts.at(-1);
  const days = last ? Math.floor((now - Date.parse(last.at)) / DAY) : null;
  const agent = a.items.find((i) => i.waiting === 'agent');
  const why = you.length ? `waiting on ${WAITS[kindOf(you[0])]}${you.length > 1 ? ` (and ${you.length - 1} more thing${you.length > 2 ? 's' : ''})` : ''}` : agent ? `waiting on ${agent.agent ?? 'an agent'}: ${agent.text}` : 'nothing under way';
  const head = days === null ? 'Nothing has happened here yet' : days === 0 ? 'Quiet today' : `${you.length ? 'Stalled' : 'Quiet'} ${days} day${days === 1 ? '' : 's'}`;
  const week = now - 7 * DAY;
  const n = (k: number, one: string, many = `${one}s`) => (k ? `${k} ${k === 1 ? one : many}` : '');
  const done = cards.filter((c) => c.props.lane === 'done' && Date.parse(String(c.props.laneSince ?? '')) > week).length;
  const landed = sets.filter((c) => c.props.status === 'applied' && Date.parse(String(c.props.appliedAt ?? '')) > week).length;
  const said = posts.filter((p) => p.kind === 'text' && Date.parse(p.at) > week).length;
  const parts = [n(done, 'card done', 'cards done'), n(landed, 'change landed', 'changes landed'), n(said, 'message in Chat', 'messages in Chat')].filter(Boolean);
  const words = last ? (last.text ?? last.summary ?? '').replace(/[#*_`>]/g, '').replace(/\s+/g, ' ').trim() : '';
  return (
    <section className="card ov-status" aria-label="Where things stand">
      <div className={`ov-status-line${you.length ? ' you' : ''}`}><b>{head}</b>: {why}</div>
      <div className="muted ov-sub">{parts.length ? `Last 7 days: ${parts.join(', ')}.` : 'Nothing happened in the last 7 days.'}</div>
      {last && words && <div className="muted ov-sub ov-last">Last word, {ago(last.at)} ago: <b>{last.authorName}</b> · {words.length > 160 ? `${words.slice(0, 159)}…` : words}</div>}
    </section>
  );
}

function Run({ r }: { r: ActivityRun }) {
  const asks = r.status === 'waiting';
  return (
    <a className="ov-row" href={href('agents', r.session)} title="Watch it live">
      <span className={`dot-live${asks ? ' asks' : ''}`} aria-hidden />
      <span className="ov-text"><span><b>{r.agent}</b> · {r.where === 'Chat' ? r.title : r.where}</span><span className="muted ov-sub">{asks ? 'Waits for your answer' : (r.doing ?? 'Working')}{r.started ? ` · ${ago(r.started)}` : ''}</span></span>
    </a>
  );
}

/** The workspace's team: who is on it and whom each reports to, the verticals' own teams, members proposed, and the verticals. */
function TeamPanel({ ws, posts }: { ws: Entity; posts: Post[] }) {
  const state = useQuery(() => api.call('workspaces.state', { id: ws.id }), [ws.id, String(ws.props.phase)], ['workspaces', 'agent_profiles']).data;
  const team = useQuery(() => api.call('scopes.get', { scope: `workspaces/${ws.id}` }), [ws.id], ['assignments', 'agent_profiles']).data;
  const [vertical, setVertical] = useState('');
  const [error, setError] = useState<string | null>(null);
  const proposed = posts.filter((p) => p.card?.kind === 'team' && (p.card.data as { members: { status: string }[] }).members.some((m) => m.status === 'proposed'));
  const verticals = state?.verticals ?? [];
  const setV = (list: string[]) => api.call('workspaces.setVerticals', { id: ws.id, verticals: list }).then(() => setError(null), (e) => setError(message(e)));
  return (
    <section className="card ov-list" aria-labelledby="ov-team">
      <div className="ov-head"><h2 id="ov-team">Team</h2><span className="muted">{team?.assignments.length ?? ''}</span></div>
      {team?.assignments.length === 0 && <div className="muted ov-empty">Nobody yet.</div>}
      {team?.assignments.map((a) => (
        <div key={a.id} className="ov-row">
          <span className="ov-text"><span><b>{a.name}</b> <span className="pill">{a.role === 'lead' ? 'PM' : a.role}</span></span><span className="muted ov-sub">reports to {a.reportsTo}{a.headline ? ` · ${a.headline}` : ''}</span></span>
        </div>
      ))}
      {state?.teams.map((t) => <VerticalTeam key={t.id} id={t.id} name={t.name} />)}
      {proposed.map((p) => (
        <a key={p.id} className="ov-row" href={href('workspaces', ws.id, 'overview', `workspaces/${ws.id}/chat/${p.id}`)}>
          <span className="pill a">proposed</span>
          <span className="ov-text">{(p.card!.data as { members: { status: string }[] }).members.filter((m) => m.status === 'proposed').length} members wait for you to add or turn down</span>
        </a>
      ))}
      <div className="ov-row ov-verticals">
        <span className="muted">Verticals</span>
        {verticals.length === 0 && <span className="muted">none yet; each card can belong to one</span>}
        {verticals.map((v) => <span key={v} className="pill">{v} <button className="hm-x" aria-label={`Remove ${v}`} onClick={() => setV(verticals.filter((x) => x !== v))}>✕</button></span>)}
        <form className="row" style={{ marginLeft: 'auto' }} onSubmit={(e) => (e.preventDefault(), vertical.trim() && setV([...verticals, vertical.trim()]).then(() => setVertical('')))}>
          <label htmlFor="ov-v" className="sr-only">New vertical</label>
          <input id="ov-v" className="input" placeholder="Add a vertical" value={vertical} onChange={(e) => setVertical(e.target.value)} />
          <button className="btn" disabled={!vertical.trim()}>Add</button>
        </form>
      </div>
      {error && <div className="error">{error}</div>}
    </section>
  );
}

/** A vertical's own team, under the PM: its lead and members. */
function VerticalTeam({ id, name }: { id: string; name: string }) {
  const t = useQuery(() => api.call('scopes.get', { scope: `teams/${id}` }), [id], ['assignments', 'agent_profiles']).data;
  return (
    <div className="ov-row" style={{ alignItems: 'flex-start' }}>
      <span className="ov-text">
        <b className="ov-team-name">{name}</b>
        {t?.assignments.length === 0 && <span className="muted ov-sub">Nobody yet.</span>}
        {t?.assignments.map((a) => <span key={a.id} className="ov-sub"><b>{a.name}</b> <span className="pill">{a.role === 'lead' ? 'team lead' : a.role}</span> <span className="muted">reports to {a.reportsTo}</span></span>)}
      </span>
    </div>
  );
}

/** The PM beside the overview: its conversation, live, and a message box. */
export function PmDock({ ws, pm }: { ws: Entity; pm: { id: string; name: string } | null }) {
  const scope = `workspaces/${ws.id}`;
  const feed = useFeed(scope);
  const live = useLiveRuns(scope);
  const posts = feed.posts ?? [];
  return (
    <aside className="ov-dock" aria-label={pm ? `Chat with ${pm.name}` : 'Chat'}>
      <div className="ov-dock-head">
        <b>{pm?.name ?? 'Chat'}</b>
        <span className="muted">{live.runs.length ? 'writing…' : 'runs this workspace'}</span>
        <a className="btn" href={href('workspaces', ws.id, 'chat')}>Open chat</a>
      </div>
      <section ref={feed.box} className="hm-feed ov-dock-feed" aria-label="Conversation" aria-live="polite">
        <Older feed={feed} />
        {feed.posts && posts.length === 0 && <div className="muted hm-empty">{pm ? `Talk to ${pm.name}: what you want, decisions, questions.` : 'This workspace has no PM.'}</div>}
        {posts.map((p) => <PostView key={p.id} post={p} open={() => {}} working={false} />)}
        <LiveReplies live={live} posts={posts} />
      </section>
      <Composer workspace={ws.id} pm={pm?.id ?? null} />
    </aside>
  );
}
