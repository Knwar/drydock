// A workspace's inbox: everything that waits on you there, filtered by what
// it asks (a review, an approval, a decision, a permission), with the agents'
// work in progress under it, and the item you pick open beside the list,
// where you act on it: its changes, its spec, the Brief, the run that asks,
// or the conversation that asked.
import type { Entity, StatusItem } from '@drydock/sdk';
import { useState } from 'react';
import { api, useQuery } from '../lib/api';
import { go, href } from '../lib/router';
import { SessionView } from './AgentsView';
import { PackagePage } from './PackagePage';
import { ReviewSheet } from './ReviewSheet';
import { BriefView } from './WorkspacesView';
import { PmDock, TONE, kindOf, type Kind } from './WorkspaceOverview';
import { ago } from '../lib/when';

const FILTERS: [string, Kind[] | null][] = [['All', null], ['Reviews', ['Review']], ['Approvals', ['Approve']], ['Decisions', ['Decide', 'Answer']], ['Permissions', ['Permission']]];

export function WorkspaceInbox({ ws, pick }: { ws: Entity; pick?: string }) {
  const id = ws.id;
  const activity = useQuery(() => api.call('workspaces.activity', { id }), [id], ['sessions', 'posts', 'workspaces', 'cards', 'changesets', 'specs', 'phases', 'plans']);
  const state = useQuery(() => api.call('workspaces.state', { id }), [id], ['workspaces', 'agent_profiles']);
  const [filter, setFilter] = useState('All');
  const items = (activity.data?.items ?? []).filter((i) => i.waiting === 'you');
  const kinds = FILTERS.find(([f]) => f === filter)?.[1];
  const shown = kinds ? items.filter((i) => kinds.includes(kindOf(i))) : items;
  const keyOf = (i: StatusItem) => i.href ?? i.text;
  // the item open: the one picked, else the first
  const open = items.find((i) => keyOf(i) === pick) ?? (pick ? undefined : shown[0]);
  const select = (i: StatusItem) => go('workspaces', id, 'inbox', keyOf(i));

  return (
    <div className={`ib${pick ? ' has-pick' : ''}`}>
      <section className="ib-list" aria-label="Inbox">
        <div className="ib-head">
          <h2>Inbox</h2>
          <span className="muted">Only what needs you</span>
        </div>
        <div className="feed-filter ib-filter" role="group" aria-label="Show">
          {FILTERS.map(([f, k]) => {
            const n = k ? items.filter((i) => k.includes(kindOf(i))).length : items.length;
            return <button key={f} aria-pressed={filter === f} onClick={() => setFilter(f)}>{f}{n ? ` ${n}` : ''}</button>;
          })}
        </div>
        {activity.data && shown.length === 0 && <div className="muted ib-empty">{items.length ? 'Nothing of this kind.' : 'Nothing waits on you here.'}</div>}
        {shown.map((i) => {
          const k = kindOf(i);
          const on = open && keyOf(open) === keyOf(i);
          return (
            <button key={keyOf(i)} className={`ib-item${on ? ' on' : ''}`} aria-current={on ? 'true' : undefined} onClick={() => select(i)}>
              <span className={`pill ${TONE[k]}`}>{k}</span>
              <span className="ib-text">{i.text}<span className="muted">{i.agent ? `${i.agent} · ` : ''}{i.since ? `${ago(i.since)} ago` : ''}</span></span>
            </button>
          );
        })}
        {(activity.data?.working.length ?? 0) > 0 && (
          <>
            <h3 className="ib-sub">Agents on it</h3>
            {activity.data!.working.map((r) => (
              <a key={r.session} className="ib-item" href={href('agents', r.session)}>
                <span className={`dot-live${r.status === 'waiting' ? ' asks' : ''}`} aria-hidden />
                <span className="ib-text">{r.agent} · {r.where === 'Chat' ? r.title : r.where}<span className="muted">{r.doing ?? 'Working'}{r.started ? ` · ${ago(r.started)}` : ''}</span></span>
              </a>
            ))}
          </>
        )}
      </section>
      <section className="ib-detail" aria-label="The item">
        <a className="m-back" href={href('workspaces', id, 'inbox')}>‹ Inbox</a>
        {open ? <Detail item={open} ws={ws} pm={state.data?.pm ?? null} /> : <div className="muted ib-empty">{items.length ? 'Pick an item on the left.' : 'When something needs you, it shows here with what to do about it.'}</div>}
      </section>
    </div>
  );
}

/** Where an item is acted on, shown here: its changes, its spec, the Brief, the run that asks, or the conversation. */
function Detail({ item, ws, pm }: { item: StatusItem; ws: Entity; pm: { id: string; name: string } | null }) {
  const to = (item.href ?? '').split('/');
  if (to[0] === 'pr' && to[1]) return <ReviewSheet key={to[1]} ids={to[1].split(',')} title={item.text} />;
  if (to[0] === 'p' && to[1] && to[2]) return <PackagePage key={item.href} pkg={to[1]} id={to[2]} params={to.slice(3)} />;
  if (to[0] === 'agents' && to[1]) return <SessionView key={to[1]} id={to[1]} />;
  if (to[0] === 'workspaces' && to[2] === 'brief') return <div className="ib-pad"><BriefView id={ws.id} /></div>;
  if (to[0] === 'workspaces' && to[2] === 'chat') return <PmDock ws={ws} pm={pm} />;
  return (
    <div className="ib-pad">
      <p>{item.text}</p>
      {item.href && <a className="btn primary" href={href(...to)}>Open</a>}
    </div>
  );
}
