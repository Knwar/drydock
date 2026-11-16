// Settings › Library: back the library up to a git remote of yours, now and
// daily. Your notes and records go there, so it should be a private repository.
import { useEffect, useState } from 'react';
import { api, message, useQuery } from '../lib/api';
import { ProjectsFolder } from './WorkspaceStart';

export function LibraryBackup() {
  const info = useQuery(() => api.call('library.backup', {}), [], []);
  const [remote, setRemote] = useState<string | null>(null);
  const [daily, setDaily] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (info.data && remote === null) {
      setRemote(info.data.remote ?? '');
      setDaily(info.data.daily);
    }
  }, [info.data]);
  if (info.error) return <div className="page error">{info.error}</div>;
  if (!info.data || remote === null) return <div className="page muted">Loading…</div>;
  const act = (fn: () => Promise<unknown>) => (setBusy(true), fn().then(() => (setError(null), info.reload()), (e) => setError(message(e))).finally(() => setBusy(false)));
  const last = info.data.last;
  return (
    <div className="page stack" style={{ gap: 16 }}>
      <ProjectsFolder />
      <section className="card stack" style={{ maxWidth: 720 }}>
        <b>Back up the library</b>
        <span className="muted" style={{ fontSize: 13 }}>Your notes, records and boards, with their history, pushed to a git remote of yours with this computer’s own git sign-in. Use a private repository. Drydock never forces a push.</span>
        <label className="row" style={{ gap: 6 }}>
          <span className="muted">Remote</span>
          <input className="input mono" style={{ flex: 1 }} placeholder="git@github.com:you/drydock-library.git" value={remote} onChange={(e) => setRemote(e.target.value)} aria-label="Backup remote" />
        </label>
        <label className="row" style={{ gap: 6 }}>
          <input type="checkbox" checked={daily} onChange={(e) => setDaily(e.target.checked)} /> Back up every day
        </label>
        <div className="row">
          <button className="btn primary" disabled={busy} onClick={() => act(() => api.call('library.setBackup', { remote: remote.trim() || null, daily }))}>Save</button>
          <button className="btn" disabled={busy || !info.data.remote} onClick={() => act(() => api.call('library.backupNow', {}))}>{busy ? 'Backing up…' : 'Back up now'}</button>
        </div>
        {last && <span className={last.ok ? 'muted' : 'error'} style={{ fontSize: 13, margin: 0 }}>{new Date(last.at).toLocaleString()}: {last.message}</span>}
        {error && <div className="error">{error}</div>}
      </section>
    </div>
  );
}
