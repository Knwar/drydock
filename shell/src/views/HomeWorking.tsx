// Home's view of every project at once (docs/plain-language-plan.md, R2 on Home):
// what agents are doing now, other work running or waiting on you, and a peek at
// what comes next in each project. No history: that stays in each project.
import type { WorkingNow } from '@drydock/sdk';
import { api, useQuery } from '../lib/api';
import { href } from '../lib/router';
import { ago, routeOf, when } from '../lib/when';
import { KIND, STATE, TONE, useTick } from './OverviewLive';

export function HomeWorking() {
  const tick = useTick(10_000);
  const w = useQuery(() => api.call('home.working', {}), [tick], ['sessions', 'posts', 'cards', 'changesets', 'workspaces']).data as WorkingNow | undefined;
  if (!w) return null;
  const quiet = !w.tasks.length && !w.others.length;
  const projects = [...new Set(w.next.map((n) => n.workspace))];
  return (
    <div className="hw">
      <section className="ol-section" aria-labelledby="hw-now">
        <div className="ol-head">
          <h2 id="hw-now">Working now</h2>
          {w.tasks.length > 0 && <span className="ol-live"><span className="dot-live" aria-hidden /> {w.tasks.length} {w.tasks.length === 1 ? 'agent' : 'agents'}</span>}
          <span className="muted ol-small">across your projects</span>
        </div>
        {quiet && <div className="muted ol-quiet">Nothing is under way in any project right now.</div>}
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

      {projects.length > 0 && (
        <section className="ol-section" aria-labelledby="hw-next">
          <div className="ol-head"><h2 id="hw-next">Up next</h2><span className="muted ol-small">the next tasks in each project</span></div>
          <div className="hw-next">
            {projects.map((id) => {
              const list = w.next.filter((n) => n.workspace === id);
              return (
                <div key={id} className="hw-next-col">
                  <a className="muted ol-small" href={href('workspaces', id)}>{list[0].project}</a>
                  {list.map((n, i) => (
                    <div key={n.card} className="hw-next-item"><span className="ol-num">{i + 1}</span><span>{n.title}</span>{n.size && <span className="pill">{n.size}</span>}</div>
                  ))}
                </div>
              );
            })}
          </div>
        </section>
      )}
    </div>
  );
}
