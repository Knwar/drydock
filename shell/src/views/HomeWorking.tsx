// Home's view of every project at once (docs/plain-language-plan.md, R2 on Home):
// what agents are doing now, and other work running or waiting on you. What comes
// next and what finished stay in each project (workspaces.tasks).
import type { WorkingNow } from '@drydock/sdk';
import { api, useQuery } from '../lib/api';
import { href } from '../lib/router';
import { ago, routeOf, when } from '../lib/when';
import { KIND, STATE, TONE, useTick } from './OverviewLive';

export function HomeWorking() {
  useTick(10_000); // times like "2 min ago" move on
  const w = useQuery(() => api.call('home.working', {}), [], ['sessions', 'posts', 'cards', 'changesets', 'workspaces'], 10_000).data as WorkingNow | undefined;
  if (!w) return null;
  // nothing under way: no panel to say so (the header already says no agent is working)
  if (!w.tasks.length && !w.others.length) return null;
  return (
    <div className="hw">
      <section className="ol-section" aria-labelledby="hw-now">
        <div className="ol-head">
          <h2 id="hw-now">Working now</h2>
          {w.tasks.length > 0 && <span className="ol-live"><span className="dot-live" aria-hidden /> {w.tasks.length} {w.tasks.length === 1 ? 'agent' : 'agents'}</span>}
          <span className="muted ol-small">across your projects</span>
        </div>
        <div className="hw-grid">
          {w.tasks.map((t) => (
            <article key={t.session} className={`card hw-task${t.waiting ? ' asks' : ''}`} aria-label={`${t.agent} on ${t.title}, in ${t.project}`}>
              <div className="muted ol-meta">
                <a className="pill" href={href('workspaces', t.workspace)}>{t.project}</a>
                <span className="ol-avatar" aria-hidden>{t.agent.slice(0, 1)}</span>
                <b>{t.agent}</b>
                {t.started && <span>· {ago(t.started)}</span>}
              </div>
              <h3 className="hw-title">{t.title}</h3>
              {t.why && <p className="ol-why ol-small">{t.why}</p>}
              <div className={`ol-now${t.waiting ? ' asks' : ''}`}><span className="dot-live" aria-hidden /> {t.waiting ? 'Waits for your answer' : (t.doing ?? 'Working')}</div>
              {t.criteria && (
                <div className="hw-plan">
                  <div className="ol-bar"><div className="blue" style={{ width: `${Math.round((t.criteria.done / Math.max(1, t.criteria.total)) * 100)}%` }} /></div>
                  <span className="muted ol-small">{t.criteria.done} of {t.criteria.total} done{t.criteria.next ? ` · next: ${t.criteria.next}` : ''}</span>
                </div>
              )}
              {t.said && <div className="hw-said ol-small"><span className="mono ol-time">{when(t.said.at)}</span> {t.said.text}</div>}
              <div className="ol-links"><a href={href('agents', t.session)}>Watch it work</a><a href={href('workspaces', t.workspace)}>Open the project</a></div>
            </article>
          ))}
        </div>
        {w.others.length > 0 && (
          <div className="hw-others">
            {w.others.map((p) => (
              <a key={`${p.workspace}:${p.id}`} className="card hw-other" href={p.href ? routeOf(p.href) : href('workspaces', p.workspace)} title={p.say}>
                <span className={`ol-state ${TONE[p.state]}`}>{p.state === 'running' ? <span className="dot-live" aria-hidden /> : '●'} {STATE[p.state]}</span>
                <span className="hw-other-text"><b>{p.title}</b><span className="muted ol-small">{KIND[p.kind]} · {p.project}{p.figure ? ` · ${p.figure}` : ''}</span></span>
                {p.state === 'running' && !p.progress && <span className="ol-bar busy hw-busy"><span className="blue" /></span>}
              </a>
            ))}
          </div>
        )}
      </section>

    </div>
  );
}
