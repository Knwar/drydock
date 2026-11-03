// Model providers and secrets: agent CLIs found signed in here, add an API key (it is stored encrypted, outside
// the workspace, and never shown again), check that it works, and see whether
// the two-provider rule allows automated runs.
import type { CliAgent, ProviderKind, ProviderProfile } from '@drydock/sdk';
import { useState } from 'react';
import { api, message, useQuery } from '../lib/api';

const KINDS: { kind: ProviderKind; label: string; hint: string }[] = [
  { kind: 'anthropic', label: 'Anthropic', hint: 'An API key from console.anthropic.com' },
  { kind: 'openai', label: 'OpenAI', hint: 'An API key from platform.openai.com' },
  { kind: 'google', label: 'Google', hint: 'A Gemini API key from aistudio.google.com' },
  { kind: 'openrouter', label: 'OpenRouter', hint: 'An API key from openrouter.ai: many models, one account' },
  { kind: 'compatible', label: 'OpenAI-compatible URL', hint: 'Ollama, LM Studio or a gateway; the key is optional' },
];
const labelOf = (k: ProviderKind) => KINDS.find((x) => x.kind === k)!.label;

/** Run an action with busy and error state. */
function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      return true;
    } catch (e) {
      setError(message(e));
      return false;
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, run };
}

function ProviderCard({ p, reload }: { p: ProviderProfile; reload: () => void }) {
  const { busy, error, run } = useAction();
  const [check, setCheck] = useState<{ ok: boolean; message: string } | null>(null);
  const [key, setKey] = useState<string | null>(null);
  const [confirm, setConfirm] = useState(false);
  return (
    <div className="card">
      <div className="row">
        <b>{p.name}</b>
        <span className="muted">{labelOf(p.kind)}</span>
        <span className="pill mono">{p.keyHint ? `key …${p.keyHint}` : 'no key'}</span>
        <span className="spacer" />
        <button className="btn" disabled={busy} onClick={() => run(async () => setCheck(await api.call('providers.check', { name: p.name })))}>{busy ? 'Checking…' : 'Check'}</button>
        <button className="btn" disabled={busy} onClick={() => setKey(key === null ? '' : null)}>Replace key</button>
        {!confirm ? <button className="btn danger" onClick={() => setConfirm(true)}>Remove</button> : <><button className="btn danger" disabled={busy} onClick={() => run(() => api.call('providers.delete', { name: p.name })).then(reload)}>Remove it and its key</button><button className="btn" onClick={() => setConfirm(false)}>Cancel</button></>}
      </div>
      {p.baseUrl && <div className="muted mono" style={{ marginTop: 6 }}>{p.baseUrl}</div>}
      {key !== null && (
        <div className="row" style={{ marginTop: 8 }}>
          <input className="input" style={{ flex: 1 }} type="password" autoComplete="off" placeholder="The new key" value={key} onChange={(e) => setKey(e.target.value)} aria-label={`New key for ${p.name}`} />
          <button className="btn primary" disabled={busy || key.length < 8} onClick={() => run(() => api.call('providers.save', { name: p.name, kind: p.kind, baseUrl: p.baseUrl, key })).then((ok) => ok && (setKey(null), reload()))}>Save key</button>
        </div>
      )}
      {check && <div className={check.ok ? 'ok' : 'error'} style={{ marginTop: 6 }}>{check.message}</div>}
      {error && <div className="error">{error}</div>}
    </div>
  );
}

function AddProvider({ taken, reload }: { taken: string[]; reload: () => void }) {
  const [kind, setKind] = useState<ProviderKind>('anthropic');
  const [name, setName] = useState('');
  const [baseUrl, setBaseUrl] = useState('');
  const [key, setKey] = useState('');
  const { busy, error, run } = useAction();
  const fallback = kind === 'compatible' ? 'local' : kind;
  const finalName = name.trim() || (taken.includes(fallback) ? '' : fallback);
  const ready = finalName && (kind === 'compatible' ? baseUrl.trim() : key.length >= 8);
  const save = () =>
    run(() => api.call('providers.save', { name: finalName, kind, baseUrl: kind === 'compatible' ? baseUrl.trim() : null, ...(key ? { key } : {}) })).then((ok) => {
      if (!ok) return;
      setName('');
      setBaseUrl('');
      setKey('');
      reload();
    });
  return (
    <div className="card">
      <b>Add a provider</b>
      <div className="form" style={{ marginTop: 8 }}>
        <label htmlFor="pk">Provider</label>
        <select id="pk" className="input" value={kind} onChange={(e) => setKind(e.target.value as ProviderKind)}>
          {KINDS.map((k) => <option key={k.kind} value={k.kind}>{k.label}</option>)}
        </select>
        <label htmlFor="pn">Name</label>
        <input id="pn" className="input" placeholder={taken.includes(fallback) ? 'a name of your own, e.g. work' : fallback} value={name} onChange={(e) => setName(e.target.value.toLowerCase())} />
        {kind === 'compatible' && <><label htmlFor="pu">URL</label><input id="pu" className="input" placeholder="http://127.0.0.1:11434/v1" value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} /></>}
        <label htmlFor="pkey">API key</label>
        <input id="pkey" className="input" type="password" autoComplete="off" placeholder={KINDS.find((k) => k.kind === kind)!.hint} value={key} onChange={(e) => setKey(e.target.value)} />
      </div>
      <div className="row" style={{ marginTop: 8 }}>
        <span className="muted">The key is stored encrypted on this machine, never in the workspace, and is not shown again.</span>
        <span className="spacer" />
        <button className="btn primary" disabled={busy || !ready} onClick={save}>Add</button>
      </div>
      {error && <div className="error">{error}</div>}
    </div>
  );
}

function Clis({ clis, scannedAt, reload }: { clis: CliAgent[]; scannedAt: string | null; reload: () => void }) {
  const { busy, error, run } = useAction();
  const found = clis.filter((c) => c.installed);
  return (
    <>
      <div className="row">
        <h2 style={{ margin: 0 }}>Agent CLIs on this machine</h2>
        <span className="spacer" />
        <span className="muted">{scannedAt ? `looked ${new Date(scannedAt).toLocaleTimeString()}` : 'looking…'}</span>
        <button className="btn" disabled={busy} onClick={() => run(() => api.call('providers.scan')).then(reload)}>{busy ? 'Looking…' : 'Look again'}</button>
      </div>
      <p className="sub" style={{ marginTop: 6 }}>A coding agent you are signed in to counts as a provider, subscription included, with no key here. Drydock asks each CLI whether it is signed in, and uses that sign-in only by running the CLI itself; it never reads or copies its login.</p>
      <div className="stack" style={{ marginBottom: 24 }}>
        {scannedAt && found.length === 0 && <p className="muted">None found. Install Claude Code, Codex or Gemini CLI and sign in; Drydock picks it up within 15 minutes, or press Look again.</p>}
        {found.map((c) => (
          <div key={c.id} className="row card">
            <b>{c.name}</b>
            <span className="muted">{c.version}</span>
            {c.signedIn === true ? <span className="pill g">{c.detail}</span> : c.signedIn === false ? <span className="pill a">{c.detail ?? 'not signed in'}</span> : <span className="pill">sign-in can't be checked</span>}
            <span className="spacer" />
            <span className="muted mono">{c.path}</span>
          </div>
        ))}
      </div>
      {error && <div className="error">{error}</div>}
    </>
  );
}

function Secrets() {
  const list = useQuery(() => api.call('secrets.list'), []);
  const [name, setName] = useState('');
  const [value, setValue] = useState('');
  const { busy, error, run } = useAction();
  const own = list.data?.filter((s) => !s.name.startsWith('provider:')) ?? [];
  return (
    <>
      <h2>Secrets for packages</h2>
      <p className="sub">Tokens a package asks for by name (its capabilities list them, and you approve them when you turn it on). A package can read only the secrets it was granted; nothing shows a value again.</p>
      <div className="stack">
        {own.map((s) => (
          <div key={s.name} className="row card">
            <b className="mono">{s.name}</b>
            <span className="muted">set {new Date(s.updatedAt).toLocaleString()}</span>
            <span className="spacer" />
            <button className="btn" onClick={() => setName(s.name)}>Replace</button>
            <button className="btn danger" disabled={busy} onClick={() => run(() => api.call('secrets.delete', { name: s.name })).then(list.reload)}>Remove</button>
          </div>
        ))}
        <div className="row">
          <input className="input mono" placeholder="name, e.g. github-token" value={name} onChange={(e) => setName(e.target.value)} aria-label="Secret name" />
          <input className="input" style={{ flex: 1 }} type="password" autoComplete="off" placeholder="value" value={value} onChange={(e) => setValue(e.target.value)} aria-label="Secret value" />
          <button className="btn primary" disabled={busy || !name.trim() || !value} onClick={() => run(() => api.call('secrets.set', { name: name.trim(), value })).then((ok) => ok && (setName(''), setValue(''), list.reload()))}>Set</button>
        </div>
      </div>
      {error && <div className="error">{error}</div>}
    </>
  );
}

export function ProvidersView() {
  const list = useQuery(() => api.call('providers.list'), []);
  const policy = list.data?.policy;
  return (
    <div className="page">
      <p className="sub">Agents and automations use your own API keys: any vendor, OpenRouter, or a local model. Drydock never pretends to be another app or reuses another product's sign-in.</p>
      {policy && (
        <div className={policy.automated ? 'card' : 'warn'} style={{ marginBottom: 16 }}>
          {policy.automated ? (
            <><span className="pill g">Automated runs allowed</span> <span className="muted">{policy.providers.length} separate providers: {policy.providers.join(', ')}</span></>
          ) : (
            <>Interactive only: automated runs need {policy.needed} separate providers, so one going down or refusing does not stop your work. {policy.providers.length ? `You have ${policy.providers.join(', ')}.` : 'You have none yet.'} An OpenRouter key counts as one provider.</>
          )}
        </div>
      )}
      {list.data && <Clis clis={list.data.clis} scannedAt={list.data.scannedAt} reload={list.reload} />}
      <h2>API keys</h2>
      <div className="stack">
        {list.data?.profiles.map((p) => <ProviderCard key={p.name} p={p} reload={list.reload} />)}
        <AddProvider taken={list.data?.profiles.map((p) => p.name) ?? []} reload={list.reload} />
      </div>
      <Secrets />
    </div>
  );
}
