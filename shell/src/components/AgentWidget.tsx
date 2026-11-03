// Agent usage cards. The sidebar shows the agent runs use now: collapsed, its
// model and the weekly meter; clicked open, every plan window, the sign-in,
// a refresh, a switcher and sessions that need you. Settings shows one card
// per agent option that can run. Meters fill with what is used.
import type { AgentUsage, UsageWindow } from '@drydock/sdk';
import { useEffect, useState, type ReactNode } from 'react';
import { api, message, useQuery } from '../lib/api';
import { href } from '../lib/router';

/** "resets in 3 h 12 min", or "resets Mon 9:00 PM" past a day. */
function resetsIn(iso: string): string {
  const ms = new Date(iso).getTime() - Date.now();
  if (ms <= 0) return 'resets now';
  const min = Math.round(ms / 60_000);
  if (min < 60) return `resets in ${min} min`;
  const h = Math.floor(min / 60);
  if (h < 24) return `resets in ${h} h ${min % 60} min`;
  return `resets ${new Date(iso).toLocaleDateString(undefined, { weekday: 'short' })} ${new Date(iso).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}`;
}

const level = (used: number) => (used >= 80 ? 'r' : used >= 50 ? 'a' : 'g');

function Meter({ w }: { w: UsageWindow }) {
  const used = w.usedPercent ?? 0;
  return (
    <div className="aw-meter" title={`${w.label}: ${w.usedPercent ?? '?'}% used${w.resetsAt ? `, ${resetsIn(w.resetsAt)}` : ''}`}>
      <div className="aw-meter-head">
        <span>{w.label}</span>
        <span>{w.usedPercent === null ? '—' : `${Math.round(used)}% used`}</span>
      </div>
      <div className="aw-bar" role="meter" aria-label={`${w.label} used`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={used}>
        <div className={`aw-fill ${level(used)}`} style={{ width: `${Math.max(0, Math.min(100, used))}%` }} />
      </div>
      {w.resetsAt && <div className="aw-reset">{resetsIn(w.resetsAt)}</div>}
    </div>
  );
}

/** The window the collapsed widget shows: the weekly one, else the first. */
const weekly = (u: AgentUsage) => u.windows.find((w) => w.label === 'Weekly, all models') ?? u.windows[0];

function Chip({ u }: { u: AgentUsage }) {
  const signIn = (u.label ?? '').split(' · ')[1] ?? '';
  if (u.via === 'api-key') return <span className="aw-chip key">{signIn.replace(/^API key /, 'key ')}</span>;
  return <span className="aw-chip plan">{u.plan ? `${u.plan[0].toUpperCase()}${u.plan.slice(1)} plan` : signIn}</span>;
}

/** One option's card: its model and sign-in, then (open) every window and what to know. */
function UsageCard({ u, open, head, footer }: { u: AgentUsage; open: boolean; head?: ReactNode; footer?: ReactNode }) {
  const agent = (u.label ?? '').split(' · ')[0];
  const w = weekly(u);
  return (
    <>
      <div className="aw-head">
        <span className="aw-dot" />
        <b className="aw-model" title={u.modelFrom === 'agent-default' ? `${agent}'s default model` : 'The model of the last session'}>{u.model ?? agent}</b>
        <Chip u={u} />
        {head}
      </div>
      {open && <div className="aw-sub">{agent}</div>}
      {open ? u.windows.length > 0 && <div className="aw-meters">{u.windows.map((x) => <Meter key={x.label} w={x} />)}</div> : w && <div className="aw-meters"><Meter w={w} /></div>}
      {open && u.notice && <div className="aw-note">{u.notice}</div>}
      {open && u.note && <div className="aw-note">{u.note}</div>}
      {footer}
    </>
  );
}

const OPEN_KEY = 'drydock.agentWidget.open';
const remembered = () => {
  try {
    return localStorage.getItem(OPEN_KEY) === '1';
  } catch {
    return false;
  }
};

/** The sidebar's widget: the agent runs use now. */
export function AgentWidget({ on }: { on: boolean }) {
  const usage = useQuery(() => api.call('agents.usage', {}), [], ['sessions']);
  const opts = useQuery(() => api.call('agents.options'), [], ['*']);
  const waiting = useQuery(() => api.call('entities.query', { collection: 'sessions', where: { status: 'waiting' }, limit: 50 }), [], ['sessions']);
  const [open, setOpen] = useState(remembered);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // plan windows move with time: read again every 5 minutes
  useEffect(() => {
    const t = setInterval(usage.reload, 5 * 60_000);
    return () => clearInterval(t);
  }, [usage.reload]);

  const toggle = () => {
    setOpen(!open);
    try {
      localStorage.setItem(OPEN_KEY, open ? '0' : '1');
    } catch {}
  };
  const refresh = async () => {
    setBusy(true);
    try {
      await api.call('agents.usage', { fresh: true });
      usage.reload();
    } finally {
      setBusy(false);
    }
  };
  const pick = (option: string) =>
    api.call('agents.setDefault', { option }).then(
      () => {
        setError(null);
        usage.reload();
        opts.reload();
      },
      (e) => setError(message(e)),
    );

  const u = usage.data;
  const n = waiting.data?.length ?? 0;
  if (usage.error) return <div className="agent-widget"><div className="aw-note">{usage.error}</div></div>;
  if (!u) return <div className="agent-widget aw-loading" aria-busy="true"><div className="aw-skel" /><div className="aw-skel short" /></div>;
  if (!u.option) {
    return (
      <a className="agent-widget" href={href('settings', 'providers')}>
        <div className="aw-head"><span className="aw-dot off" /><b>No agent yet</b></div>
        <div className="aw-note">Sign in to Claude Code, Codex or Gemini CLI, or add an API key.</div>
      </a>
    );
  }
  const available = opts.data?.options.filter((o) => o.available) ?? [];

  return (
    <div className={`agent-widget${on ? ' on' : ''}${open ? ' open' : ''}`}>
      <button className="aw-toggle" onClick={toggle} aria-expanded={open} title={open ? 'Show less' : 'Show all usage'}>
        <UsageCard u={u} open={open} head={<><span className="aw-chev" aria-hidden>{open ? '▴' : '▾'}</span>{n > 0 && !open && <span className="aw-badge" title={`${n} waiting for you`}>{n}</span>}</>} />
      </button>
      {open && (
        <>
          {u.checkedAt && <div className="aw-reset" style={{ marginTop: 6 }}>read {new Date(u.checkedAt).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}</div>}
          {available.length > 1 && (
            <div className="aw-switch" role="listbox" aria-label="Agent Drydock uses">
              {available.map((o) => <button key={o.id} role="option" aria-selected={o.id === u.option} className={o.id === u.option ? 'on' : undefined} onClick={() => pick(o.id)}>{o.label}</button>)}
            </div>
          )}
          <div className="aw-actions">
            <a href={href('agents')}>Agents</a>
            <button className="aw-icon" onClick={refresh} disabled={busy}>{busy ? 'Reading…' : '↻ Read again'}</button>
          </div>
          {n > 0 && <a className="aw-alert" href={href('agents')}>{n} {n > 1 ? 'sessions need' : 'session needs'} you</a>}
          {error && <div className="aw-note" style={{ color: 'var(--r-fg)' }}>{error}</div>}
        </>
      )}
    </div>
  );
}

/** One card in Settings: an option that can run, open, with "Use this" unless it is the default. */
function OptionCard({ option, isDefault, onUse }: { option: string; isDefault: boolean; onUse: () => void }) {
  const usage = useQuery(() => api.call('agents.usage', { option }), [option]);
  const [busy, setBusy] = useState(false);
  const refresh = async () => {
    setBusy(true);
    try {
      await api.call('agents.usage', { option, fresh: true });
      usage.reload();
    } finally {
      setBusy(false);
    }
  };
  if (usage.error) return <div className="agent-widget"><div className="aw-note">{usage.error}</div></div>;
  if (!usage.data) return <div className="agent-widget aw-loading" aria-busy="true"><div className="aw-skel" /><div className="aw-skel short" /></div>;
  return (
    <div className={`agent-widget${isDefault ? ' on' : ''}`}>
      <UsageCard
        u={usage.data}
        open
        head={isDefault ? <span className="pill g">In use</span> : <button className="btn" style={{ padding: '1px 9px' }} onClick={onUse}>Use this</button>}
        footer={
          <div className="aw-actions">
            <span className="aw-reset">{usage.data.checkedAt ? `read ${new Date(usage.data.checkedAt).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}` : ''}</span>
            {usage.data.via !== 'api-key' && <button className="aw-icon" onClick={refresh} disabled={busy}>{busy ? 'Reading…' : '↻ Read again'}</button>}
          </div>
        }
      />
    </div>
  );
}

/** Settings: a card for every subscription and API key that can run here. */
export function UsageCards() {
  const opts = useQuery(() => api.call('agents.options'), [], ['*']);
  const [error, setError] = useState<string | null>(null);
  if (opts.error) return <div className="error">{opts.error}</div>;
  const available = opts.data?.options.filter((o) => o.available) ?? [];
  if (opts.data && !available.length) return <p className="muted">No agent can run yet. Sign in to Claude Code, Codex or Gemini CLI on this machine, or add an API key.</p>;
  return (
    <>
      <div className="aw-grid">
        {available.map((o) => <OptionCard key={o.id} option={o.id} isDefault={o.id === opts.data!.default} onUse={() => api.call('agents.setDefault', { option: o.id }).then(opts.reload, (e) => setError(message(e)))} />)}
      </div>
      {error && <div className="error">{error}</div>}
    </>
  );
}
