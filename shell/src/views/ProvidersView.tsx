// Model providers and secrets: the agent runs use, agent CLIs found signed in here, add an API key (it is stored encrypted, outside
// the library, and never shown again), check that it works, and see whether
// the two-provider rule allows automated runs.
import type { AgentOption, CliAgent, LevelTable, ModelLevel, ProviderKind, ProviderProfile, SandboxStatus } from '@drydock/sdk';
import { useEffect, useState } from 'react';
import { api, message, useQuery } from '../lib/api';
import { useUi } from '../lib/ui';
import { UsageCards } from '../components/AgentWidget';
import { ModelPicker } from '../components/ModelPicker';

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
      {p.kind === 'openrouter' && <OpenRouterModel p={p} reload={reload} />}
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

/** An OpenRouter key runs agents on any of its models: the one they use when neither their level nor the agent names one. */
function OpenRouterModel({ p, reload }: { p: ProviderProfile; reload: () => void }) {
  const models = useQuery(() => api.call('profiles.models', { engine: `openrouter:${p.name}` }), [p.name]);
  const { busy, error, run } = useAction();
  const set = (model: string) => run(() => api.call('providers.save', { name: p.name, kind: p.kind, baseUrl: null, model: model || null })).then(reload);
  return (
    <div className="stack" style={{ marginTop: 8, gap: 4 }}>
      <label className="row">
        <span>Default model</span>
        <span style={{ flex: 1, display: 'flex' }}><ModelPicker models={models.data?.models ?? null} value={p.model ?? ''} onPick={(m) => void set(m)} disabled={busy} label={`Default model of ${p.name}`} placeholder={models.data ? 'Type to search its models…' : models.error ? 'Could not list models' : 'Asking OpenRouter…'} /></span>
      </label>
      <span className="muted">Agents can run on this key: it is “OpenRouter ({p.name})” below and in Settings › Agents. Drydock runs Anthropic’s models on Claude Code and the others on Codex when it is installed (else Claude Code). Models that cannot use tools are left out.</span>
      {(error || models.error) && <span className="error">{error ?? models.error}</span>}
    </div>
  );
}

const LEVELS: [ModelLevel, string][] = [
  ['high', 'High'],
  ['moderate', 'Moderate'],
  ['light', 'Light'],
];

/** One provider's models for each level, from its own list (filled in the first time Drydock lists them). */
function LevelsRow({ o, table, isDefault, reload }: { o: AgentOption; table: LevelTable; isDefault: boolean; reload: () => void }) {
  const models = useQuery(() => api.call('profiles.models', { engine: o.id }), [o.id]);
  const { busy, error, run } = useAction();
  // listing its models fills in its table the first time
  useEffect(() => void (models.data && reload()), [models.data]);
  const set = (level: ModelLevel, model: string) => run(() => api.call('agents.setLevels', { option: o.id, levels: { ...table, [level]: model || null } })).then(reload);
  const fallback = o.vendor === 'openrouter' ? 'its default model' : 'its own default';
  return (
    <div className="card stack" style={{ gap: 6 }}>
      <div className="row">
        <b>{o.label}</b>
        <span className="spacer" />
        {isDefault ? <span className="pill g">Default for agents</span> : <button className="btn" disabled={busy} onClick={() => run(() => api.call('agents.setDefault', { option: o.id })).then(reload)}>Make it the default</button>}
      </div>
      {LEVELS.map(([level, name]) => (
        <label key={level} className="row">
          <span style={{ width: 90 }}>{name}</span>
          <span style={{ flex: 1, display: 'flex' }}><ModelPicker models={models.data?.models ?? null} value={table[level] ?? ''} onPick={(m) => void set(level, m)} disabled={busy} label={`${name} model on ${o.label}`} placeholder={models.data ? `None chosen: ${fallback}` : models.error ? `Could not list models: ${fallback}` : 'Asking for its models…'} /></span>
        </label>
      ))}
      {(error || models.error) && <span className="error">{error ?? models.error}</span>}
    </div>
  );
}

/** Model levels: which provider agents run on, and each provider's model for each level. */
function LevelsSection() {
  const opts = useQuery(() => api.call('agents.options'), [], ['*']);
  const available = opts.data?.options.filter((o) => o.available) ?? [];
  if (!available.length) return null;
  return (
    <>
      <h2>Model levels</h2>
      <p className="sub">Each agent has a level: how strong a model it needs (an architect or a reviewer high, a developer moderate). It runs on the default provider, on that provider’s model for its level, unless you name a provider and model in its own settings (Settings › Agents).</p>
      <div className="stack">{available.map((o) => <LevelsRow key={o.id} o={o} table={opts.data!.levels[o.id] ?? { high: null, moderate: null, light: null }} isDefault={o.id === opts.data!.default} reload={opts.reload} />)}</div>
    </>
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
        <span className="muted">The key is stored encrypted on this machine, never in the library, and is not shown again.</span>
        <span className="spacer" />
        <button className="btn primary" disabled={busy || !ready} onClick={save}>Add</button>
      </div>
      {error && <div className="error">{error}</div>}
    </div>
  );
}

function CliCard({ c }: { c: CliAgent }) {
  return (
    <div className="row card">
      <b>{c.name}</b>
      <span className="muted">{c.version}</span>
      {c.signedIn === true ? <span className="pill g">{c.detail}</span> : c.signedIn === false ? <span className="pill a">{c.detail ?? 'not signed in'}</span> : <span className="pill">sign-in can't be checked</span>}
      <span className="spacer" />
      <span className="muted mono">{c.path}</span>
    </div>
  );
}

/** One agent CLI's sign-in for agents: its state, and the sign-in itself (Claude Code: a token pasted in; Codex: a page to open and a code to type there). */
function AgentSignInCard({ c, reload }: { c: CliAgent; reload: () => void }) {
  return c.id === 'claude' ? <ClaudeTokenCard c={c} reload={reload} /> : <CodexSignInCard c={c} reload={reload} />;
}

function SignInState({ c }: { c: CliAgent }) {
  return c.forAgents?.signedIn === true ? <span className="pill g">signed in for agents: {c.forAgents.detail}</span> : <span className="pill a">not signed in for agents</span>;
}

/** Claude Code: a `claude setup-token` token, kept by Drydock. Agents get a stand-in; Drydock adds the token on the way to Anthropic. */
function ClaudeTokenCard({ c, reload }: { c: CliAgent; reload: () => void }) {
  const { busy, error, run } = useAction();
  const [open, setOpen] = useState(false);
  const [token, setToken] = useState('');
  const [note, setNote] = useState<string | null>(null);
  const on = c.forAgents?.signedIn === true;
  const save = () => run(async () => {
    const r = await api.call('agents.setToken', { agent: 'claude', token });
    setNote(r.message), setOpen(false), setToken(''), reload();
  });
  const remove = () => run(async () => (await api.call('agents.clearToken', { agent: 'claude' }), setNote('The token is forgotten. Sandboxed Claude sessions cannot run until you add another.'), reload()));
  return (
    <div className="card stack">
      <div className="row">
        <b>{c.name}</b>
        <SignInState c={c} />
        <span className="spacer" />
        {!open && <button className="btn" disabled={busy} onClick={() => (setNote(null), setOpen(true))}>{on ? 'Replace the token' : 'Sign in for agents'}</button>}
        {!open && on && <button className="btn" disabled={busy} onClick={() => void remove()}>Remove</button>}
      </div>
      {open && (
        <form className="stack" onSubmit={(e) => (e.preventDefault(), void save())}>
          <span>1. In a terminal, run <b className="mono">claude setup-token</b> and sign in. It prints a token starting <span className="mono">sk-ant-oat</span>.</span>
          <div className="row">
            <span>2. Paste it here:</span>
            <input className="input mono" type="password" style={{ flex: 1 }} value={token} autoComplete="off" onChange={(e) => setToken(e.target.value)} aria-label="The token from claude setup-token" />
            <button className="btn primary" disabled={busy || !token.trim()}>{busy ? 'Saving…' : 'Save'}</button>
          </div>
          <span className="muted">Drydock keeps it encrypted with its other secrets. Agents never see it: they get a stand-in, and Drydock adds the token on the way to Anthropic. <a onClick={() => (setOpen(false), setToken(''))} style={{ cursor: 'pointer' }}>Cancel</a></span>
        </form>
      )}
      {(error || note) && <span className={error ? 'error' : 'muted'}>{error ?? note}</span>}
    </div>
  );
}

/** Codex: its own login at the agents' home, on a page the user opens and a code they type there. */
function CodexSignInCard({ c, reload }: { c: CliAgent; reload: () => void }) {
  const { busy, error, run } = useAction();
  const [flow, setFlow] = useState<{ url: string; code: string | null } | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const done = (r: { signedIn: boolean; message: string }) => (setNote(r.message), r.signedIn && setFlow(null), reload());
  const on = c.forAgents?.signedIn === true;
  return (
    <div className="card stack">
      <div className="row">
        <b>{c.name}</b>
        <SignInState c={c} />
        <span className="spacer" />
        {!flow && <button className="btn" disabled={busy} onClick={() => run(async () => (setNote(null), setFlow(await api.call('agents.signIn', { agent: 'codex' }))))}>{busy ? 'Starting…' : on ? 'Sign in again' : 'Sign in for agents'}</button>}
      </div>
      {flow && (
        <div className="stack">
          <span>1. Open this page in your browser and sign in: <a href={flow.url} target="_blank" rel="noreferrer">{new URL(flow.url).host} sign-in</a></span>
          {flow.code && <span>2. Enter this code there: <b className="mono">{flow.code}</b></span>}
          <div className="row"><button className="btn primary" disabled={busy} onClick={() => run(async () => done(await api.call('agents.signInCheck', { agent: 'codex' })))}>{busy ? 'Checking…' : 'I have signed in'}</button></div>
          <span className="muted"><a onClick={() => (setFlow(null), setNote(null))} style={{ cursor: 'pointer' }}>Cancel</a></span>
        </div>
      )}
      {(error || note) && <span className={error ? 'error' : 'muted'}>{error ?? note}</span>}
    </div>
  );
}

/** The sandbox agents run in: whether they must, whether its wall held when tried, and each agent's own sign-in for it. */
function SandboxSection({ clis, reload }: { clis: CliAgent[]; reload: () => void }) {
  const status = useQuery(() => api.call('sandbox.status'), []);
  const { busy, error, run } = useAction();
  const s: SandboxStatus | undefined = status.data;
  if (!s) return null;
  const set = (mode: SandboxStatus['mode']) => run(() => api.call('sandbox.setMode', { mode })).then(status.reload);
  const failed = s.test?.checks.filter((c) => !c.ok) ?? [];
  // signed in as the user, which the cards above show, is not signed in for agents: without saying so, "signed in" reads as "agents can run"
  const blocked = s.mode === 'required' ? clis.filter((c) => (c.id === 'claude' || c.id === 'codex') && c.signedIn === true && c.forAgents?.signedIn !== true) : [];
  return (
    <>
      <h2>The sandbox</h2>
      {blocked.length > 0 && (
        <div className="error">
          Agents on {blocked.map((c) => c.name).join(' and ')} cannot run yet. The sign-in shown above is yours; sandboxed agents cannot reach it and need one of their own.
          Use “Sign in for agents” below, or change “When an agent cannot be sandboxed” to run them unsandboxed on your own sign-in.
        </div>
      )}
      <p className="sub">
        Agents run inside a sandbox of the operating system: they write only in their workspace, read nothing else of yours (your home folder, other workspaces, your keys and sign-ins), and
        {s.network ? ' reach only the domains their workspace allows.' : ' — on this system — can still reach any address on the network.'} It holds whatever a model decides to try, scripts included.
        For that, each agent has a sign-in of its own, kept apart from yours.
      </p>
      <div className="card stack">
        <div className="row">
          {s.kind ? (s.test ? (s.test.ok ? <span className="pill g">Holds on this machine</span> : <span className="pill r">Did not hold: {failed.map((c) => c.name).join(', ')}</span>) : <span className="pill">Not tried yet</span>) : <span className="pill r">No sandbox here</span>}
          <span className="muted">{s.kind ? `${s.kind === 'seatbelt' ? 'macOS Seatbelt' : 'bubblewrap'}${s.test ? `, tried at ${new Date(s.test.at).toLocaleTimeString()}` : ''}` : s.reason}</span>
          <span className="spacer" />
          {s.kind && <button className="btn" disabled={busy} onClick={() => run(() => api.call('sandbox.test')).then(status.reload)}>{busy ? 'Trying…' : 'Try it again'}</button>}
        </div>
        <label className="row">
          <span>When an agent cannot be sandboxed</span>
          <select className="input" value={s.mode} disabled={s.fixed || busy} onChange={(e) => void set(e.target.value as SandboxStatus['mode'])}>
            <option value="required">do not run it</option>
            <option value="preferred">run it, and say it is not sandboxed</option>
            <option value="off">never sandbox (off)</option>
          </select>
          {s.fixed && <span className="muted">set by DRYDOCK_SANDBOX</span>}
        </label>
        {error && <span className="error">{error}</span>}
      </div>
      <div className="stack" style={{ marginTop: 8 }}>{clis.filter((c) => c.installed && (c.id === 'claude' || c.id === 'codex')).map((c) => <AgentSignInCard key={c.id} c={c} reload={reload} />)}</div>
    </>
  );
}

/**
 * A section a package adds for the secrets it reads (Git integration: GitHub,
 * Gitea): pick which, enter its token. The shell draws it and saves the value
 * straight to the encrypted store; the package only ever reads it.
 */
function CredentialSection({ c, secrets, reload }: { c: { package: string; id: string; title: string; description?: string; secrets: { name: string; label: string; hint?: string }[] }; secrets: { name: string; updatedAt: string }[]; reload: () => void }) {
  const [pick, setPick] = useState(c.secrets[0].name);
  const [value, setValue] = useState('');
  const { busy, error, run } = useAction();
  const have = new Map(secrets.map((s) => [s.name, s]));
  const chosen = c.secrets.find((s) => s.name === pick) ?? c.secrets[0];
  return (
    <>
      <h2>{c.title}</h2>
      {c.description && <p className="sub">{c.description}</p>}
      <div className="stack">
        {c.secrets.map((s) => (
          <div key={s.name} className="row card">
            <b>{s.label}</b>
            <span className="muted mono" style={{ fontSize: 12 }}>{s.name}</span>
            {have.has(s.name) ? <span className="pill g">token set {new Date(have.get(s.name)!.updatedAt).toLocaleDateString()}</span> : <span className="muted">no token</span>}
            <span className="spacer" />
            {have.has(s.name) && <button className="btn" onClick={() => setPick(s.name)}>Replace</button>}
            {have.has(s.name) && <button className="btn danger" disabled={busy} onClick={() => run(() => api.call('secrets.delete', { name: s.name })).then(reload)}>Remove</button>}
          </div>
        ))}
        <div className="row">
          <label className="sr-only" htmlFor={`cred-${c.id}`}>Provider</label>
          <select id={`cred-${c.id}`} className="input" value={pick} onChange={(e) => setPick(e.target.value)}>
            {c.secrets.map((s) => <option key={s.name} value={s.name}>{s.label}</option>)}
          </select>
          <input className="input" style={{ flex: 1 }} type="password" autoComplete="off" placeholder={chosen.hint ?? `${chosen.label} token`} value={value} onChange={(e) => setValue(e.target.value)} aria-label={`${chosen.label} token`} />
          <button className="btn primary" disabled={busy || !value} onClick={() => run(() => api.call('secrets.set', { name: chosen.name, value })).then((ok) => ok && (setValue(''), reload()))}>{have.has(chosen.name) ? 'Replace token' : 'Add token'}</button>
        </div>
      </div>
      {error && <div className="error">{error}</div>}
    </>
  );
}

function Credentials() {
  const ui = useUi();
  const list = useQuery(() => api.call('secrets.list'), []);
  return <>{(ui.data?.credentials ?? []).map((c) => <CredentialSection key={`${c.package}.${c.id}`} c={c} secrets={list.data ?? []} reload={list.reload} />)}</>;
}

function Secrets() {
  const ui = useUi();
  const list = useQuery(() => api.call('secrets.list'), []);
  const [name, setName] = useState('');
  const [value, setValue] = useState('');
  const { busy, error, run } = useAction();
  // a package's own section shows the secrets it names; the rest are here
  const claimed = new Set((ui.data?.credentials ?? []).flatMap((c) => c.secrets.map((s) => s.name)));
  const own = list.data?.filter((s) => !s.name.startsWith('provider:') && !claimed.has(s.name)) ?? [];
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
  const [adding, setAdding] = useState(false);
  const { busy, run } = useAction();
  const policy = list.data?.policy;
  // signed-in CLIs have a card above; these are found but cannot run
  const clis = list.data?.clis.filter((c) => c.installed && c.signedIn !== true && c.forAgents?.signedIn !== true) ?? [];
  const profiles = list.data?.profiles ?? [];
  return (
    <div className="page">
      <div className="row">
        <h2 style={{ margin: 0 }}>Your providers</h2>
        <span className="spacer" />
        <span className="muted">{list.data?.scannedAt ? `checked this machine at ${new Date(list.data.scannedAt).toLocaleTimeString()}` : list.data ? 'not checked yet' : list.error ? '' : 'loading…'}</span>
        <button className="btn" disabled={busy} onClick={() => run(() => api.call('providers.scan')).then(list.reload)}>{busy ? 'Looking…' : 'Look again'}</button>
      </div>
      {list.error && <div className="error">Could not load providers: {list.error}</div>}
      <p className="sub" style={{ marginTop: 6 }}>Coding agents you are signed in to on this machine are picked up by themselves, subscriptions included: no key needed. Drydock asks each one whether it is signed in and uses that sign-in only by running the agent itself; it never reads or copies its login. API keys are the other way in.</p>
      <UsageCards />
      <LevelsSection />
      <SandboxSection clis={list.data?.clis ?? []} reload={list.reload} />
      {clis.length > 0 && (
        <>
          <h2>Found, not signed in</h2>
          <div className="stack">{clis.map((c) => <CliCard key={c.id} c={c} />)}</div>
        </>
      )}
      <h2>API keys</h2>
      <div className="stack">
        {profiles.map((p) => <ProviderCard key={p.name} p={p} reload={list.reload} />)}
        {list.data && !profiles.length && <p className="muted">None. A key is another way in, besides a signed-in agent.</p>}
      </div>
      {policy && (
        <div className="stack" style={{ margin: '12px 0' }}>
          <p className="muted" style={{ margin: 0 }}>
            {policy.automated ? <span className="pill g">Automated runs allowed</span> : <span className="pill a">Automated runs off</span>}{' '}
            Automated runs are those an agent or package starts (a PM handing work to its team).{' '}
            {policy.providers.length >= 2
              ? <>You have {policy.providers.length} separate providers ({policy.providers.join(', ')}): a second one reads specs afresh and keeps work going if one goes down or refuses.</>
              : policy.providers.length === 1
                ? <>You have one provider ({policy.providers[0]}){policy.automated ? ', and they run on it' : ''}. A second (another company’s key, a signed-in CLI or a local model) would read specs afresh and keep work going if one goes down. An OpenRouter key counts as one.</>
                : <>Sign an agent in or add an API key first.</>}
          </p>
          <label className="row">
            <input type="checkbox" checked={policy.requireTwo} disabled={busy} onChange={(e) => void run(() => api.call('providers.setPolicy', { requireTwo: e.target.checked })).then(list.reload)} />
            <span>Require two separate providers for automated runs</span>
          </label>
        </div>
      )}
      {adding ? <AddProvider taken={profiles.map((p) => p.name)} reload={() => (setAdding(false), list.reload())} /> : <button className="btn" onClick={() => setAdding(true)}>Add an API key</button>}
      <Credentials />
      <Secrets />
    </div>
  );
}
