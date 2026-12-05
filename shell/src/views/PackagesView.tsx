// Installed packages: add one from a folder or a git URL, review what it asks
// for before any of its code runs, and enable, disable, upgrade or remove it.
import type { PackageInfo } from '@drydock/sdk';
import { useState } from 'react';
import { api, message, useQuery } from '../lib/api';

/** The skills a package ships, with what their checks found. */
function PackageSkills({ skills }: { skills: PackageInfo['skills'] }) {
  if (!skills.length) return null;
  return (
    <div style={{ margin: '6px 0' }}>
      Skills it gives agents:
      <ul style={{ margin: '4px 0', paddingLeft: 18 }}>
        {skills.map((s) => (
          <li key={s.dir}>
            <b>{s.name}</b>
            {s.description ? <span className="muted"> — {s.description}</span> : null}
            {s.blocked ? <div className="error" style={{ margin: '4px 0' }}>Keeps it off: {s.blocked}</div> : s.risk !== 'none' || s.spec !== 'pass' ? (
              <div className="muted">
                Checks found: {[...(s.spec !== 'pass' ? s.specIssues : []), ...s.findings.map((f) => `${f.message} (${f.severity})`)].join('; ')}
              </div>
            ) : (
              <span className="muted"> · checked, nothing found</span>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

function Capabilities({ caps }: { caps: any }) {
  if (!caps) return null;
  const list = (xs: string[]) => (xs.length ? xs.join(', ') : 'none');
  return (
    <ul style={{ margin: '6px 0', paddingLeft: 18 }}>
      <li>Read: {list(caps.collections.read)}</li>
      <li>Write: {list(caps.collections.write)}</li>
      {caps.tools.length > 0 && <li>Tools agents may call: {list(caps.tools)}</li>}
      {caps.connectors.length > 0 && <li>Connectors: {list(caps.connectors)}</li>}
      {caps.network !== 'none' && <li>Network: {caps.network}</li>}
      {caps.spawnAgents && <li>May start agents</li>}
      {caps.secrets?.length > 0 && <li>Secrets it may read: {list(caps.secrets)}</li>}
      {caps.post && <li>May post in workspaces’ and cards’ threads, and wake whoever leads there</li>}
      {caps.ask && <li>May ask a model a question, with no tools (each run shows under Agents)</li>}
      {caps.schedule?.length > 0 && <li>Runs on its own: {list(caps.schedule)}</li>}
      {caps.domains?.length > 0 && <li>Sends requests with its keys to: {list(caps.domains)}</li>}
      {caps.processes && <li>May run commands in workspaces’ folders (each checked by the command guard) and show running apps at their preview address</li>}
      {caps.push && <li>May push a workspace’s branches to its remote, in workspaces where you allow pushing</li>}
      {caps.unasked?.length > 0 && <li>Tools agents use without asking you each time: {list(caps.unasked)}</li>}
      {caps.unaskedInside?.length > 0 && <li>Tools agents use without asking you inside their own workspace: {list(caps.unaskedInside)}</li>}
    </ul>
  );
}

/** A question the card asks before going on: turn on what it needs, or turn off what needs it. */
interface Ask {
  text: string;
  yes: string;
  run: () => Promise<unknown>;
}

function PackageCard({ p, reload }: { p: PackageInfo; reload: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [ask, setAsk] = useState<Ask | null>(null);

  const enable = async () => {
    try {
      await api.call('packages.enable', { name: p.name });
    } catch (e) {
      const needs: string[] | undefined = (e as any)?.data?.needs;
      const missing: string[] = (e as any)?.data?.missing ?? [];
      if (!needs?.length || missing.length) throw e;
      setAsk({ text: `${p.name} needs ${needs.join(', ')}.`, yes: `Turn on ${[...needs, p.name].join(' and ')}`, run: async () => {
        for (const n of needs) await api.call('packages.enable', { name: n });
        await api.call('packages.enable', { name: p.name });
      } });
    }
  };
  const disable = async () => {
    try {
      await api.call('packages.disable', { name: p.name });
    } catch (e) {
      const dependents: string[] | undefined = (e as any)?.data?.dependents;
      if (!dependents?.length) throw e;
      setAsk({ text: `${dependents.join(', ')} ${dependents.length > 1 ? 'need' : 'needs'} ${p.name}.`, yes: `Turn off ${[...dependents, p.name].join(' and ')}`, run: () => api.call('packages.disable', { name: p.name, cascade: true }) });
    }
  };
  const act = (fn: () => Promise<unknown>) => async () => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      reload();
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="card">
      <div className="row">
        <b>{p.name}</b>
        <span className="muted">{p.version}</span>
        {p.enabled && p.error ? <span className="pill r">not running</span> : p.enabled ? <span className="pill g">on</span> : <span className="pill">off</span>}
        {p.active && <span className="pill">running</span>}
        <span className="spacer" />
        {!p.enabled && <button className="btn primary" disabled={busy} onClick={act(enable)}>{p.needsApproval ? 'Approve and turn on' : 'Turn on'}</button>}
        {p.enabled && <button className="btn" disabled={busy} onClick={act(disable)}>Turn off</button>}
        {p.source && <button className="btn" disabled={busy} onClick={act(() => api.call('packages.upgrade', { name: p.name }))} title={p.source.startsWith('bundled:') ? 'Update from the version that ships with Drydock' : `Update from ${p.source}`}>Upgrade</button>}
        {!confirm ? <button className="btn danger" disabled={busy} onClick={() => setConfirm(true)}>Remove</button> : <><button className="btn danger" disabled={busy} onClick={act(() => api.call('packages.uninstall', { name: p.name }))}>Remove; keep its data</button><button className="btn" onClick={() => setConfirm(false)}>Cancel</button></>}
      </div>
      {p.description && <p style={{ margin: '6px 0' }}>{p.description}</p>}
      {p.error && p.enabled && <div className="error">{p.error}</div>}
      {Object.keys(p.requires).length > 0 && <div className="muted">Needs {Object.entries(p.requires).map(([n, r]) => `${n} ${r}`).join(', ')}</div>}
      {p.dependents.length > 0 && <div className="muted">Needed by {p.dependents.join(', ')}</div>}
      {ask && (
        <div className="warn row">
          <span>{ask.text}</span>
          <span className="spacer" />
          <button className="btn primary" disabled={busy} onClick={act(async () => { await ask.run(); setAsk(null); })}>{ask.yes}</button>
          <button className="btn" onClick={() => setAsk(null)}>Cancel</button>
        </div>
      )}
      {error && <div className="error">{error}</div>}
      {!p.enabled && p.needsApproval && <div className="warn">Before enabling, check what it asks for:<Capabilities caps={p.capabilities} /><PackageSkills skills={p.skills} /></div>}
      {p.enabled && <details><summary className="muted">What it may do</summary><Capabilities caps={p.capabilities} /><PackageSkills skills={p.skills} /></details>}
      {p.source && <div className="muted mono" style={{ marginTop: 6 }}>{p.source}</div>}
    </div>
  );
}

function ThemePicker() {
  const themes = useQuery(() => api.call('themes.list'), []);
  if (!themes.data?.themes.length) return null;
  return (
    <div className="row" style={{ margin: '4px 0 18px' }}>
      <label htmlFor="theme">Theme</label>
      <select id="theme" className="input" value={themes.data.active ?? ''} onChange={(e) => api.call('themes.use', { package: e.target.value || null }).then(themes.reload)}>
        <option value="">Built-in</option>
        {themes.data.themes.map((t) => <option key={t.package} value={t.package} disabled={!t.tokens}>{t.package}{t.error ? ' (broken)' : ''}</option>)}
      </select>
    </div>
  );
}

export function PackagesView() {
  const list = useQuery(() => api.call('packages.list'), []);
  const available = useQuery(() => api.call('packages.available', {}), []);
  const [source, setSource] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const install = async (from = source.trim()) => {
    setBusy(true);
    setError(null);
    try {
      await api.call('packages.install', { source: from });
      setSource('');
      list.reload();
      available.reload();
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="page">
      <p className="sub">Everything beyond notes comes from a package: turn any of them on or off at any time. A new one starts off until you approve what it asks for. Its data is never deleted when you turn it off or remove it.</p>
      <div className="row" style={{ marginBottom: 8 }}>
        <input className="input" style={{ flex: 1 }} placeholder="A package folder, e.g. /Users/you/packages/reading-list (or a git URL)" value={source} onChange={(e) => setSource(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && source.trim() && install()} aria-label="Package source" />
        <button className="btn primary" disabled={busy || !source.trim()} onClick={() => install()}>{busy ? 'Installing…' : 'Install'}</button>
      </div>
      {error && <div className="error">{error}</div>}
      {(available.data?.length ?? 0) > 0 && (
        <section className="card stack" style={{ marginBottom: 12 }} aria-label="Available with Drydock">
          <b>Available with Drydock</b>
          {available.data!.map((a) => (
            <div key={a.name} className="row">
              <span style={{ flex: 1 }}><b>{a.name}</b> <span className="muted">{a.version} · {a.description}</span></span>
              <button className="btn" disabled={busy} onClick={() => install(`bundled:${a.name}`)}>Install</button>
            </div>
          ))}
          <span className="muted" style={{ fontSize: 13 }}>Installed packages start off: turn one on to approve what it asks for.</span>
        </section>
      )}
      <ThemePicker />
      <div className="stack" style={{ marginTop: 16 }}>
        {list.data?.length === 0 && <p className="muted">No packages installed.</p>}
        {list.data?.map((p) => <PackageCard key={p.name} p={p} reload={list.reload} />)}
      </div>
    </div>
  );
}
