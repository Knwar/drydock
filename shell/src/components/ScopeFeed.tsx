// A scope's feed (a workspace, a card): its posts, its team with whom each
// reports to and their last report, the budget over it, assigning agents, and
// a message box. Packages place it in their pages with the catalog's `feed` node.
import type { Role } from '@drydock/sdk';
import { useState } from 'react';
import { api, message, useQuery } from '../lib/api';
import { go } from '../lib/router';
import { PostView } from '../views/HomeView';

const ROLES: Role[] = ['lead', 'senior', 'reviewer', 'worker'];

export function ScopeFeed({ scope }: { scope: string }) {
  const info = useQuery(() => api.call('scopes.get', { scope }), [scope], ['assignments', 'sessions']);
  const feed = useQuery(() => api.call('home.feed', { scope, limit: 100 }), [scope], ['posts']);
  const profiles = useQuery(() => api.call('entities.list', { collection: 'agent_profiles', limit: 200 }), [], ['agent_profiles']);
  const [text, setText] = useState('');
  const [assign, setAssign] = useState({ profile: '', role: 'worker' as Role, budget: '' });
  const [error, setError] = useState<string | null>(null);
  const act = (fn: () => Promise<unknown>) => fn().then(() => setError(null), (e) => setError(message(e)));
  if (info.error) return <div className="error">{info.error}</div>;
  const i = info.data;
  const candidates = (profiles.data ?? []).filter((p) => !p.props.main && !i?.assignments.some((a) => a.profile === p.id));

  return (
    <div className="sf">
      <div className="sf-main">
        {feed.data?.length === 0 && <p className="muted">Nothing here yet. Agents working on {i?.title ?? 'this'} post here; their reports go up the chain.</p>}
        <div className="stack">{(feed.data ?? []).map((p) => <PostView key={p.id} post={p} open={() => go('home', p.id)} working={false} />)}</div>
        <form className="row" style={{ marginTop: 12 }} onSubmit={(e) => (e.preventDefault(), text.trim() && act(async () => { await api.call('scopes.say', { scope, text: text.trim() }); setText(''); }))}>
          <label htmlFor={`sf-${scope}`} className="sr-only">Write in {i?.title}</label>
          <input id={`sf-${scope}`} className="input" style={{ flex: 1 }} value={text} onChange={(e) => setText(e.target.value)} placeholder={i?.assignments.length ? `Write in ${i.title}; ${i.assignments[0].name} answers here` : `Write in ${i?.title ?? 'this scope'}`} />
          <button className="btn primary" type="submit" disabled={!text.trim()}>Send</button>
        </form>
        {error && <div className="error">{error}</div>}
      </div>
      <aside className="sf-side" aria-label="Team">
        <b>Team</b>
        {i?.assignments.length === 0 && <div className="muted" style={{ fontSize: 13 }}>No agents on it yet.</div>}
        {i?.assignments.map((a) => (
          <div key={a.id} className="sf-member">
            <div className="row" style={{ justifyContent: 'space-between' }}>
              <span><b>{a.name}</b> <span className="pill">{a.role}</span></span>
              <button className="btn quiet" aria-label={`Take ${a.name} off`} onClick={() => act(() => api.call('scopes.unassign', { scope, profile: a.profile }))}>✕</button>
            </div>
            <div className="muted" style={{ fontSize: 12 }}>reports to {a.reportsTo}</div>
            {a.headline && <div className="sf-report" title={a.summary ?? undefined}>{a.headline}</div>}
          </div>
        ))}
        <div className="row" style={{ marginTop: 6 }}>
          <label htmlFor={`sfa-${scope}`} className="sr-only">Agent</label>
          <select id={`sfa-${scope}`} className="input" value={assign.profile} onChange={(e) => setAssign({ ...assign, profile: e.target.value })}>
            <option value="">Add an agent…</option>
            {candidates.map((p) => <option key={p.id} value={p.id}>{String(p.props.name)}</option>)}
          </select>
          <label htmlFor={`sfr-${scope}`} className="sr-only">Role</label>
          <select id={`sfr-${scope}`} className="input" value={assign.role} onChange={(e) => setAssign({ ...assign, role: e.target.value as Role })}>
            {ROLES.map((r) => <option key={r} value={r}>{r}</option>)}
          </select>
          {assign.role === 'lead' && <input className="input" style={{ width: 70 }} type="number" min={1} placeholder="runs/day" aria-label="Runs a day" value={assign.budget} onChange={(e) => setAssign({ ...assign, budget: e.target.value })} />}
          <button className="btn" disabled={!assign.profile} onClick={() => act(async () => { await api.call('scopes.assign', { scope, profile: assign.profile, role: assign.role, ...(assign.role === 'lead' && Number(assign.budget) > 0 ? { budget: Number(assign.budget) } : {}) }); setAssign({ profile: '', role: 'worker', budget: '' }); })}>Add</button>
        </div>
        {i?.budget && <div className="muted" style={{ fontSize: 12, marginTop: 8 }}>Budget: {i.budget.used} of {i.budget.limit} agent runs today</div>}
        {i && i.chain.length > 0 && <div className="muted" style={{ fontSize: 12, marginTop: 8 }}>Above: {i.chain.map((c) => c.title).join(' › ')}</div>}
      </aside>
    </div>
  );
}
