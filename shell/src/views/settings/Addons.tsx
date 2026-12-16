// Settings › Add-ons: everything beyond notes comes from a package. Each is a
// card with a switch; turning one on first shows what it may do (and, the
// first time, asks you to approve it). Turning one off or removing it never
// deletes its data. More come with Drydock, or from a folder or a git URL.
import type { PackageInfo } from '@drydock/sdk';
import { Blocks, Cloud, Rocket, Network, FileText, GitPullRequest, Kanban, Lightbulb, ListChecks, Plus, type LucideIcon } from 'lucide-react';
import { useState } from 'react';
import { Dialog, Field, PageHead, Section, Status, Switch, useAction } from '../../components/Controls';
import { api, useQuery } from '../../lib/api';

/** The names people know them by. */
const NAMES: Record<string, [string, LucideIcon]> = {
  board: ['Task board', Kanban],
  plan: ['Planning', ListChecks],
  ideaboard: ['Idea whiteboard', Lightbulb],
  techspec: ['Technical specs', FileText],
  git: ['Git and GitHub', GitPullRequest],
  deploy: ['Deployments', Cloud],
  'deploy-local': ['Run on this computer', Cloud],
  'deploy-ssh': ['Deploy to your own server', Cloud],
  'deploy-digitalocean': ['Deploy to DigitalOcean', Cloud],
  'deploy-aws': ['Deploy to AWS', Cloud],
  'deploy-gcp': ['Deploy to Google Cloud', Cloud],
  'brief-diagrams': ['Visual brief', Network],
  release: ['Release', Rocket],
};
export const addonName = (name: string) => NAMES[name]?.[0] ?? name;

/** What a package may do, in plain words. */
function Capabilities({ caps }: { caps: any }) {
  if (!caps) return null;
  const list = (xs: string[]) => xs.join(', ');
  const items = [
    caps.collections.read.length > 0 && `Read your ${list(caps.collections.read)}`,
    caps.collections.write.length > 0 && `Change your ${list(caps.collections.write)}`,
    caps.tools.length > 0 && `Give agents these tools: ${list(caps.tools)}`,
    caps.spawnAgents && 'Start agents',
    caps.post && 'Post in your projects’ and tasks’ chats, and wake whoever leads there',
    caps.ask && 'Ask a model a question, with no tools (each run shows under Agents)',
    caps.processes && 'Run commands in your projects’ folders (each one checked first) and show running apps',
    caps.files && 'Keep its own files in each project’s folder (in .drydock/files)',
    caps.push && 'Send your projects’ work online, in projects where you allow it',
    caps.network !== 'none' && `Use the internet (${caps.network})`,
    caps.domains?.length > 0 && `Send requests with its keys to ${list(caps.domains)}`,
    caps.secrets?.length > 0 && `Read these saved keys: ${list(caps.secrets)}`,
    caps.connectors.length > 0 && `Use these connectors: ${list(caps.connectors)}`,
    caps.schedule?.length > 0 && `Run on its own: ${list(caps.schedule)}`,
    caps.unasked?.length > 0 && `Let agents use these without asking you each time: ${list(caps.unasked)}`,
    caps.unaskedInside?.length > 0 && `Let agents use these without asking, inside their own project: ${list(caps.unaskedInside)}`,
  ].filter(Boolean) as string[];
  if (!items.length) return <p className="muted" style={{ margin: 0 }}>Only show its own pages.</p>;
  return <ul style={{ margin: 0, paddingLeft: 18, display: 'flex', flexDirection: 'column', gap: 6 }}>{items.map((x) => <li key={x}>{x}</li>)}</ul>;
}

/** The skills a package gives agents, with what their checks found. */
function PackageSkills({ skills }: { skills: PackageInfo['skills'] }) {
  if (!skills.length) return null;
  return (
    <div className="stack" style={{ gap: 6 }}>
      <b style={{ fontSize: 13 }}>Skills it gives agents</b>
      <ul style={{ margin: 0, paddingLeft: 18 }}>
        {skills.map((s) => (
          <li key={s.dir}>
            <b>{s.name}</b>{s.description ? <span className="muted"> — {s.description}</span> : null}
            {s.blocked ? <div className="error">Keeps it off: {s.blocked}</div> : s.risk !== 'none' || s.spec !== 'pass' ? <div className="muted">Checks found: {[...(s.spec !== 'pass' ? s.specIssues : []), ...s.findings.map((f) => `${f.message} (${f.severity})`)].join('; ')}</div> : <span className="muted"> · checked, nothing found</span>}
          </li>
        ))}
      </ul>
    </div>
  );
}

function AddonCard({ p, reload }: { p: PackageInfo; reload: () => void }) {
  const { busy, error, run, setError } = useAction();
  const [asking, setAsking] = useState(false);
  const [details, setDetails] = useState(false);
  const [remove, setRemove] = useState(false);
  const [also, setAlso] = useState<{ text: string; yes: string; go: () => Promise<unknown> } | null>(null);
  const [name, Icon] = NAMES[p.name] ?? [p.name, Blocks];
  const turnOn = () => run(async () => {
    try {
      await api.call('packages.enable', { name: p.name });
      setAsking(false);
    } catch (e) {
      const needs: string[] | undefined = (e as any)?.data?.needs;
      if (!needs?.length || (e as any)?.data?.missing?.length) throw e;
      setAsking(false);
      setAlso({ text: `${name} needs ${needs.map(addonName).join(', ')}.`, yes: `Turn on ${[...needs.map(addonName), name].join(' and ')}`, go: async () => {
        for (const n of needs) await api.call('packages.enable', { name: n });
        await api.call('packages.enable', { name: p.name });
      } });
    }
  }).then(reload);
  const turnOff = () => run(async () => {
    try {
      await api.call('packages.disable', { name: p.name });
    } catch (e) {
      const dependents: string[] | undefined = (e as any)?.data?.dependents;
      if (!dependents?.length) throw e;
      setAlso({ text: `${dependents.map(addonName).join(', ')} ${dependents.length > 1 ? 'need' : 'needs'} ${name}.`, yes: `Turn off ${[...dependents.map(addonName), name].join(' and ')}`, go: () => api.call('packages.disable', { name: p.name, cascade: true }) });
    }
  }).then(reload);
  const broken = p.enabled && p.error;
  return (
    <div className="addon">
      <div className="addon-top">
        <span className="mark" style={{ background: 'var(--hover)', color: 'var(--text)' }} aria-hidden><Icon size={18} /></span>
        <span className="addon-name">{name}</span>
        <Switch on={p.enabled} disabled={busy} label={`${name}: ${p.enabled ? 'on' : 'off'}`} onChange={(on) => (setError(null), on ? setAsking(true) : void turnOff())} />
      </div>
      <div className="addon-text">{p.description ?? ''}</div>
      {broken && <div className="error" style={{ margin: 0 }}>{p.error}</div>}
      {error && <div className="error" style={{ margin: 0 }}>{error}</div>}
      <div className="addon-foot">
        {broken ? <Status tone="bad">Not running</Status> : p.enabled ? <Status tone="good">On</Status> : <Status tone="plain">Off</Status>}
        <span>{p.name !== name ? `${p.name} ` : ''}{p.version}</span>
        <span className="spacer" />
        <button className="btn quiet" onClick={() => setDetails(true)}>What it may do</button>
        {p.source && <button className="btn quiet" disabled={busy} onClick={() => run(() => api.call('packages.upgrade', { name: p.name })).then(reload)} title={p.source.startsWith('bundled:') ? 'Update to the version that comes with Drydock' : `Update from ${p.source}`}>Update</button>}
        <button className="btn quiet danger" onClick={() => setRemove(true)}>Remove</button>
      </div>
      {asking && (
        <Dialog title={`Turn on ${name}?`} onClose={() => setAsking(false)} footer={<><button className="btn" onClick={() => setAsking(false)}>Not now</button><button className="btn primary lg" disabled={busy} onClick={() => void turnOn()}>{busy ? 'Turning on…' : p.needsApproval ? 'Approve and turn on' : 'Turn on'}</button></>}>
          <span className="muted">Once it’s on, it will be able to:</span>
          <Capabilities caps={p.capabilities} />
          <PackageSkills skills={p.skills} />
          <div className="note">It can’t see your saved keys unless it asks for them above. You can turn it off any time; its data is kept.</div>
          {error && <div className="error">{error}</div>}
        </Dialog>
      )}
      {also && (
        <Dialog title={also.text} onClose={() => setAlso(null)} footer={<><button className="btn" onClick={() => setAlso(null)}>Cancel</button><button className="btn primary lg" disabled={busy} onClick={() => void run(async () => (await also.go(), setAlso(null))).then(reload)}>{also.yes}</button></>}>
          <p style={{ margin: 0 }}>They work together, so they go on and off together.</p>
          {error && <div className="error">{error}</div>}
        </Dialog>
      )}
      {details && (
        <Dialog title={`What ${name} may do`} onClose={() => setDetails(false)} footer={<button className="btn primary lg" onClick={() => setDetails(false)}>Close</button>}>
          <Capabilities caps={p.capabilities} />
          <PackageSkills skills={p.skills} />
          {Object.keys(p.requires).length > 0 && <span className="muted">Needs {Object.keys(p.requires).map(addonName).join(', ')}.</span>}
          {p.dependents.length > 0 && <span className="muted">Needed by {p.dependents.map(addonName).join(', ')}.</span>}
          {p.source && <span className="muted mono" style={{ fontSize: 12 }}>From {p.source}</span>}
        </Dialog>
      )}
      {remove && (
        <Dialog title={`Remove ${name}?`} onClose={() => setRemove(false)} footer={<><button className="btn" onClick={() => setRemove(false)}>Keep it</button><button className="btn lg danger" disabled={busy} onClick={() => void run(() => api.call('packages.uninstall', { name: p.name })).then((ok) => ok && (setRemove(false), reload()))}>Remove</button></>}>
          <p style={{ margin: 0 }}>Its data is kept: install it again and everything is back.</p>
          {error && <div className="error">{error}</div>}
        </Dialog>
      )}
    </div>
  );
}

export function AddonsPage() {
  const list = useQuery(() => api.call('packages.list'), []);
  const available = useQuery(() => api.call('packages.available', {}), []);
  const [installing, setInstalling] = useState(false);
  const [source, setSource] = useState('');
  const { busy, error, run } = useAction();
  const reload = () => (list.reload(), available.reload());
  const install = (from: string) => run(() => api.call('packages.install', { source: from })).then((ok) => ok && (setInstalling(false), setSource(''), reload()));
  return (
    <>
      <PageHead title="Add-ons" hint="Extra features for your projects. Turn on what you need: you’ll see what each one may do before it starts." action={<button className="btn lg" onClick={() => setInstalling(true)}><Plus size={16} aria-hidden />Install from a folder</button>} />
      {list.error && <div className="error">{list.error}</div>}
      <div className="addon-grid">
        {list.data?.map((p) => <AddonCard key={p.name} p={p} reload={reload} />)}
      </div>
      {list.data?.length === 0 && <p className="muted">No add-ons yet.</p>}
      {(available.data?.length ?? 0) > 0 && (
        <Section title="More that come with Drydock" hint="Installed add-ons start off: turning one on shows what it may do.">
          <div className="list">
            {available.data!.map((a) => (
              <div key={a.name} className="list-row">
                <div className="list-text"><div className="list-title">{addonName(a.name)}</div><div className="list-sub">{a.description}</div></div>
                <button className="btn" disabled={busy} onClick={() => void install(`bundled:${a.name}`)}>Install</button>
              </div>
            ))}
          </div>
        </Section>
      )}
      {error && !installing && <div className="error">{error}</div>}
      {installing && (
        <Dialog title="Install an add-on" onClose={() => setInstalling(false)} footer={<><button className="btn" onClick={() => setInstalling(false)}>Cancel</button><button className="btn primary lg" disabled={busy || !source.trim()} onClick={() => void install(source.trim())}>{busy ? 'Installing…' : 'Install'}</button></>}>
          <Field label="Where it is" hint="A folder on this computer, or a git address. It installs turned off: nothing of it runs until you turn it on.">
            <input className="input mono" placeholder="/Users/you/packages/reading-list" value={source} onChange={(e) => setSource(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && source.trim() && void install(source.trim())} />
          </Field>
          {error && <div className="error">{error}</div>}
        </Dialog>
      )}
    </>
  );
}
