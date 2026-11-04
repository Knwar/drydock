// Workspaces, built in: the sidebar section, the list, starting one (a folder
// on disk, a new folder, or a git repository cloned into one), and a
// workspace's page with its modules as tabs (packages place them in the
// workspace.tabs slot) and its overview cards (workspace.overview.cards).
import type { Entity, FolderChoice } from '@drydock/sdk';
import { useEffect, useState, type ReactNode } from 'react';
import { View } from '../components/Catalog';
import { ScopeFeed } from '../components/ScopeFeed';
import { api, message, useQuery } from '../lib/api';
import { go, href } from '../lib/router';
import { inSlot, useUi } from '../lib/ui';

const active = () => api.call('entities.query', { collection: 'workspaces', where: { status: 'active' }, limit: 100 });

export function WorkspacesSection({ route }: { route: string[] }) {
  const list = useQuery(active, [], ['workspaces']);
  const on = (id: string) => (route[0] === 'workspaces' && route[1] === id ? 'on' : undefined);
  return (
    <section>
      <h4>
        <a href={href('workspaces')} style={{ padding: 0, color: 'inherit' }}>Workspaces</a>
        <button title="New workspace" onClick={() => go('workspaces', 'new')}>+</button>
      </h4>
      {list.data?.length === 0 && <div className="empty">None yet</div>}
      {(list.data ?? []).map((w) => <a key={w.id} href={href('workspaces', w.id)} className={on(w.id)}>{String(w.props.name)}</a>)}
    </section>
  );
}

export function WorkspaceList() {
  const all = useQuery(() => api.call('entities.list', { collection: 'workspaces', limit: 500 }), [], ['workspaces']);
  return (
    <div className="page">
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <h1>Workspaces</h1>
        <button className="btn primary" onClick={() => go('workspaces', 'new')}>New workspace</button>
      </div>
      <p className="muted">Each workspace is a folder on this machine. Its board, feed and team live in the folder, under <code>.drydock/</code>, which is never committed to its git.</p>
      {all.error && <div className="error">{all.error}</div>}
      {all.data?.length === 0 && <p className="muted">No workspaces yet. Start one with New workspace.</p>}
      {!!all.data?.length && (
        <table className="grid">
          <thead><tr><th>Name</th><th>Status</th><th>Folder</th><th>Started</th></tr></thead>
          <tbody>
            {all.data.map((w) => (
              <tr key={w.id} className="click" onClick={() => go('workspaces', w.id)}>
                <td>{String(w.props.name)}</td>
                <td>{String(w.props.status)}</td>
                <td className="mono" style={{ fontSize: 12 }}>{w.props.folder ? String(w.props.folder) : <span className="muted">none</span>}</td>
                <td>{String(w.props.started ?? '')}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

// ── picking a folder ──

/** Browse this machine's folders (through the daemon) and choose one. */
export function FolderPicker({ start, onPick, pickLabel, note }: { start?: string; onPick: (path: string) => void; pickLabel: string; note?: string }) {
  const [at, setAt] = useState<string | undefined>(start);
  const dirs = useQuery(() => api.call('fs.list', at ? { path: at } : {}), [at]);
  const [name, setName] = useState('');
  const [typed, setTyped] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const d = dirs.data;
  const mkdir = async () => {
    if (!d || !name.trim()) return;
    try {
      const made = await api.call('fs.mkdir', { path: `${d.path}/${name.trim()}` });
      setName('');
      setAt(made.path);
    } catch (e) {
      setError(message(e));
    }
  };
  return (
    <div className="fp">
      <div className="row fp-bar">
        <button className="btn" disabled={!d?.parent} onClick={() => d?.parent && setAt(d.parent)} aria-label="Up one folder">↑</button>
        <button className="btn" onClick={() => setAt(d?.home)}>Home</button>
        <label htmlFor="fp-path" className="sr-only">Folder path</label>
        <input
          id="fp-path"
          className="input mono fp-path"
          value={typed ?? d?.path ?? ''}
          onChange={(e) => setTyped(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && typed?.trim()) (e.preventDefault(), setAt(typed.trim()), setTyped(null));
          }}
          onBlur={() => setTyped(null)}
          title="Type or paste a path, then press Enter"
        />
      </div>
      {dirs.error && <div className="error">{dirs.error}</div>}
      <div className="fp-list" role="listbox" aria-label="Folders">
        {d?.dirs.length === 0 && <div className="muted" style={{ padding: 8 }}>No folders here.</div>}
        {d?.dirs.map((x) => (
          <button key={x.path} role="option" aria-selected={false} className="fp-item" onClick={() => setAt(x.path)}>
            <span>📁 {x.name}</span>
            <span className="row" style={{ gap: 4 }}>
              {x.workspace && <span className="pill a">workspace</span>}
              {x.git && <span className="pill">git</span>}
            </span>
          </button>
        ))}
      </div>
      <div className="row fp-bar">
        <label htmlFor="fp-new" className="sr-only">New folder name</label>
        <input id="fp-new" className="input" style={{ flex: 1 }} placeholder="New folder here" value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && (e.preventDefault(), void mkdir())} />
        <button className="btn" disabled={!name.trim()} onClick={mkdir}>Make folder</button>
        <span className="spacer" />
        <button className="btn primary" disabled={!d} onClick={() => d && onPick(d.path)}>{pickLabel}</button>
      </div>
      {note && <div className="muted" style={{ fontSize: 12, padding: '0 10px 8px' }}>{note}</div>}
      {error && <div className="error">{error}</div>}
    </div>
  );
}

const slug = (s: string) => s.trim().replace(/[/\\:]+/g, '-').replace(/\s+/g, ' ');
const repoName = (url: string) => url.replace(/\/+$/, '').replace(/\.git$/, '').split(/[/:]/).pop() ?? '';

export function NewWorkspace() {
  const [name, setName] = useState('');
  const [about, setAbout] = useState('');
  const [mode, setMode] = useState<FolderChoice['mode']>('new');
  const [parent, setParent] = useState<string | null>(null);
  const [folderName, setFolderName] = useState('');
  const [existing, setExisting] = useState<string | null>(null);
  const [url, setUrl] = useState('');
  const [gitOn, setGitOn] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);

  // the new folder is named after the workspace (or the repository) until the user names it
  const fname = folderName || (mode === 'clone' ? repoName(url) : slug(name));
  const path = mode === 'existing' ? existing : parent && fname ? `${parent}/${fname}` : null;
  const ready = name.trim() && path && (mode !== 'clone' || url.trim());

  const start = async () => {
    if (!ready) return;
    setBusy(true);
    setError(null);
    try {
      const folder: FolderChoice = mode === 'clone' ? { mode, path: path!, url: url.trim() } : { mode, path: path! };
      const w = await api.call('workspaces.create', { name: name.trim(), ...(about.trim() ? { description: about.trim() } : {}), folder, git: gitOn });
      go('workspaces', w.id);
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="page" style={{ maxWidth: 720 }}>
      <h1>New workspace</h1>
      <p className="muted">A workspace is a folder on this machine. Its board, feed and team live in the folder, under <code>.drydock/</code>.</p>
      <div className="stack" style={{ gap: 14, marginTop: 16 }}>
        <label className="stack" style={{ gap: 4 }}>
          <b>Name</b>
          <input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Punjab Garage" autoFocus />
        </label>
        <label className="stack" style={{ gap: 4 }}>
          <b>What it is</b>
          <textarea className="input" rows={3} value={about} onChange={(e) => setAbout(e.target.value)} placeholder="A booking site for a car garage; a YouTube channel; …" />
        </label>
        <fieldset className="stack ws-folder" style={{ gap: 10 }}>
          <legend><b>Folder</b></legend>
          <div className="row" role="radiogroup" aria-label="Where its folder comes from">
            {(
              [
                ['new', 'A new folder'],
                ['existing', 'A folder on this Mac'],
                ['clone', 'Clone from git'],
              ] as const
            ).map(([m, label]) => (
              <label key={m} className={`ws-mode${mode === m ? ' on' : ''}`}>
                <input type="radio" name="ws-mode" checked={mode === m} onChange={() => (setMode(m), setPicking(false))} /> {label}
              </label>
            ))}
          </div>
          {mode === 'clone' && (
            <label className="stack" style={{ gap: 4 }}>
              <span>Git link</span>
              <input className="input mono" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://github.com/you/app.git or git@github.com:you/app.git" />
              <span className="muted" style={{ fontSize: 12 }}>A private repository uses this Mac’s own git sign-in. Drydock never asks for a token.</span>
            </label>
          )}
          {mode === 'existing' ? (
            <div className="row">
              <span className="mono ws-path">{existing ?? 'No folder chosen'}</span>
              <button className="btn" onClick={() => setPicking(true)}>{existing ? 'Change' : 'Choose folder…'}</button>
            </div>
          ) : (
            <div className="stack" style={{ gap: 6 }}>
              <div className="row">
                <span className="muted" style={{ minWidth: 70 }}>{mode === 'clone' ? 'Clone into' : 'Make it in'}</span>
                <span className="mono ws-path">{parent ?? 'No folder chosen'}</span>
                <button className="btn" onClick={() => setPicking(true)}>{parent ? 'Change' : 'Choose folder…'}</button>
              </div>
              <div className="row">
                <span className="muted" style={{ minWidth: 70 }}>Named</span>
                <input className="input mono" style={{ flex: 1 }} value={fname} onChange={(e) => setFolderName(e.target.value)} aria-label="Folder name" />
              </div>
            </div>
          )}
          {picking && (
            <FolderPicker
              start={(mode === 'existing' ? existing : parent) ?? undefined}
              pickLabel={mode === 'existing' ? 'Use this folder' : mode === 'clone' ? 'Clone into here' : 'Make it in here'}
              note={mode === 'existing' ? 'Open the folder itself, then use it.' : 'Choose the folder it goes in; its own folder is made inside.'}
              onPick={(p) => {
                if (mode === 'existing') setExisting(p);
                else setParent(p);
                setPicking(false);
              }}
            />
          )}
          {path && <div className="muted" style={{ fontSize: 13 }}>Folder: <span className="mono">{path}</span></div>}
          {mode !== 'clone' && (
            <label style={{ display: 'flex', gap: 8, alignItems: 'flex-start' }}>
              <input type="checkbox" checked={gitOn} onChange={(e) => setGitOn(e.target.checked)} style={{ marginTop: 3 }} />
              <span>Track changes with git (needed for agents’ code to wait for your review). You can add a remote any time.</span>
            </label>
          )}
        </fieldset>
        {error && <div className="error">{error}</div>}
        <div className="row">
          <button className="btn primary" disabled={!ready || busy} onClick={start}>{busy ? (mode === 'clone' ? 'Cloning…' : 'Starting…') : 'Start workspace'}</button>
          <button className="btn" onClick={() => history.back()}>Cancel</button>
        </div>
      </div>
    </div>
  );
}

// ── one workspace ──

function FolderPanel({ w }: { w: Entity }) {
  const info = useQuery(() => api.call('workspaces.folder', { id: w.id }), [w.id, String(w.props.folder)]);
  const [remote, setRemote] = useState('');
  const [picking, setPicking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const f = info.data;
  const act = (fn: () => Promise<unknown>) => fn().then(() => (setError(null), info.reload?.()), (e) => setError(message(e)));
  return (
    <div className="card stack">
      <b>Folder</b>
      {f && !f.path && <div className="muted">This workspace has no folder yet. Give it one: its board and feed move into it.</div>}
      {f?.path && (
        <div className="row">
          <span className="mono">{f.path}</span>
          {!f.exists && <span className="pill r">not found</span>}
          {f.exists && f.git && <span className="pill">git{f.branch ? ` · ${f.branch}` : ''}</span>}
          {f.exists && !f.git && <span className="pill">no git</span>}
        </div>
      )}
      {f?.path && !f.exists && <div className="muted">The folder was moved or deleted. Point the workspace at where it is now.</div>}
      {(!f?.path || !f.exists) && (picking ? (
        <FolderPicker pickLabel="Use this folder" onPick={(p) => act(() => api.call('workspaces.setFolder', { id: w.id, path: p })).then(() => setPicking(false))} />
      ) : (
        <div className="row"><button className="btn" onClick={() => setPicking(true)}>{f?.path ? 'Point to its folder…' : 'Choose a folder…'}</button></div>
      ))}
      {f?.exists && (
        <div className="row">
          <span className="muted">Remote</span>
          {f.remote ? <span className="mono">{f.remote}</span> : <span className="muted">none</span>}
          <span className="spacer" />
          <label htmlFor="ws-remote" className="sr-only">Remote git link</label>
          <input id="ws-remote" className="input mono" style={{ width: 260 }} placeholder={f.remote ? 'Change the remote' : 'Add a remote: https://github.com/…'} value={remote} onChange={(e) => setRemote(e.target.value)} />
          <button className="btn" disabled={!remote.trim()} onClick={() => act(async () => { await api.call('workspaces.setRemote', { id: w.id, url: remote.trim() }); setRemote(''); })}>{f.remote ? 'Change' : 'Add'}</button>
        </div>
      )}
      {error && <div className="error">{error}</div>}
    </div>
  );
}

export function WorkspacePage({ id }: { id: string }) {
  const w = useQuery(() => api.call('entities.get', { collection: 'workspaces', id }), [id], ['workspaces']);
  const ui = useUi();
  const [tab, setTab] = useState('overview');
  const [error, setError] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  useEffect(() => setTab('overview'), [id]);
  if (w.error) return <div className="page error">{w.error}</div>;
  if (w.data === null) return <div className="page muted">There is no such workspace.</div>;
  if (!w.data) return <div className="page muted">Loading…</div>;
  const ws = w.data;
  const context = { workspace: id };
  const placed = inSlot(ui.data, 'workspace.tabs');
  const tabs: { key: string; label: string; render: () => ReactNode }[] = [
    {
      key: 'overview',
      label: 'Overview',
      render: () => (
        <div className="stack">
          <FolderPanel w={ws} />
          {inSlot(ui.data, 'workspace.overview.cards').map((p) => <View key={`${p.package}:${p.id}`} pkg={p.package} view={p.view!} context={context} />)}
          {ws.props.status !== 'archived' && (
            <div className="row">
              {asking && <span className="muted">Archive {String(ws.props.name)}?</span>}
              <button className="btn danger" onClick={() => (asking ? api.call('workspaces.archive', { id }).then(() => setAsking(false), (e) => (setError(message(e)), setAsking(false))) : setAsking(true))}>{asking ? 'Yes, archive' : 'Archive workspace'}</button>
              {asking && <button className="btn" onClick={() => setAsking(false)}>Cancel</button>}
            </div>
          )}
          {error && <div className="error">{error}</div>}
        </div>
      ),
    },
    { key: 'activity', label: 'Activity', render: () => <ScopeFeed scope={`workspaces/${id}`} /> },
    ...placed.map((p) => ({ key: `${p.package}:${p.id}`, label: p.label ?? p.id, render: () => <View pkg={p.package} view={p.view!} context={context} /> })),
  ];
  const current = tabs.find((t) => t.key === tab) ?? tabs[0];
  return (
    <div className="page pkg">
      <div className="row">
        <h1>{String(ws.props.name)}</h1>
        <span className="muted">{String(ws.props.status)}</span>
      </div>
      {ws.props.description ? <p className="muted" style={{ margin: 0, whiteSpace: 'pre-wrap' }}>{String(ws.props.description)}</p> : null}
      <div className="tabs" role="tablist">
        {tabs.map((t) => (
          <button key={t.key} role="tab" aria-selected={t === current} className={t === current ? 'on' : undefined} onClick={() => setTab(t.key)}>{t.label}</button>
        ))}
      </div>
      <div className="tab-body">{current.render()}</div>
    </div>
  );
}

/** A workspace in a feed: its name, status, what it is, and what its modules show on its overview. */
export function WorkspaceCard({ id }: { id: string }) {
  const w = useQuery(() => api.call('entities.get', { collection: 'workspaces', id }), [id], ['workspaces']).data;
  const ui = useUi();
  if (!w) return <article className="card hm-card muted">{w === null ? 'That workspace is gone.' : 'Loading…'}</article>;
  return (
    <article className="card hm-card stack" aria-label={`Workspace ${String(w.props.name)}`}>
      <div className="row"><a href={href('workspaces', id)}><b>{String(w.props.name)}</b></a><span className="muted">{String(w.props.status)}</span></div>
      {w.props.description ? <div className="muted">{String(w.props.description)}</div> : null}
      {inSlot(ui.data, 'workspace.overview.cards').map((p) => <View key={`${p.package}:${p.id}`} pkg={p.package} view={p.view!} context={{ workspace: id }} />)}
    </article>
  );
}
