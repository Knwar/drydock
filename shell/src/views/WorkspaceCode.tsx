// A workspace's code, as in an IDE. A side panel with three views switched at
// its top: Explorer (the agents' work in short, the files as a tree, packages'
// panels), Search (the text of every file) and Source control (the agents'
// work, then your own folder's git). What you open shows beside it in tabs: a
// change's review, a file, a diff, a commit, the history, the branches (with
// starting a pull request from one of yours). Cmd/Ctrl+P goes to a file.
// Where cards land and the checks each version runs are settings (Landing,
// Checks: in Workspace settings).
import type { ChecksSettings, CodeInfo, RepoStatus } from '@drydock/sdk';
import { ChevronsDownUp, FileSearch, Files, GitBranch, Search } from 'lucide-react';
import { useEffect, useMemo, useReducer, useRef, useState } from 'react';
import { api, message, useQuery } from '../lib/api';
import { decorations, keyOf, nextAfterClose, parseKey, pending, tabKey, tabsReducer, type Opened, type Tabs } from '../lib/code';
import { go } from '../lib/router';
import { ReviewSheet } from './ReviewSheet';
import { View } from '../components/Catalog';
import { inSlot, useUi } from '../lib/ui';
import { QuickOpen, SearchPanel } from './CodeFind';
import { CommitView, FolderDiff, groupsOf, History, SourceControl, WorkRow } from './CodeScm';
import { FileView, FilesTree, localStore } from './WorkspaceFiles';

/** The editor a folder opens in: remembered in this browser. */
export const EDITORS: Record<string, string> = { vscode: 'VS Code', cursor: 'Cursor', windsurf: 'Windsurf' };
export function editorLink(path: string): string | null {
  let e = 'vscode';
  try {
    e = localStorage.getItem('drydock.editor') ?? 'vscode';
  } catch {}
  return e === 'none' ? null : `${e}://file${path.startsWith('/') ? '' : '/'}${path}`;
}

const ago = (iso: string) => {
  const m = Math.round((Date.now() - Date.parse(iso)) / 60_000);
  return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 48 * 60 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} d ago`;
};

export function CopyButton({ text, label }: { text: string; label: string }) {
  const [done, setDone] = useState(false);
  return (
    <button className="btn quiet" title={text} onClick={() => navigator.clipboard?.writeText(text).then(() => (setDone(true), setTimeout(() => setDone(false), 1500)))}>
      {done ? 'Copied' : label}
    </button>
  );
}

/** Can it open in preview (replaced by the next single click), as a file does? */
const previewable = (o: Opened) => o.kind === 'file' || o.kind === 'diff' || o.kind === 'commit';
const SIDES = [
  { id: 'explorer', label: 'Explorer', Icon: Files },
  { id: 'search', label: 'Search', Icon: Search },
  { id: 'scm', label: 'Source control', Icon: GitBranch },
] as const;
type Side = (typeof SIDES)[number]['id'];
const mod = /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘' : 'Ctrl+';

export function WorkspaceCode({ id, open }: { id: string; open?: string }) {
  const code = useQuery(() => api.call('workspaces.code', { id }), [id], ['changesets', 'workspaces']);
  const ui = useUi();
  // packages' panels: their pages that name Code as their place
  const panels = inSlot(ui.data, 'workspace.tabs').filter((p) => p.place === 'code');
  const [error, setError] = useState<string | null>(null);
  const [side, setSideState] = useState<Side>(() => localStore.get(`drydock.code.${id}.side`, 'explorer'));
  const setSide = (s: Side) => (setSideState(s), localStore.set(`drydock.code.${id}.side`, s));
  const [tabs, dispatch] = useReducer(tabsReducer, null, () => localStore.get<Tabs>(`drydock.code.${id}.tabs`, { tabs: [], preview: null }));
  useEffect(() => localStore.set(`drydock.code.${id}.tabs`, tabs), [tabs]);
  const [recent, setRecent] = useState<string[]>(() => localStore.get(`drydock.code.${id}.recent`, []));
  const [quick, setQuick] = useState(false);
  const [searchFocus, setSearchFocus] = useState(0);
  const [reveal, setReveal] = useState<{ path: string; n: number }>();
  const [collapse, setCollapse] = useState(0);
  const c = code.data;

  // your folder as git sees it: looked at again every few seconds while the page is in view, and when you come back to it
  const [st, setStRaw] = useState<RepoStatus>();
  const [rev, setRev] = useState(0);
  const last = useRef('');
  const setSt = (s: RepoStatus) => {
    const j = JSON.stringify(s);
    if (j !== last.current) (last.current = j, setStRaw(s), setRev((n) => n + 1));
  };
  useEffect(() => {
    if (!c?.git) return;
    const look = () => document.visibilityState === 'visible' && api.call('workspaces.gitStatus', { id }).then(setSt, () => {});
    look();
    const t = setInterval(look, 5000);
    window.addEventListener('focus', look);
    return () => (clearInterval(t), window.removeEventListener('focus', look));
  }, [id, c?.git]);
  const marks = useMemo(() => decorations(st), [st]);

  // the agents' work: what waits for you first
  const groups = groupsOf(c?.branches ?? []);
  const work = groups.flatMap((g) => g.items);
  const forYou = groups.find((g) => g.label === 'Waiting for you')?.items.length ?? 0;
  // what opens with no address: the first change waiting for you, else your folder
  const firstReady = work.find((b) => b.changeset!.status === 'ready');
  const current: Opened = parseKey(open) ?? (firstReady ? { kind: 'change', id: firstReady.changeset!.id } : { kind: 'folder' });
  const curKey = keyOf(current);
  const curTab = tabKey(curKey);

  const show = (key: string, pin: boolean) => {
    dispatch({ type: 'open', key, pin });
    go('workspaces', id, 'code', key);
  };
  // what the address opens is a tab (in preview when it is a file), and a file is one of the recent ones
  useEffect(() => {
    // (what opens with no address is known once the code is loaded)
    if (!c) return;
    dispatch({ type: 'open', key: curKey, pin: !previewable(current) });
    if (current.kind === 'file')
      setRecent((r) => {
        const next = [current.path, ...r.filter((p) => p !== current.path)].slice(0, 30);
        localStore.set(`drydock.code.${id}.recent`, next);
        return next;
      });
  }, [curKey, !!c]);
  const close = (key: string) => {
    const next = nextAfterClose(tabs.tabs, key);
    dispatch({ type: 'close', key });
    if (tabKey(key) === curTab) go('workspaces', id, 'code', next ?? 'folder');
  };
  const pickFile = (path: string, pin: boolean) => show(`f:${path}`, pin);

  // Cmd/Ctrl+P: go to a file; Cmd/Ctrl+Shift+F: search in files
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.altKey) return;
      const k = e.key.toLowerCase();
      if (k === 'p' && !e.shiftKey) (e.preventDefault(), setQuick(true));
      else if (k === 'f' && e.shiftKey) (e.preventDefault(), setSide('search'), setSearchFocus((n) => n + 1));
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });
  const tabRow = useRef<HTMLDivElement>(null);
  // (a block: Chrome's scrollIntoView returns a promise, which React would call as the effect's cleanup)
  useEffect(() => {
    tabRow.current?.querySelector('.ide-tab.on')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [curTab, tabs.tabs.length]);

  if (code.error) return <div className="page error">{code.error}</div>;
  if (!c) return <div className="page muted">Loading…</div>;
  if (!c.folder) return <div className="page"><p className="muted">This workspace has no folder yet: give it one under Settings.</p></div>;

  const changeTitle = (cid: string) => c.branches.find((b) => b.changeset?.id === cid)?.changeset?.title ?? 'Change';
  const pageOf = (ref: string) => panels.find((p) => `${p.package}.${p.id}` === ref);
  const label = (key: string): string => {
    const o = parseKey(key);
    if (!o) return key;
    if (o.kind === 'change') return changeTitle(o.id);
    if (o.kind === 'file') return o.path.split('/').pop()!;
    if (o.kind === 'diff') return `${o.path.split('/').pop()} (${o.mode === 'staged' ? 'staged' : o.mode === 'unstaged' ? 'changes' : 'new'})`;
    if (o.kind === 'commit') return o.sha.slice(0, 7);
    if (o.kind === 'page') return pageOf(o.ref)?.label ?? o.ref;
    return o.kind === 'branches' ? 'Branches' : o.kind === 'history' ? 'History' : 'Your folder';
  };
  const titleOf = (key: string) => {
    const o = parseKey(key);
    return o?.kind === 'file' || o?.kind === 'diff' ? o.path : o?.kind === 'commit' ? `Commit ${o.sha}` : label(key);
  };
  const toExplorer = (path: string) => (setSide('explorer'), setReveal({ path, n: Date.now() }));
  const count = pending(st, forYou);
  const page = current.kind === 'page' ? pageOf(current.ref) : null;

  return (
    <div className="ide">
      <nav className="ide-side" aria-label="Code">
        <div className="ide-bar" role="tablist" aria-label="Side panel">
          {SIDES.map(({ id: s, label: l, Icon }) => (
            <button key={s} type="button" role="tab" aria-selected={side === s} className={`ide-act${side === s ? ' on' : ''}`} title={s === 'search' ? `${l} (${mod}Shift+F)` : l} aria-label={s === 'scm' && count ? `${l}, ${count} waiting` : l} onClick={() => setSide(s)}>
              <Icon size={17} aria-hidden />
              {s === 'scm' && count > 0 && <span className="ide-badge" aria-hidden>{count > 99 ? '99+' : count}</span>}
            </button>
          ))}
          <span style={{ flex: 1 }} />
          <button type="button" className="btn quiet ide-goto" onClick={() => setQuick(true)} title={`Go to a file (${mod}P)`}>
            <FileSearch size={14} aria-hidden /> Go to file <kbd>{mod}P</kbd>
          </button>
        </div>
        {side === 'explorer' && (
          <>
            {work.length > 0 && (
              <>
                <div className="ide-sec">Agents’ work</div>
                {work.slice(0, 5).map((b) => <WorkRow key={b.name} b={b} on={curKey === `c:${b.changeset!.id}`} open={() => show(`c:${b.changeset!.id}`, true)} />)}
                {work.length > 5 && <button type="button" className="ide-row muted" onClick={() => setSide('scm')}><span className="ide-name">All {work.length} in Source control</span></button>}
              </>
            )}
            <div className="ide-sec scm-head">
              <span>Files</span>
              <button type="button" className="icon-btn" title="Collapse all folders" aria-label="Collapse all folders" onClick={() => setCollapse((n) => n + 1)}><ChevronsDownUp size={14} aria-hidden /></button>
            </div>
            <FilesTree id={id} file={current.kind === 'file' ? current.path : undefined} onPick={pickFile} marks={marks} reveal={reveal} collapse={collapse} refresh={rev} />
            {panels.length > 0 && (
              <>
                <div className="ide-sec">From packages</div>
                {panels.map((p) => {
                  const key = `p:${p.package}.${p.id}`;
                  return <button key={key} type="button" className={`ide-row${curKey === key ? ' on' : ''}`} onClick={() => show(key, true)}><span className="ide-name">{p.label ?? p.id}</span><span className="muted ide-meta">{p.package}</span></button>;
                })}
              </>
            )}
            <a className="ide-row ide-settings" href={`#/workspaces/${id}/settings`}>Where work lands, and checks · Settings</a>
          </>
        )}
        {side === 'search' && <SearchPanel id={id} focus={searchFocus} onOpen={(path, line, pin) => show(`f:${path}:${line}`, pin)} />}
        {side === 'scm' &&
          (c.git ? (
            <SourceControl id={id} c={c} st={st} setSt={setSt} work={work} current={curTab} show={show} />
          ) : (
            <div className="ide-empty muted" style={{ paddingTop: 10 }}>This workspace’s folder is not a git repository yet. Set a remote under Settings (it sets git up), or run <code>git init</code> in {c.folder}.</div>
          ))}
      </nav>
      <section className="ide-main" aria-label={label(curKey)}>
        <div className="ide-tabs" role="tablist" aria-label="Open" ref={tabRow}>
          {tabs.tabs.map((t) => {
            const on = t === curTab;
            const preview = tabs.preview === t;
            return (
              <span key={t} className={`ide-tab${on ? ' on' : ''}${preview ? ' preview' : ''}`} onAuxClick={(e) => e.button === 1 && (e.preventDefault(), close(t))} onMouseDown={(e) => e.button === 1 && e.preventDefault()}>
                <button
                  role="tab"
                  aria-selected={on}
                  title={`${titleOf(t)}${preview ? ' (preview: double-click to keep it open)' : ''}`}
                  onClick={() => (on && preview ? dispatch({ type: 'pin', key: t }) : go('workspaces', id, 'code', t))}
                  onDoubleClick={() => dispatch({ type: 'pin', key: t })}
                >
                  {label(t)}
                </button>
                <button className="ide-x" aria-label={`Close ${label(t)}`} onClick={() => close(t)}>×</button>
              </span>
            );
          })}
        </div>
        {error && <div className="error" style={{ margin: 12 }}>{error}</div>}
        <div className="ide-body">
          {current.kind === 'change' && <ReviewSheet key={current.id} ids={[current.id]} title={changeTitle(current.id)} />}
          {current.kind === 'file' && <FileView key={current.path} id={id} path={current.path} line={current.line} mark={marks.files.get(current.path) ?? null} onFolder={toExplorer} />}
          {current.kind === 'diff' && <FolderDiff key={`${current.mode}:${current.path}`} id={id} mode={current.mode} path={current.path} rev={String(rev)} openFile={() => show(`f:${current.path}`, false)} />}
          {current.kind === 'commit' && <CommitView key={current.sha} id={id} sha={current.sha} openFile={(path) => show(`f:${path}`, false)} />}
          {current.kind === 'branches' && <div className="ide-pad"><Branches id={id} c={c} setError={setError} /></div>}
          {current.kind === 'history' && <div className="ide-pad">{c.git ? <History id={id} branch={st?.branch ?? c.current} current={curTab} show={show} /> : <span className="muted">No history: the folder is not a git repository.</span>}</div>}
          {current.kind === 'folder' && <div className="ide-pad"><Folder c={c} st={st} goTo={() => setQuick(true)} /></div>}
          {current.kind === 'page' && (page ? <div className="ide-pad"><View pkg={page.package} view={page.view!} context={{ workspace: id }} /></div> : <div className="ide-pad muted">That package’s panel is not here (the package is off).</div>)}
        </div>
      </section>
      {quick && <QuickOpen id={id} recent={recent} onPick={(path) => show(`f:${path}`, true)} close={() => setQuick(false)} />}
    </div>
  );
}

const STATUS: Record<string, string> = { open: 'open', checking: 'being checked', in_review: 'with the reviewer', changes_requested: 'changes asked', ready: 'waiting for you', applied: 'landed', rejected: 'turned down', reverted: 'undone' };

/** Your folder, where nothing else is open: where it is, its branch, and how to find your way. */
function Folder({ c, st, goTo }: { c: CodeInfo; st: RepoStatus | undefined; goTo: () => void }) {
  const changed = st ? st.staged.length + st.changes.length + st.untracked.length : c.dirty.length;
  return (
    <section className="card stack">
      <b>Your folder</b>
      <div className="row muted" style={{ fontSize: 13 }}>
        {c.git && <><span>On <span className="mono">{st?.branch ?? c.current ?? '(detached)'}</span></span><span>·</span></>}
        <span className="mono" style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{c.folder}</span>
        {c.folder && editorLink(c.folder) && <a className="btn quiet" href={editorLink(c.folder)!}>Open in editor</a>}
      </div>
      {c.git && <span style={{ fontSize: 13 }}>{changed ? `${changed} file${changed === 1 ? '' : 's'} changed since the last commit: see Source control.` : 'Nothing changed since the last commit.'}</span>}
      <div className="row" style={{ fontSize: 13 }}>
        <button type="button" className="btn" onClick={goTo}>Go to a file</button>
        <span className="muted"><kbd>{mod}P</kbd> go to a file · <kbd>{mod}Shift+F</kbd> search in files · one click opens a file in preview, a double click keeps it open</span>
      </div>
    </section>
  );
}

/** Where work lands and the checks each version runs: in Workspace settings. */
export function CodeSettings({ id }: { id: string }) {
  const code = useQuery(() => api.call('workspaces.code', { id }), [id], ['changesets', 'workspaces']);
  const [error, setError] = useState<string | null>(null);
  if (!code.data?.git) return null;
  return (
    <>
      {error && <div className="error">{error}</div>}
      <Landing id={id} c={code.data} reload={code.reload} setError={setError} />
      <Checks id={id} setError={setError} />
    </>
  );
}

function Landing({ id, c, reload, setError }: { id: string; c: CodeInfo; reload: () => void; setError: (e: string | null) => void }) {
  const [editor, setEditor] = useState(() => {
    try {
      return localStorage.getItem('drydock.editor') ?? 'vscode';
    } catch {
      return 'vscode';
    }
  });
  const set = (p: { target?: string; landing?: 'squash' | 'merge'; push?: boolean; approver?: 'reviewer' | 'you'; phaseBranches?: boolean }) => api.call('workspaces.setGit', { id, ...p }).then(() => (setError(null), reload()), (e) => setError(message(e)));
  return (
    <section className="card stack">
      <b>Where work lands</b>
      <div className="row">
        <label className="row" style={{ gap: 6 }}>
          <span className="muted">Branch</span>
          <select className="input" value={c.target ?? ''} onChange={(e) => set({ target: e.target.value })}>
            {[c.target, ...c.branches.map((b) => b.name).filter((n) => !n.startsWith('drydock/'))].filter(Boolean).map((n) => <option key={n!} value={n!}>{n}</option>)}
          </select>
        </label>
        <label className="row" style={{ gap: 6 }}>
          <span className="muted">As</span>
          <select className="input" value={c.landing} onChange={(e) => set({ landing: e.target.value as 'squash' | 'merge' })}>
            <option value="squash">one commit per card (squash)</option>
            <option value="merge">a merge commit</option>
          </select>
        </label>
        <label className="row" style={{ gap: 6 }}>
          <span className="muted">Open folders in</span>
          <select className="input" value={editor} onChange={(e) => { setEditor(e.target.value); try { localStorage.setItem('drydock.editor', e.target.value); } catch {} }}>
            {Object.entries(EDITORS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            <option value="none">no editor</option>
          </select>
        </label>
      </div>
      <label className="row" style={{ gap: 6 }}>
        <span className="muted">Approved by</span>
        <select className="input" value={c.approver} onChange={(e) => set({ approver: e.target.value as 'reviewer' | 'you' })}>
          <option value="reviewer">the reviewer agent: its approval lands the card</option>
          <option value="you">me, after the reviewer agent</option>
        </select>
      </label>
      <label className="row" style={{ gap: 6 }}>
        <input type="checkbox" checked={c.phaseBranches} disabled={!c.git} onChange={(e) => set({ phaseBranches: e.target.checked })} />
        <span>A branch for each phase: its cards land on <span className="mono">phases/&lt;name&gt;</span>, and when the phase is done, one pull request takes it into the main branch on GitHub</span>
      </label>
      <span className="muted" style={{ fontSize: 13 }}>
        {c.phaseBranches
          ? 'A phase starts from the main branch, or from the last phase’s branch while its pull request is not merged yet, so work never waits on you. Merge the pull request on GitHub; Drydock then brings the main branch here up to date.'
          : `Approved work lands on ${c.target} without touching your working tree. If you have ${c.target} checked out, your folder is brought along, keeping your uncommitted edits to other files.`}
      </span>
      <label className="row" style={{ gap: 6 }}>
        <input type="checkbox" checked={c.push} disabled={!c.remote} onChange={(e) => set({ push: e.target.checked })} />
        <span>Let packages you approved to push (such as GitHub) push this workspace’s branches{c.remote ? <> to <span className="mono">{c.remote}</span></> : ''}</span>
      </label>
      {!c.remote && <span className="muted" style={{ fontSize: 13 }}>No remote yet: set one under Settings.</span>}
      <span className="muted" style={{ fontSize: 13 }}>Pushing uses this computer’s own git sign-in, and is never forced. Drydock never pushes to the main branch: work reaches it through a pull request.</span>
    </section>
  );
}

function Checks({ id, setError }: { id: string; setError: (e: string | null) => void }) {
  const saved = useQuery(() => api.call('workspaces.checks', { id }), [id], ['workspaces']);
  const [form, setForm] = useState<ChecksSettings | null>(null);
  const [note, setNote] = useState<string | null>(null);
  useEffect(() => {
    if (saved.data && !form) setForm(saved.data);
  }, [saved.data]);
  if (!form) return null;
  const change = (p: Partial<ChecksSettings>) => (setForm({ ...form, ...p }), setNote(null));
  const suggest = () => api.call('workspaces.suggestChecks', { id }).then((s) => (s.checks.length || s.setup ? (change({ ...s, gate: form.gate }), setNote('Suggested from the project: look them over, then Save. Nothing runs until saved.')) : setNote('The project suggests nothing: add your own.')), (e) => setError(message(e)));
  const save = () => api.call('workspaces.setChecks', { id, ...form, checks: form.checks.filter((c) => c.name.trim() && c.command.trim()) }).then((s) => (setForm(s), setNote('Saved: each new version runs them.'), setError(null)), (e) => setError(message(e)));
  return (
    <section className="card stack">
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <b>Checks on every version</b>
        <button className="btn quiet" onClick={suggest}>Suggest from the project</button>
      </div>
      <span className="muted" style={{ fontSize: 13 }}>Run in the card’s own worktree each time an agent submits. Only what you save here ever runs.</span>
      <label className="row" style={{ gap: 6 }}>
        <span className="muted" style={{ width: 90 }}>Setup, once</span>
        <input className="input mono" style={{ flex: 1 }} placeholder="e.g. npm ci" value={form.setup ?? ''} onChange={(e) => change({ setup: e.target.value || null })} />
      </label>
      {form.checks.map((c, i) => (
        <div key={i} className="row">
          <input className="input" style={{ width: 140 }} placeholder="Name" value={c.name} onChange={(e) => change({ checks: form.checks.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)) })} aria-label="Check name" />
          <input className="input mono" style={{ flex: 1 }} placeholder="Command, e.g. npm test" value={c.command} onChange={(e) => change({ checks: form.checks.map((x, j) => (j === i ? { ...x, command: e.target.value } : x)) })} aria-label="Command" />
          <button className="btn quiet" aria-label={`Remove ${c.name}`} onClick={() => change({ checks: form.checks.filter((_, j) => j !== i) })}>✕</button>
        </div>
      ))}
      <div className="row">
        <button className="btn quiet" disabled={form.checks.length >= 10} onClick={() => change({ checks: [...form.checks, { name: '', command: '' }] })}>Add a check</button>
        <span style={{ flex: 1 }} />
        <select className="input" value={form.gate} onChange={(e) => change({ gate: e.target.value as 'block' | 'warn' })} aria-label="When a check fails">
          <option value="block">A failure sends it back</option>
          <option value="warn">A failure only warns</option>
        </select>
        <button className="btn primary" onClick={save}>Save</button>
      </div>
      {note && <span className="muted" style={{ fontSize: 13 }}>{note}</span>}
    </section>
  );
}

function Branches({ id, c, setError }: { id: string; c: CodeInfo; setError: (e: string | null) => void }) {
  const [starting, setStarting] = useState<string | null>(null);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const start = () => api.call('changes.open', { workspace: id, branch: starting!, title: title.trim(), description }).then((cs) => go('pr', cs.id), (e) => setError(message(e)));
  return (
    <section className="card stack">
      <b>Branches</b>
      {!c.branches.length && <span className="muted" style={{ fontSize: 13 }}>Only {c.target}.</span>}
      <ul className="code-branches">
        {c.branches.map((b) => (
          <li key={b.name}>
            <div className="row">
              <span className="mono code-branch">{b.name}</span>
              {b.changeset && <a className="pill" href={`#/pr/${b.changeset.id}`}>{b.changeset.pr ? 'Pull request' : 'Card'}: {b.changeset.title} · {STATUS[b.changeset.status] ?? b.changeset.status}</a>}
              <span className="muted" style={{ fontSize: 12 }}>{b.ahead} ahead · {b.behind} behind {c.target}</span>
              {b.conflicts.length > 0 && <span className="pill r" title={b.conflicts.join(', ')}>conflicts in {b.conflicts.length} file{b.conflicts.length === 1 ? '' : 's'}</span>}
              <span style={{ flex: 1 }} />
              {b.changeset?.worktree && editorLink(b.changeset.worktree) && <a className="btn quiet" href={editorLink(b.changeset.worktree)!}>Open in editor</a>}
              <CopyButton text={`git switch ${b.name}`} label="Copy checkout" />
              {!b.changeset || ['applied', 'rejected', 'reverted'].includes(b.changeset.status) ? (
                b.ahead > 0 && !b.name.startsWith('drydock/') && <button className="btn" onClick={() => (setStarting(b.name), setTitle(b.last.subject), setDescription(''))}>Start pull request</button>
              ) : null}
            </div>
            <div className="muted" style={{ fontSize: 12 }}>{b.last.subject} · {b.last.author} · {ago(b.last.at)}</div>
            {starting === b.name && (
              <div className="stack code-start">
                <input className="input" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Title" aria-label="Title" />
                <textarea className="input" rows={3} value={description} onChange={(e) => setDescription(e.target.value)} placeholder="What it changes, and why" aria-label="Description" />
                <div className="row" style={{ justifyContent: 'flex-end' }}>
                  <button className="btn" onClick={() => setStarting(null)}>Cancel</button>
                  <button className="btn primary" disabled={!title.trim()} onClick={start}>Start pull request into {c.target}</button>
                </div>
              </div>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
