// A workspace's overview: where the work is (Brief → Tech spec → Plan →
// Build → Review → Ship), what needs you with its action at hand, who is at
// work, what changed today, packages' summaries (workspace.widgets), and the
// PM docked beside it.
import type { ActivityRun, Entity, StatusItem } from '@drydock/sdk';
import { useState } from 'react';
import { View } from '../components/Catalog';
import { LiveReplies, useLiveRuns } from '../components/LiveReply';
import { api, message, useQuery } from '../lib/api';
import { useFeed } from '../lib/feed';
import { href } from '../lib/router';
import { inSlot, useUi } from '../lib/ui';
import { Composer, Older, PostView } from './HomeView';
import { ago, routeOf } from '../lib/when';

type Tone = 'done' | 'now' | 'you' | 'later';
interface Step { label: string; note: string; tone: Tone; to?: string; fill?: number }

const none = <T,>(p: Promise<T[]>) => p.catch(() => [] as T[]);

export function WorkspaceOverview({ ws }: { ws: Entity }) {
  const id = ws.id;
  const ui = useUi();
  const watch = ['sessions', 'posts', 'workspaces', 'cards', 'changesets', 'specs', 'phases', 'plans', 'assignments'];
  const activity = useQuery(() => api.call('workspaces.activity', { id }), [id], watch);
  const state = useQuery(() => api.call('workspaces.state', { id }), [id], ['workspaces', 'agent_profiles']);
  const specs = useQuery(() => none(api.call('entities.query', { collection: 'specs', where: { workspace: id }, limit: 200 })), [id], ['specs']);
  const phases = useQuery(() => none(api.call('entities.query', { collection: 'phases', where: { workspace: id }, limit: 200 })), [id], ['phases']);
  const cards = useQuery(() => none(api.call('entities.query', { collection: 'cards', where: { workspace: id }, limit: 1000 })), [id], ['cards']);
  const [error, setError] = useState<string | null>(null);
  const tabs = new Set(inSlot(ui.data, 'workspace.tabs').map((p) => `${p.package}.${p.id}`));
  const tab = (key: string) => (tabs.has(key) ? href('workspaces', id, key) : undefined);

  const a = activity.data;
  const you = a?.items.filter((i) => i.waiting === 'you') ?? [];
  const widgets = inSlot(ui.data, 'workspace.widgets');
  const steps = lifecycle(ws, state.data?.brief ?? '', specs.data ?? [], phases.data ?? [], cards.data ?? [], you, id, tab);

  return (
    <div className="ov">
      <div className="ov-main">
        <section className="card ov-steps" aria-label="Where the work is">
          {steps.map((s) => {
            const body = (
              <>
                <span className={`ov-bar ${s.tone}`}>{s.fill !== undefined && <span style={{ width: `${Math.round(s.fill * 100)}%` }} />}</span>
                <b>{s.label}</b>
                <span className={`ov-note ${s.tone}`}>{s.note}</span>
              </>
            );
            return s.to ? <a key={s.label} className="ov-step" href={s.to}>{body}</a> : <div key={s.label} className="ov-step">{body}</div>;
          })}
        </section>

        <section className="card ov-list" aria-labelledby="ov-you">
          <div className="ov-head"><h2 id="ov-you">Needs you</h2>{you.length > 0 && <span className="pill a">{you.length}</span>}</div>
          {a && you.length === 0 && <div className="muted ov-empty">Nothing waits on you. The PM and the team carry on.</div>}
          {you.map((i, n) => <NeedsYou key={n} item={i} ws={id} onError={setError} />)}
          {error && <div className="error">{error}</div>}
        </section>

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
      </div>
      <PmDock ws={ws} pm={state.data?.pm ?? null} />
    </div>
  );
}

/** Brief → Tech spec → Plan → Build → Review → Ship, from what is in the workspace. */
function lifecycle(ws: Entity, brief: string, specs: Entity[], phases: Entity[], cards: Entity[], you: StatusItem[], id: string, tab: (k: string) => string | undefined): Step[] {
  const active = ws.props.phase === 'active';
  const live = specs.filter((s) => s.props.status !== 'dropped');
  const toApprove = live.filter((s) => s.props.status === 'awaiting_user').length;
  const approved = live.filter((s) => s.props.status === 'approved').length;
  const done = cards.filter((c) => c.props.lane === 'done').length;
  const review = cards.filter((c) => c.props.lane === 'in_review').length;
  const forYou = you.filter((i) => i.href?.startsWith('pr/')).length;
  const shipped = phases.filter((p) => p.props.status === 'done').length;
  return [
    { label: 'Brief', note: active ? 'Approved' : brief.trim() ? 'To approve' : 'Being written', tone: active ? 'done' : brief.trim() ? 'you' : 'now', to: href('workspaces', id, 'brief') },
    { label: 'Tech spec', note: toApprove ? `${toApprove} to approve` : live.length ? `${approved} of ${live.length} approved` : 'None yet', tone: toApprove ? 'you' : live.length && approved === live.length ? 'done' : live.length ? 'now' : 'later', to: tab('techspec.specs') },
    { label: 'Plan', note: phases.length ? `${phases.length} phase${phases.length === 1 ? '' : 's'}` : 'Not yet', tone: phases.length ? 'done' : active ? 'now' : 'later', to: tab('plan.plan') },
    { label: 'Build', note: cards.length ? `${done} of ${cards.length} cards` : 'No cards yet', tone: cards.length ? (done === cards.length ? 'done' : 'now') : 'later', to: tab('board.board'), fill: cards.length ? done / cards.length : undefined },
    { label: 'Review', note: forYou ? `${forYou} for you` : review ? `${review} with the reviewer` : 'Nothing waiting', tone: forYou ? 'you' : review ? 'now' : 'later', to: href('workspaces', id, 'code') },
    { label: 'Ship', note: phases.length ? `${shipped} of ${phases.length} phases done` : 'After the plan', tone: phases.length && shipped === phases.length ? 'done' : 'later', fill: phases.length ? shipped / phases.length : undefined },
  ];
}

export type Kind = 'Review' | 'Permission' | 'Approve' | 'Answer' | 'Decide';
/** What an item asks of you, from what it links to and says. */
export const kindOf = (item: StatusItem): Kind => (item.href?.startsWith('pr/') ? 'Review' : /permission/i.test(item.text) ? 'Permission' : /approv/i.test(item.text) ? 'Approve' : /asked you|answer/i.test(item.text) ? 'Answer' : 'Decide');
export const TONE: Record<Kind, string> = { Review: 'v', Approve: 'b', Permission: 'a', Answer: 'a', Decide: 'a' };

/** One thing that waits on you, with what to do about it. */
function NeedsYou({ item, ws, onError }: { item: StatusItem; ws: string; onError: (e: string) => void }) {
  const [busy, setBusy] = useState(false);
  const kind = kindOf(item);
  const tone = TONE[kind];
  const brief = item.href === `workspaces/${ws}/brief`;
  return (
    <div className="ov-row">
      <span className={`pill ${tone}`}>{kind}</span>
      <span className="ov-text">{item.text}{item.since && <span className="muted ov-sub">{item.agent ? `${item.agent} · ` : ''}{ago(item.since)} ago</span>}</span>
      {brief && (
        <button className="btn primary" disabled={busy} onClick={() => (setBusy(true), api.call('workspaces.approveBrief', { id: ws }).catch((e) => onError(message(e))).finally(() => setBusy(false)))}>Approve the Brief</button>
      )}
      {item.href && <a className={`btn${brief ? '' : ' primary'}`} href={routeOf(item.href)}>{kind === 'Review' ? 'Review' : kind === 'Answer' ? 'Answer' : 'Open'}</a>}
    </div>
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
