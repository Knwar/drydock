// Agents Drydock runs: pick the default, start a session, follow it live,
// answer what it asks, send the next prompt, stop or close it.
import type { Entity, PendingPermission, TranscriptEntry } from '@drydock/sdk';
import { useEffect, useState } from 'react';
import { api, message, onAgentUpdate, useQuery } from '../lib/api';
import { go, href } from '../lib/router';

const STATUS: Record<string, string> = { starting: 'a', running: 'a', waiting: 'r', ready: 'g', failed: 'r', closed: '' };
export const StatusPill = ({ status }: { status: string }) => <span className={`pill ${STATUS[status] ?? ''}`}>{status === 'waiting' ? 'needs you' : status}</span>;

/** The default agent: every option, the ones that cannot run greyed with why. */
export function AgentPicker() {
  const opts = useQuery(() => api.call('agents.options'), [], ['*']);
  const [error, setError] = useState<string | null>(null);
  if (opts.error) return <div className="error">Could not load the agents: {opts.error}</div>;
  if (!opts.data) return null;
  const { options, default: def } = opts.data;
  const chosen = options.find((o) => o.id === def);
  if (!options.length) return <div className="warn">No agent can run yet. Sign in to Claude Code, Codex or Gemini CLI on this machine, or add an API key below.</div>;
  return (
    <div>
      <div className="row">
        <label htmlFor="agent-default">Agent Drydock uses</label>
        <select id="agent-default" className="input" value={def ?? ''} onChange={(e) => api.call('agents.setDefault', { option: e.target.value }).then(opts.reload, (x) => setError(message(x)))}>
          {!def && <option value="">None can run</option>}
          {options.map((o) => <option key={o.id} value={o.id} disabled={!o.available}>{o.label}{o.available ? '' : ` (${o.reason})`}</option>)}
        </select>
      </div>
      {chosen?.notice && <div className="muted" style={{ marginTop: 6 }}>{chosen.notice}</div>}
      {error && <div className="error">{error}</div>}
    </div>
  );
}

function NewSession({ profile: preset }: { profile?: string }) {
  const profiles = useQuery(() => api.call('entities.list', { collection: 'agent_profiles', limit: 200 }), [], ['agent_profiles']);
  const [profile, setProfile] = useState(preset ?? '');
  const [prompt, setPrompt] = useState('');
  const [cwd, setCwd] = useState('');
  const [worktree, setWorktree] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const start = async () => {
    setBusy(true);
    setError(null);
    try {
      const { session } = await api.call('agents.run', { prompt, worktree, ...(profile ? { profile } : {}), ...(cwd.trim() ? { cwd: cwd.trim() } : {}) });
      go('agents', session);
    } catch (e) {
      setError(message(e));
      setBusy(false);
    }
  };
  return (
    <div className="card">
      {(profiles.data?.length ?? 0) > 0 && (
        <div className="row" style={{ marginBottom: 8 }}>
          <label htmlFor="ns-profile">Run as</label>
          <select id="ns-profile" className="input" value={profile} onChange={(e) => setProfile(e.target.value)}>
            <option value="">No agent: the engine as it is</option>
            {profiles.data!.map((p) => <option key={p.id} value={p.id}>{String(p.props.name)}</option>)}
          </select>
          <a href={href('settings', 'agents')} className="muted">Manage agents</a>
        </div>
      )}
      <textarea className="input" style={{ width: '100%', minHeight: 90, resize: 'vertical' }} placeholder="What should the agent do?" value={prompt} onChange={(e) => setPrompt(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && (e.metaKey || e.ctrlKey) && prompt.trim() && start()} aria-label="Prompt" />
      <div className="row" style={{ marginTop: 8 }}>
        <input className="input mono" style={{ flex: 1 }} placeholder="Folder (default: the library), e.g. /Users/you/code/app" value={cwd} onChange={(e) => setCwd(e.target.value)} aria-label="Folder" />
        <label className="row" style={{ gap: 4 }}><input type="checkbox" checked={worktree} onChange={(e) => setWorktree(e.target.checked)} /> its own git worktree</label>
        <button className="btn primary" disabled={busy || !prompt.trim()} onClick={start}>{busy ? 'Starting…' : 'Start'}</button>
      </div>
      {error && <div className="error">{error}</div>}
    </div>
  );
}

export function AgentsView({ profile }: { profile?: string } = {}) {
  const sessions = useQuery(() => api.call('entities.list', { collection: 'sessions', limit: 100 }), [], ['sessions']);
  return (
    <div className="page">
      <h1>Agents</h1>
      <p className="sub">Agents work in a folder with Drydock's tools (notes, records, every package's tools) under their own token. Packages can add context to each prompt and see every run.</p>
      <div style={{ marginBottom: 14 }}><AgentPicker /></div>
      <NewSession profile={profile} />
      <h2>Sessions</h2>
      <div className="stack">
        {sessions.data?.length === 0 && <p className="muted">None yet.</p>}
        {sessions.data?.map((s) => (
          <a key={s.id} href={href('agents', s.id)} className="row card" style={{ textDecoration: 'none', color: 'inherit' }}>
            <b style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{String(s.props.title)}</b>
            <span className="muted">{String(s.props.label)}</span>
            <StatusPill status={String(s.props.status)} />
            <span className="muted">{new Date(s.updatedAt).toLocaleString()}</span>
          </a>
        ))}
      </div>
    </div>
  );
}

function Entry({ e }: { e: TranscriptEntry }) {
  switch (e.kind) {
    case 'user':
      return <div className="card" style={{ background: 'var(--hover)', whiteSpace: 'pre-wrap' }}>{e.text}</div>;
    case 'context':
      return <details className="muted"><summary>Context from {(e.data as { source: string }).source} ({e.text?.length} characters)</summary><pre style={{ whiteSpace: 'pre-wrap' }}>{e.text}</pre></details>;
    case 'text':
      return <div style={{ whiteSpace: 'pre-wrap', lineHeight: 1.55 }}>{e.text}</div>;
    case 'thought':
      return <details className="muted"><summary>Thinking</summary><div style={{ whiteSpace: 'pre-wrap' }}>{e.text}</div></details>;
    case 'tool': {
      const d = e.data as { status?: string };
      return <div className="row muted"><span className={`pill ${d.status === 'completed' ? 'g' : d.status === 'failed' ? 'r' : 'a'}`}>{d.status ?? 'pending'}</span><span className="mono">{e.text}</span></div>;
    }
    case 'plan':
      return <ul className="muted" style={{ margin: 0 }}>{(e.data as { content: string; status: string }[]).map((p, i) => <li key={i}>{p.status === 'completed' ? '✓' : p.status === 'in_progress' ? '…' : '○'} {p.content}</li>)}</ul>;
    case 'permission':
    case 'status':
      return <div className="muted">{e.text}</div>;
    case 'error':
      return <div className="error">{e.text}</div>;
  }
}

export function SessionView({ id }: { id: string }) {
  const rec = useQuery(() => api.call('entities.get', { collection: 'sessions', id }), [id], ['sessions']);
  const [entries, setEntries] = useState<TranscriptEntry[]>([]);
  const [pending, setPending] = useState<PendingPermission[]>([]);
  const [prompt, setPrompt] = useState('');
  const [error, setError] = useState<string | null>(null);
  // the skill its agent was given, to say whether this session used it
  const profileId = (rec.data as Entity | null | undefined)?.props.profile as string | undefined;
  const assigned = useQuery(async () => {
    const p = profileId ? await api.call('entities.get', { collection: 'agent_profiles', id: profileId }) : null;
    const sk = p?.props.skill ? await api.call('entities.get', { collection: 'skills', id: String(p.props.skill) }) : null;
    return sk ? String(sk.props.name) : null;
  }, [profileId], ['agent_profiles']);

  useEffect(() => {
    let alive = true;
    let queued = false;
    const load = () =>
      api.call('agents.transcript', { session: id }).then((t) => {
        if (!alive) return;
        setEntries(t.entries);
        setPending(t.pending);
      }, (e) => alive && setError(message(e)));
    load();
    // stream chunks arrive fast: reload at most every 150 ms
    const off = onAgentUpdate((s) => {
      if (s !== id || queued) return;
      queued = true;
      setTimeout(() => ((queued = false), load()), 150);
    });
    return () => {
      alive = false;
      off();
    };
  }, [id]);

  const s = rec.data as Entity | null | undefined;
  if (s === null) return <div className="page"><p className="muted">No such session.</p></div>;
  if (!s) return null;
  const status = String(s.props.status);
  const open = status !== 'closed' && status !== 'failed';
  const act = (fn: () => Promise<unknown>) => fn().then(() => setError(null), (e) => setError(message(e)));
  const send = () => act(async () => {
    await api.call('agents.prompt', { session: id, prompt });
    setPrompt('');
  });

  return (
    <div className="page">
      <div className="muted"><a href={href('agents')}>Agents</a></div>
      <h1>{String(s.props.title)}</h1>
      <div className="row muted" style={{ marginBottom: 16 }}>
        <StatusPill status={status} />
        <span>{String(s.props.label)}</span>
        <span className="mono">{String(s.props.cwd)}</span>
        {s.props.worktree ? <span className="mono">branch {String(s.props.worktree)}</span> : null}
        {s.props.sandbox === 'on' ? <span className="pill g" title="The operating system keeps this agent to its folder and its workspace's domains">sandboxed</span> : s.props.sandbox === 'partial' ? <span className="pill a" title={String(s.props.sandboxNote ?? '')}>sandboxed (files only)</span> : s.props.sandbox === 'off' ? <span className="pill r" title={String(s.props.sandboxNote ?? '')}>not sandboxed</span> : null}
        {typeof s.props.contextTokens === 'number' && <span>{s.props.contextTokens.toLocaleString()} tokens in context</span>}
        {Number(s.props.contextChars) > 0 && <span title={(s.props.contextSources as string[] | undefined)?.join(', ')}>{Number(s.props.contextChars).toLocaleString()} characters of context from packages</span>}
        {s.props.fresh === true && <span title="It ran with its soul and skill, without its memory and learnings">fresh</span>}
        {((s.props.skills as string[] | undefined) ?? []).length > 0 && <span>skill {(s.props.skills as string[]).join(', ')}</span>}
        {assigned.data && !((s.props.skills as string[] | undefined) ?? []).includes(assigned.data) && Number(s.props.turns) > 0 && (
          <span style={{ color: 'var(--a-fg)' }} title="Its agent was given this skill, but it has not opened it in this session">skill {assigned.data} not opened</span>
        )}
      </div>
      <div className="stack">
        {entries.map((e, i) => <Entry key={i} e={e} />)}
        {pending.map((p) => (
          <div key={p.id} className="warn">
            <div style={{ marginBottom: 6 }}>The agent asks: <b>{p.title}</b></div>
            <div className="row">
              {p.options.map((o) => <button key={o.optionId} className={`btn ${o.kind.startsWith('allow') ? 'primary' : ''}`} onClick={() => act(() => api.call('agents.permit', { session: id, request: p.id, optionId: o.optionId }))}>{o.name}</button>)}
            </div>
          </div>
        ))}
        {status === 'running' && pending.length === 0 && <div className="muted">Working…</div>}
      </div>
      {error && <div className="error">{error}</div>}
      {open && (
        <div className="row" style={{ marginTop: 16 }}>
          <input className="input" style={{ flex: 1 }} placeholder={status === 'ready' ? 'Next prompt' : 'Wait for the agent, or stop it'} value={prompt} disabled={status !== 'ready'} onChange={(e) => setPrompt(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && prompt.trim() && send()} aria-label="Next prompt" />
          <button className="btn primary" disabled={status !== 'ready' || !prompt.trim()} onClick={send}>Send</button>
          {(status === 'running' || status === 'waiting') && <button className="btn" onClick={() => act(() => api.call('agents.cancel', { session: id }))}>Stop</button>}
          <button className="btn danger" onClick={() => act(() => api.call('agents.close', { session: id }))}>Close session</button>
        </div>
      )}
    </div>
  );
}
