// A workspace's live panel, at the top of its rail: what needs you, who is at
// work on what (and their last step), what waits on an agent (and whether it
// stalled), and the runs that just ended. It follows the daemon as it changes.
import type { ActivityRun, WorkspaceActivity } from '@drydock/sdk';
import { useEffect, useState } from 'react';
import { api, message, useQuery } from '../lib/api';
import { go, href } from '../lib/router';

const WATCH = ['sessions', 'posts', 'workspaces', 'assignments', 'changesets', 'specs', 'plans', 'phases', 'cards'];

export const ago = (iso: string | null) => {
  if (!iso) return '';
  const s = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 1000));
  return s < 60 ? `${s}s` : s < 3600 ? `${Math.round(s / 60)} min` : s < 48 * 3600 ? `${Math.round(s / 3600)} h` : `${Math.round(s / 86400)} d`;
};

export const routeOf = (h: string) => href(...h.split('/'));

export function WorkspaceNow({ id }: { id: string }) {
  const a = useQuery(() => api.call('workspaces.activity', { id }), [id], WATCH);
  const [, tick] = useState(0);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const working = a.data?.working.length ?? 0;
  // a run's last step changes without a record changing: follow it while anyone works
  useEffect(() => {
    const t = setInterval(() => (working ? a.reload() : tick((n) => n + 1)), working ? 3000 : 30_000);
    return () => clearInterval(t);
  }, [working, a.reload]);

  const act = (key: string, fn: () => Promise<unknown>) => {
    setBusy(key);
    fn().then(() => (setError(null), a.reload()), (e) => setError(message(e))).finally(() => setBusy(null));
  };
  if (a.error) return <section><div className="error">{a.error}</div></section>;
  if (!a.data) return <section><div className="row hm-rail-h"><b>Now</b></div><div className="card hm-rail-card muted" style={{ fontSize: 13 }}>Loading…</div></section>;
  const d: WorkspaceActivity = a.data;
  const you = d.items.filter((i) => i.waiting === 'you');
  const agents = d.items.filter((i) => i.waiting === 'agent');
  const stalled = agents.filter((i) => i.stalled).length;
  const quiet = !you.length && !d.working.length && !agents.length;

  return (
    <section aria-label="What is going on now" aria-live="polite">
      <div className="row hm-rail-h">
        <b>Now</b>
        <span className="row" style={{ gap: 4 }}>
          {working > 0 && <span className="pill g"><span className="now-dot" aria-hidden /> {working} working</span>}
          {you.length > 0 && <span className="pill a">{you.length} for you</span>}
          {stalled > 0 && <span className="pill r">{stalled} stalled</span>}
        </span>
      </div>
      <div className="card hm-rail-card now">
        {quiet && <div className="muted now-quiet">All quiet: nothing is running, and nothing waits on you. Tell the PM in Chat what to do next.</div>}

        {you.length > 0 && (
          <div className="now-group">
            <h5>Needs you</h5>
            {you.map((i, n) => (
              <a key={n} className="now-item you" href={i.href ? routeOf(i.href) : undefined}>
                <span className="now-mark" aria-hidden>●</span>
                <span className="now-text">{i.text}</span>
                {i.href && <span className="now-go" aria-hidden>Open ›</span>}
              </a>
            ))}
          </div>
        )}

        {d.working.length > 0 && (
          <div className="now-group">
            <h5>Working now</h5>
            {d.working.map((r) => <Run key={r.session} r={r} />)}
          </div>
        )}

        {agents.length > 0 && (
          <div className="now-group">
            <h5>Waiting on an agent</h5>
            {agents.map((i, n) => (
              <div key={n} className={`now-item${i.stalled ? ' stalled' : ''}`}>
                <span className="now-mark" aria-hidden>{i.stalled ? '!' : '○'}</span>
                <span className="now-text">
                  {i.href ? <a href={routeOf(i.href)}>{i.text}</a> : i.text}
                  {i.stalled ? (
                    <span className="now-sub">
                      Nobody is on it{i.since ? ` (for ${ago(i.since)})` : ''}.{i.nudged ? ` Drydock woke the PM ${i.nudged === 1 ? 'once' : `${i.nudged} times`}.` : ' Drydock wakes the PM for it within a minute.'}{' '}
                      <button className="btn quiet now-btn" disabled={busy === `n${n}`} onClick={() => act(`n${n}`, () => api.call('workspaces.nudge', { id, text: i.text }).then(() => go('workspaces', id, 'chat')))}>
                        {busy === `n${n}` ? 'Asking…' : 'Ask the PM to pick it up'}
                      </button>
                    </span>
                  ) : (
                    i.since && <span className="now-sub">{i.agent ? `${i.agent} · ` : ''}for {ago(i.since)}</span>
                  )}
                </span>
              </div>
            ))}
          </div>
        )}

        {d.recent.length > 0 && (
          <details className="now-group now-recent" open={d.recent.some((r) => r.retry)}>
            <summary><h5>Recently</h5></summary>
            {d.recent.map((r) => (
              <div key={r.session} className={`now-item${r.status === 'failed' ? ' failed' : ''}`}>
                <span className="now-mark" aria-hidden>{r.status === 'failed' ? '✕' : '✓'}</span>
                <span className="now-text">
                  <a href={href('agents', r.session)}><b>{r.agent}</b> · {r.title}</a>
                  <span className="now-sub">
                    {r.error ? `${r.error}. ` : ''}
                    {r.ended ? `${ago(r.ended)} ago` : ''}
                    {r.retry && (
                      <>
                        {' '}
                        <button className="btn quiet now-btn" disabled={busy === r.session} onClick={() => act(r.session, () => api.call('agents.retry', { session: r.session }))}>
                          {busy === r.session ? 'Starting…' : 'Run it again'}
                        </button>
                      </>
                    )}
                  </span>
                </span>
              </div>
            ))}
          </details>
        )}
        {error && <div className="error">{error}</div>}
      </div>
    </section>
  );
}

function Run({ r }: { r: ActivityRun }) {
  const asks = r.status === 'waiting';
  return (
    <a className={`now-item run${asks ? ' asks' : ''}`} href={href('agents', r.session)} title="Watch it live">
      <span className={`now-dot${asks ? ' a' : ''}`} aria-hidden />
      <span className="now-text">
        <span><b>{r.agent}</b> · {r.where === 'Chat' ? r.title : r.where}</span>
        <span className="now-sub">{r.doing ?? (r.status === 'starting' ? 'Starting' : 'Working')}{r.started ? ` · ${ago(r.started)}` : ''}</span>
      </span>
    </a>
  );
}
