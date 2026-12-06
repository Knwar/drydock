// Source control, as in an IDE, for your own folder: the agents' work at the
// top (what waits for you first), then your branch (switch or make one, pull
// and push), a message and Commit, and your files by where they are (staged,
// changed, new) with stage, unstage and discard. Each file opens its diff in a
// tab; the history opens each commit in one. All git runs in the daemon.
import type { CodeInfo, CommitDetail, GitFile, RepoStatus } from '@drydock/sdk';
import { ArrowDown, ArrowUp, ChevronDown, ChevronRight, FileText, GitBranch, Minus, Plus, RefreshCw, Undo2 } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { DiffText } from '../components/DiffText';
import { api, message, useQuery } from '../lib/api';
import { href } from '../lib/router';
import { ago } from '../lib/when';
import { LETTER_CLASS, letterName } from './WorkspaceFiles';

type Branch = CodeInfo['branches'][number];

const STATUS: Record<string, string> = { open: 'in progress', checking: 'being checked', in_review: 'with the reviewer', changes_requested: 'changes asked', ready: 'waiting for you' };

/** The agents' work in this workspace, by what it waits on: you first, then review, then work in progress. */
export function groupsOf(branches: Branch[]): { label: string; items: Branch[] }[] {
  const open = branches.filter((b) => b.changeset && STATUS[b.changeset.status]);
  return [
    { label: 'Waiting for you', items: open.filter((b) => b.changeset!.status === 'ready') },
    { label: 'In review', items: open.filter((b) => ['checking', 'in_review', 'changes_requested'].includes(b.changeset!.status)) },
    { label: 'In progress', items: open.filter((b) => b.changeset!.status === 'open') },
  ].filter((g) => g.items.length);
}

/** One change of an agent's, as a row: its card, who is on it, where it stands. */
export function WorkRow({ b, on, open }: { b: Branch; on: boolean; open: () => void }) {
  const cs = b.changeset!;
  const nothing = !cs.pr && cs.version === 0;
  return (
    <button type="button" className={`ide-row${on ? ' on' : ''}`} onClick={open} title={`${cs.title} · ${b.name}`}>
      <span className={`ide-dot ${cs.status === 'ready' ? 'you' : ''}`} aria-hidden />
      <span className="ide-name">{cs.title}</span>
      <span className="muted ide-meta">{nothing ? (cs.worker ? `${cs.worker}, nothing submitted` : 'nothing submitted') : `v${cs.version} · ${STATUS[cs.status] ?? cs.status}`}{b.conflicts.length ? ' · conflicts' : ''}</span>
    </button>
  );
}

type Mode = 'staged' | 'unstaged' | 'untracked';

export function SourceControl({ id, c, st, setSt, work, current, show }: { id: string; c: CodeInfo; st: RepoStatus | undefined; setSt: (s: RepoStatus) => void; work: Branch[]; current: string | null; show: (key: string, pin: boolean) => void }) {
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [discarding, setDiscarding] = useState<string | null>(null);
  const [branching, setBranching] = useState(false);
  const [name, setName] = useState('');
  const [shut, setShut] = useState<Set<string>>(new Set());
  const run = async (what: string, fn: () => Promise<RepoStatus | { status: RepoStatus }>, done?: string) => {
    setBusy(what);
    setError(null);
    setNote(null);
    try {
      const r = await fn();
      setSt('status' in r && !('git' in r) ? r.status : (r as RepoStatus));
      if (done) setNote(done);
      return true;
    } catch (e) {
      setError(message(e));
      return false;
    } finally {
      setBusy(null);
    }
  };
  if (!st) return <div className="muted ide-empty">Loading…</div>;
  const groups = groupsOf(work);
  const nStaged = st.staged.length;
  const nAll = st.changes.length + st.untracked.length;
  const commit = (all: boolean) => run('commit', () => api.call('workspaces.gitCommit', { id, message: msg, all }), 'Committed.').then((ok) => ok && setMsg(''));
  const lists: { key: string; label: string; files: GitFile[]; mode: Mode }[] = [
    { key: 'staged', label: 'Staged', files: st.staged, mode: 'staged' },
    { key: 'changes', label: 'Changes', files: st.changes, mode: 'unstaged' },
    { key: 'untracked', label: 'New files', files: st.untracked, mode: 'untracked' },
  ];
  return (
    <div className="scm">
      {/* the agents' work: first what waits for you */}
      <div className="ide-sec">Agents’ work</div>
      {!groups.length && <div className="muted ide-empty">No agent has work in progress or in review.</div>}
      {groups.map((g) => (
        <div key={g.label}>
          <div className="scm-sub">{g.label}</div>
          {g.items.map((b) => <WorkRow key={b.name} b={b} on={current === `c:${b.changeset!.id}`} open={() => show(`c:${b.changeset!.id}`, true)} />)}
        </div>
      ))}

      <div className="ide-sec scm-head">
        <span>Your folder</span>
        <button type="button" className="icon-btn" title="Look again" aria-label="Look at your folder again" onClick={() => run('refresh', () => api.call('workspaces.gitStatus', { id }))}><RefreshCw size={13} aria-hidden /></button>
      </div>
      <div className="scm-branch">
        <button type="button" className="btn quiet scm-switch" aria-expanded={branching} onClick={() => (setBranching((x) => !x), setName(''))} title="Switch branch, or make a new one">
          <GitBranch size={14} aria-hidden /> <span className="mono">{st.branch ?? `(detached at ${st.head ?? '?'})`}</span> <ChevronDown size={13} aria-hidden />
        </button>
        {st.upstream && (
          <span className="muted scm-ahead" title={`Against ${st.upstream}: ${st.ahead} to push, ${st.behind} to pull`}>
            <ArrowUp size={12} aria-hidden />{st.ahead} <ArrowDown size={12} aria-hidden />{st.behind}
          </span>
        )}
        {st.remote && (
          <span className="row" style={{ gap: 4, marginLeft: 'auto' }}>
            <button type="button" className="btn quiet" disabled={!!busy || !!st.busy || !st.upstream} title={st.upstream ? `Pull ${st.upstream}, fast-forward only` : 'Nothing to pull from: push the branch first'} onClick={() => run('pull', () => api.call('workspaces.gitPull', { id }), 'Pulled.')}>{busy === 'pull' ? 'Pulling…' : 'Pull'}</button>
            <button type="button" className="btn quiet" disabled={!!busy || !!st.busy || !st.branch} title={st.upstream ? `Push to ${st.upstream}; never forced` : 'Publish this branch to origin'} onClick={() => run('push', () => api.call('workspaces.gitPush', { id }), 'Pushed.')}>{busy === 'push' ? 'Pushing…' : st.upstream ? 'Push' : 'Publish'}</button>
          </span>
        )}
      </div>
      {branching && (
        <div className="scm-branches">
          {st.branches.filter((b) => b !== st.branch).map((b) => (
            <button key={b} type="button" className="ide-row" disabled={!!busy} onClick={() => run('switch', () => api.call('workspaces.gitSwitch', { id, branch: b }), `Switched to ${b}.`).then((ok) => ok && setBranching(false))}>
              <span className="ide-name mono">{b}</span>
              {b.startsWith('drydock/') && <span className="muted ide-meta">an agent’s</span>}
            </button>
          ))}
          <form className="row scm-new" onSubmit={(e) => (e.preventDefault(), name.trim() && run('switch', () => api.call('workspaces.gitSwitch', { id, branch: name.trim(), create: true }), `Made ${name.trim()} and switched to it.`).then((ok) => ok && setBranching(false)))}>
            <input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder={`New branch from ${st.branch ?? 'here'}`} aria-label="New branch name" />
            <button className="btn" disabled={!name.trim() || !!busy}>Make</button>
          </form>
        </div>
      )}
      {st.busy && <div className="pr-note bad scm-note">Your folder is in the middle of {st.busy === 'merging' ? 'a merge' : st.busy === 'rebasing' ? 'a rebase' : st.busy}. Finish it, or abort it, in a terminal; until then nothing can be committed, switched, pulled or pushed here.</div>}
      {error && <pre className="error scm-error" role="alert">{error}</pre>}
      {note && <div className="muted scm-note" role="status">{note}</div>}

      <div className="scm-commit">
        <textarea
          className="input"
          rows={2}
          value={msg}
          onChange={(e) => setMsg(e.target.value)}
          placeholder={`Message (${/Mac/.test(navigator.platform) ? '⌘' : 'Ctrl'}+Enter commits)`}
          aria-label="Commit message"
          onKeyDown={(e) => {
            // what is staged only: committing everything is the button that says so
            if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && msg.trim() && !busy) (e.preventDefault(), nStaged ? void commit(false) : setNote('Nothing is staged: stage files below, or use Commit all changes.'));
          }}
        />
        {nStaged > 0 || nAll === 0 ? (
          <button type="button" className="btn primary" disabled={!msg.trim() || !nStaged || !!busy || !!st.busy} onClick={() => commit(false)}>{busy === 'commit' ? 'Committing…' : `Commit${nStaged ? ` ${nStaged} staged` : ''}`}</button>
        ) : (
          <>
            <button type="button" className="btn primary" disabled={!msg.trim() || !!busy || !!st.busy} onClick={() => commit(true)}>{busy === 'commit' ? 'Committing…' : `Commit all ${nAll} changes`}</button>
            <span className="muted scm-hint">Nothing is staged: this stages every change, new files too, then commits. Or stage files one by one below.</span>
          </>
        )}
      </div>

      {st.conflicted.length > 0 && (
        <>
          <div className="scm-sub">In conflict</div>
          {st.conflicted.map((f) => <FileRow key={f.path} f={f} on={false} open={(pin) => show(`f:${f.path}`, pin)} />)}
        </>
      )}
      {lists.map((l) =>
        l.files.length ? (
          <div key={l.key}>
            <div className="scm-sub row">
              <button type="button" className="scm-fold" aria-expanded={!shut.has(l.key)} onClick={() => setShut((s) => (s.has(l.key) ? new Set([...s].filter((x) => x !== l.key)) : new Set(s).add(l.key)))}>
                {shut.has(l.key) ? <ChevronRight size={12} aria-hidden /> : <ChevronDown size={12} aria-hidden />} {l.label} <span className="pill">{l.files.length}</span>
              </button>
              <span style={{ flex: 1 }} />
              {l.mode === 'staged' ? (
                <button type="button" className="icon-btn" disabled={!!busy || !!st.busy} title="Unstage all" aria-label="Unstage all" onClick={() => run('unstage', () => api.call('workspaces.gitUnstage', { id, paths: l.files.map((f) => f.path) }))}><Minus size={14} aria-hidden /></button>
              ) : (
                <button type="button" className="icon-btn" disabled={!!busy || !!st.busy} title={`Stage all ${l.label.toLowerCase()}`} aria-label={`Stage all ${l.label.toLowerCase()}`} onClick={() => run('stage', () => api.call('workspaces.gitStage', { id, paths: l.files.map((f) => f.path) }))}><Plus size={14} aria-hidden /></button>
              )}
            </div>
            {!shut.has(l.key) &&
              l.files.map((f) => {
                const key = `d:${l.mode}:${f.path}`;
                return (
                  <div key={key}>
                    <FileRow f={f} on={current === key} open={(pin) => show(key, pin)}>
                      <button type="button" className="icon-btn" title="Open the file" aria-label={`Open ${f.path}`} onClick={() => show(`f:${f.path}`, false)} disabled={f.status === 'D'}><FileText size={13} aria-hidden /></button>
                      {l.mode === 'unstaged' && <button type="button" className="icon-btn" title="Discard these changes" aria-label={`Discard the changes to ${f.path}`} disabled={!!busy || !!st.busy} onClick={() => setDiscarding(f.path)}><Undo2 size={13} aria-hidden /></button>}
                      {l.mode === 'staged' ? (
                        <button type="button" className="icon-btn" title="Unstage" aria-label={`Unstage ${f.path}`} disabled={!!busy || !!st.busy} onClick={() => run('unstage', () => api.call('workspaces.gitUnstage', { id, paths: [f.path] }))}><Minus size={14} aria-hidden /></button>
                      ) : (
                        <button type="button" className="icon-btn" title="Stage" aria-label={`Stage ${f.path}`} disabled={!!busy || !!st.busy} onClick={() => run('stage', () => api.call('workspaces.gitStage', { id, paths: [f.path] }))}><Plus size={14} aria-hidden /></button>
                      )}
                    </FileRow>
                    {discarding === f.path && l.mode === 'unstaged' && (
                      <div className="scm-confirm" role="alert">
                        <span>Discard your changes to <span className="mono">{f.path}</span>? It goes back to {st.staged.some((x) => x.path === f.path) ? 'what is staged' : 'the last commit'}. This cannot be undone.</span>
                        <span className="row" style={{ gap: 6 }}>
                          <button type="button" className="btn danger" autoFocus onClick={() => run('discard', () => api.call('workspaces.gitDiscard', { id, paths: [f.path] }), `Discarded the changes to ${f.path}.`).then(() => setDiscarding(null))}>Discard</button>
                          <button type="button" className="btn" onClick={() => setDiscarding(null)}>Keep them</button>
                        </span>
                      </div>
                    )}
                  </div>
                );
              })}
          </div>
        ) : null,
      )}
      {!st.staged.length && !st.changes.length && !st.untracked.length && !st.conflicted.length && <div className="muted ide-empty">Nothing changed since the last commit.</div>}
      {st.truncated && <div className="muted ide-empty">More files changed than are listed here.</div>}

      <div className="ide-sec">More</div>
      <button type="button" className={`ide-row${current === 'history' ? ' on' : ''}`} onClick={() => show('history', true)}><span className="ide-name">History</span><span className="muted ide-meta mono">{st.branch ?? ''}</span></button>
      <button type="button" className={`ide-row${current === 'branches' ? ' on' : ''}`} onClick={() => show('branches', true)}><span className="ide-name">Branches and pull requests</span><span className="muted ide-meta">{c.branches.length}</span></button>
    </div>
  );
}

function FileRow({ f, on, open, children }: { f: GitFile; on: boolean; open: (pin: boolean) => void; children?: ReactNode }) {
  const name = f.path.split('/').pop()!;
  const dir = f.path.slice(0, -name.length - 1);
  return (
    <div className={`ide-row scm-file${on ? ' on' : ''}`}>
      <button type="button" className="scm-open" onClick={() => open(false)} onDoubleClick={() => open(true)} title={`${f.path}${f.from ? ` (was ${f.from})` : ''}: ${letterName(f.status)}`}>
        <span className={`ide-name${f.status === 'D' ? ' scm-gone' : ''}`}>{name} <span className="muted">{dir}</span></span>
      </button>
      <span className="scm-acts">{children}</span>
      <span className={`fx-git fx-${LETTER_CLASS[f.status] ?? 'a'}`} aria-label={letterName(f.status)}>{f.status}</span>
    </div>
  );
}

const MODE: Record<Mode, string> = { staged: 'Staged: what the next commit takes, against the last commit', unstaged: 'Not staged: your edits, against what is staged', untracked: 'A new file git does not track yet: all of it is added' };

/** A file's diff in your folder, staged, not staged, or new. */
export function FolderDiff({ id, mode, path, rev, openFile }: { id: string; mode: Mode; path: string; rev: string; openFile: () => void }) {
  const [d, setD] = useState<{ diff: string; truncated: boolean } | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api.call('workspaces.gitDiff', { id, path, mode }).then((x) => (setD(x), setError(null)), (e) => setError(message(e)));
  }, [id, path, mode, rev]);
  return (
    <>
      <header className="fx-head">
        <span className="fx-path">{path}</span>
        <button type="button" className="btn quiet" onClick={openFile}>Open the file</button>
      </header>
      <div className="fx-diff">
        <div className="muted" style={{ fontSize: 12.5 }}>{MODE[mode]}</div>
        {error ? <div className="error">{error}</div> : !d ? <div className="muted">Loading…</div> : d.diff.trim() ? <DiffText diff={d.diff} /> : <div className="muted">{mode === 'staged' ? 'Nothing of this file is staged now.' : mode === 'unstaged' ? 'No unstaged changes to this file now.' : 'This file is empty.'}</div>}
        {d?.truncated && <div className="muted">The diff is too long to show whole.</div>}
      </div>
    </>
  );
}

/** The commits of your folder's current branch, with the cards and pull requests they landed from; each opens in a tab. */
export function History({ id, branch, current, show }: { id: string; branch: string | null; current: string | null; show: (key: string, pin: boolean) => void }) {
  const [n, setN] = useState(100);
  const log = useQuery(() => api.call('workspaces.gitLog', { id, limit: n }), [id, n, branch], ['changesets']);
  return (
    <section className="card stack">
      <b>History of <span className="mono">{branch ?? 'HEAD'}</span></b>
      {log.error && <div className="error">{log.error}</div>}
      {log.data && !log.data.commits.length && <span className="muted">No commits yet.</span>}
      <ul className="code-log">
        {log.data?.commits.map((l) => (
          <li key={l.sha} className={current === `k:${l.sha}` ? 'on' : ''}>
            <button type="button" className="code-commit" onClick={() => show(`k:${l.sha}`, false)} onDoubleClick={() => show(`k:${l.sha}`, true)}>
              <span className="mono muted">{l.sha.slice(0, 7)}</span> <span className="code-subj">{l.subject}</span>
            </button>
            {l.card && <a className="pill" href={`#/c/${l.card}`} title="The card it came from">{l.cardTitle ?? l.card}</a>}
            {l.pr && <a className="pill" href={href('pr', l.pr)}>pull request</a>}
            <span className="muted">{l.author} · {ago(l.at)} ago</span>
          </li>
        ))}
      </ul>
      {log.data?.more && <button type="button" className="btn quiet" onClick={() => setN((x) => x + 100)}>Show older commits</button>}
    </section>
  );
}

/** One commit: its message, who and when, and the files it changed, each with its diff. */
export function CommitView({ id, sha, openFile }: { id: string; sha: string; openFile: (path: string) => void }) {
  const [c, setC] = useState<CommitDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [diffs, setDiffs] = useState<Record<string, string>>({});
  useEffect(() => {
    api.call('workspaces.gitShow', { id, sha }).then(setC, (e) => setError(message(e)));
  }, [id, sha]);
  const load = (path: string) => diffs[path] === undefined && api.call('workspaces.gitDiff', { id, path, mode: 'commit', sha }).then((d) => setDiffs((x) => ({ ...x, [path]: d.diff })), (e) => setDiffs((x) => ({ ...x, [path]: `(${message(e)})` })));
  if (error) return <div className="error ide-pad">{error}</div>;
  if (!c) return <div className="muted ide-pad">Loading…</div>;
  return (
    <div className="ide-pad stack">
      <section className="card stack">
        <h2 className="pr-title" style={{ margin: 0 }}>{c.subject}</h2>
        {c.body && <div className="pr-desc" style={{ whiteSpace: 'pre-wrap' }}>{c.body}</div>}
        <div className="row muted" style={{ fontSize: 13 }}>
          <span>{c.author} <span className="mono">&lt;{c.email}&gt;</span></span>
          <span>·</span>
          <span title={c.at}>{new Date(c.at).toLocaleString()} ({ago(c.at)} ago)</span>
          <span>·</span>
          <span className="mono">{c.sha.slice(0, 10)}</span>
          {c.parents.length > 1 && <span>· a merge of {c.parents.length} parents (shown against the first)</span>}
          {c.card && <a className="pill" href={`#/c/${c.card}`}>{c.cardTitle ?? c.card}</a>}
          {c.pr && <a className="pill" href={href('pr', c.pr)}>pull request</a>}
        </div>
      </section>
      <b>{c.files.length} file{c.files.length === 1 ? '' : 's'} changed</b>
      {c.files.map((f) => (
        <details key={f.path} className="cm-file" onToggle={(e) => (e.currentTarget as HTMLDetailsElement).open && load(f.path)}>
          <summary className="row">
            <span className={`fx-git fx-${LETTER_CLASS[f.status] ?? 'a'}`} aria-label={letterName(f.status)}>{f.status}</span>
            <span className="mono" style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis' }}>{f.path}</span>
            <span className="muted">{f.additions !== null ? `+${f.additions} −${f.deletions}` : 'binary'}</span>
            {f.status !== 'D' && <button type="button" className="btn quiet" onClick={(e) => (e.preventDefault(), openFile(f.path))}>Open</button>}
          </summary>
          {diffs[f.path] === undefined ? <div className="muted">Loading…</div> : diffs[f.path].trim() ? <DiffText diff={diffs[f.path]} /> : <div className="muted">No change to its text (its mode, or a binary file).</div>}
        </details>
      ))}
    </div>
  );
}
