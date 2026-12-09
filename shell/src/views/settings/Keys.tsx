// Settings › Code hosting and Saved keys: the tokens add-ons read. Code
// hosting is the sections packages add for theirs (the git add-on: GitHub,
// Gitea); Saved keys are the rest. The shell saves a value straight to the
// encrypted store; an add-on only ever reads the ones it was granted, and no
// page shows a value again. A key can also be a reference to a password
// manager (1Password, Bitwarden), read each time it is used.
import { Plus } from 'lucide-react';
import { useState } from 'react';
import { ChoiceCard, Dialog, Field, ListRow, Mark, PageHead, RowMenu, Section, Segmented, Status, useAction } from '../../components/Controls';
import { api, useQuery } from '../../lib/api';
import { useUi } from '../../lib/ui';

const day = (iso: string) => new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });

/** Enter or replace one key's value, pasted or as a password manager reference. */
function KeyValue({ value, setValue, from, setFrom }: { value: string; setValue: (v: string) => void; from: 'paste' | 'manager'; setFrom: (f: 'paste' | 'manager') => void }) {
  return (
    <>
      <Segmented label="Where the key comes from" value={from} onChange={setFrom} options={[{ value: 'paste', label: 'Paste the key' }, { value: 'manager', label: 'From a password manager' }]} />
      {from === 'paste'
        ? <Field label="The key"><input className="input" type="password" autoComplete="off" value={value} onChange={(e) => setValue(e.target.value)} /></Field>
        : <Field label="Where it is in your password manager" hint="op://vault/item/field (1Password), bw://item/field or bws://secret-id (Bitwarden). Read each time it is used, so a change there is picked up."><input className="input mono" value={value} onChange={(e) => setValue(e.target.value)} placeholder="op://Private/Cloudflare/token" /></Field>}
    </>
  );
}
const stored = (value: string, from: 'paste' | 'manager') => (from === 'manager' ? `ref:${value.trim()}` : value);

/** Replace or remove one key: its windows. */
function KeyActions({ name, label, reload }: { name: string; label: string; reload: () => void }) {
  const { busy, error, run } = useAction();
  const [replace, setReplace] = useState(false);
  const [remove, setRemove] = useState(false);
  const [value, setValue] = useState('');
  const [from, setFrom] = useState<'paste' | 'manager'>('paste');
  return (
    <>
      <RowMenu label={`More for ${label}`} items={[{ label: 'Replace', run: () => setReplace(true) }, { label: 'Remove', danger: true, run: () => setRemove(true) }]} />
      {replace && (
        <Dialog title={`Replace ${label}`} onClose={() => setReplace(false)} footer={<><button className="btn" onClick={() => setReplace(false)}>Cancel</button><button className="btn primary lg" disabled={busy || !value.trim()} onClick={() => void run(() => api.call('secrets.set', { name, value: stored(value, from) })).then((ok) => ok && (setReplace(false), setValue(''), reload()))}>Save</button></>}>
          <KeyValue value={value} setValue={setValue} from={from} setFrom={setFrom} />
          {error && <div className="error">{error}</div>}
        </Dialog>
      )}
      {remove && (
        <Dialog title={`Remove ${label}?`} onClose={() => setRemove(false)} footer={<><button className="btn" onClick={() => setRemove(false)}>Keep it</button><button className="btn lg danger" disabled={busy} onClick={() => void run(() => api.call('secrets.delete', { name })).then((ok) => ok && (setRemove(false), reload()))}>Remove</button></>}>
          <p style={{ margin: 0 }}>Add-ons that use it stop reaching that service until you add it again.</p>
          {error && <div className="error">{error}</div>}
        </Dialog>
      )}
    </>
  );
}

type Credential = { package: string; id: string; title: string; description?: string; secrets: { name: string; label: string; hint?: string }[] };

/** Connect one of the services a package reads a token for. */
function ConnectDialog({ sections, first, close }: { sections: Credential[]; first: string | null; close: (changed: boolean) => void }) {
  const all = sections.flatMap((c) => c.secrets);
  const [pick, setPick] = useState(first ?? all[0]?.name ?? '');
  const [value, setValue] = useState('');
  const [from, setFrom] = useState<'paste' | 'manager'>('paste');
  const { busy, error, run } = useAction();
  const chosen = all.find((s) => s.name === pick);
  return (
    <Dialog title="Connect code hosting" onClose={() => close(false)} footer={<><button className="btn" onClick={() => close(false)}>Cancel</button><button className="btn primary lg" disabled={busy || !chosen || !value.trim()} onClick={() => void run(() => api.call('secrets.set', { name: pick, value: stored(value, from) })).then((ok) => ok && close(true))}>Connect</button></>}>
      {all.length > 1 && (
        <div className="stack" role="radiogroup" aria-label="Where your code is" style={{ gap: 8 }}>
          {all.map((s) => <ChoiceCard key={s.name} on={s.name === pick} onPick={() => setPick(s.name)} title={s.label} hint={s.hint ?? 'An access token with access to your repositories.'} />)}
        </div>
      )}
      <KeyValue value={value} setValue={setValue} from={from} setFrom={setFrom} />
      <div className="note">Kept encrypted on this computer. Only the add-on that asked for it can read it; agents never see it.</div>
      {error && <div className="error">{error}</div>}
    </Dialog>
  );
}

export function CodeHostingPage() {
  const ui = useUi();
  const list = useQuery(() => api.call('secrets.list'), []);
  const [connect, setConnect] = useState<{ first: string | null } | null>(null);
  const sections = ui.data?.credentials ?? [];
  const have = new Map((list.data ?? []).map((s) => [s.name, s]));
  return (
    <>
      <PageHead title="Code hosting" hint="Where your projects’ code lives online. Connect it once; each project then shows its pull requests and checks." action={<button className="btn primary lg" onClick={() => setConnect({ first: null })}><Plus size={16} aria-hidden />Connect</button>} />
      {list.error && <div className="error">{list.error}</div>}
      {sections.map((c) => (
        <Section key={`${c.package}.${c.id}`} title={c.title} hint={c.description}>
          <div className="list">
            {c.secrets.map((s) => {
              const set = have.get(s.name);
              return (
                <ListRow key={s.name} mark={<Mark text={s.label} />} title={s.label} sub={set ? `Connected ${day(set.updatedAt)}` : s.hint ?? 'Not connected'}>
                  {set ? <Status tone="good">Connected</Status> : <button className="btn" onClick={() => setConnect({ first: s.name })}>Connect</button>}
                  {set && <KeyActions name={s.name} label={s.label} reload={list.reload} />}
                </ListRow>
              );
            })}
          </div>
        </Section>
      ))}
      {connect && <ConnectDialog sections={sections} first={connect.first} close={(changed) => (setConnect(null), changed && list.reload())} />}
    </>
  );
}

export function SavedKeysPage() {
  const ui = useUi();
  const list = useQuery(() => api.call('secrets.list'), []);
  const packages = useQuery(() => api.call('packages.list'), []);
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState('');
  const [value, setValue] = useState('');
  const [from, setFrom] = useState<'paste' | 'manager'>('paste');
  const { busy, error, run } = useAction();
  // AI accounts and code hosting show their own keys; the rest are here
  const claimed = new Set((ui.data?.credentials ?? []).flatMap((c) => c.secrets.map((s) => s.name)));
  const own = list.data?.filter((s) => !s.name.startsWith('provider:') && !claimed.has(s.name)) ?? [];
  const usedBy = (key: string) => (packages.data ?? []).filter((p) => ((p.capabilities as any)?.secrets ?? []).includes(key)).map((p) => p.name);
  const close = () => (setAdding(false), setName(''), setValue(''), setFrom('paste'));
  return (
    <>
      <PageHead title="Saved keys" hint="Passwords and tokens add-ons use to reach other services. Kept encrypted on this computer; each add-on reads only the keys it asked for when you turned it on." action={<button className="btn primary lg" onClick={() => setAdding(true)}><Plus size={16} aria-hidden />Add a key</button>} />
      {list.error && <div className="error">{list.error}</div>}
      <div className="list">
        {own.map((s) => {
          const by = usedBy(s.name);
          return (
            <ListRow key={s.name} title={<span className="mono" style={{ fontWeight: 500 }}>{s.name}</span>} sub={`Added ${day(s.updatedAt)} · ${by.length ? `used by ${by.join(', ')}` : 'not used by any add-on yet'}`}>
              {!by.length && <Status tone="plain">Unused</Status>}
              <KeyActions name={s.name} label={s.name} reload={list.reload} />
            </ListRow>
          );
        })}
        {list.data && !own.length && <div className="list-empty">No keys yet. An add-on that needs one says so when you turn it on.</div>}
      </div>
      <p className="muted" style={{ margin: 0, fontSize: 12.5 }}>A key’s value is never shown again. To change one, choose Replace from its menu.</p>
      {adding && (
        <Dialog title="Add a key" onClose={close} footer={<><button className="btn" onClick={close}>Cancel</button><button className="btn primary lg" disabled={busy || !name.trim() || !value.trim()} onClick={() => void run(() => api.call('secrets.set', { name: name.trim(), value: stored(value, from) })).then((ok) => ok && (close(), list.reload()))}>Save key</button></>}>
          <Field label="Its name" hint="The name the add-on asks for, like github-token. Its page or its “What it may do” list says which.">
            <input className="input mono" value={name} onChange={(e) => setName(e.target.value.toLowerCase().replace(/\s+/g, '-'))} placeholder="cloudflare-token" />
          </Field>
          <KeyValue value={value} setValue={setValue} from={from} setFrom={setFrom} />
          {error && <div className="error">{error}</div>}
        </Dialog>
      )}
    </>
  );
}
