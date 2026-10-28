// Installed packages: add one from a folder or a git URL, review what it asks
// for before any of its code runs, and enable, disable, upgrade or remove it.
import type { PackageInfo } from '@drydock/sdk';
import { useState } from 'react';
import { api, message, useQuery } from '../lib/api';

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
    </ul>
  );
}

function PackageCard({ p, reload }: { p: PackageInfo; reload: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirm, setConfirm] = useState(false);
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
        {p.error ? <span className="pill r">broken</span> : p.enabled ? <span className="pill g">enabled</span> : <span className="pill">disabled</span>}
        {p.active && <span className="pill">running</span>}
        <span className="spacer" />
        {!p.enabled && !p.error && <button className="btn primary" disabled={busy} onClick={act(() => api.call('packages.enable', { name: p.name }))}>{p.needsApproval ? 'Approve and enable' : 'Enable'}</button>}
        {p.enabled && <button className="btn" disabled={busy} onClick={act(() => api.call('packages.disable', { name: p.name }))}>Disable</button>}
        {p.source && <button className="btn" disabled={busy} onClick={act(() => api.call('packages.upgrade', { name: p.name }))}>Upgrade</button>}
        {!confirm ? <button className="btn danger" disabled={busy} onClick={() => setConfirm(true)}>Remove</button> : <><button className="btn danger" disabled={busy} onClick={act(() => api.call('packages.uninstall', { name: p.name }))}>Remove; keep its data</button><button className="btn" onClick={() => setConfirm(false)}>Cancel</button></>}
      </div>
      {p.description && <p style={{ margin: '6px 0' }}>{p.description}</p>}
      {p.error && <div className="error">{p.error}</div>}
      {error && <div className="error">{error}</div>}
      {!p.enabled && p.needsApproval && <div className="warn">Before enabling, check what it asks for:<Capabilities caps={p.capabilities} /></div>}
      {p.enabled && <details><summary className="muted">What it may do</summary><Capabilities caps={p.capabilities} /></details>}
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
  const [source, setSource] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const install = async () => {
    setBusy(true);
    setError(null);
    try {
      await api.call('packages.install', { source: source.trim() });
      setSource('');
      list.reload();
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="page">
      <h1>Packages</h1>
      <p className="sub">Everything beyond notes and boards comes from a package. A new one starts disabled until you approve what it asks for.</p>
      <div className="row" style={{ marginBottom: 8 }}>
        <input className="input" style={{ flex: 1 }} placeholder="A git URL or a folder path, e.g. https://github.com/you/reading-list.git" value={source} onChange={(e) => setSource(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && source.trim() && install()} aria-label="Package source" />
        <button className="btn primary" disabled={busy || !source.trim()} onClick={install}>{busy ? 'Installing…' : 'Install'}</button>
      </div>
      {error && <div className="error">{error}</div>}
      <ThemePicker />
      <div className="stack" style={{ marginTop: 16 }}>
        {list.data?.length === 0 && <p className="muted">No packages installed.</p>}
        {list.data?.map((p) => <PackageCard key={p.name} p={p} reload={list.reload} />)}
      </div>
    </div>
  );
}
