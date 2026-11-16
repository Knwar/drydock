// A workspace's code: where cards land and how, the checks each version runs,
// your folder's state, every branch (its card or pull request, how far it is
// from the target, conflicts), the target's history with the cards it came
// from, and starting a pull request from a branch of yours.
import type { ChecksSettings, CodeInfo } from '@drydock/sdk';
import { useEffect, useState } from 'react';
import { api, message, useQuery } from '../lib/api';
import { go } from '../lib/router';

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

export function WorkspaceCode({ id }: { id: string }) {
  const code = useQuery(() => api.call('workspaces.code', { id }), [id], ['changesets', 'workspaces']);
  const [error, setError] = useState<string | null>(null);
  if (code.error) return <div className="page error">{code.error}</div>;
  if (!code.data) return <div className="page muted">Loading…</div>;
  const c = code.data;
  if (!c.git) return <div className="page"><p className="muted">This workspace’s folder is not a git repository yet. Set a remote under Settings (it sets git up), or run <code>git init</code> in {c.folder ?? 'its folder'}.</p></div>;
  return (
    <div className="stack code-tab">
      {error && <div className="error">{error}</div>}
      <Landing id={id} c={c} reload={code.reload} setError={setError} />
      <Checks id={id} setError={setError} />
      <section className="card stack">
        <b>Your folder</b>
        <div className="row muted" style={{ fontSize: 13 }}>
          <span>On <span className="mono">{c.current ?? '(detached)'}</span></span>
          <span>·</span>
          <span className="mono" style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{c.folder}</span>
          {c.folder && editorLink(c.folder) && <a className="btn quiet" href={editorLink(c.folder)!}>Open in editor</a>}
        </div>
        {c.dirty.length ? (
          <details>
            <summary>{c.dirty.length} uncommitted file{c.dirty.length === 1 ? '' : 's'}</summary>
            <ul className="code-files">{c.dirty.map((f) => <li key={f.path}><span className="mono code-st">{f.status}</span> <span className="mono">{f.path}</span></li>)}</ul>
          </details>
        ) : (
          <span className="muted" style={{ fontSize: 13 }}>Nothing uncommitted.</span>
        )}
      </section>
      <Branches id={id} c={c} setError={setError} />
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
    </div>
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
  const STATUS: Record<string, string> = { open: 'open', checking: 'being checked', in_review: 'with the reviewer', changes_requested: 'changes asked', ready: 'waiting for you', applied: 'landed', rejected: 'turned down', reverted: 'undone' };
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
