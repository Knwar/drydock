// Settings › Storage and backup: where new projects' folders go, and backing
// the library (notes, records, boards, with their history) up to a private git
// remote of yours, now and every day, with this computer's own git sign-in.
import { useEffect, useState } from 'react';
import { Field, PageHead, Section, SettingRow, Status, Switch, useAction } from '../../components/Controls';
import { api, useQuery } from '../../lib/api';
import { ProjectsFolder } from '../WorkspaceStart';

export function StoragePage() {
  const info = useQuery(() => api.call('library.backup', {}), [], []);
  const [remote, setRemote] = useState<string | null>(null);
  const [daily, setDaily] = useState(false);
  const { busy, error, run } = useAction();
  useEffect(() => {
    if (info.data && remote === null) {
      setRemote(info.data.remote ?? '');
      setDaily(info.data.daily);
    }
  }, [info.data]);
  const last = info.data?.last;
  const save = (next: { remote?: string; daily?: boolean }) => run(() => api.call('library.setBackup', { remote: (next.remote ?? remote ?? '').trim() || null, daily: next.daily ?? daily })).then(info.reload);
  return (
    <>
      <PageHead title="Storage and backup" hint="Where your projects live on this computer, and a copy of your notes and records kept safe elsewhere." />
      <Section title="Projects folder"><ProjectsFolder /></Section>
      <Section title="Backup" hint="Your notes, records and boards, with their history, sent to a git address of yours. Use a private repository. Drydock never overwrites what is there.">
        {info.error && <div className="error">{info.error}</div>}
        {info.data && remote !== null && (
          <div className="list">
            <div className="set-row" style={{ alignItems: 'flex-end' }}>
              <div style={{ flex: 1 }}>
                <Field label="Where to back up to"><input className="input mono" placeholder="git@github.com:you/drydock-library.git" value={remote} onChange={(e) => setRemote(e.target.value)} /></Field>
              </div>
              <button className="btn primary lg" disabled={busy || remote.trim() === (info.data.remote ?? '')} onClick={() => void save({})}>Save</button>
            </div>
            <SettingRow title="Back up every day" hint="Once a day, while this computer is on.">
              <Switch on={daily} disabled={busy || !(info.data.remote || remote.trim())} label="Back up every day" onChange={(on) => (setDaily(on), void save({ daily: on }))} />
            </SettingRow>
            <SettingRow title="Last backup" hint={last ? `${new Date(last.at).toLocaleString()}: ${last.message}` : 'None yet.'}>
              {last && <Status tone={last.ok ? 'good' : 'bad'}>{last.ok ? 'Done' : 'Failed'}</Status>}
              <button className="btn" disabled={busy || !info.data.remote} onClick={() => void run(() => api.call('library.backupNow', {})).then(info.reload)}>{busy ? 'Backing up…' : 'Back up now'}</button>
            </SettingRow>
          </div>
        )}
        {error && <div className="error">{error}</div>}
      </Section>
    </>
  );
}
