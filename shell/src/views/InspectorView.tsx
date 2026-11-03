// The hook inspector: every registered handler and how it behaves, the hook
// points and tools packages provide, events
// that could not be delivered, and files that were set aside.
import { useState } from 'react';
import { api, message, useQuery } from '../lib/api';

const ms = (v: number | null) => (v === null ? '—' : v < 1 ? '<1 ms' : `${Math.round(v)} ms`);

export function InspectorView() {
  const hooks = useQuery(() => api.call('hooks.registered'), []);
  const catalog = useQuery(() => api.call('hooks.list'), []);
  const tools = useQuery(() => api.call('tools.list'), []);
  const provided = catalog.data?.filter((h) => h.provider) ?? [];
  const dead = useQuery(() => api.call('events.deadLetters'), []);
  const quarantine = useQuery(() => api.call('quarantine.list'), []);
  const [error, setError] = useState<string | null>(null);
  const refresh = () => {
    hooks.reload();
    catalog.reload();
    tools.reload();
    dead.reload();
    quarantine.reload();
  };

  return (
    <div className="page wide">
      <div className="row">
        <h1>Hook inspector</h1>
        <span className="spacer" />
        <button className="btn" onClick={refresh}>Refresh</button>
      </div>
      <p className="sub">{catalog.data?.length ?? '…'} hook points in this host’s catalog.</p>
      {error && <div className="error">{error}</div>}

      <h3>Registered handlers</h3>
      {hooks.data?.length === 0 ? (
        <p className="muted">No package hooks anything yet.</p>
      ) : (
        <table className="grid">
          <thead>
            <tr><th>Point</th><th>Package</th><th>Priority</th><th>Calls</th><th>p50</th><th>p95</th><th>Timeouts</th><th>Vetoes</th><th>Errors</th></tr>
          </thead>
          <tbody>
            {hooks.data?.map((h) => (
              <tr key={`${h.point} ${h.package}`}>
                <td className="mono">{h.point}</td><td>{h.package}</td><td>{h.priority}</td><td>{h.calls}</td><td>{ms(h.p50Ms)}</td><td>{ms(h.p95Ms)}</td>
                <td className={h.timeouts ? 'pill a' : undefined}>{h.timeouts}</td><td>{h.vetoes}</td><td className={h.errors ? 'pill r' : undefined}>{h.errors}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      <h3 style={{ marginTop: 28 }}>Hook points packages provide</h3>
      {provided.length === 0 ? (
        <p className="muted">No package offers hook points of its own.</p>
      ) : (
        <table className="grid">
          <thead><tr><th>Point</th><th>Kind</th><th>Package</th><th>What it is</th></tr></thead>
          <tbody>
            {provided.map((h) => <tr key={h.point}><td className="mono">{h.point}</td><td>{h.kind}</td><td>{h.provider}</td><td>{h.description}</td></tr>)}
          </tbody>
        </table>
      )}

      <h3 style={{ marginTop: 28 }}>Tools</h3>
      {tools.data?.length === 0 ? (
        <p className="muted">No started package has tools.</p>
      ) : (
        <table className="grid">
          <thead><tr><th>Tool</th><th>Package</th><th>What it does</th></tr></thead>
          <tbody>
            {tools.data?.map((t) => <tr key={t.name}><td className="mono">{t.name}</td><td>{t.package}</td><td>{t.description}</td></tr>)}
          </tbody>
        </table>
      )}

      <h3 style={{ marginTop: 28 }}>Undelivered events</h3>
      {dead.data?.length === 0 ? (
        <p className="muted">None. Every event reached its packages.</p>
      ) : (
        <table className="grid">
          <thead><tr><th>Event</th><th>Point</th><th>Package</th><th>Attempts</th><th>Last error</th><th /></tr></thead>
          <tbody>
            {dead.data?.map((d) => (
              <tr key={d.id}>
                <td>#{d.event}</td><td className="mono">{d.point}</td><td>{d.package}</td><td>{d.attempts}</td><td>{d.lastError}</td>
                <td><button className="btn" onClick={() => api.call('events.retry', { id: d.id }).then(refresh, (e) => setError(message(e)))}>Retry</button></td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      <h3 style={{ marginTop: 28 }}>Set aside</h3>
      {quarantine.data?.length === 0 ? (
        <p className="muted">No files were set aside.</p>
      ) : (
        <table className="grid">
          <thead><tr><th>File</th><th>Why</th><th>Now at</th><th>When</th></tr></thead>
          <tbody>
            {quarantine.data?.map((q) => (
              <tr key={q.path}><td className="mono">{q.path}</td><td>{q.error}</td><td className="mono">{q.moved}</td><td>{new Date(q.at).toLocaleString()}</td></tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
