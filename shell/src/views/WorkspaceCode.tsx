// A workspace's code, as in an IDE: an explorer (what waits for review, the
// files, the branches, your folder, the history) and what you opened beside
// it in tabs: a change's review, a file, the branches (with starting a pull
// request from one of yours), the history. Where cards land and the checks
// each version runs are settings (Landing, Checks: in Workspace settings).
import type { ChecksSettings, CodeInfo } from '@drydock/sdk';
import { useEffect, useState } from 'react';
import { api, message, useQuery } from '../lib/api';
import { go } from '../lib/router';
import { ReviewSheet } from './ReviewSheet';
import { View } from '../components/Catalog';
import { inSlot, useUi, type Item } from '../lib/ui';
import { FileView, FilesTree } from './WorkspaceFiles';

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

const OPEN_STATUS = ['ready', 'in_review', 'checking', 'changes_requested', 'open'];

/** What is open in the editor: a change (c:<id>), a file (f:<path>), the branches, your folder, the history. */
type Open = { kind: 'change'; id: string; title: string } | { kind: 'file'; path: string } | { kind: 'page'; page: Item } | { kind: 'branches' | 'folder' | 'history' };
const keyOf = (o: Open) => (o.kind === 'change' ? `c:${o.id}` : o.kind === 'file' ? `f:${o.path}` : o.kind === 'page' ? `p:${o.page.package}.${o.page.id}` : o.kind);
const labelOf = (o: Open) => (o.kind === 'change' ? o.title : o.kind === 'file' ? o.path.split('/').pop()! : o.kind === 'page' ? (o.page.label ?? o.page.id) : o.kind === 'branches' ? 'Branches' : o.kind === 'folder' ? 'Your folder' : 'History');

export function WorkspaceCode({ id, open }: { id: string; open?: string }) {
  const code = useQuery(() => api.call('workspaces.code', { id }), [id], ['changesets', 'workspaces']);
  const ui = useUi();
  // packages' panels: their pages that name Code as their place
  const panels = inSlot(ui.data, 'workspace.tabs').filter((p) => p.place === 'code');
  const [error, setError] = useState<string | null>(null);
  const [tabs, setTabs] = useState<Open[]>([]);
  const c = code.data;
  // a card's change set before its first submission holds nothing to review yet: listed last, as work in progress
  const rank = (b: CodeInfo['branches'][number]) => OPEN_STATUS.indexOf(b.changeset!.status) + (unsubmitted(b) ? OPEN_STATUS.length : 0);
  const waiting = (c?.branches ?? []).filter((b) => b.changeset && OPEN_STATUS.includes(b.changeset.status)).sort((a, b) => rank(a) - rank(b));
  const parse = (key?: string): Open | null => {
    if (!key) return null;
    if (key.startsWith('f:')) return { kind: 'file', path: key.slice(2) };
    if (key.startsWith('p:')) {
      const page = panels.find((p) => `${p.package}.${p.id}` === key.slice(2));
      return page ? { kind: 'page', page } : null;
    }
    if (key.startsWith('c:')) {
      const b = (c?.branches ?? []).find((x) => x.changeset?.id === key.slice(2));
      return { kind: 'change', id: key.slice(2), title: b?.changeset?.title ?? 'Change' };
    }
    return key === 'branches' || key === 'folder' || key === 'history' ? { kind: key } : null;
  };
  // what opens with no address: the first change waiting for you, else the first with something to read, else your folder
  const first = waiting.find((b) => b.changeset!.status === 'ready') ?? waiting.find((b) => !unsubmitted(b));
  const current = parse(open) ?? (first ? { kind: 'change' as const, id: first.changeset!.id, title: first.changeset!.title } : { kind: 'folder' as const });
  useEffect(() => {
    if (c) setTabs((t) => (t.some((x) => keyOf(x) === keyOf(current)) ? t : [...t, current].slice(-6)));
  }, [keyOf(current), !!c]);
  const show = (o: Open) => go('workspaces', id, 'code', keyOf(o));
  const close = (o: Open) => {
    const rest = tabs.filter((x) => keyOf(x) !== keyOf(o));
    setTabs(rest);
    if (keyOf(o) === keyOf(current)) show(rest.at(-1) ?? { kind: 'folder' });
  };
  if (code.error) return <div className="page error">{code.error}</div>;
  if (!c) return <div className="page muted">Loading…</div>;
  if (!c.git) return <div className="page"><p className="muted">This workspace’s folder is not a git repository yet. Set a remote under Settings (it sets git up), or run <code>git init</code> in {c.folder ?? 'its folder'}.</p></div>;
  const on = (o: Open) => keyOf(o) === keyOf(current);
  return (
    <div className="ide">
      <nav className="ide-side" aria-label="Explorer">
        <details open>
          <summary>Changes <span className="muted">{waiting.filter((b) => b.changeset!.status === 'ready').length ? `${waiting.filter((b) => b.changeset!.status === 'ready').length} for you` : ''}</span></summary>
          {waiting.length === 0 && <div className="muted ide-empty">No work in progress or in review.</div>}
          {waiting.map((b) => {
            const o: Open = { kind: 'change', id: b.changeset!.id, title: b.changeset!.title };
            return (
              <button key={b.name} className={`ide-row${on(o) ? ' on' : ''}`} onClick={() => show(o)} title={b.name}>
                <span className={`ide-dot ${b.changeset!.status === 'ready' ? 'you' : ''}`} aria-hidden />
                <span className="ide-name">{b.changeset!.title}</span>
                <span className="muted ide-meta">{unsubmitted(b) ? (b.changeset!.worker ? `${b.changeset!.worker} on it, nothing yet` : 'nothing submitted yet') : (STATUS[b.changeset!.status] ?? b.changeset!.status)}{b.conflicts.length ? ' · conflicts' : ''}</span>
              </button>
            );
          })}
        </details>
        <details open>
          <summary>Files</summary>
          <FilesTree id={id} file={current.kind === 'file' ? current.path : undefined} onPick={(path) => show({ kind: 'file', path })} />
        </details>
        <details>
          <summary>More</summary>
          {(['folder', 'branches', 'history'] as const).map((k) => (
            <button key={k} className={`ide-row${current.kind === k ? ' on' : ''}`} onClick={() => show({ kind: k })}>
              <span className="ide-name">{labelOf({ kind: k })}</span>
              <span className="muted ide-meta">{k === 'branches' ? c.branches.length : k === 'folder' ? (c.dirty.length ? `${c.dirty.length} uncommitted` : c.current ?? '') : c.target}</span>
            </button>
          ))}
        </details>
        {panels.length > 0 && (
          <details open>
            <summary>From packages</summary>
            {panels.map((p) => {
              const o: Open = { kind: 'page', page: p };
              return <button key={`${p.package}.${p.id}`} className={`ide-row${on(o) ? ' on' : ''}`} onClick={() => show(o)}><span className="ide-name">{p.label ?? p.id}</span><span className="muted ide-meta">{p.package}</span></button>;
            })}
          </details>
        )}
        <a className="ide-row ide-settings" href={`#/workspaces/${id}/settings`}>Where work lands, and checks · Settings</a>
      </nav>
      <section className="ide-main" aria-label={labelOf(current)}>
        <div className="ide-tabs" role="tablist" aria-label="Open">
          {tabs.map((o) => (
            <span key={keyOf(o)} className={`ide-tab${on(o) ? ' on' : ''}`}>
              <button role="tab" aria-selected={on(o)} onClick={() => show(o)} title={o.kind === 'file' ? o.path : labelOf(o)}>{labelOf(o)}</button>
              <button className="ide-x" aria-label={`Close ${labelOf(o)}`} onClick={() => close(o)}>×</button>
            </span>
          ))}
        </div>
        {error && <div className="error" style={{ margin: 12 }}>{error}</div>}
        <div className="ide-body">
          {current.kind === 'change' && <ReviewSheet key={current.id} ids={[current.id]} title={current.title} />}
          {current.kind === 'file' && <FileView key={current.path} id={id} path={current.path} />}
          {current.kind === 'branches' && <div className="ide-pad"><Branches id={id} c={c} setError={setError} /></div>}
          {current.kind === 'history' && <div className="ide-pad"><History c={c} /></div>}
          {current.kind === 'folder' && <div className="ide-pad"><Folder c={c} /></div>}
          {current.kind === 'page' && <div className="ide-pad"><View pkg={current.page.package} view={current.page.view!} context={{ workspace: id }} /></div>}
        </div>
      </section>
    </div>
  );
}

/** A card's change set that nothing was submitted to yet (an agent works on the card; a daemon from before 30 Nov 2026 does not say). */
const unsubmitted = (b: CodeInfo['branches'][number]) => !!b.changeset && !b.changeset.pr && b.changeset.version === 0;

const STATUS: Record<string, string> = { open: 'open', checking: 'being checked', in_review: 'with the reviewer', changes_requested: 'changes asked', ready: 'waiting for you', applied: 'landed', rejected: 'turned down', reverted: 'undone' };

/** Your folder: its branch and what is uncommitted in it. */
function Folder({ c }: { c: CodeInfo }) {
  return (
    <section className="card stack">
      <b>Your folder</b>
      <div className="row muted" style={{ fontSize: 13 }}>
        <span>On <span className="mono">{c.current ?? '(detached)'}</span></span>
        <span>·</span>
        <span className="mono" style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{c.folder}</span>
        {c.folder && editorLink(c.folder) && <a className="btn quiet" href={editorLink(c.folder)!}>Open in editor</a>}
      </div>
      {c.dirty.length ? (
        <ul className="code-files">{c.dirty.map((f) => <li key={f.path}><span className="mono code-st">{f.status}</span> <span className="mono">{f.path}</span></li>)}</ul>
      ) : (
        <span className="muted" style={{ fontSize: 13 }}>Nothing uncommitted.</span>
      )}
    </section>
  );
}

/** The target's last commits, with the cards and pull requests they came from. */
function History({ c }: { c: CodeInfo }) {
  return (
    <section className="card stack">
      <b>History of <span className="mono">{c.target}</span></b>
      <ul className="code-log">
        {c.log.map((l) => (
          <li key={l.sha}>
            <span className="mono muted">{l.sha.slice(0, 7)}</span>
            <span className="code-subj">{l.subject}</span>
            {l.card && <a className="pill" href={`#/c/${l.card}`} title="The card it came from">{l.cardTitle ?? l.card}</a>}
            {l.pr && <a className="pill" href={`#/pr/${l.pr}`}>pull request</a>}
            <span className="muted">{l.author} · {ago(l.at)}</span>
          </li>
        ))}
      </ul>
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
  const set = (p: { target?: string; landing?: 'squash' | 'merge'; push?: boolean }) => api.call('workspaces.setGit', { id, ...p }).then(() => (setError(null), reload()), (e) => setError(message(e)));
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
      <span className="muted" style={{ fontSize: 13 }}>Approved work lands on {c.target} without touching your working tree. If you have {c.target} checked out, your folder is brought along, keeping your uncommitted edits to other files.</span>
      <label className="row" style={{ gap: 6 }}>
        <input type="checkbox" checked={c.push} disabled={!c.remote} onChange={(e) => set({ push: e.target.checked })} />
        <span>Let packages you approved to push (such as GitHub) push this workspace’s branches{c.remote ? <> to <span className="mono">{c.remote}</span></> : ''}</span>
      </label>
      {!c.remote && <span className="muted" style={{ fontSize: 13 }}>No remote yet: set one under Settings.</span>}
      <span className="muted" style={{ fontSize: 13 }}>Drydock itself never pushes. Pushing uses this computer’s own git sign-in, and is never forced.</span>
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
