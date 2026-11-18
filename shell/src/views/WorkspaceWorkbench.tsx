// Beside a workspace's chat: a workbench that follows the work. Live shows
// the run being followed (the newest at work, or the one you pick): its
// steps, what it is writing, and what it asks you, answered here. Board,
// Tech spec and Changes show those places without leaving the chat.
import type { ActivityRun, Entity } from '@drydock/sdk';
import { useState } from 'react';
import { View } from '../components/Catalog';
import { Markdown } from '../components/Markdown';
import { stepText, turnOf, useTranscript } from '../components/LiveReply';
import { api, message, useQuery } from '../lib/api';
import { href } from '../lib/router';
import { inSlot, useUi } from '../lib/ui';
import { ReviewSheet } from './ReviewSheet';
import { ago } from '../lib/when';

type Tab = 'live' | 'board' | 'spec' | 'changes';

export function Workbench({ ws }: { ws: Entity }) {
  const ui = useUi();
  const activity = useQuery(() => api.call('workspaces.activity', { id: ws.id }), [ws.id], ['sessions', 'posts', 'cards', 'changesets', 'specs']);
  const [tab, setTab] = useState<Tab>('live');
  const [picked, setPicked] = useState<string | null>(null);
  const [follow, setFollow] = useState(true);
  const placed = inSlot(ui.data, 'workspace.tabs');
  const board = placed.find((p) => p.package === 'board' && p.id === 'board');
  const spec = placed.find((p) => p.package === 'techspec' && p.id === 'specs');
  const working = activity.data?.working ?? [];
  const reviews = (activity.data?.items ?? []).filter((i) => i.waiting === 'you' && i.href?.startsWith('pr/'));
  // following: the newest run at work (one that asks you first); else the one picked
  const newest = [...working].sort((a, b) => (a.status === 'waiting' ? -1 : b.status === 'waiting' ? 1 : String(b.started).localeCompare(String(a.started))))[0];
  const run = follow ? newest : working.find((r) => r.session === picked) ?? newest;
  const tabs: [Tab, string, boolean][] = [['live', working.length ? `Live · ${working.length}` : 'Live', true], ['board', 'Board', !!board], ['spec', 'Tech spec', !!spec], ['changes', reviews.length ? `Changes · ${reviews.length}` : 'Changes', true]];

  return (
    <aside className="wb" aria-label="Workbench">
      <div className="wb-tabs">
        <div role="tablist" aria-label="Workbench" className="feed-filter">
          {tabs.filter(([, , on]) => on).map(([k, label]) => <button key={k} role="tab" aria-selected={tab === k} aria-pressed={tab === k} onClick={() => setTab(k)}>{k === 'live' && working.length > 0 && <span className="dot-live" aria-hidden />} {label}</button>)}
        </div>
        {tab === 'live' && <label className="wb-follow"><input type="checkbox" checked={follow} onChange={(e) => setFollow(e.target.checked)} /> Follow the agents</label>}
      </div>
      <div className="wb-body">
        {tab === 'live' && (
          <>
            {working.length > 1 && (
              <div className="wb-runs" role="group" aria-label="Runs at work">
                {working.map((r) => (
                  <button key={r.session} aria-pressed={run?.session === r.session} onClick={() => (setPicked(r.session), setFollow(false))}>
                    <span className={`dot-live${r.status === 'waiting' ? ' asks' : ''}`} aria-hidden /> {r.agent} · {r.where === 'Chat' ? 'Chat' : r.where}
                  </button>
                ))}
              </div>
            )}
            {run ? <LiveRun key={run.session} r={run} /> : <div className="muted wb-empty">Nobody is at work now. When an agent starts, its steps show here as it goes, and anything it asks you to allow.</div>}
          </>
        )}
        {tab === 'board' && board && <View pkg={board.package} view={board.view!} context={{ workspace: ws.id }} />}
        {tab === 'spec' && spec && <View pkg={spec.package} view={spec.view!} context={{ workspace: ws.id }} />}
        {tab === 'changes' && (reviews.length ? <ReviewSheet key={reviews[0].href} ids={reviews[0].href!.slice(3).split(',')} title={reviews[0].text} /> : <div className="muted wb-empty">No changes wait for your review.</div>)}
      </div>
    </aside>
  );
}

/** One run as it goes: its steps this turn, what it writes, and what it asks you. */
function LiveRun({ r }: { r: ActivityRun }) {
  const { entries, pending } = useTranscript(r.session);
  const [error, setError] = useState<string | null>(null);
  const { turn } = turnOf(entries);
  const steps = turn.filter((e) => e.kind === 'tool');
  const text = [...turn].reverse().find((e) => e.kind === 'text')?.text?.trim() ?? '';
  const writing = turn.at(-1)?.kind === 'text' && !pending.length;
  return (
    <div className="wb-run">
      <div className="wb-run-head">
        <div>
          <div className="muted wb-where">{r.where}{r.started ? ` · ${ago(r.started)}` : ''}</div>
          <b>{r.agent}</b> <span className="muted">{pending.length ? 'asks you' : r.doing ?? 'working'}</span>
        </div>
        <a href={href('agents', r.session)}>Open the run</a>
      </div>
      {pending.map((p) => (
        <div key={p.id} className="wb-ask">
          <div className="wb-ask-h">{r.agent} asks to run</div>
          <div className="mono wb-cmd">{p.detail ?? p.title}</div>
          {p.guard && <div className="guard-note"><b>Command guard:</b> {p.guard}.</div>}
          <div className="row" style={{ gap: 6, marginTop: 8, flexWrap: 'wrap' }}>
            {[...p.options].reverse().map((o) => (
              <button key={o.optionId} className={`btn ${o.kind === 'allow_once' ? 'primary' : ''}`} onClick={() => api.call('agents.permit', { session: r.session, request: p.id, optionId: o.optionId }).then(() => setError(null), (e) => setError(message(e)))}>{o.name}</button>
            ))}
          </div>
        </div>
      ))}
      {error && <div className="error">{error}</div>}
      {(steps.length > 0 || !text) && <ol className="wb-steps">
        {steps.map((s, i) => {
          const st = String((s.data as { status?: string })?.status ?? '');
          const last = i === steps.length - 1 && !text;
          return <li key={i} className={st === 'failed' ? 'bad' : st === 'completed' ? 'ok' : last ? 'now' : ''}><span aria-hidden>{st === 'failed' ? '✕' : st === 'completed' ? '✓' : '●'}</span> {stepText(s)}</li>;
        })}
        {!steps.length && !text && <li className="now"><span aria-hidden>●</span> Starting</li>}
      </ol>}
      {text && <div className={`live-text${writing ? ' typing' : ''}`}><Markdown text={text} /></div>}
    </div>
  );
}
