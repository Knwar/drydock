// A workspace's overview, the one place for what needs you. It leads with where
// things stand (a health mark and the PM's last report) and the one next step;
// then, while the project is new, the steps that get it going; the other things
// that wait on you, grouped by what you do with them (an item opens here, beside
// the list, where it is acted on: its changes, its spec, the Brief, the card
// that asks; a permission opens the permission tray on it); who is at work; and a line each for what changed
// today, the team and packages' summaries (workspace.widgets). The PM is docked
// beside it.
import { Termed } from '../components/Term';
import type { ActivityRun, Entity, Post, ScopeInfo, StatusItem, WorkspaceActivity, WorkspaceState } from '@drydock/sdk';
import { useState, type ReactNode } from 'react';
import { View } from '../components/Catalog';
import { LiveReplies, useLiveRuns } from '../components/LiveReply';
import { Conversation } from '../components/Conversation';
import { api, message, useQuery } from '../lib/api';
import { useFeed } from '../lib/feed';
import { grouped, healthOf, isBrief, ranked, starterSteps, stepOf } from '../lib/overview';
import { isPermission } from '../lib/permissions';
import { PermissionPointer } from '../components/PermissionTray';
import { go, href } from '../lib/router';
import { inSlot, useUi } from '../lib/ui';
import { SessionView } from './AgentsView';
import { Composer, Older, PostView } from './HomeView';
import { PackagePage } from './PackagePage';
import { ReviewSheet } from './ReviewSheet';
import { BriefView } from './BriefView';
import { ago } from '../lib/when';
import { firstSentence, plain } from '../lib/plain';
import { AlsoRunning, Counters, DoneCarousel, HappeningNow, Roadmap, UpNext } from './OverviewLive';

const none = <T,>(p: Promise<T[]>) => p.catch(() => [] as T[]);
const DAY = 86_400_000;

/** What an item is keyed by in the address (#/workspaces/<id>/overview/<key>). */
export const keyOf = (i: StatusItem) => i.href ?? i.text;

/** Put the cursor in the PM's message box beside the page, closing an item open there first. */
function talk(ws: string) {
  const box = () => document.querySelector<HTMLTextAreaElement>('.ov-dock textarea');
  if (box()) return box()!.focus();
  go('workspaces', ws);
  setTimeout(() => box()?.focus(), 100);
}

export function WorkspaceOverview({ ws, pick }: { ws: Entity; pick?: string }) {
  const id = ws.id;
  const ui = useUi();
  const watch = ['sessions', 'posts', 'workspaces', 'cards', 'changesets', 'specs', 'phases', 'plans', 'assignments'];
  const activity = useQuery(() => api.call('workspaces.activity', { id }), [id], watch);
  const state = useQuery(() => api.call('workspaces.state', { id }), [id], ['workspaces', 'agent_profiles', 'assignments', 'cards', 'specs']);
  const team = useQuery(() => api.call('scopes.get', { scope: `workspaces/${id}` }), [id], ['assignments', 'agent_profiles']);
  const cards = useQuery(() => none(api.call('entities.query', { collection: 'cards', where: { workspace: id }, limit: 1000 })), [id], ['cards']);
  const sets = useQuery(() => none(api.call('entities.query', { collection: 'changesets', where: { workspace: `workspaces/${id}` }, limit: 500 })), [id], ['changesets']);
  const posts = useQuery(() => none(api.call('home.feed', { scope: `workspaces/${id}`, limit: 200 })), [id], ['posts']);
  const [error, setError] = useState<string | null>(null);
  const a = activity.data;
  const st = state.data;
  const you = ranked(a?.items.filter((i) => i.waiting === 'you') ?? [], id);
  const widgets = inSlot(ui.data, 'workspace.widgets');
  // the item open beside the list: the one picked, or what its address names when it no longer waits (a review just approved)
  const open = pick ? (you.find((i) => keyOf(i) === pick) ?? (pick.includes('/') ? { text: '', waiting: 'you' as const, href: pick, source: 'core' } : undefined)) : undefined;
  const pm = st?.pm?.name ?? 'the PM';
  // nothing is said until what it is said from has loaded, so no wrong statement flashes
  const ready = a && st && team.data && posts.data;
  const since = Date.now() - DAY;
  const n = (k: number, one: string, many: string) => (k ? `${k} ${k === 1 ? one : many}` : '');
  const today = [
    n((cards.data ?? []).filter((c) => c.props.lane === 'done' && Date.parse(String(c.props.laneSince ?? '')) > since).length, 'card done', 'cards done'),
    n((sets.data ?? []).filter((c) => c.props.status === 'applied' && Date.parse(String(c.props.appliedAt ?? '')) > since).length, 'change landed', 'changes landed'),
    n(a?.recent.length ?? 0, 'run ended', 'runs ended'),
  ].filter(Boolean);

  return (
    <div className={`ov${open ? ' has-pick' : ''}`}>
      <div className="ov-main">
        {ready ? (
          <>
            <Standing ws={id} phase={st.phase} a={a} you={you} pm={pm} team={team.data!} posts={posts.data!} roadmap={<Roadmap ws={id} />} counters={<Counters cards={cards.data ?? []} a={a} waiting={you.length} />} />
            <NextStep ws={id} next={you[0]} pm={pm} working={a.working.length > 0} on={!!open && !!you[0] && keyOf(open) === keyOf(you[0])} onError={setError} />
          </>
        ) : (
          <>
            <div className="ov-skel" aria-hidden />
            <div className="ov-skel big" aria-hidden />
          </>
        )}
        {error && <div className="error">{error}</div>}

        {st?.starter && <Starter s={st.starter} />}

        {ready && you.length > 1 && (
          <section className="card ov-list" aria-labelledby="ov-you">
            <div className="ov-head"><h2 id="ov-you">Also waiting on you</h2><span className="pill a">{you.length - 1}</span></div>
            {grouped(you.slice(1)).map(([verb, list]) => (
              <div key={verb}>
                <div className="ov-verb">{verb}</div>
                {list.map((i) => <NeedsYou key={keyOf(i)} item={i} ws={id} on={!!open && keyOf(open) === keyOf(i)} onError={setError} />)}
              </div>
            ))}
          </section>
        )}

        {a && <HappeningNow runs={a.working} cards={cards.data ?? []} />}
        {a && <AlsoRunning ws={id} />}
        {a && <UpNext ws={id} />}
        {a && <DoneCarousel ws={id} />}

        {a && (
          <section className="card ov-list" aria-label="More about the project">
            <Fold title="Changed today" line={today.length ? today.join(' · ') : 'Nothing yet today.'}>
              {a.recent.length === 0 && <div className="muted ov-empty">No runs ended in the last day.</div>}
              {a.recent.map((r) => (
                <a key={r.session} className="ov-row" href={href('agents', r.session)}>
                  <span className={`ov-mark ${r.status === 'failed' ? 'bad' : 'ok'}`} aria-hidden>{r.status === 'failed' ? '✕' : '✓'}</span>
                  <span className="ov-text"><span><b>{r.agent}</b> · {r.where === 'Chat' ? r.title : r.where}</span><span className="muted ov-sub">{r.error ? `${r.error} · ` : ''}{r.ended ? `${ago(r.ended)} ago` : ''}</span></span>
                </a>
              ))}
            </Fold>
            <Fold title="Team" line={team.data ? (team.data.assignments.map((x) => x.name).join(' · ') || 'Nobody yet.') : ''}>
              <TeamPanel ws={ws} posts={posts.data ?? []} />
            </Fold>
          </section>
        )}

        {widgets.length > 0 && (
          <div className="ov-two">
            {widgets.map((p) => (
              <section key={`${p.package}:${p.id}`} className="card ov-widget" aria-label={`${p.label ?? p.id}, from ${p.package}`}>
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
          <Detail item={open} ws={ws} pm={st?.pm ?? null} />
        </section>
      ) : (
        <PmDock ws={ws} pm={st?.pm ?? null} />
      )}
    </div>
  );
}

/** A line that opens to more, below it. */
function Fold({ title, line, children }: { title: string; line: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button className="ov-fold" aria-expanded={open} onClick={() => setOpen(!open)}>
        <b>{title}</b>
        <span className="muted">{line}</span>
        <span className="muted ov-fold-act">{open ? 'Close' : 'Open'}</span>
      </button>
      {open && <div className="ov-fold-body">{children}</div>}
    </>
  );
}

/** Where things stand: a health mark, and the PM's last report on the workspace (or, before it reports, what the phase means), with who said it and when. */
function Standing({ ws, phase, a, you, pm, team, posts, roadmap, counters }: { ws: string; phase: WorkspaceState['phase']; a: WorkspaceActivity; you: StatusItem[]; pm: string; team: ScopeInfo; posts: Post[]; roadmap?: ReactNode; counters?: ReactNode }) {
  const h = healthOf({ phase, you, ws, working: a.working.length, recent: a.recent.length, lastAt: posts.at(-1)?.at ?? null, now: Date.now() });
  const lead = team.assignments.find((x) => x.role === 'lead');
  const n = (k: number, one: string, many: string) => `${k} ${k === 1 ? one : many}`;
  let words: string;
  let by = 'Drydock';
  if (lead?.headline) {
    // its headline only, plain and whole: the report's summary is the PM's record, open in Chat
    words = firstSentence(lead.headline, 240);
    by = `${lead.name}${lead.reportedAt ? ` · ${ago(lead.reportedAt)} ago` : ''}`;
  } else if (you.some((i) => isBrief(i, ws))) words = `${pm} has written the Brief, what the project is and what comes next, and waits for you to approve it. Nothing is planned or built before you do.`;
  else if (phase === 'kickoff') words = `${pm} is finding out what you want, to write the Brief: what the project is and what comes next.`;
  else if (phase === 'discovery') words = `${pm} is reading the project’s folder to write the Brief: what it is, how it is built, and what comes next.`;
  else words = `The Brief is approved. ${you.length ? `${n(you.length, 'thing waits', 'things wait')} on you.` : a.working.length ? `${n(a.working.length, 'agent is', 'agents are')} at work.` : 'Nothing is under way right now.'}`;
  return (
    <section className="ov-stand" aria-labelledby="ov-stand">
      <div className="ov-stand-head">
        <h2 id="ov-stand" className="ov-label">Where things stand</h2>
        <span className={`pill ${h.tone}`}>{h.label}</span>
        <span className="muted ov-by">{by}</span>
      </div>
      <p className="ov-stand-text"><Termed text={words} /></p>
      {roadmap}
      {counters}
    </section>
  );
}

/** The one thing to do next: what waits on you most, or, when nothing does, watching the team or telling the PM what comes next. */
function NextStep({ ws, next, pm, working, on, onError }: { ws: string; next?: StatusItem; pm: string; working: boolean; on: boolean; onError: (e: string) => void }) {
  const [busy, setBusy] = useState(false);
  const s = next && stepOf(next, ws, pm);
  return (
    <section className={`card ov-next${s ? ' hm-wait' : ''}`} aria-labelledby="ov-next">
      <h2 id="ov-next" className={`ov-label${s ? ' you' : ''}`}>Your next step</h2>
      <div className="ov-next-title">{s ? s.title : working ? 'Nothing needs you right now' : `Tell ${pm} what to build next`}</div>
      <p className="ov-next-why">{s ? s.why : working ? 'The team is working. When something needs you, a change to review or a question only you can answer, it shows here.' : `Nothing is under way and nothing waits on you. Say what you want next, in your own words, and ${pm} plans it.`}</p>
      <div className="ov-acts">
        {s && next.href && <a className="btn primary" aria-current={on ? 'true' : undefined} href={href('workspaces', ws, 'overview', keyOf(next))}>{s.button}</a>}
        {s && isBrief(next, ws) && (
          <button className="btn" disabled={busy} onClick={() => (setBusy(true), api.call('workspaces.approveBrief', { id: ws }).catch((e) => onError(message(e))).finally(() => setBusy(false)))}>Approve</button>
        )}
        {/* a plan, or a step of it, is decided in place too: its page has the rest (send back, the cards) */}
        {s && next.kind === 'plan' && next.subject && (
          <button className="btn" disabled={busy} onClick={() => (setBusy(true), api.call('tools.call', { tool: 'plan.approve', args: { plan: next.subject } }).catch((e) => onError(message(e))).finally(() => setBusy(false)))}>Approve</button>
        )}
        {s && next.kind === 'phase' && next.subject && /can start|is ready/.test(next.text) && (
          <button className="btn" disabled={busy} onClick={() => (setBusy(true), api.call('tools.call', { tool: 'plan.start_phase', args: { phase: next.subject } }).catch((e) => onError(message(e))).finally(() => setBusy(false)))}>Start it</button>
        )}
        {s && <button className="ov-ask" onClick={() => talk(ws)}>Ask {pm} about it</button>}
        {!s && working && <a className="btn" href={href('workspaces', ws, 'chat')}>Watch the team work</a>}
        {!s && <button className={`btn${working ? '' : ' primary'}`} onClick={() => talk(ws)}>Tell {pm} what to build next</button>}
      </div>
    </section>
  );
}

/** The steps that get a new project going, ticked from what is so; gone once the first card is done. */
function Starter({ s }: { s: NonNullable<WorkspaceState['starter']> }) {
  const steps = starterSteps(s);
  return (
    <section className="card ov-list" aria-labelledby="ov-start">
      <div className="ov-head">
        <h2 id="ov-start">Getting this project going</h2>
        <span className="muted ov-sub">{steps.filter((x) => x.done).length} of {steps.length} · this list goes away once {s.card === null ? 'every step is done' : 'the first card is done'}</span>
      </div>
      <ol className="ov-steps">
        {steps.map((x) => (
          <li key={x.label} className={`ov-row${x.current ? ' on' : ''}`} aria-current={x.current ? 'step' : undefined}>
            <span className={`ov-mark${x.done ? ' ok' : ''}`} aria-label={x.done ? 'Done' : x.current ? 'Now' : 'Not yet'}>{x.done ? '✓' : x.current ? '●' : '○'}</span>
            <span className="ov-text"><span>{x.label}{x.current && <> <span className="pill a">now</span></>}</span><span className="muted ov-sub">{x.what}</span></span>
          </li>
        ))}
      </ol>
    </section>
  );
}

/** One thing that waits on you: opened here, beside the list. */
function NeedsYou({ item, ws, on, onError }: { item: StatusItem; ws: string; on: boolean; onError: (e: string) => void }) {
  const [busy, setBusy] = useState(false);
  const brief = isBrief(item, ws);
  return (
    <div className={`ov-row${on ? ' on' : ''}`}>
      <span className="ov-text">{plain(item.text)}{item.since && <span className="muted ov-sub">{item.agent ? `${item.agent} · ` : ''}{ago(item.since)} ago</span>}</span>
      {brief && (
        <button className="btn primary" disabled={busy} onClick={() => (setBusy(true), api.call('workspaces.approveBrief', { id: ws }).catch((e) => onError(message(e))).finally(() => setBusy(false)))}>Approve the Brief</button>
      )}
      {item.href && <a className={`btn${brief ? '' : ' primary'}`} aria-current={on ? 'true' : undefined} href={href('workspaces', ws, 'overview', keyOf(item))}>{stepOf(item, ws, '').button}</a>}
    </div>
  );
}

/** Where an item is acted on, shown beside the list: its changes, its spec, the Brief, the card in the conversation; a permission opens the tray on it. */
export function Detail({ item, ws, pm }: { item: StatusItem; ws: Entity; pm: { id: string; name: string } | null }) {
  const to = (item.href ?? '').split('/');
  if (to[0] === 'pr' && to[1]) return <ReviewSheet key={to[1]} ids={to[1].split(',')} title={item.text} />;
  if (to[0] === 'p' && to[1] && to[2]) return <PackagePage key={item.href} pkg={to[1]} id={to[2]} params={to.slice(3)} />;
  // a permission is answered in the tray, which this opens on it
  if (isPermission(item)) return <PermissionPointer key={item.href} item={item} />;
  if (to[0] === 'agents' && to[1]) return <SessionView key={to[1]} id={to[1]} />;
  if (to[0] === 'workspaces' && to[2] === 'brief') return <div className="ib-pad"><BriefView id={ws.id} /></div>;
  if (to[0] === 'workspaces' && (to[2] === 'checks' || to[2] === 'code') && /checks/i.test(item.text)) return <ChecksChoice key={ws.id} ws={ws.id} />;
  if (to[0] === 'workspaces' && to[2] === 'chat') return <>{to[3] && <PostDetail key={to[3]} ws={ws.id} id={to[3]} />}<PmDock ws={ws} pm={pm} /></>;
  return (
    <div className="ib-pad">
      <p>{item.text}</p>
      {item.href && <a className="btn primary" href={href(...to)}>Open</a>}
    </div>
  );
}

/** How the workspace's changes are tested, settled in one step: what Drydock suggests from the project, or none. Either clears the item; Workspace settings edits them later. */
function ChecksChoice({ ws }: { ws: string }) {
  const suggested = useQuery(() => api.call('workspaces.suggestChecks', { id: ws }), [ws]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const decide = (use: boolean) => (setBusy(true), setError(null), api.call('workspaces.decideChecks', { id: ws, use }).then((c) => setDone(c.checks.length ? `Saved: every version an agent submits runs ${c.checks.map((x) => x.name).join(', ')}.` : 'Saved: no checks. You review changes without them.'), (e) => setError(message(e))).finally(() => setBusy(false)));
  const s = suggested.data;
  return (
    <div className="ib-pad stack">
      <h3 style={{ margin: 0 }}>How should agents’ changes be tested?</h3>
      <p className="muted" style={{ margin: 0 }}>Checks run each time an agent submits a change, in its own copy of the project, before it reaches you. A failure sends the change back to the agent with the output, so you only review work that passes.</p>
      {!s && !suggested.error && <span className="muted">Looking at the project…</span>}
      {suggested.error && <span className="error">{suggested.error}</span>}
      {s && (s.checks.length ? (
        <div className="card stack">
          <b>Drydock suggests, from the project</b>
          {s.setup && <div className="row"><span className="muted" style={{ width: 90 }}>Setup, once</span><span className="mono">{s.setup}</span></div>}
          {s.checks.map((c) => <div key={c.name} className="row"><span style={{ width: 90 }}>{c.name}</span><span className="mono">{c.command}</span></div>)}
        </div>
      ) : (
        <p style={{ margin: 0 }}>The project has nothing Drydock can suggest yet (no test script, Makefile or the like). Choose none for now; add your own any time in Workspace settings.</p>
      ))}
      {done ? (
        <span className="pill g">{done}</span>
      ) : (
        <div className="row">
          {s && s.checks.length > 0 && <button className="btn primary" disabled={busy} onClick={() => void decide(true)}>Use these</button>}
          <button className="btn" disabled={busy || !s} onClick={() => void decide(false)}>No checks</button>
          <span className="spacer" />
          <a className="btn quiet" href={href('workspaces', ws, 'settings')}>Edit in settings</a>
        </div>
      )}
      {error && <span className="error">{error}</span>}
    </div>
  );
}

/** A post in the workspace's chat that waits on you (a question, a proposed team), shown on its own with its buttons. */
function PostDetail({ ws, id }: { ws: string; id: string }) {
  const post = useQuery(() => api.call('home.feed', { scope: `workspaces/${ws}`, from: id, limit: 1 }).then((r) => r.find((p) => p.id === id) ?? null), [ws, id], ['posts']).data;
  if (!post) return null;
  return <div className="ib-pad ov-post"><PostView post={post} open={() => {}} working={false} /></div>;
}

/** The workspace's team, opened from its line: who is on it and whom each reports to, the verticals' own teams, members proposed, and the verticals. */
function TeamPanel({ ws, posts }: { ws: Entity; posts: Post[] }) {
  const state = useQuery(() => api.call('workspaces.state', { id: ws.id }), [ws.id, String(ws.props.phase)], ['workspaces', 'agent_profiles']).data;
  const team = useQuery(() => api.call('scopes.get', { scope: `workspaces/${ws.id}` }), [ws.id], ['assignments', 'agent_profiles']).data;
  const [vertical, setVertical] = useState('');
  const [error, setError] = useState<string | null>(null);
  const proposed = posts.filter((p) => p.card?.kind === 'team' && (p.card.data as { members: { status: string }[] }).members.some((m) => m.status === 'proposed'));
  const verticals = state?.verticals ?? [];
  const setV = (list: string[]) => api.call('workspaces.setVerticals', { id: ws.id, verticals: list }).then(() => setError(null), (e) => setError(message(e)));
  return (
    <div>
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
    </div>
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
  // the talk only: decisions (spec, plan, question cards) are acted on in the middle of the Overview, once, not again here
  const posts = (feed.posts ?? []).filter((p) => p.kind !== 'card');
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
        <Conversation posts={posts} mode="readable" draw={(p) => <PostView post={p} open={() => {}} working={false} />} />
        <LiveReplies live={live} posts={posts} />
      </section>
      <Composer workspace={ws.id} pm={pm?.id ?? null} />
    </aside>
  );
}
