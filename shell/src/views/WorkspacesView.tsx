// Workspaces, built in: the sidebar section, the list, starting one (a folder
// on disk, a new folder, or a git repository cloned into one), and a
// workspace's page: its chat with its PM (Home's layout, with the phase, the
// Brief, the team and the verticals beside it), the Brief, its modules as tabs
// (packages place them in the workspace.tabs slot) and its overview
// (workspace.overview.cards). Also the cards the PM posts: the Brief, the
// proposed team, a proposed vertical.
import { GlossaryLink } from '../components/Term';
import { accessWords, type Entity, type FolderChoice, type FolderSuggestion, type MemberCard, type Post, type ScopeInfo, type WorkspaceState } from '@drydock/sdk';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { View } from '../components/Catalog';
import { Markdown } from '../components/Markdown';
import { Composer, Older, PostView, Sheet } from './HomeView';
import { api, message, useQuery } from '../lib/api';
import { useFeed } from '../lib/feed';
import { LiveReplies, useLiveRuns } from '../components/LiveReply';
import { ChatModes, Conversation, useChatMode } from '../components/Conversation';
import { go, href } from '../lib/router';
import { clientFor, inSlot, useUi, type Item, type Ui } from '../lib/ui';
import { setPendingWorkspace, takePendingWorkspace } from '../lib/pending';
import { ChevronDown, ChevronRight, Code2, Gauge, FileText, FolderTree, LayoutGrid, Lightbulb, ListChecks, MessageSquare, ScrollText, Settings, SquareKanban, Rocket } from 'lucide-react';
import { fill } from '../lib/template';
import { CodeSettings, WorkspaceCode } from './WorkspaceCode';
import { useWorkspaceSource } from './WorkspaceStart';
import { WorkspaceOverview } from './WorkspaceOverview';
import { WorkspaceDocs } from './WorkspaceDocs';
import { Workbench } from './WorkspaceWorkbench';

const active = () => api.call('entities.query', { collection: 'workspaces', where: { status: 'active' }, limit: 100 });

const LAST = 'drydock.workspace';
/** The workspace you were last in: the rail's Workspaces opens it, and a package page (a spec, a card) keeps its sidebar. */
export function lastWorkspace(): string | null {
  try {
    return localStorage.getItem(LAST);
  } catch {
    return null;
  }
}

/** A workspace's five places, in order; then what packages add. Its settings are the gear beside its name. */
const CORE: Record<string, string> = { overview: 'Overview', chat: 'Chat', 'board.board': 'Board', code: 'Code', docs: 'Docs' };
/** The place a package's page names (its manifest's place) as the key of that place. */
const PLACE_KEY: Record<string, string> = { board: 'board.board', docs: 'docs', code: 'code' };
/** Where Plan's and Tech spec's pages go in their versions from before manifests named a place (until they are upgraded). */
const BEFORE_PLACE: Record<string, 'board' | 'docs'> = { 'plan.plan': 'board', 'techspec.specs': 'docs' };
/** Packages' pages that belong to a place (a view of Board, a document in Docs, a panel in Code), and the views each place switches between. */
export function placesOf(placed: Item[]) {
  const viewOf: Record<string, string> = {};
  const placeOf = (p: Item) => p.place ?? BEFORE_PLACE[`${p.package}.${p.id}`];
  for (const p of placed) if (placeOf(p) && PLACE_KEY[placeOf(p)!]) viewOf[`${p.package}.${p.id}`] = PLACE_KEY[placeOf(p)!];
  const onBoard = placed.filter((p) => placeOf(p) === 'board');
  const views: Record<string, { key: string; label: string }[]> = onBoard.length ? { 'board.board': [{ key: 'board.board', label: 'Board' }, ...onBoard.map((p) => ({ key: `${p.package}.${p.id}`, label: p.package === 'plan' && p.label === 'Plan' ? 'Roadmap' : (p.label ?? p.id) }))] } : {};
  return { viewOf, views };
}

/** Workspaces as a tree: the one you are in (or were last in) open with its places, the others folded; a caret opens or folds any. */
export function WorkspacesTree({ route }: { route: string[] }) {
  const list = useQuery(active, [], ['workspaces']);
  const inRoute = route[0] === 'workspaces' && route[1] && route[1] !== 'new' ? route[1] : null;
  useEffect(() => {
    if (!inRoute) return;
    try {
      localStorage.setItem(LAST, inRoute);
    } catch {
      /* a convenience only */
    }
  }, [inRoute]);
  const here = inRoute ?? lastWorkspace();
  const [toggled, setToggled] = useState<Record<string, boolean>>({});
  const isOpen = (id: string) => toggled[id] ?? id === here;
  return (
    <section>
      <h4>
        <a href={href('workspaces')} style={{ padding: 0, color: 'inherit' }}>Workspaces</a>
        <button title="New workspace" aria-label="New workspace" onClick={() => go('workspaces', 'new')}>+</button>
      </h4>
      {list.data?.length === 0 && <div className="empty">None yet</div>}
      {(list.data ?? []).map((w) => {
        const open = isOpen(w.id);
        const name = String(w.props.name);
        return (
          <div key={w.id}>
            <div className={`ws-node${w.id === inRoute ? ' here' : ''}`}>
              <button className="ws-caret" aria-expanded={open} aria-label={`${open ? 'Fold' : 'Open'} ${name}`} onClick={() => setToggled((t) => ({ ...t, [w.id]: !open }))}>{open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}</button>
              <a href={href('workspaces', w.id)}>{name}</a>
              <a className={`ws-gear${route[2] === 'settings' && w.id === inRoute ? ' on' : ''}`} href={href('workspaces', w.id, 'settings')} title={`${name}: settings`} aria-label={`${name}: settings`}><Settings size={13} aria-hidden /></a>
              <span className={`ws-phase ${w.props.phase === 'active' ? 'g' : 'a'}`}>{(PHASE[String(w.props.phase ?? 'kickoff')] ?? PHASE.kickoff)[0]}</span>
            </div>
            {open && <div className="ws-sub"><WorkspacePlaces ws={w} section={w.id === inRoute ? (route[2] ?? 'overview') : null} /></div>}
          </div>
        );
      })}
    </section>
  );
}

function WorkspacePlaces({ ws, section }: { ws: Entity; section: string | null }) {
  const ui = useUi();
  const sections = useWorkspaceSections(ws.id);
  const activity = useQuery(() => api.call('workspaces.activity', { id: ws.id }), [ws.id], ['sessions', 'posts', 'cards', 'changesets', 'specs', 'workspaces']);
  const cards = useQuery(() => api.call('entities.query', { collection: 'cards', where: { workspace: ws.id }, limit: 1000 }).catch(() => [] as Entity[]), [ws.id], ['cards']);
  const unread = useUnread(ws.id, section === 'chat');
  const working = activity.data?.working.length ?? 0;
  const forYou = activity.data?.items.filter((i) => i.waiting === 'you') ?? [];
  const reviews = forYou.filter((i) => i.href?.startsWith('pr/')).length;
  const done = (cards.data ?? []).filter((c) => c.props.lane === 'done').length;
  const review = (cards.data ?? []).filter((c) => c.props.lane === 'in_review').length;
  // what waits on you: everything on Overview; posts you have not seen on Chat; reviews on Code
  const badge: Record<string, [number, string]> = { overview: [forYou.length, 'Waiting on you'], chat: [unread, 'New since you last opened it'], code: [reviews, 'Reviews waiting on you'] };
  const note: Record<string, ReactNode> = {
    chat: working ? <><span className="dot-live" aria-hidden /> {working} working</> : null,
    'board.board': cards.data?.length ? `${done}/${cards.data.length}` : null,
    code: review && !reviews ? `${review} in review` : null,
  };
  const tabs = inSlot(ui.data, 'workspace.tabs');
  const { viewOf } = placesOf(tabs);
  const core = Object.keys(CORE).filter((k) => sections.some((t) => t.key === k));
  // packages' places of their own among the main ones (Deploy), after Code
  const main = new Set(tabs.filter((t) => t.place === 'main').map((t) => `${t.package}.${t.id}`));
  const mains = sections.filter((t) => main.has(t.key));
  const more = sections.filter((t) => !(t.key in CORE) && !(t.key in viewOf) && !main.has(t.key) && t.key !== 'settings');
  const lit = section && viewOf[section] && core.includes(viewOf[section]) ? viewOf[section] : section;
  const place = (key: string, label: string) => {
    const Icon = SECTION_ICON[key] ?? LayoutGrid;
    return (
      <a key={key} href={href('workspaces', ws.id, ...(key === 'overview' ? [] : [key]))} className={lit === key ? 'on' : undefined} aria-current={lit === key ? 'page' : undefined}>
        <Icon size={15} aria-hidden /> <span className="place-label">{label}</span>
        {note[key] && <span className="muted place-note">{note[key]}</span>}
        {badge[key]?.[0] > 0 && <span className="pill a place-note" title={badge[key][1]}>{badge[key][0]}</span>}
      </a>
    );
  };
  return (
    <>
      <section className="places">
        {core.map((k) => place(k, CORE[k]))}
        {mains.map((t) => place(t.key, t.label))}
      </section>
      {more.length > 0 && (
        <section className="places">
          <h4 className="places-h">From packages</h4>
          {more.map((t) => place(t.key, t.label))}
        </section>
      )}
    </>
  );
}

/** How many posts in a workspace's chat came since you last opened it (kept in this browser); opening it reads them. */
function useUnread(wsId: string, reading: boolean): number {
  const posts = useQuery(() => api.call('home.feed', { scope: `workspaces/${wsId}`, limit: 100 }).catch(() => []), [wsId], ['posts']).data ?? [];
  const key = `drydock.chat.seen.${wsId}`;
  const read = () => {
    try {
      return localStorage.getItem(key);
    } catch {
      return null;
    }
  };
  const [seen, setSeen] = useState(read);
  const latest = posts.at(-1)?.at ?? '';
  useEffect(() => {
    // the first time (or while reading it), what is there counts as seen
    if (!latest || (!reading && seen !== null) || latest <= (seen ?? '')) return;
    try {
      localStorage.setItem(key, latest);
    } catch {
      /* a convenience only */
    }
    setSeen(latest);
  }, [reading, latest, seen, key]);
  return reading ? 0 : posts.filter((p) => p.author !== 'user' && p.at > (seen ?? latest)).length;
}

const SECTION_ICON: Record<string, typeof LayoutGrid> = { overview: Gauge, docs: FileText, chat: MessageSquare, brief: FileText, files: FolderTree, code: Code2, 'board.board': SquareKanban, 'plan.plan': ListChecks, 'techspec.specs': ScrollText, settings: Settings, 'ideaboard.workspace-ideas': Lightbulb, 'deploy.deploy': Rocket };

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

export function NewWorkspace() {
  // a package may have asked for this workspace (an idea moved to a new one): its draft fills the form
  const [from] = useState(takePendingWorkspace);
  const [name, setName] = useState(from?.draft.name ?? '');
  const [about, setAbout] = useState(from?.draft.description ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const folder = useWorkspaceSource({ name, setName, about, setAbout });
  const ready = name.trim() && folder.choice;

  const start = async () => {
    if (!ready) return;
    setBusy(true);
    setError(null);
    try {
      const w = await api.call('workspaces.create', { name: name.trim(), ...(about.trim() ? { description: about.trim() } : {}), folder: folder.choice!, git: folder.git, ...(from?.draft.context ? { context: from.draft.context } : {}) });
      if (from?.then) await clientFor(from.pkg).call('tools.call', { tool: from.then.tool, args: { ...from.then.args, workspace: w.id } });
      setPendingWorkspace(null);
      go('workspaces', w.id);
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="page" style={{ maxWidth: 760 }}>
      <h1>New workspace</h1>
      <p className="muted">A workspace is a project with its own folder, board, feed and team. Its records live in the folder, under <code>.drydock/</code>.</p>
      {from?.draft.context && <div className="card" style={{ padding: '10px 14px' }}>Started from <b>{from.draft.name}</b>: its PM gets what was decided on the board, drafts the Brief from it, and plans its phases once you approve the Brief.</div>}
      <div className="stack" style={{ gap: 18, marginTop: 16 }}>
        {folder.fields}
        <fieldset className="stack ws-source" style={{ gap: 12 }}>
          <legend><b>About it</b></legend>
          <label className="stack" style={{ gap: 4 }}>
            <span>Name</span>
            <input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder={folder.mode === 'clone' ? 'From the repository, or your own' : 'e.g. Punjab Garage'} autoFocus />
          </label>
          <label className="stack" style={{ gap: 4 }}>
            <span>What it is <span className="muted">(optional)</span></span>
            <textarea className="input" rows={3} value={about} onChange={(e) => setAbout(e.target.value)} placeholder="A booking site for a car garage; a YouTube channel; …" />
            <span className="muted" style={{ fontSize: 12 }}>A line or two gives its PM a head start. Leave it empty and the PM asks you.</span>
          </label>
        </fieldset>
        {error && <div className="error">{error}</div>}
        <div className="row">
          <button className="btn primary" disabled={!ready || busy} onClick={start}>{busy ? (folder.mode === 'clone' ? 'Cloning…' : 'Starting…') : 'Start workspace'}</button>
          <button className="btn" onClick={() => history.back()}>Cancel</button>
        </div>
      </div>
    </div>
  );
}

/** The main agent suggests a workspace: the user fills it in and starts it, or turns it down. */
export function WorkspaceProposalCard({ post }: { post: Post }) {
  const data = (post.card?.data ?? {}) as { name: string; description?: string; folder?: FolderSuggestion; context?: string; status: string; workspace?: string };
  const [name, setName] = useState(data.name);
  const [about, setAbout] = useState(data.description ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const folder = useWorkspaceSource({ name, setName, about, setAbout, initial: data.folder });
  if (data.status !== 'proposed') {
    return (
      <article className="card hm-card" aria-label="Proposed workspace">
        <div className="row"><span className={`pill ${data.status === 'started' ? 'g' : ''}`}>{data.status === 'started' ? 'Workspace started' : 'Not started'}</span><b>{data.name}</b>{data.workspace && <a href={href('workspaces', data.workspace)}>Open it</a>}</div>
      </article>
    );
  }
  const start = async () => {
    if (!name.trim() || !folder.choice) return;
    setBusy(true);
    setError(null);
    try {
      const w = await api.call('workspaces.startProposed', { post: post.id, name: name.trim(), ...(about.trim() ? { description: about.trim() } : {}), folder: folder.choice, git: folder.git });
      go('workspaces', w.id);
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <article className="card hm-card hm-wait stack" aria-label="Proposed workspace" style={{ gap: 10 }}>
      <div className="row"><span className="pill a">New workspace?</span><b>{post.authorName}</b><span className="muted" style={{ fontSize: 13 }}>suggests starting one. Nothing is made until you start it.</span></div>
      <label className="stack" style={{ gap: 4 }}>
        <b>Name</b>
        <input className="input" value={name} onChange={(e) => setName(e.target.value)} />
      </label>
      <label className="stack" style={{ gap: 4 }}>
        <b>What it is</b>
        <textarea className="input" rows={2} value={about} onChange={(e) => setAbout(e.target.value)} />
      </label>
      {folder.fields}
      {data.context && (
        <details>
          <summary className="muted" style={{ fontSize: 13 }}>What its PM will be told from this conversation</summary>
          <div className="muted" style={{ whiteSpace: 'pre-wrap', fontSize: 13, marginTop: 4 }}>{data.context}</div>
        </details>
      )}
      {error && <div className="error">{error}</div>}
      <div className="row" style={{ justifyContent: 'flex-end' }}>
        <button className="btn" disabled={busy} onClick={() => api.call('workspaces.declineProposed', { post: post.id }).catch((e) => setError(message(e)))}>Not now</button>
        <button className="btn primary" disabled={busy || !name.trim() || !folder.choice} onClick={start}>{busy ? 'Starting…' : 'Start workspace'}</button>
      </div>
    </article>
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
        <FolderPicker pickLabel="Use this folder" note="Browsing the computer Drydock runs on." onPick={(p) => act(() => api.call('workspaces.setFolder', { id: w.id, path: p })).then(() => setPicking(false))} />
      ) : (
        <div className="row">
          <button
            className="btn"
            onClick={() => setPicking(true)}
          >
            {f?.path ? 'Point to its folder…' : 'Choose a folder…'}
          </button>
        </div>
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

const PHASE: Record<string, [string, string]> = {
  kickoff: ['Kickoff', 'The PM is gathering the requirements. It ends when you approve the Brief.'],
  discovery: ['Discovery', 'The PM is reading the folder to understand it. It ends when you approve the Brief.'],
  active: ['Under way', 'The Brief is approved. The PM keeps it current and builds the team as the work grows.'],
};

/** A workspace: its chat with the PM (Home's layout), the Brief, its modules as tabs (workspace.tabs), and its overview. */
/** A workspace's sections, in the order the sidebar lists them: Chat, Brief, Files, Code, what packages add (Board, Plan), Settings. A package's section with a `list` shows only while it lists something there (a workspace's ideas). */
export function useWorkspaceSections(wsId: string): { key: string; label: string }[] {
  const ui = useUi();
  const placed = inSlot(ui.data, 'workspace.tabs');
  const listed = placed.filter((p) => p.list);
  const watch = [...new Set(listed.map((p) => String((p.list!.data.params as { collection?: string }).collection ?? '')).filter(Boolean))];
  const counts = useQuery(
    () => Promise.all(listed.map((p) => clientFor(p.package).call(p.list!.data.method as 'entities.query', fill(p.list!.data.params, { workspace: wsId }) as never).then((r: unknown) => (Array.isArray(r) ? r.length : 0), () => 0))),
    [wsId, listed.map((p) => `${p.package}.${p.id}`).join(',')],
    watch,
  );
  const shown = placed.filter((p) => !p.list || (counts.data?.[listed.indexOf(p)] ?? 0) > 0);
  return [
    { key: 'overview', label: 'Overview' },
    { key: 'chat', label: 'Chat' },
    { key: 'docs', label: 'Docs' },
    { key: 'code', label: 'Code' },
    ...shown.map((p) => ({ key: `${p.package}.${p.id}`, label: p.label ?? p.id })),
    { key: 'settings', label: 'Settings' },
  ];
}

export function WorkspacePage({ id, tab = 'overview', open }: { id: string; tab?: string; open?: string }) {
  const w = useQuery(() => api.call('entities.get', { collection: 'workspaces', id }), [id], ['workspaces']);
  const ui = useUi();
  const listedSections = useWorkspaceSections(id);
  // old addresses: Files opens Code, with the file; the Brief opens in Docs; the Inbox and Team are on Overview (an Inbox item opens there)
  useEffect(() => {
    if (tab === 'files') go('workspaces', id, 'code', ...(open ? [`f:${open}`] : []));
    if (tab === 'brief') go('workspaces', id, 'docs', 'brief');
    // the checks item's address: chosen on Overview, beside the list
    if (tab === 'checks') go('workspaces', id, 'overview', `workspaces/${id}/checks`);
    if (tab === 'inbox' || tab === 'team') go('workspaces', id, ...(tab === 'inbox' && open ? ['overview', open] : []));
  }, [tab, open, id]);
  if (tab === 'files' || tab === 'brief' || tab === 'inbox' || tab === 'team' || tab === 'checks') return null;
  if (w.error) return <div className="page error">{w.error}</div>;
  if (w.data === null) return <div className="page muted">There is no such workspace.</div>;
  if (!w.data) return <div className="page muted">Loading…</div>;
  const ws = w.data;
  const placed = inSlot(ui.data, 'workspace.tabs');
  const { viewOf, views: placeViews } = placesOf(placed);
  // a listed section opened directly (its address) still opens, though the sidebar hides it while it is empty
  const sections = listedSections;
  const asked = tab;
  const direct = placed.find((p) => `${p.package}.${p.id}` === asked);
  const current = sections.find((t) => t.key === asked) ?? (direct ? { key: asked, label: direct.label ?? direct.id } : sections[0]);
  const phase = PHASE[String(ws.props.phase ?? 'kickoff')] ?? PHASE.kickoff;
  const header = (
    <header className="ws-head">
      <div className="row" style={{ gap: 10 }}>
        <h1 style={{ margin: 0, fontSize: 20 }}>
          <a href={href('workspaces', id)} style={{ color: 'inherit', textDecoration: 'none' }}>{String(ws.props.name)}</a>
          {current.key !== 'overview' && <span className="ws-crumb"> / {viewOf[current.key] ? CORE[viewOf[current.key]] ?? current.label : current.key === 'settings' ? 'Workspace settings' : current.label}</span>}
        </h1>
        <a className={`btn quiet ws-head-gear${current.key === 'settings' ? ' on' : ''}`} href={href('workspaces', id, 'settings')} title="Workspace settings" aria-label="Workspace settings"><Settings size={15} aria-hidden /></a>
        <span className={`pill ${ws.props.phase === 'active' ? 'g' : 'a'}`} title={phase[1]}>{phase[0]}</span>
        {ws.props.status !== 'active' && <span className="muted">{String(ws.props.status)}</span>}
        <AutoSwitch ws={ws} />
      </div>
      {current.key === 'overview' && ws.props.description ? <div className="muted ws-desc">{String(ws.props.description)}</div> : null}
    </header>
  );
  const slotted = placed.find((p) => `${p.package}.${p.id}` === current.key);
  let body: ReactNode = null;
  if (current.key === 'overview') body = <WorkspaceOverview ws={ws} pick={open} />;
  else if (current.key === 'docs') body = <WorkspaceDocs ws={ws} pick={open} />;
  else if (current.key === 'code') body = <WorkspaceCode id={id} open={open} />;
  else if (slotted) body = <View pkg={slotted.package} view={slotted.view!} context={{ workspace: id }} />;
  // a place with more than one view (Board and its Roadmap): switch between them above it
  const views = (placeViews[viewOf[current.key] ?? current.key] ?? []).filter((v) => sections.some((t) => t.key === v.key));
  if (body && views.length > 1) {
    body = (
      <>
        <div className="view-switch" role="tablist" aria-label="View">
          {views.map((v) => <a key={v.key} role="tab" aria-selected={v.key === current.key} href={href('workspaces', id, v.key)}>{v.label}</a>)}
        </div>
        {body}
      </>
    );
  }
  else if (current.key === 'settings') body = <WorkspaceSettings ws={ws} />;
  return <WorkspaceFrame ws={ws} header={header} body={body} flush={['code', 'overview', 'docs'].includes(current.key)} open={current.key === 'chat' ? open : undefined} />;
}

function WorkspaceSettings({ ws }: { ws: Entity }) {
  const ui = useUi();
  const [error, setError] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  const [name, setName] = useState(String(ws.props.name));
  const [description, setDescription] = useState(String(ws.props.description ?? ''));
  const [saved, setSaved] = useState(false);
  const changed = name.trim() !== String(ws.props.name) || description.trim() !== String(ws.props.description ?? '');
  const save = () =>
    api.call('workspaces.update', { id: ws.id, name: name.trim(), description: description.trim() }).then(
      () => (setError(null), setSaved(true)),
      (e) => setError(message(e)),
    );
  // packages' settings sections (workspace.settings, and its old name)
  // (Board's summary used the old name before Board 0.11; it is not a setting)
  const placed = [...inSlot(ui.data, 'workspace.settings'), ...inSlot(ui.data, 'workspace.overview.cards').filter((p) => p.package !== 'board')];
  // a package's settings go with what they are about: git's with Code, the rest with how work gets done
  const codeFrom = (p: { package: string }) => p.package === 'git';
  const groups: { id: string; title: string; about: string; body: ReactNode }[] = [
    {
      id: 'workspace',
      title: 'Workspace',
      about: 'Its name, what it is, and the folder it lives in.',
      body: (
        <>
          <section className="card stack">
            <b>General</b>
            <label className="stack" style={{ gap: 4 }}>
              <span className="muted">Name</span>
              <input className="input" value={name} onChange={(e) => (setName(e.target.value), setSaved(false))} />
            </label>
            <label className="stack" style={{ gap: 4 }}>
              <span className="muted">What it is: the PM and the team read this</span>
              <textarea className="input" rows={3} value={description} onChange={(e) => (setDescription(e.target.value), setSaved(false))} />
            </label>
            <div className="row">
              <button className="btn primary" disabled={!changed || !name.trim()} onClick={save}>Save</button>
              {saved && !changed && <span className="muted">Saved</span>}
            </div>
          </section>
          <FolderPanel w={ws} />
        </>
      ),
    },
    {
      id: 'work',
      title: 'How work gets done',
      about: 'What agents may do here without asking you, and the rules they follow from the packages that run the work.',
      body: (
        <>
          <GuardSettings ws={ws} />
          <SandboxSettings ws={ws} />
          <FlutterSettings ws={ws} />
          {placed.filter((p) => !codeFrom(p)).map((p) => <View key={`${p.package}:${p.id}`} pkg={p.package} view={p.view!} context={{ workspace: ws.id }} />)}
        </>
      ),
    },
    {
      id: 'code',
      title: 'Code',
      about: 'Where approved work lands, the checks each version runs before it reaches you, and pull requests.',
      body: (
        <>
          <CodeSettings id={ws.id} />
          <DeviceSettings ws={ws} />
          {placed.filter(codeFrom).map((p) => <View key={`${p.package}:${p.id}`} pkg={p.package} view={p.view!} context={{ workspace: ws.id }} />)}
        </>
      ),
    },
    {
      id: 'danger',
      title: 'Danger zone',
      about: 'Archiving and removing. Neither touches the files in its folder.',
      body: (
        <section className="card stack">
          <b>{ws.props.status === 'archived' ? 'Remove' : 'Archive'}</b>
          {ws.props.status !== 'archived' && (
            <div className="row">
              <span className="muted" style={{ flex: 1 }}>{asking ? `Archive ${String(ws.props.name)}?` : 'An archived workspace leaves the sidebar; nothing in its folder changes.'}</span>
              <button className="btn danger" onClick={() => (asking ? api.call('workspaces.archive', { id: ws.id }).then(() => setAsking(false), (e) => (setError(message(e)), setAsking(false))) : setAsking(true))}>{asking ? 'Yes, archive' : 'Archive workspace'}</button>
              {asking && <button className="btn" onClick={() => setAsking(false)}>Cancel</button>}
            </div>
          )}
          {ws.props.status === 'archived' && (
            <div className="row">
              <span className="muted" style={{ flex: 1 }}>{asking ? `Remove ${String(ws.props.name)} from Drydock? Its PM and team go; its folder stays on disk, and you can open it again.` : 'Remove it from Drydock. Its folder stays on disk.'}</span>
              <button className="btn danger" onClick={() => (asking ? api.call('workspaces.remove', { id: ws.id }).then(() => go('workspaces'), (e) => (setError(message(e)), setAsking(false))) : setAsking(true))}>{asking ? 'Yes, remove it' : 'Remove from Drydock'}</button>
              {asking && <button className="btn" onClick={() => setAsking(false)}>Cancel</button>}
            </div>
          )}
        </section>
      ),
    },
  ];
  return (
    <div className="set">
      <nav className="set-index" aria-label="Settings sections">
        {groups.map((g) => <button key={g.id} className={g.id === 'danger' ? 'danger' : undefined} onClick={() => document.getElementById(`set-${g.id}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' })}>{g.title}</button>)}
      </nav>
      <div className="set-body">
        {error && <div className="error">{error}</div>}
        {groups.map((g) => (
          <section key={g.id} id={`set-${g.id}`} className="set-group" aria-labelledby={`set-h-${g.id}`}>
            <h2 id={`set-h-${g.id}`}>{g.title}</h2>
            <p className="muted set-about">{g.about}</p>
            <div className="stack">{g.body}</div>
          </section>
        ))}
      </div>
    </div>
  );
}

/** Every tab in one frame: the header and the rail (or an open post) stay where they are; the chat or the tab's page fills the middle. */
function WorkspaceFrame({ ws, header, body, flush, open }: { ws: Entity; header: ReactNode; body: ReactNode; flush?: boolean; open?: string }) {
  const scope = `workspaces/${ws.id}`;
  const feed = useFeed(scope);
  const sessions = useQuery(() => api.call('entities.list', { collection: 'sessions', limit: 200 }), [], ['sessions']);
  const state = useQuery(() => api.call('workspaces.state', { id: ws.id }), [ws.id, String(ws.props.phase)], ['workspaces', 'agent_profiles']);
  const team = useQuery(() => api.call('scopes.get', { scope }), [scope], ['assignments', 'agent_profiles']);
  const all = feed.posts ?? [];
  const live = useLiveRuns(scope);
  const [mode, setMode] = useChatMode();
  const posts = mode === 'needs-you' ? all.filter((p) => p.attention === 'needs-you') : all;
  const sheet = open ? all.find((p) => p.id === open) : undefined;
  // a post opened from a link, older than what is loaded: load back to it
  const reached = useRef<string | null>(null);
  useEffect(() => {
    if (open && feed.posts && !sheet && reached.current !== open) (reached.current = open), feed.reach(open);
  }, [open, feed.posts, sheet, feed.reach]);
  const mine = (sessions.data ?? []).filter((s) => s.props.scope === scope);
  const busy = new Set(mine.filter((s) => ['starting', 'running', 'waiting'].includes(String(s.props.status))).map((s) => s.id));
  const answered = new Set(all.filter((p) => p.author !== 'user' && p.kind === 'text' && p.session).map((p) => p.session));
  const pm = state.data?.pm ?? null;
  // the PM speaks first (no message of the user's before it): say so while it does
  const opening = mine.find((s) => busy.has(s.id) && !answered.has(s.id) && !all.some((p) => p.author === 'user' && p.session === s.id)) && !live.runs.length;
  return (
    <div className="hm">
      <div className="hm-main">
        <div className="ws-top">{header}</div>
        {body ? (
          <div className={flush ? 'ws-body flush' : 'ws-body'}>{body}</div>
        ) : (
          <>
            <section ref={feed.box} className="hm-feed" aria-label="Conversation" aria-live="polite">
              {feed.error && <div className="error">{feed.error}</div>}
              <Older feed={feed} />
              {feed.posts && posts.length === 0 && !opening && <div className="muted hm-empty">{pm ? `Talk to ${pm.name}, this workspace’s PM: what you want, decisions, questions.` : 'This workspace has no PM.'}</div>}
              <ChatModes value={mode} onChange={setMode} />
              {mode === 'needs-you' && posts.length === 0 && <div className="muted hm-empty">Nothing here asks you anything.</div>}
              <Conversation posts={posts} mode={mode} draw={(p) => <PostView post={p} open={() => go('workspaces', ws.id, 'chat', p.id)} working={p.author === 'user' && !!p.session && busy.has(p.session) && !answered.has(p.session) && !live.runs.some((r) => r.id === p.session)} />} />
              {mode !== 'needs-you' && <LiveReplies live={live} posts={all} />}
              {opening && <div className="muted hm-typing">{pm?.name ?? 'The PM'} is {posts.some((p) => p.author !== 'user') ? 'working' : ws.props.phase === 'discovery' ? 'reading the folder' : 'getting started'}…</div>}
            </section>
            <Composer workspace={ws.id} pm={pm?.id ?? null} team={(team.data?.assignments ?? []).map((a) => a.profile)} />
          </>
        )}
      </div>
      {sheet ? <Sheet post={sheet} close={() => go('workspaces', ws.id, 'chat')} /> : !body && <Workbench ws={ws} />}
    </div>
  );
}

/** Auto mode, at the top right of a workspace: agents here run without asking, but for what the command guard stops. */
function AutoSwitch({ ws }: { ws: Entity }) {
  const on = ws.props.auto === true;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const flip = () => (setBusy(true), api.call('workspaces.setAuto', { id: ws.id, on: !on }).then(() => setError(null), (e) => setError(message(e))).finally(() => setBusy(false)));
  return (
    <span className="auto-wrap">
      {error && <span className="error auto-err">{error}</span>}
      <button role="switch" aria-checked={on} disabled={busy} className={`auto-switch${on ? ' on' : ''}`} onClick={flip} title={on ? 'Auto mode is on: agents here run without asking you, except what the command guard refuses or marks risky. Click to turn it off.' : 'Turn auto mode on: agents here run without asking you, except what the command guard refuses or marks risky.'}>
        <span className="auto-knob" aria-hidden />
        Auto
      </button>
    </span>
  );
}

/** In Workspace settings: auto mode explained, and the commands the guard lets run here without asking. */
function GuardSettings({ ws }: { ws: Entity }) {
  const saved = Array.isArray(ws.props.guardAllow) ? ws.props.guardAllow.map(String) : [];
  const [text, setText] = useState(saved.join('\n'));
  const [note, setNote] = useState<string | null>(null);
  const changed = text.split('\n').map((l) => l.trim()).filter(Boolean).join('\n') !== saved.join('\n');
  const save = () => api.call('workspaces.setGuardAllow', { id: ws.id, allow: text.split('\n').map((l) => l.trim()).filter(Boolean) }).then(() => setNote('Saved.'), (e) => setNote(message(e)));
  return (
    <section className="card stack">
      <b>Auto mode and the command guard</b>
      <p className="muted" style={{ margin: 0, fontSize: 13 }}>
        With <b>Auto</b> on (top right of the workspace), agents here run what they ask for without asking you. The command guard still checks every request:
        it refuses what is never right for an agent (deleting your home folder, formatting a disk, writing into keys and sign-ins), and it brings what is risky to you with its reason
        (sudo, pushing, throwing work away, deleting outside the agent's folder, running a downloaded script, publishing). An agent whose autonomy is read-only stays read-only.
      </p>
      <label className="stack" style={{ gap: 4 }}>
        <span className="muted">Commands that may run here without asking, one per line (each the start of a command). Nothing here lets through what the guard refuses.</span>
        <textarea className="input mono" rows={3} value={text} placeholder={'rm -rf ./dist\ngit push origin main'} onChange={(e) => (setText(e.target.value), setNote(null))} />
      </label>
      <div className="row"><button className="btn primary" disabled={!changed} onClick={save}>Save</button>{note && <span className="muted">{note}</span>}</div>
    </section>
  );
}

/** In Workspace settings: what the sandbox adds for this workspace's agents (domains they may reach, folders outside it they may write). */
function SandboxSettings({ ws }: { ws: Entity }) {
  const list = (v: unknown) => (Array.isArray(v) ? v.map(String) : []);
  const lines = (t: string) => t.split('\n').map((l) => l.trim()).filter(Boolean);
  const [domains, setDomains] = useState(list(ws.props.sandboxDomains).join('\n'));
  const [folders, setFolders] = useState(list(ws.props.sandboxFolders).join('\n'));
  const [note, setNote] = useState<string | null>(null);
  const usual = useQuery(() => api.call('sandbox.status'), []).data;
  const changed = lines(domains).join('\n') !== list(ws.props.sandboxDomains).join('\n') || lines(folders).join('\n') !== list(ws.props.sandboxFolders).join('\n');
  const save = () => api.call('workspaces.setSandbox', { id: ws.id, domains: lines(domains), folders: lines(folders) }).then(() => setNote('Saved. New sites work at once; new folders from the next time an agent starts.'), (e) => setNote(message(e)));
  return (
    <section className="card stack">
      <b>What agents can reach</b>
      <p className="muted" style={{ margin: 0, fontSize: 13 }}>
        Agents here are kept to this workspace's folder by your computer itself: they cannot read your other files or other workspaces, and change nothing outside it.
        {usual?.network ? <> On the internet they reach their AI service and the sites code libraries come from ({usual.domains.filter((d) => !d.startsWith('*.')).slice(0, 4).join(', ')}, …), and nothing else unless you add it.</> : usual ? <> On this computer Drydock cannot limit which sites they reach.</> : null}
      </p>
      <label className="stack" style={{ gap: 4 }}>
        <span className="muted">More sites agents here may reach, one per line: a site’s name (api.example.com; *.example.com for all of its sub-sites) or a computer’s address (100.64.0.5). A pasted web address keeps just the site’s name.</span>
        <textarea className="input mono" rows={3} value={domains} placeholder={'api.stripe.com\n*.supabase.co\n100.64.0.5'} onChange={(e) => (setDomains(e.target.value), setNote(null))} />
      </label>
      <label className="stack" style={{ gap: 4 }}>
        <span className="muted">Folders outside this workspace that agents here may also change, one per line (on the computer Drydock runs on).</span>
        <textarea className="input mono" rows={2} value={folders} placeholder={'~/Library/Caches/my-build-cache'} onChange={(e) => (setFolders(e.target.value), setNote(null))} />
      </label>
      <div className="row"><button className="btn primary" disabled={!changed} onClick={save}>Save</button>{note && <span className="muted">{note}</span>}</div>
    </section>
  );
}

/** A Flutter workspace's own Flutter: the version its agents run, and where that comes from. */
function FlutterSettings({ ws }: { ws: Entity }) {
  const info = useQuery(() => api.call('workspaces.flutter', { id: ws.id }), [ws.id]);
  const [version, setVersion] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const f = info.data;
  if (!f?.project) return null;
  const value = version ?? f.setting ?? '';
  const runs = f.setting ?? f.pinned ?? f.installed;
  const save = () => api.call('workspaces.setFlutter', { id: ws.id, version: value.trim() || null }).then(() => (setNote('Saved. Agents get it when one next starts here; the first time, Drydock downloads that release.'), setVersion(null), info.reload()), (e) => setNote(message(e)));
  return (
    <section className="card stack" aria-label="Flutter">
      <b>Flutter</b>
      <p className="muted" style={{ margin: 0, fontSize: 13 }}>
        Agents here run their own copy of Flutter, which they may write (yours stays as it is). It runs {runs ? <b>{runs}</b> : 'the version you have'}
        {f.setting ? ', as set here' : f.pinned ? ', as the project pins it' : f.installed ? ', the one installed on this computer' : ''}.
        {f.copy && f.copy !== runs ? ` Its copy is ${f.copy} until an agent next starts.` : ''} When the project needs another release than yours, set it here: Drydock makes the copy at that release and downloads its engine.
      </p>
      {f.error && <div className="error">{f.error}</div>}
      <div className="row">
        <input className="input mono" style={{ width: 160 }} value={value} placeholder={f.pinned ?? f.installed ?? '3.44.9'} onChange={(e) => (setVersion(e.target.value), setNote(null))} aria-label="Flutter version" />
        <button className="btn primary" disabled={value.trim() === (f.setting ?? '')} onClick={save}>Save</button>
        {note && <span className="muted">{note}</span>}
      </div>
    </section>
  );
}

/** Running the app on a phone or simulator: the user's command, run by Drydock as them, outside the sandbox (it signs and installs). */
function DeviceSettings({ ws }: { ws: Entity }) {
  const info = useQuery(() => api.call('workspaces.device', { id: ws.id }), [ws.id]);
  const [command, setCommand] = useState<string | null>(null);
  const [devices, setDevices] = useState<{ id: string; name: string; platform: string; emulator: boolean }[] | null>(null);
  const [device, setDevice] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const d = info.data;
  const running = d?.run.running ?? false;
  useEffect(() => {
    if (!running) return;
    const t = setInterval(() => info.reload(), 1500);
    return () => clearInterval(t);
  }, [running]);
  if (!d) return info.error ? <div className="error">{info.error}</div> : null;
  const value = command ?? d.command ?? '';
  const act = (fn: () => Promise<unknown>) => (setBusy(true), fn().then(() => (setError(null), info.reload()), (e) => setError(message(e))).finally(() => setBusy(false)));
  const look = () => act(() => api.call('workspaces.devices', { id: ws.id }).then((list) => (setDevices(list), !device && list[0] && setDevice(list[0].id))));
  const needsDevice = (d.command ?? '').includes('{device}');
  return (
    <section className="card stack" aria-label="Run on a device">
      <b>Run on a device</b>
      <p className="muted" style={{ margin: 0, fontSize: 13 }}>
        Agents build and test in the sandbox, which keeps them from your phone and your signing keys. To try the app on your phone (or a simulator), Drydock runs this command for you, as you and outside the sandbox, in the workspace’s folder. Only you can set it or press Run. <code>{'{device}'}</code> is the device you choose.
      </p>
      <div className="row">
        <input className="input mono" style={{ flex: 1 }} value={value} placeholder={d.suggested ?? 'e.g. flutter run --release -d {device}'} onChange={(e) => setCommand(e.target.value)} aria-label="Device command" />
        {!d.command && d.suggested && command === null && <button className="btn" onClick={() => setCommand(d.suggested)}>Use suggestion</button>}
        <button className="btn" disabled={value.trim() === (d.command ?? '')} onClick={() => act(() => api.call('workspaces.setDeviceCommand', { id: ws.id, command: value.trim() || null }).then(() => setCommand(null)))}>Save</button>
      </div>
      {d.command && (
        <div className="row">
          {needsDevice && (devices ? (
            <select className="input" value={device} onChange={(e) => setDevice(e.target.value)} aria-label="Device">
              {devices.length === 0 && <option value="">No device found</option>}
              {devices.map((x) => <option key={x.id} value={x.id}>{x.name}{x.emulator ? ' (simulator)' : ''}</option>)}
            </select>
          ) : <button className="btn" disabled={busy} onClick={look}>Find devices</button>)}
          {running ? <button className="btn danger" onClick={() => act(() => api.call('workspaces.stopDevice', { id: ws.id }))}>Stop</button> : <button className="btn primary" disabled={busy || (needsDevice && !device)} onClick={() => act(() => api.call('workspaces.runOnDevice', { id: ws.id, device: device || null }))}>Run</button>}
          {devices && <button className="btn" disabled={busy} onClick={look}>Look again</button>}
        </div>
      )}
      {d.run.startedAt && (
        <div className="stack" style={{ gap: 4 }}>
          <span className="muted" style={{ fontSize: 13 }}>{d.run.running ? 'Running' : d.run.exitCode === 0 ? 'Finished' : d.run.exitCode !== null ? 'Failed: see what it printed below' : 'Stopped'}</span> <span className="muted mono" style={{ fontSize: 12 }} title={d.run.exitCode !== null ? `exit code ${d.run.exitCode}` : undefined}>{d.run.command}</span>
          <pre className="mono" style={{ maxHeight: 260, overflow: 'auto', fontSize: 12, margin: 0 }}>{d.run.lines.slice(-80).join('\n')}</pre>
        </div>
      )}
      {error && <div className="error">{error}</div>}
    </section>
  );
}

export function BriefView({ id }: { id: string }) {
  const state = useQuery(() => api.call('workspaces.state', { id }), [id], ['workspaces']);
  const [draft, setDraft] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const s = state.data;
  if (state.error) return <div className="error">{state.error}</div>;
  if (!s) return <div className="muted">Loading…</div>;
  const act = (fn: () => Promise<unknown>) => fn().then(() => (setError(null), state.reload()), (e) => setError(message(e)));
  return (
    <div className="stack" style={{ maxWidth: 820 }}>
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <span className="muted">{s.phase === 'active' ? 'Approved. The PM keeps it current as requirements change.' : s.brief.trim() ? 'A draft: the PM fills it in as you talk. Approve it, and the PM picks a team and work starts. You can still change it later.' : 'Empty so far: the PM writes it as you talk in Chat.'}</span>
        <span className="row">
          {draft === null ? <button className="btn" onClick={() => setDraft(s.brief)}>Edit</button> : null}
          {s.phase !== 'active' && s.brief.trim() && draft === null && <button className="btn primary" onClick={() => act(() => api.call('workspaces.approveBrief', { id }))}>Approve the Brief</button>}
        </span>
      </div>
      {draft === null ? (
        s.brief.trim() ? <div className="card"><Markdown text={s.brief} /></div> : null
      ) : (
        <>
          <label htmlFor="ws-brief" className="sr-only">The Brief</label>
          <textarea id="ws-brief" className="input mono" rows={24} value={draft} onChange={(e) => setDraft(e.target.value)} style={{ width: '100%', boxSizing: 'border-box' }} />
          <div className="row">
            <button className="btn primary" onClick={() => act(async () => { await api.call('workspaces.setBrief', { id, text: draft }); setDraft(null); })}>Save</button>
            <button className="btn" onClick={() => setDraft(null)}>Cancel</button>
          </div>
        </>
      )}
      {error && <div className="error">{error}</div>}
    </div>
  );
}

// ── what the PM posts ──

/** The Brief, ready for approval. */
export function BriefCard({ post }: { post: Post }) {
  const data = (post.card?.data ?? {}) as { workspace: string; summary?: string };
  const state = useQuery(() => api.call('workspaces.state', { id: data.workspace }), [data.workspace], ['workspaces']).data;
  const [error, setError] = useState<string | null>(null);
  const done = state?.phase === 'active';
  return (
    <article className={`card hm-card${done ? '' : ' hm-wait'}`} aria-label="The Brief">
      <div className="row"><span className={`pill ${done ? 'g' : 'a'}`}>{done ? 'Brief approved' : 'Brief ready'}</span><b>{post.authorName}</b></div>
      <div style={{ margin: '6px 0' }}>{data.summary || post.summary}</div>
      <div className="row" style={{ justifyContent: 'flex-end' }}>
        <a className="btn" href={href('workspaces', data.workspace, 'brief')}>Read the Brief</a>
        {state && !done && <button className="btn primary" onClick={() => api.call('workspaces.approveBrief', { id: data.workspace }).catch((e) => setError(message(e)))}>Approve</button>}
      </div>
      {error && <div className="error">{error}</div>}
    </article>
  );
}

/** Proposed team members: add one, turn one down, or add all. */
export function TeamCard({ post }: { post: Post }) {
  const data = (post.card?.data ?? {}) as { why?: string; vertical?: string; team?: string; members: MemberCard[] };
  const [error, setError] = useState<string | null>(null);
  const decide = (index: number | undefined, add: boolean) => api.call('workspaces.decideMember', { post: post.id, ...(index === undefined ? {} : { index }), add }).then(() => setError(null), (e) => setError(message(e)));
  const open = data.members.filter((m) => m.status === 'proposed').length;
  return (
    <article className={`card hm-card${open ? ' hm-wait' : ''}`} aria-label="Proposed team">
      <div className="row"><span className={`pill ${open ? 'a' : 'g'}`}>{data.vertical ? data.team ?? `${data.vertical} team` : 'Team'}</span><b>{post.authorName}</b><span className="muted" style={{ fontSize: 13 }}>proposes {data.vertical ? `a team for the ${data.vertical} vertical: ` : ''}{data.members.length === 1 ? 'a member' : `${data.members.length} members`}</span></div>
      {data.why && <div className="muted" style={{ margin: '6px 0', fontSize: 13 }}>{data.why}</div>}
      <div className="stack" style={{ gap: 8, marginTop: 8 }}>
        {data.members.map((m, i) => (
          <div key={i} className="ws-member">
            <div className="row" style={{ justifyContent: 'space-between' }}>
              <span className="row" style={{ gap: 6 }}><b>{m.name}</b><span className={`pill${m.role === 'lead' ? ' a' : ''}`}>{m.role === 'lead' ? 'team lead' : m.role}</span><span className="muted" style={{ fontSize: 12 }}>reports to {m.reportsTo}{m.reuse ? ` · an agent you have` : ''}</span></span>
              {m.status === 'proposed' ? (
                <span className="row" style={{ gap: 4 }}>
                  <button className="btn" onClick={() => decide(i, false)}>Turn down</button>
                  <button className="btn primary" onClick={() => decide(i, true)}>Add</button>
                </span>
              ) : (
                <span className={`pill ${m.status === 'added' ? 'g' : ''}`}>{m.status === 'added' ? 'added' : 'turned down'}</span>
              )}
            </div>
            <div style={{ fontSize: 13 }}>{m.soul}</div>
            {m.why && <div className="muted" style={{ fontSize: 12 }}>{m.why}</div>}
          </div>
        ))}
      </div>
      {open > 1 && <div className="row" style={{ justifyContent: 'flex-end', marginTop: 8 }}><button className="btn primary" onClick={() => decide(undefined, true)}>Add all {open}</button></div>}
      {error && <div className="error">{error}</div>}
    </article>
  );
}

/** A proposed vertical. */
export function VerticalCard({ post }: { post: Post }) {
  const data = (post.card?.data ?? {}) as { name: string; why?: string; status: string };
  const [error, setError] = useState<string | null>(null);
  const decide = (add: boolean) => api.call('workspaces.decideVertical', { post: post.id, add }).then(() => setError(null), (e) => setError(message(e)));
  return (
    <article className={`card hm-card${data.status === 'proposed' ? ' hm-wait' : ''}`} aria-label="Proposed vertical">
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <span className="row" style={{ gap: 6 }}><span className="pill">Vertical</span><b>{data.name}</b><span className="muted" style={{ fontSize: 13 }}>{post.authorName} proposes it</span></span>
        {data.status === 'proposed' ? (
          <span className="row" style={{ gap: 4 }}>
            <button className="btn" onClick={() => decide(false)}>Turn down</button>
            <button className="btn primary" onClick={() => decide(true)}>Add</button>
          </span>
        ) : (
          <span className={`pill ${data.status === 'added' ? 'g' : ''}`}>{data.status === 'added' ? 'added' : 'turned down'}</span>
        )}
      </div>
      {data.why && <div className="muted" style={{ marginTop: 4, fontSize: 13 }}>{data.why}</div>}
      {error && <div className="error">{error}</div>}
    </article>
  );
}

/** What an agent asks the sandbox to let it do, in the user's words (accessWords): change files in a folder, or connect to a site; the technical record folded under it. */
export function AccessCard({ post }: { post: Post }) {
  const data = (post.card?.data ?? {}) as { folder: string | null; domain: string | null; why: string; say?: string; status: string };
  const [error, setError] = useState<string | null>(null);
  const [tech, setTech] = useState(false);
  const decide = (allow: boolean) => api.call('workspaces.decideAccess', { post: post.id, allow }).then(() => setError(null), (e) => setError(message(e)));
  const w = accessWords({ agent: post.authorName, folder: data.folder, domain: data.domain, say: data.say ?? null, why: data.why });
  const asked = data.status === 'asked';
  return (
    <article className={`card hm-card${asked ? ' hm-wait' : ''}`} aria-label="Access asked">
      <div className="row" style={{ justifyContent: 'space-between', alignItems: 'flex-start' }}>
        <span className="stack" style={{ gap: 2 }}>
          <span className="muted" style={{ fontSize: 12 }}>Permission · asked by {post.authorName}</span>
          <b>{w.question}</b>
        </span>
        {!asked && <span className={`pill ${data.status === 'allowed' ? 'g' : ''}`}>{data.status === 'allowed' ? 'Allowed' : 'Refused'}</span>}
      </div>
      <div style={{ marginTop: 6 }}>{w.forWhat}</div>
      {asked && (
        <div className="muted" style={{ marginTop: 6, fontSize: 13 }}>
          <div><b>If you allow it:</b> {w.yes}</div>
          <div><b>If you refuse:</b> {w.no}</div>
          <div>{w.undo}</div>
        </div>
      )}
      <div className="row" style={{ marginTop: 8, gap: 6 }}>
        {asked && <button className="btn primary" onClick={() => decide(true)}>Allow</button>}
        {asked && <button className="btn" onClick={() => decide(false)}>Refuse</button>}
        <button className="link" style={{ marginLeft: 'auto' }} aria-expanded={tech} onClick={() => setTech(!tech)}>{tech ? 'Hide the technical details' : 'Technical details'}</button>
      </div>
      {tech && <pre className="post-detail-pre">{`${data.folder ? `folder: ${data.folder}` : `site: ${data.domain}`}\nwhy: ${data.why}\nadds to: this workspace’s allowed ${data.folder ? 'folders' : 'sites'} (Workspace settings)`}</pre>}
      {tech && <GlossaryLink />}
      {error && <div className="error">{error}</div>}
    </article>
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
