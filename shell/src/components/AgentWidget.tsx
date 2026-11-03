// The sidebar's agent widget: the model runs use now, the agent and sign-in,
// how much of the plan is used (when the agent reports it) or what Drydock has
// run on an API key, sessions that need you, and a switcher for the default.
import type { AgentUsage, UsageWindow } from '@drydock/sdk';
import { useEffect, useState } from 'react';
import { api, message, useQuery } from '../lib/api';
import { href } from '../lib/router';

/** "in 3 h 12 min", "in 5 days", "Mon 9:00" — whichever reads best. */
function resetsIn(iso: string): string {
  const ms = new Date(iso).getTime() - Date.now();
  if (ms <= 0) return 'resets now';
  const min = Math.round(ms / 60_000);
  if (min < 60) return `resets in ${min} min`;
  const h = Math.floor(min / 60);
  if (h < 24) return `resets in ${h} h ${min % 60} min`;
  return `resets ${new Date(iso).toLocaleDateString(undefined, { weekday: 'short' })} ${new Date(iso).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}`;
}

const level = (pct: number) => (pct >= 80 ? 'r' : pct >= 50 ? 'a' : 'g');

function Meter({ w }: { w: UsageWindow }) {
  const pct = w.usedPercent ?? 0;
  return (
    <div className="aw-meter" title={`${w.label}: ${w.usedPercent ?? '?'}% used${w.resetsAt ? `, ${resetsIn(w.resetsAt)}` : ''}`}>
      <div className="aw-meter-head">
        <span>{w.label}</span>
        <span>{w.usedPercent === null ? '—' : `${100 - Math.round(pct)}% left`}</span>
      </div>
      <div className="aw-bar" role="meter" aria-label={`${w.label} left`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={100 - pct}>
        <div className={`aw-fill ${level(pct)}`} style={{ width: `${Math.max(0, Math.min(100, 100 - pct))}%` }} />
      </div>
      {w.resetsAt && <div className="aw-reset">{resetsIn(w.resetsAt)}</div>}
    </div>
  );
}

function Local({ u }: { u: AgentUsage }) {
  const { sessionsWeek, promptsWeek, costWeek, sessionsToday } = u.local;
  const bits = [`${sessionsWeek} ${sessionsWeek === 1 ? 'session' : 'sessions'}`, `${promptsWeek} ${promptsWeek === 1 ? 'prompt' : 'prompts'}`];
  if (costWeek !== null) bits.push(`$${costWeek.toFixed(2)}`);
  return (
    <div className="aw-local">
      <div className="aw-stat"><b>{sessionsToday}</b><span>today</span></div>
      <div className="aw-stat"><b>{bits.join(' · ')}</b><span>this week in Drydock</span></div>
    </div>
  );
}

export function AgentWidget({ on }: { on: boolean }) {
  const usage = useQuery(() => api.call('agents.usage', {}), [], ['sessions']);
  const opts = useQuery(() => api.call('agents.options'), [], ['*']);
  const waiting = useQuery(() => api.call('entities.query', { collection: 'sessions', where: { status: 'waiting' }, limit: 50 }), [], ['sessions']);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // plan windows move with time: read again every 5 minutes
  useEffect(() => {
    const t = setInterval(usage.reload, 5 * 60_000);
    return () => clearInterval(t);
  }, [usage.reload]);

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
        setOpen(false);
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
  const [agent, signIn] = (u.label ?? '').split(' · ');
  const available = opts.data?.options.filter((o) => o.available) ?? [];

  return (
    <div className={`agent-widget${on ? ' on' : ''}`}>
      <div className="aw-head">
        <span className={`aw-dot ${n ? 'warn' : ''}`} />
        <a className="aw-model" href={href('agents')} title={u.modelFrom === 'agent-default' ? `${agent}'s default model` : 'The model of the last session'}>{u.model ?? agent}</a>
        <button className="aw-icon" onClick={refresh} disabled={busy} title="Read usage again" aria-label="Read usage again">{busy ? '…' : '↻'}</button>
        {available.length > 1 && <button className="aw-icon" onClick={() => setOpen(!open)} title="Switch agent" aria-label="Switch agent" aria-expanded={open}>{open ? '▴' : '▾'}</button>}
      </div>
      <div className="aw-sub">
        {u.model ? `${agent} · ` : ''}
        <span className={`aw-chip ${u.via === 'api-key' ? 'key' : 'plan'}`}>{u.via === 'api-key' ? signIn?.replace(/^API key /, 'key ') : (u.plan ? `${u.plan[0].toUpperCase()}${u.plan.slice(1)} plan` : signIn)}</span>
      </div>

      {open && (
        <div className="aw-switch" role="listbox" aria-label="Agent Drydock uses">
          {available.map((o) => (
            <button key={o.id} role="option" aria-selected={o.id === u.option} className={o.id === u.option ? 'on' : undefined} onClick={() => pick(o.id)}>{o.label}</button>
          ))}
        </div>
      )}

      {u.windows.length > 0 && <div className="aw-meters">{u.windows.map((w) => <Meter key={w.label} w={w} />)}</div>}
      <Local u={u} />
      {u.note && <div className="aw-note">{u.note}</div>}
      {n > 0 && <a className="aw-alert" href={href('agents')}>{n} {n > 1 ? 'sessions need' : 'session needs'} you</a>}
      {error && <div className="aw-note" style={{ color: 'var(--r-fg)' }}>{error}</div>}
    </div>
  );
}
