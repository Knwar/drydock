// Where workspaces come from. Onboarding: this machine's workspaces folder,
// chosen once (browsed through the daemon, so it works from anywhere). A new
// workspace then starts fresh (a folder made there), from a repository cloned
// there (picked from your GitHub or Gitea accounts, or any git address), or, less
// often, from a folder already on this computer. Name and description come after
// the source, which can fill them in.
import type { FolderChoice, FolderSuggestion } from '@drydock/sdk';
import { useEffect, useId, useState } from 'react';
import { api, message, useQuery } from '../lib/api';
import { clientFor, useUi } from '../lib/ui';
import { FolderPicker } from './WorkspacesView';

// ── the workspaces folder ──

/** First run: where this machine's workspaces go. Nothing else shows until it is chosen. */
export function Onboarding({ suggested, onDone }: { suggested: string; onDone: () => void }) {
  const [path, setPath] = useState(suggested);
  const [browsing, setBrowsing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = () => (setBusy(true), setError(null), api.call('setup.setProjects', { path: path.trim() }).then(onDone, (e) => setError(message(e))).finally(() => setBusy(false)));
  return (
    <div className="onboard">
      <div className="onboard-card stack">
        <div className="muted" style={{ fontSize: 12, letterSpacing: '.06em', textTransform: 'uppercase' }}>Welcome to Drydock</div>
        <h1 style={{ margin: 0, fontSize: 24 }}>Where should your workspaces live?</h1>
        <p className="muted" style={{ margin: 0 }}>
          Each workspace is a folder: new ones are made here, and repositories you clone go here too, so you never pick a folder again. It is on the computer Drydock runs on, which works the same when you use Drydock from somewhere else.
        </p>
        <label className="stack" style={{ gap: 4 }}>
          <b>Workspaces folder</b>
          <div className="row" style={{ flexWrap: 'nowrap' }}>
            <input className="input mono" style={{ flex: 1 }} value={path} onChange={(e) => setPath(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && path.trim() && save()} aria-label="Workspaces folder" />
            <button className="btn" onClick={() => setBrowsing((b) => !b)}>{browsing ? 'Close' : 'Browse…'}</button>
          </div>
          <span className="muted" style={{ fontSize: 12 }}>Made if it is not there. Workspaces you already have keep their folders. You can change this later in Settings › Storage and backup.</span>
        </label>
        {browsing && <FolderPicker start={path} pickLabel="Use this folder" onPick={(p) => (setPath(p), setBrowsing(false))} />}
        {error && <div className="error">{error}</div>}
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          <button className="btn primary" disabled={busy || !path.trim()} onClick={save}>{busy ? 'Setting up…' : 'Continue'}</button>
        </div>
      </div>
    </div>
  );
}

/** Settings › Storage and backup: the workspaces folder, changeable. */
export function ProjectsFolder() {
  const status = useQuery(() => api.call('setup.status', {}), []);
  const [path, setPath] = useState<string | null>(null);
  const [browsing, setBrowsing] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  useEffect(() => {
    if (status.data && path === null) setPath(status.data.projects ?? status.data.suggested);
  }, [status.data]);
  if (!status.data || path === null) return null;
  const save = () => api.call('setup.setProjects', { path: path.trim() }).then((s) => (setPath(s.projects), setNote('Saved: new workspaces go here.'), status.reload()), (e) => setNote(message(e)));
  return (
    <section className="card stack" style={{ maxWidth: 720 }}>
      <b>Workspaces folder</b>
      <span className="muted" style={{ fontSize: 13 }}>New workspaces get a folder here, and repositories are cloned here. Workspaces you already have keep their folders.</span>
      <div className="row" style={{ flexWrap: 'nowrap' }}>
        <input className="input mono" style={{ flex: 1 }} value={path} onChange={(e) => (setPath(e.target.value), setNote(null))} aria-label="Workspaces folder" />
        <button className="btn" onClick={() => setBrowsing((b) => !b)}>{browsing ? 'Close' : 'Browse…'}</button>
        <button className="btn primary" disabled={!path.trim() || path.trim() === status.data.projects} onClick={save}>Save</button>
      </div>
      {browsing && <FolderPicker start={path} pickLabel="Use this folder" onPick={(p) => (setPath(p), setBrowsing(false))} />}
      {note && <span className="muted" style={{ fontSize: 13 }}>{note}</span>}
    </section>
  );
}

// ── where a new workspace starts from ──

type Mode = 'fresh' | 'clone' | 'existing';
interface Repo {
  name: string;
  fullName: string;
  description: string;
  private: boolean;
  httpUrl: string;
  sshUrl: string;
  updatedAt: string;
}
interface Source {
  id: string;
  label: string;
  ready: boolean;
  reason?: string;
  package: string;
  list: string;
}

/** A repository's name as a workspace's: words, capitalised (punjab-garage → Punjab Garage). */
const titled = (s: string) => s.replace(/[-_.]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()).trim();
const repoNameOf = (url: string) => url.replace(/\/+$/, '').replace(/\.git$/, '').split(/[/:]/).pop() ?? '';
const ago = (iso: string) => {
  const d = Math.round((Date.now() - Date.parse(iso)) / 86_400_000);
  return !iso ? '' : d < 1 ? 'today' : d < 31 ? `${d} d ago` : d < 365 ? `${Math.round(d / 30)} mo ago` : `${Math.round(d / 365)} y ago`;
};

/** The sources packages offer (GitHub, each Gitea server), each with whether it can be used now. */
function useSources(): Source[] | null {
  const ui = useUi();
  const offers = ui.data?.repositories ?? [];
  const q = useQuery(
    async () => (await Promise.all(offers.map(async (o) => ((await clientFor(o.package).call('tools.call', { tool: o.sources, args: {} })).result as Omit<Source, 'package' | 'list'>[]).map((s) => ({ ...s, package: o.package, list: o.list }))))).flat(),
    [offers.map((o) => `${o.package}.${o.sources}`).join(',')],
    ['secrets'],
  );
  return q.data ?? (offers.length ? null : []);
}

/**
 * Where a new workspace starts from, and the folder it gets. The name and
 * description stay the caller's; a repository picked fills them in (until the
 * user types their own).
 */
export function useWorkspaceSource(o: { name: string; setName: (s: string) => void; about: string; setAbout: (s: string) => void; initial?: FolderSuggestion }) {
  const id = useId();
  const init = o.initial;
  const [mode, setMode] = useState<Mode>(init?.mode === 'clone' ? 'clone' : init?.mode === 'existing' && init.path ? 'existing' : 'fresh');
  const [folderName, setFolderName] = useState<string | null>(null);
  const [renaming, setRenaming] = useState(false);
  const [source, setSource] = useState<string>(init?.url ? 'address' : '');
  const [query, setQuery] = useState('');
  const [repo, setRepo] = useState<Repo | null>(null);
  const [address, setAddress] = useState(init?.url ?? '');
  const [over, setOver] = useState<'https' | 'ssh'>(() => {
    try {
      return localStorage.getItem('drydock.cloneOver') === 'ssh' ? 'ssh' : 'https';
    } catch {
      return 'https';
    }
  });
  const [existing, setExisting] = useState<string | null>(init?.mode === 'existing' ? (init.path ?? null) : null);
  const [gitOn, setGitOn] = useState(true);
  const [filled, setFilled] = useState<{ name: string; about: string } | null>(null);
  const sources = useSources();
  const offered = sources?.find((s) => s.id === source) ?? null;
  // the first ready source is the default; a git address otherwise
  useEffect(() => {
    if (mode === 'clone' && !source && sources) setSource(sources.find((s) => s.ready)?.id ?? 'address');
  }, [mode, sources]);
  const repos = useQuery<Repo[] | null>(() => (offered?.ready ? clientFor(offered.package).call('tools.call', { tool: offered.list, args: { source: offered.id, query } }).then((r: { result: unknown }) => r.result as Repo[]) : Promise.resolve(null)), [offered?.id, offered?.ready, query]);
  const url = mode !== 'clone' ? '' : offered ? (repo ? (over === 'ssh' ? repo.sshUrl : repo.httpUrl) : '') : address.trim();
  const planned = useQuery(() => (mode === 'existing' ? Promise.resolve(null) : api.call('workspaces.planFolder', { name: o.name, ...(folderName ? { folderName } : {}), ...(url ? { url } : {}) })), [mode, o.name, folderName, url]).data ?? null;
  const there = useQuery(() => (existing ? api.call('fs.list', { path: existing }) : Promise.resolve(null)), [existing]).data ?? null;

  // a repository fills in the name and description, unless the user typed their own
  const fill = (name: string, about: string) => {
    if (!o.name.trim() || o.name === filled?.name) o.setName(name);
    if (!o.about.trim() || o.about === filled?.about) o.setAbout(about);
    setFilled({ name, about });
  };
  const pick = (r: Repo) => (setRepo(r), fill(titled(r.name), r.description));
  useEffect(() => {
    if (mode === 'clone' && source === 'address' && repoNameOf(address)) fill(titled(repoNameOf(address)), filled?.about ?? '');
  }, [address]);

  const choice: FolderChoice | null =
    mode === 'fresh' ? (planned?.path ? { mode: 'new', ...(folderName ? { folderName } : {}) } : null)
    : mode === 'clone' ? (url && planned?.path ? { mode: 'clone', url, ...(folderName ? { folderName } : {}) } : null)
    : existing && !(there?.repo && there.repo !== existing) ? { mode: 'existing', path: existing } : null;

  const folderLine = mode !== 'existing' && (
    <div className="ws-dest">
      {planned?.path ? (
        <>
          <span className="muted">Folder</span>
          {renaming ? (
            <input className="input mono" autoFocus value={folderName ?? planned.folderName} onChange={(e) => setFolderName(e.target.value || null)} onBlur={() => setRenaming(false)} onKeyDown={(e) => e.key === 'Enter' && setRenaming(false)} aria-label="Folder name" />
          ) : (
            <span className="mono ws-path" title={planned.path}>{planned.path}</span>
          )}
          {!renaming && <button className="btn quiet" onClick={() => setRenaming(true)}>Rename</button>}
        </>
      ) : planned && !planned.projects ? (
        <span className="warn" style={{ margin: 0 }}>Choose where workspaces go first: Settings › Storage and backup.</span>
      ) : null}
    </div>
  );

  const fields = (
    <fieldset className="stack ws-source">
      <legend><b>Start from</b></legend>
      <div className="ws-modes" role="radiogroup" aria-label="Start from">
        {(
          [
            ['fresh', 'Start fresh', 'A new, empty folder. Its PM starts with Kickoff: what you want to build.'],
            ['clone', 'Clone a repository', 'From GitHub, Gitea or any git address. Its PM starts with Discovery: it reads the code first.'],
            ['existing', 'A folder on this computer', 'A project already on the computer Drydock runs on.'],
          ] as const
        ).map(([m, title, text]) => (
          <label key={m} className={`ws-mode-card${mode === m ? ' on' : ''}`}>
            <input type="radio" name={`ws-start-${id}`} checked={mode === m} onChange={() => setMode(m)} />
            <b>{title}</b>
            <span className="muted">{text}</span>
          </label>
        ))}
      </div>

      {mode === 'clone' && (
        <div className="stack" style={{ gap: 8 }}>
          <div className="row">
            <label className="row" style={{ gap: 6 }}>
              <span className="muted">From</span>
              <select className="input" value={source} onChange={(e) => (setSource(e.target.value), setRepo(null))} aria-label="Clone from">
                {(sources ?? []).map((s) => <option key={s.id} value={s.id} disabled={!s.ready}>{s.label}{s.ready ? '' : ' (no token)'}</option>)}
                <option value="address">A git address</option>
              </select>
            </label>
            <label className="row" style={{ gap: 6 }}>
              <span className="muted">Over</span>
              <select className="input" value={over} onChange={(e) => { const v = e.target.value as 'https' | 'ssh'; setOver(v); try { localStorage.setItem('drydock.cloneOver', v); } catch {} }} aria-label="Clone over">
                <option value="https">HTTPS</option>
                <option value="ssh">SSH</option>
              </select>
            </label>
          </div>
          {sources && !sources.some((s) => s.ready) && <span className="muted" style={{ fontSize: 12 }}>To pick from your repositories, add a GitHub or Gitea token under Settings › Code hosting (the git package).</span>}
          {offered ? (
            <div className="ws-repos">
              <input className="input" placeholder={`Search your repositories on ${offered.label}`} value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Search repositories" />
              {repos.error && <div className="error">{repos.error}</div>}
              <div className="ws-repo-list" role="listbox" aria-label="Repositories">
                {repos.data === undefined && !repos.error && <div className="muted" style={{ padding: 8 }}>Loading…</div>}
                {repos.data?.length === 0 && <div className="muted" style={{ padding: 8 }}>None{query ? ` matching “${query}”` : ''}.</div>}
                {repos.data?.map((r) => (
                  <button key={r.fullName} role="option" aria-selected={repo?.fullName === r.fullName} className={`ws-repo${repo?.fullName === r.fullName ? ' on' : ''}`} onClick={() => pick(r)}>
                    <span className="row" style={{ gap: 6 }}><b>{r.fullName}</b>{r.private && <span className="pill">private</span>}<span className="spacer" /><span className="muted" style={{ fontSize: 12 }}>{ago(r.updatedAt)}</span></span>
                    {r.description && <span className="muted" style={{ fontSize: 12 }}>{r.description}</span>}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <label className="stack" style={{ gap: 4 }}>
              <span className="muted">Git address</span>
              <input className="input mono" value={address} onChange={(e) => setAddress(e.target.value)} placeholder="https://github.com/you/app.git, git@git.example.com:team/app.git" aria-label="Git address" />
            </label>
          )}
          <span className="muted" style={{ fontSize: 12 }}>Cloning uses this computer’s own git sign-in: a credential helper for HTTPS, a key for SSH.</span>
        </div>
      )}

      {mode === 'existing' && (
        <div className="stack" style={{ gap: 8 }}>
          {existing ? (
            <div className="row">
              <span className="mono ws-path" title={existing}>{existing}</span>
              <button className="btn quiet" onClick={() => setExisting(null)}>Change</button>
            </div>
          ) : (
            <FolderPicker pickLabel="Use this folder" note="Browsing the computer Drydock runs on." onPick={(p) => (setExisting(p), !o.name.trim() && o.setName(titled(p.split('/').pop() ?? '')))} />
          )}
          {there?.repo && there.repo !== existing && (
            <div className="warn" role="alert">
              This folder is inside the project <span className="mono">{there.repo}</span>. A workspace is usually the whole project.
              <button className="btn primary" style={{ marginLeft: 8 }} onClick={() => setExisting(there.repo)}>Use {there.repo!.split('/').pop()} itself</button>
            </div>
          )}
          {there && !(there.repo && there.repo !== existing) && <span className="muted" style={{ fontSize: 13 }}>{there.empty ? 'Empty: its PM starts with Kickoff.' : 'Has work in it: its PM starts with Discovery, reading it first.'}</span>}
        </div>
      )}

      {folderLine}
      {(mode === 'fresh' || (mode === 'existing' && there && !there.repo)) && (
        <label className="row" style={{ gap: 8, alignItems: 'flex-start' }}>
          <input type="checkbox" checked={gitOn} onChange={(e) => setGitOn(e.target.checked)} style={{ marginTop: 3 }} />
          <span>Track changes with git (agents’ code waits for your review on branches). A remote can be added any time.</span>
        </label>
      )}
    </fieldset>
  );
  return { fields, choice, git: mode === 'clone' ? true : gitOn, mode };
}
