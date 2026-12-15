// Settings › AI accounts: the AI services agents run on. Coding agents signed
// in on this computer are picked up by themselves (subscriptions included);
// agents get a sign-in of their own for the safety box; API keys are the other
// way in (stored encrypted, outside the library, never shown again). Then
// which model does which job, and whether automated work needs two services.
import type { AgentOption, CardModels, CliAgent, LevelTable, ModelLevel, ProviderKind, ProviderProfile } from '@drydock/sdk';
import { Plus } from 'lucide-react';
import { useEffect, useState } from 'react';
import { UsageCards } from '../../components/AgentWidget';
import { ChoiceCard, Dialog, Field, ListRow, Mark, PageHead, RowMenu, Section, SettingRow, Status, Switch, useAction } from '../../components/Controls';
import { ModelPicker } from '../../components/ModelPicker';
import { api, useQuery } from '../../lib/api';

const KINDS: { kind: ProviderKind; label: string; hint: string }[] = [
  { kind: 'anthropic', label: 'Anthropic (Claude)', hint: 'An API key from console.anthropic.com' },
  { kind: 'openai', label: 'OpenAI', hint: 'An API key from platform.openai.com' },
  { kind: 'google', label: 'Google (Gemini)', hint: 'A Gemini API key from aistudio.google.com' },
  { kind: 'openrouter', label: 'OpenRouter', hint: 'An API key from openrouter.ai: many models, one account' },
  { kind: 'compatible', label: 'A model on your own computer or server', hint: 'Ollama, LM Studio or a gateway that speaks OpenAI’s API; the key is optional' },
];
const labelOf = (k: ProviderKind) => KINDS.find((x) => x.kind === k)!.label;

/** Signed in as you, and (Claude Code, Codex) signed in for agents in their safety box. */
function cliStatus(c: CliAgent): { tone: 'good' | 'warn' | 'plain'; text: string } {
  if (c.signedIn === true) return { tone: 'good', text: 'Signed in' };
  if (c.forAgents?.signedIn === true) return { tone: 'good', text: 'Signed in for agents' };
  if (c.signedIn === false) return { tone: 'warn', text: 'Not signed in' };
  return { tone: 'plain', text: 'Sign-in can’t be checked' };
}

/** Claude Code: a `claude setup-token` token, kept by Drydock; agents get a stand-in and Drydock adds the token on the way to Anthropic. */
function ClaudeTokenSteps({ onDone }: { onDone: (message: string) => void }) {
  const { busy, error, run } = useAction();
  const [token, setToken] = useState('');
  return (
    <form className="stack" style={{ gap: 14 }} onSubmit={(e) => (e.preventDefault(), void run(async () => onDone((await api.call('agents.setToken', { agent: 'claude', token: token.trim() })).message)))}>
      <span>1. In a terminal, run <b className="mono">claude setup-token</b> and sign in. It prints a token starting <span className="mono">sk-ant-oat</span>.</span>
      <Field label="2. Paste it here">
        <input className="input mono" type="password" autoComplete="off" value={token} onChange={(e) => setToken(e.target.value)} />
      </Field>
      <div className="note">Kept encrypted on this computer. Agents never see it: they get a stand-in, and Drydock adds the token on the way to Anthropic.</div>
      {error && <div className="error">{error}</div>}
      <div className="row"><span className="spacer" /><button className="btn primary lg" disabled={busy || !token.trim()}>{busy ? 'Saving…' : 'Save and connect'}</button></div>
    </form>
  );
}

/** Codex: its own sign-in, on a page the user opens and a code they type there. */
function CodexSteps({ onDone }: { onDone: (message: string) => void }) {
  const { busy, error, run } = useAction();
  const [flow, setFlow] = useState<{ url: string; code: string | null } | null>(null);
  const [note, setNote] = useState<string | null>(null);
  useEffect(() => void run(async () => setFlow(await api.call('agents.signIn', { agent: 'codex' }))), []);
  if (!flow) return <div className={error ? 'error' : 'muted'}>{error ?? 'Starting the sign-in…'}</div>;
  return (
    <div className="stack" style={{ gap: 14 }}>
      <span>1. Open this page and sign in: <a href={flow.url} target="_blank" rel="noreferrer">{new URL(flow.url).host} sign-in</a></span>
      {flow.code && <span>2. Enter this code there: <b className="mono" style={{ fontSize: 16 }}>{flow.code}</b></span>}
      {(error || note) && <div className={error ? 'error' : 'muted'}>{error ?? note}</div>}
      <div className="row"><span className="spacer" /><button className="btn primary lg" disabled={busy} onClick={() => run(async () => {
        const r = await api.call('agents.signInCheck', { agent: 'codex' });
        if (r.signedIn) onDone(r.message);
        else setNote(r.message);
      })}>{busy ? 'Checking…' : 'I have signed in'}</button></div>
    </div>
  );
}

/** Sign one agent CLI in for agents, in a window of its own. */
function AgentSignInDialog({ c, close }: { c: CliAgent; close: (changed: boolean) => void }) {
  const [done, setDone] = useState<string | null>(null);
  return (
    <Dialog title={`Sign ${c.name} in for agents`} onClose={() => close(!!done)} footer={done ? <button className="btn primary lg" onClick={() => close(true)}>Done</button> : undefined}>
      {done ? <Connected title={`${c.name} is ready for your agents`} text={done} /> : (
        <>
          <p className="muted" style={{ margin: 0 }}>Agents work inside a safety box, where they can’t reach your own sign-in. They get one of their own, kept apart from yours.</p>
          {c.id === 'claude' ? <ClaudeTokenSteps onDone={setDone} /> : <CodexSteps onDone={setDone} />}
        </>
      )}
    </Dialog>
  );
}

function Connected({ title, text }: { title: string; text: string }) {
  return (
    <div className="stack" style={{ alignItems: 'center', textAlign: 'center', gap: 8, padding: '10px 0' }}>
      <span className="status good" style={{ width: 48, height: 48, justifyContent: 'center', padding: 0, fontSize: 22 }} aria-hidden>✓</span>
      <b style={{ fontSize: 16 }}>{title}</b>
      <span className="muted">{text}</span>
    </div>
  );
}

/** Add an account: how (a subscription's sign-in, or an API key), connect, and see that it works. */
function AddAccountDialog({ clis, taken, close }: { clis: CliAgent[]; taken: string[]; close: (changed: boolean) => void }) {
  const [step, setStep] = useState(0);
  const [way, setWay] = useState<'sub' | 'key'>('sub');
  const [signIn, setSignIn] = useState<CliAgent | null>(null);
  const [done, setDone] = useState<{ title: string; text: string } | null>(null);
  const [kind, setKind] = useState<ProviderKind>('anthropic');
  const [name, setName] = useState('');
  const [baseUrl, setBaseUrl] = useState('');
  const [key, setKey] = useState('');
  const { busy, error, run } = useAction();
  const fallback = kind === 'compatible' ? 'local' : kind;
  const finalName = name.trim() || (taken.includes(fallback) ? '' : fallback);
  const ready = finalName && (kind === 'compatible' ? baseUrl.trim() : key.length >= 8);
  const agentClis = clis.filter((c) => c.installed && (c.id === 'claude' || c.id === 'codex'));
  const saveKey = () => run(async () => {
    await api.call('providers.save', { name: finalName, kind, baseUrl: kind === 'compatible' ? baseUrl.trim() : null, ...(key ? { key } : {}) });
    const check = await api.call('providers.check', { name: finalName });
    setDone({ title: check.ok ? `${labelOf(kind)} is connected` : `${labelOf(kind)} is saved, but it didn’t answer`, text: check.message });
    setStep(2);
  });
  const finish = (title: string) => (text: string) => (setDone({ title, text }), setStep(2));
  return (
    <Dialog
      title="Add an AI account"
      steps={['Choose', 'Connect', 'Done']}
      step={step}
      onClose={() => close(step === 2)}
      footer={
        step === 0 ? <><button className="btn" onClick={() => close(false)}>Cancel</button><button className="btn primary lg" onClick={() => setStep(1)}>Continue</button></>
          : step === 1 ? <><button className="btn" onClick={() => (setStep(0), setSignIn(null))}>Back</button>{way === 'key' && <button className="btn primary lg" disabled={busy || !ready} onClick={() => void saveKey()}>{busy ? 'Checking…' : 'Check and save'}</button>}</>
            : <button className="btn primary lg" onClick={() => close(true)}>Done</button>
      }
    >
      {step === 0 && (
        <div className="stack" role="radiogroup" aria-label="How to connect" style={{ gap: 10 }}>
          <span className="muted">How do you want to connect?</span>
          <ChoiceCard on={way === 'sub'} onPick={() => setWay('sub')} title="Sign in with a subscription" tag="Recommended" hint="Claude Pro or Max, ChatGPT Plus or Pro. Uses what you already pay for: no extra bill." />
          <ChoiceCard on={way === 'key'} onPick={() => setWay('key')} title="Add an API key" hint="Pay for what you use. Works with Anthropic, OpenAI, Google, OpenRouter, or a model on your own computer." />
        </div>
      )}
      {step === 1 && way === 'sub' && !signIn && (
        <>
          <span className="muted">Pick the service. Agents get a sign-in of their own, kept apart from yours.</span>
          <div className="list">
            {agentClis.map((c) => (
              <ListRow key={c.id} mark={<Mark text={c.name} />} title={c.name} sub={c.forAgents?.signedIn ? `Agents are signed in: ${c.forAgents.detail ?? ''}` : 'Found on this computer'}>
                <button className="btn primary" onClick={() => setSignIn(c)}>{c.forAgents?.signedIn ? 'Sign in again' : 'Sign in'}</button>
              </ListRow>
            ))}
            {!agentClis.length && <div className="list-empty">No coding agent was found on this computer. Install Claude Code or Codex, then come back, or add an API key instead.</div>}
          </div>
        </>
      )}
      {step === 1 && way === 'sub' && signIn && (signIn.id === 'claude' ? <ClaudeTokenSteps onDone={finish('Claude is connected for your agents')} /> : <CodexSteps onDone={finish('Codex is connected for your agents')} />)}
      {step === 1 && way === 'key' && (
        <>
          <Field label="Service">
            <select className="input" value={kind} onChange={(e) => setKind(e.target.value as ProviderKind)}>{KINDS.map((k) => <option key={k.kind} value={k.kind}>{k.label}</option>)}</select>
          </Field>
          {kind === 'compatible' && <Field label="Address"><input className="input mono" placeholder="http://127.0.0.1:11434/v1" value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} /></Field>}
          <Field label={kind === 'compatible' ? 'API key (if it needs one)' : 'API key'} hint={KINDS.find((k) => k.kind === kind)!.hint}>
            <input className="input" type="password" autoComplete="off" value={key} onChange={(e) => setKey(e.target.value)} />
          </Field>
          <Field label="Name" hint="To tell two accounts of the same service apart.">
            <input className="input" placeholder={taken.includes(fallback) ? 'a name of your own, e.g. work' : fallback} value={name} onChange={(e) => setName(e.target.value.toLowerCase())} />
          </Field>
          <div className="note">Kept encrypted on this computer, never in your library, and never shown again. Agents never see it.</div>
          {error && <div className="error">{error}</div>}
        </>
      )}
      {step === 2 && done && <Connected title={done.title} text={done.text} />}
    </Dialog>
  );
}

/** An API key account's row: check it, replace its key, remove it; OpenRouter's default model under it. */
function KeyRow({ p, reload }: { p: ProviderProfile; reload: () => void }) {
  const { busy, error, run } = useAction();
  const [check, setCheck] = useState<{ ok: boolean; message: string } | null>(null);
  const [replace, setReplace] = useState(false);
  const [remove, setRemove] = useState(false);
  const [key, setKey] = useState('');
  return (
    <div>
      <ListRow mark={<Mark text={p.name} />} title={p.name} sub={`${labelOf(p.kind)}${p.keyHint ? ` · key ending ${p.keyHint}` : ''}${p.baseUrl ? ` · ${p.baseUrl}` : ''}`}>
        {check ? <Status tone={check.ok ? 'good' : 'bad'}>{check.ok ? 'Working' : 'Not answering'}</Status> : <Status tone="plain">Saved</Status>}
        <RowMenu label={`More for ${p.name}`} items={[
          { label: busy ? 'Checking…' : 'Check it works', run: () => void run(async () => setCheck(await api.call('providers.check', { name: p.name }))) },
          { label: 'Replace the key', run: () => setReplace(true) },
          { label: 'Remove', danger: true, run: () => setRemove(true) },
        ]} />
      </ListRow>
      {(p.kind === 'openrouter' || check || error) && (
        <div className="list-more">
          {p.kind === 'openrouter' && <OpenRouterModel p={p} reload={reload} />}
          {check && !check.ok && <span className="error">{check.message}</span>}
          {error && <span className="error">{error}</span>}
        </div>
      )}
      {replace && (
        <Dialog title={`Replace the key of ${p.name}`} onClose={() => setReplace(false)} footer={<><button className="btn" onClick={() => setReplace(false)}>Cancel</button><button className="btn primary lg" disabled={busy || key.length < 8} onClick={() => void run(() => api.call('providers.save', { name: p.name, kind: p.kind, baseUrl: p.baseUrl, key })).then((ok) => ok && (setReplace(false), setKey(''), reload()))}>Save key</button></>}>
          <Field label="The new key"><input className="input" type="password" autoComplete="off" value={key} onChange={(e) => setKey(e.target.value)} /></Field>
          {error && <div className="error">{error}</div>}
        </Dialog>
      )}
      {remove && (
        <Dialog title={`Remove ${p.name}?`} onClose={() => setRemove(false)} footer={<><button className="btn" onClick={() => setRemove(false)}>Keep it</button><button className="btn lg danger" disabled={busy} onClick={() => void run(() => api.call('providers.delete', { name: p.name })).then((ok) => ok && (setRemove(false), reload()))}>Remove it and its key</button></>}>
          <p style={{ margin: 0 }}>Agents that run on it stop until they get another account. The key is deleted from this computer.</p>
        </Dialog>
      )}
    </div>
  );
}

/** An OpenRouter key runs agents on any of its models: the one they use when neither their level nor the agent names one. */
function OpenRouterModel({ p, reload }: { p: ProviderProfile; reload: () => void }) {
  const models = useQuery(() => api.call('profiles.models', { engine: `openrouter:${p.name}` }), [p.name]);
  const { busy, error, run } = useAction();
  const set = (model: string) => run(() => api.call('providers.save', { name: p.name, kind: p.kind, baseUrl: null, model: model || null })).then(reload);
  return (
    <label className="row" style={{ gap: 10 }}>
      <span className="muted" style={{ fontSize: 13, whiteSpace: 'nowrap' }}>Default model</span>
      <span style={{ flex: 1, display: 'flex' }}><ModelPicker models={models.data?.models ?? null} value={p.model ?? ''} onPick={(m) => void set(m)} disabled={busy} label={`Default model of ${p.name}`} placeholder={models.data ? 'Type to search its models…' : models.error ? 'Could not list models' : 'Asking OpenRouter…'} /></span>
      {(error || models.error) && <span className="error">{error ?? models.error}</span>}
    </label>
  );
}

const LEVELS: [ModelLevel, string, string][] = [
  ['light', 'Simple, repetitive jobs', 'Tidying notes, short checks'],
  ['moderate', 'Most work', 'Project managers, planning, answering you, small cards'],
  ['high', 'The hardest thinking', 'Architects, team leads, reviews of big cards'],
];

/** One service's model for each kind of job. */
function LevelsCard({ o, table, isDefault, reload }: { o: AgentOption; table: LevelTable; isDefault: boolean; reload: () => void }) {
  const models = useQuery(() => api.call('profiles.models', { engine: o.id }), [o.id]);
  const { busy, error, run } = useAction();
  useEffect(() => void (models.data && reload()), [models.data]);
  const set = (level: ModelLevel, model: string) => run(() => api.call('agents.setLevels', { option: o.id, levels: { ...table, [level]: model || null } })).then(reload);
  const fallback = o.vendor === 'openrouter' ? 'its default model' : 'its own default';
  return (
    <div className="list">
      <ListRow title={<>{o.label}{isDefault && <span className="tag">Default for agents</span>}</>}>
        {!isDefault && <button className="btn" disabled={busy} onClick={() => run(() => api.call('agents.setDefault', { option: o.id })).then(reload)}>Make it the default</button>}
      </ListRow>
      {LEVELS.map(([level, name, hint]) => (
        <SettingRow key={level} title={name} hint={hint}>
          <span style={{ width: 260, display: 'flex' }}><ModelPicker models={models.data?.models ?? null} value={table[level] ?? ''} onPick={(m) => void set(level, m)} disabled={busy} label={`${name}: model on ${o.label}`} placeholder={models.data ? `None chosen: ${fallback}` : models.error ? `Could not list: ${fallback}` : 'Asking…'} /></span>
        </SettingRow>
      ))}
      {(error || models.error) && <div className="list-empty error">{error ?? models.error}</div>}
    </div>
  );
}

const SIZES: [keyof CardModels, string][] = [
  ['XS', 'XS: a command, a rename, a one-line fix'],
  ['S', 'S: one small change in a few files'],
  ['M', 'M: a feature'],
  ['L', 'L: several features, a new area'],
];

/** One service's model for work on cards, by the card's size and who works on it. Empty: the default for that size. */
function CardModelsCard({ o, table, levels, reload }: { o: AgentOption; table: CardModels; levels: LevelTable; reload: () => void }) {
  const models = useQuery(() => api.call('profiles.models', { engine: o.id }), [o.id]);
  const { busy, error, run } = useAction();
  const set = (size: keyof CardModels, role: 'developer' | 'reviewer', model: string) => run(() => api.call('agents.setCardModels', { option: o.id, models: { ...table, [size]: { ...table[size], [role]: model || null } } })).then(reload);
  const nameOf = (v: string | null) => (v ? (models.data?.models.find((m) => m.value === v)?.name ?? v) : 'its own default');
  // what an empty cell uses: XS and S on "Most work"; M builds on "Most work" and is reviewed on "The hardest thinking"; L on "The hardest thinking"
  const fallback = (size: keyof CardModels, role: 'developer' | 'reviewer') => nameOf(size === 'L' || (size === 'M' && role === 'reviewer') ? levels.high : levels.moderate);
  return (
    <div className="list">
      <ListRow title={`${o.label}: card work`} sub="Builds a card / reviews it. A small card's reviewer moves up to M when the change is big or touches something sensitive; a developer sent back twice moves up a size." />
      {SIZES.map(([size, name]) => (
        <SettingRow key={size} title={name}>
          <span style={{ width: 260, display: 'flex' }}><ModelPicker models={models.data?.models ?? null} value={table[size].developer ?? ''} onPick={(m) => void set(size, 'developer', m)} disabled={busy} label={`${size} developer: model on ${o.label}`} placeholder={`Builds: ${fallback(size, 'developer')}`} /></span>
          <span style={{ width: 260, display: 'flex' }}><ModelPicker models={models.data?.models ?? null} value={table[size].reviewer ?? ''} onPick={(m) => void set(size, 'reviewer', m)} disabled={busy} label={`${size} reviewer: model on ${o.label}`} placeholder={`Reviews: ${fallback(size, 'reviewer')}`} /></span>
        </SettingRow>
      ))}
      {(error || models.error) && <div className="list-empty error">{error ?? models.error}</div>}
    </div>
  );
}

export function AiAccountsPage() {
  const list = useQuery(() => api.call('providers.list'), []);
  const opts = useQuery(() => api.call('agents.options'), [], ['*']);
  const [adding, setAdding] = useState(false);
  const [signIn, setSignIn] = useState<CliAgent | null>(null);
  const { busy, error, run } = useAction();
  const clis = list.data?.clis.filter((c) => c.installed) ?? [];
  const profiles = list.data?.profiles ?? [];
  const policy = list.data?.policy;
  const available = opts.data?.options.filter((o) => o.available) ?? [];
  const reload = () => (list.reload(), opts.reload());
  return (
    <>
      <PageHead title="AI accounts" hint="The AI services your agents think with. Sign in with a subscription you already pay for, or add an API key." action={<button className="btn primary lg" onClick={() => setAdding(true)}><Plus size={16} aria-hidden />Add account</button>} />
      {list.error && <div className="error">Could not load your accounts: {list.error}</div>}

      <Section title="Your accounts" action={<button className="btn" disabled={busy} onClick={() => run(() => api.call('providers.scan')).then(list.reload)}>{busy ? 'Looking…' : 'Look again'}</button>} hint={list.data?.scannedAt ? `Coding agents signed in on this computer are found by themselves. Last looked at ${new Date(list.data.scannedAt).toLocaleTimeString()}.` : 'Coding agents signed in on this computer are found by themselves.'}>
        <div className="list">
          {clis.map((c) => {
            const st = cliStatus(c);
            const agents = c.id === 'claude' || c.id === 'codex';
            return (
              <ListRow key={c.id} mark={<Mark text={c.name} />} title={c.name} sub={[c.detail, c.version].filter(Boolean).join(' · ') || 'Found on this computer'}>
                <Status tone={st.tone}>{st.text}</Status>
                {agents && (c.forAgents?.signedIn ? <Status tone="good">Agents signed in</Status> : <button className="btn" onClick={() => setSignIn(c)}>Sign in for agents</button>)}
                {agents && c.forAgents?.signedIn && <RowMenu label={`More for ${c.name}`} items={[
                  { label: 'Sign in for agents again', run: () => setSignIn(c) },
                  ...(c.id === 'claude' ? [{ label: 'Forget the agents’ sign-in', danger: true, run: () => void run(() => api.call('agents.clearToken', { agent: 'claude' })).then(list.reload) }] : []),
                ]} />}
              </ListRow>
            );
          })}
          {profiles.map((p) => <KeyRow key={p.name} p={p} reload={reload} />)}
          {list.data && !clis.length && !profiles.length && <div className="list-empty">No accounts yet. Add one to let agents work.</div>}
        </div>
        {error && <div className="error">{error}</div>}
      </Section>

      <Section title="How much you’ve used"><UsageCards /></Section>

      {available.length > 0 && (
        <Section title="Which model does which job" hint="Stronger models think better and cost more. Each agent uses the model for its kind of work, unless its own settings name one.">
          {available.map((o) => <LevelsCard key={o.id} o={o} table={opts.data!.levels[o.id] ?? { high: null, moderate: null, light: null }} isDefault={o.id === opts.data!.default} reload={opts.reload} />)}
        </Section>
      )}

      {available.length > 0 && (
        <Section title="Which model works on cards" hint="Work on the board goes by the card's size: a small fix does not need the strongest model, a large feature's review does. Empty: the default shown. An agent whose own settings name a model keeps it.">
          {available.map((o) => opts.data!.cardModels[o.id] && <CardModelsCard key={o.id} o={o} table={opts.data!.cardModels[o.id]} levels={opts.data!.levels[o.id] ?? { high: null, moderate: null, light: null }} reload={opts.reload} />)}
        </Section>
      )}

      {policy && (
        <Section title="Rules">
          <div className="list">
            <SettingRow
              title="Use two different AI services for automated work"
              hint={<>When an agent hands work to another, the second runs on a different service, so one outage or blind spot can’t stop both. {policy.providers.length >= 2 ? `You have ${policy.providers.length}: ${policy.providers.join(', ')}.` : policy.providers.length === 1 ? `You have one (${policy.providers[0]}); add another to use this.` : 'Add an account first.'} {policy.automated ? '' : 'Automated work is paused until this is met.'}</>}
            >
              <Switch on={policy.requireTwo} disabled={busy} label="Use two different AI services for automated work" onChange={(on) => void run(() => api.call('providers.setPolicy', { requireTwo: on })).then(list.reload)} />
            </SettingRow>
          </div>
        </Section>
      )}

      {adding && <AddAccountDialog clis={list.data?.clis ?? []} taken={profiles.map((p) => p.name)} close={(changed) => (setAdding(false), changed && reload())} />}
      {signIn && <AgentSignInDialog c={signIn} close={(changed) => (setSignIn(null), changed && reload())} />}
    </>
  );
}
