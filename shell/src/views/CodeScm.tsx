// Source control, as in an IDE, for your own folder: the agents' work at the
// top (what waits for you first), then your branch (fetch, sync, pull, push;
// switch, make from any branch, merge in, rename, delete; local and remote), a
// merge or rebase to continue or abort, a message and Commit (amend, commit and
// push), your files by where they are (staged, changed, new) with stage, unstage
// and discard, stashes, the branch's pull request on GitHub, and undoing the last
// commit. Each file opens its diff in a tab; the history opens each commit in one.
// All git runs in the daemon; Drydock never pushes to the main branch.
import type { CodeInfo, CommitDetail, GitFile, RepoStatus } from '@drydock/sdk';
import { Archive, ArrowDown, ArrowUp, ChevronDown, ChevronRight, Download, FileText, GitBranch, GitMerge, GitPullRequest, Minus, Pencil, Plus, RefreshCw, Trash2, Undo2 } from 'lucide-react';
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
  const [from, setFrom] = useState('');
  const [renaming, setRenaming] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<{ branch: string; force: boolean } | null>(null);
  const [amend, setAmend] = useState(false);
  const [diverged, setDiverged] = useState(false);
  const [stashList, setStashList] = useState<{ index: number; message: string; at: string }[]>([]);
  const loadStashes = () => api.call('workspaces.gitStashes', { id }).then(setStashList, () => setStashList([]));
  // as an IDE does: what the remote has, when the Code tab opens (at most every 3 minutes)
  useEffect(() => {
    api.call('workspaces.gitFetch', { id, ifStale: true }).then(setSt, () => {});
  }, [id]);
  useEffect(() => {
    void loadStashes();
  }, [id, st?.stashes]);
  const run = async (what: string, fn: () => Promise<RepoStatus | { status: RepoStatus }>, done?: string) => {
    setBusy(what);
    setError(null);
    setNote(null);
    setDiverged(false);
    try {
      const r = await fn();
      setSt('status' in r && !('git' in r) ? r.status : (r as RepoStatus));
      if (done) setNote(done);
      return true;
    } catch (e) {
      setError(message(e));
      if (/both moved on/.test(message(e))) setDiverged(true);
      return false;
    } finally {
      setBusy(null);
    }
  };
  if (!st) return <div className="muted ide-empty">Loading…</div>;
  const groups = groupsOf(work);
  const nStaged = st.staged.length;
  const nAll = st.changes.length + st.untracked.length;
  const onMain = !!st.branch && st.branch === st.main;
  const commit = async (all: boolean, thenPush = false) => {
    const ok = await run('commit', () => api.call('workspaces.gitCommit', { id, message: msg, all, amend }), amend ? 'Amended.' : 'Committed.');
    if (!ok) return;
    setMsg('');
    setAmend(false);
    if (thenPush) await run('push', () => api.call('workspaces.gitPush', { id }), 'Committed and pushed.');
  };
  const pull = (how: 'ff' | 'merge' | 'rebase') => run('pull', () => api.call('workspaces.gitPull', { id, how }), 'Pulled.');
  const sync = () => run('sync', () => api.call('workspaces.gitSync', { id }), onMain ? 'Pulled.' : 'Synced.');
  const mergeIn = (b: string) =>
    run('merge', async () => {
      const r = await api.call('workspaces.gitMerge', { id, from: b });
      setNote(r.conflicts.length ? `Merging ${b}: ${r.conflicts.length} file${r.conflicts.length === 1 ? '' : 's'} in conflict.` : `Merged ${b}.`);
      return r.status;
    }).then((ok) => ok && setBranching(false));
  const removeBranch = async () => {
    const d = deleting!;
    setBusy('delete');
    setError(null);
    try {
      setSt(await api.call('workspaces.gitDeleteBranch', { id, branch: d.branch, force: d.force }));
      setNote(`Deleted ${d.branch}.`);
      setDeleting(null);
    } catch (e) {
      if (!d.force && /on no other branch/.test(message(e))) setDeleting({ branch: d.branch, force: true });
      else (setError(message(e)), setDeleting(null));
    } finally {
      setBusy(null);
    }
  };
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
        {st.remote && <button type="button" className="icon-btn" disabled={!!busy} title="Fetch: see what the remote has now" aria-label="Fetch from the remote" onClick={() => run('fetch', () => api.call('workspaces.gitFetch', { id }), 'Fetched.')}><Download size={13} aria-hidden /></button>}
        <button type="button" className="icon-btn" title="Look again" aria-label="Look at your folder again" onClick={() => run('refresh', () => api.call('workspaces.gitStatus', { id }))}><RefreshCw size={13} aria-hidden /></button>
      </div>
      <div className="scm-branch">
        <button type="button" className="btn quiet scm-switch" aria-expanded={branching} onClick={() => (setBranching((x) => !x), setName(''), setFrom(''))} title="Branches: switch, make, merge, rename or delete">
          <GitBranch size={14} aria-hidden /> <span className="mono">{st.branch ?? `(detached at ${st.head ?? '?'})`}</span> <ChevronDown size={13} aria-hidden />
        </button>
        {st.upstream && (
          <span className="muted scm-ahead" title={`Against ${st.upstream}: ${st.ahead} to push, ${st.behind} to pull`}>
            <ArrowUp size={12} aria-hidden />{st.ahead} <ArrowDown size={12} aria-hidden />{st.behind}
          </span>
        )}
        {st.remote && (
          <span className="row" style={{ gap: 4, marginLeft: 'auto' }}>
            {st.upstream && <button type="button" className="btn quiet" disabled={!!busy || !!st.busy} title={onMain ? `Pull ${st.upstream} (Drydock never pushes to ${st.main})` : `Pull ${st.upstream}, then push`} onClick={() => sync()}>{busy === 'sync' ? 'Syncing…' : onMain ? 'Sync (pull)' : 'Sync'}</button>}
            <button type="button" className="btn quiet" disabled={!!busy || !!st.busy || !st.upstream} title={st.upstream ? `Pull ${st.upstream}, fast-forward only` : 'Nothing to pull from: publish the branch first'} onClick={() => pull('ff')}>{busy === 'pull' ? 'Pulling…' : 'Pull'}</button>
            <button type="button" className="btn quiet" disabled={!!busy || !!st.busy || !st.branch || onMain} title={onMain ? `Drydock never pushes to ${st.main}: make a branch, push that, and open a pull request` : st.upstream ? `Push to ${st.upstream}; never forced` : 'Publish this branch to origin'} onClick={() => run('push', () => api.call('workspaces.gitPush', { id }), 'Pushed.')}>{busy === 'push' ? 'Pushing…' : st.upstream ? 'Push' : 'Publish'}</button>
          </span>
        )}
      </div>
      {branching && (
        <div className="scm-branches">
          {st.branches.filter((b) => b !== st.branch).map((b) => (
            <div key={b} className="ide-row scm-file">
              <button type="button" className="scm-open" disabled={!!busy} onClick={() => run('switch', () => api.call('workspaces.gitSwitch', { id, branch: b }), `Switched to ${b}.`).then((ok) => ok && setBranching(false))} title={`Switch to ${b}`}>
                <span className="ide-name mono">{b}</span>
                {b === st.main && <span className="muted ide-meta">main</span>}
                {b.startsWith('drydock/') && <span className="muted ide-meta">an agent’s</span>}
              </button>
              <span className="scm-acts">
                <button type="button" className="icon-btn" title={`Merge ${b} into ${st.branch ?? 'this'}`} aria-label={`Merge ${b} into the current branch`} disabled={!!busy || !!st.busy || !st.branch} onClick={() => mergeIn(b)}><GitMerge size={13} aria-hidden /></button>
                <button type="button" className="icon-btn" title="Rename" aria-label={`Rename ${b}`} disabled={!!busy} onClick={() => (setRenaming(b), setName(b))}><Pencil size={13} aria-hidden /></button>
                <button type="button" className="icon-btn" title="Delete this branch here (never on the remote)" aria-label={`Delete ${b}`} disabled={!!busy || b === st.main} onClick={() => setDeleting({ branch: b, force: false })}><Trash2 size={13} aria-hidden /></button>
              </span>
            </div>
          ))}
          {renaming && (
            <form className="row scm-new" onSubmit={(e) => (e.preventDefault(), name.trim() && run('rename', () => api.call('workspaces.gitRenameBranch', { id, from: renaming, to: name.trim() }), `Renamed ${renaming} to ${name.trim()}.`).then((ok) => ok && (setRenaming(null), setName(''))))}>
              <input className="input" autoFocus value={name} onChange={(e) => setName(e.target.value)} aria-label={`New name for ${renaming}`} />
              <button className="btn" disabled={!name.trim() || name.trim() === renaming || !!busy}>Rename</button>
              <button type="button" className="btn quiet" onClick={() => (setRenaming(null), setName(''))}>Cancel</button>
            </form>
          )}
          {deleting && (
            <div className="scm-confirm" role="alert">
              <span>{deleting.force ? <>Delete <span className="mono">{deleting.branch}</span> anyway? Its commits are on no other branch and are lost.</> : <>Delete <span className="mono">{deleting.branch}</span> here? The remote’s copy stays.</>}</span>
              <span className="row" style={{ gap: 6 }}>
                <button type="button" className="btn danger" autoFocus onClick={() => removeBranch()}>Delete</button>
                <button type="button" className="btn" onClick={() => setDeleting(null)}>Keep it</button>
              </span>
            </div>
          )}
          {st.remoteBranches.length > 0 && <div className="scm-sub">On the remote</div>}
          {st.remoteBranches.map((b) => (
            <div key={b} className="ide-row scm-file">
              <button type="button" className="scm-open" disabled={!!busy} onClick={() => run('switch', () => api.call('workspaces.gitSwitch', { id, branch: b }), `Switched to ${b.slice(7)}, tracking ${b}.`).then((ok) => ok && setBranching(false))} title={`Switch to ${b.slice(7)}, a new local branch tracking ${b}`}>
                <span className="ide-name mono">{b}</span>
              </button>
              <span className="scm-acts">
                <button type="button" className="icon-btn" title={`Merge ${b} into ${st.branch ?? 'this'}`} aria-label={`Merge ${b} into the current branch`} disabled={!!busy || !!st.busy || !st.branch} onClick={() => mergeIn(b)}><GitMerge size={13} aria-hidden /></button>
              </span>
            </div>
          ))}
          <form className="row scm-new" onSubmit={(e) => (e.preventDefault(), name.trim() && !renaming && run('switch', () => api.call('workspaces.gitSwitch', { id, branch: name.trim(), create: true, ...(from ? { from } : {}) }), `Made ${name.trim()} and switched to it.`).then((ok) => ok && setBranching(false)))}>
            <input className="input" value={renaming ? '' : name} disabled={!!renaming} onChange={(e) => setName(e.target.value)} placeholder="New branch" aria-label="New branch name" />
            <select className="input scm-from" value={from} onChange={(e) => setFrom(e.target.value)} aria-label="Start it from">
              <option value="">from {st.branch ?? 'here'}</option>
              {[...st.branches.filter((b) => b !== st.branch), ...(st.main && !st.remoteBranches.includes(`origin/${st.main}`) ? [`origin/${st.main}`] : []), ...st.remoteBranches].map((b) => <option key={b} value={b}>from {b}</option>)}
            </select>
            <button className="btn" disabled={!name.trim() || !!busy || !!renaming}>Make</button>
          </form>
        </div>
      )}
      {st.busy && (
        <div className="pr-note bad scm-note">
          <div>Your folder is in the middle of {st.busy === 'merging' ? 'a merge' : st.busy === 'rebasing' ? 'a rebase' : st.busy}. {st.conflicted.length ? `Resolve the ${st.conflicted.length} file${st.conflicted.length === 1 ? '' : 's'} in conflict below, stage each, then continue; or abort to go back.` : 'Nothing is in conflict now: continue to finish it, or abort to go back.'}</div>
          <span className="row" style={{ gap: 6, marginTop: 6 }}>
            <button type="button" className="btn" disabled={!!busy || st.conflicted.length > 0} onClick={() => run('continue', () => api.call('workspaces.gitContinue', { id }), st.busy === 'merging' ? 'Merged.' : 'Done.')}>{st.busy === 'merging' ? 'Commit the merge' : 'Continue'}</button>
            <button type="button" className="btn quiet" disabled={!!busy} onClick={() => run('abort', () => api.call('workspaces.gitAbort', { id }), 'Aborted: your folder is back where it was.')}>Abort</button>
          </span>
        </div>
      )}
      {error && <pre className="error scm-error" role="alert">{error}</pre>}
      {diverged && (
        <div className="row scm-note" style={{ gap: 6 }}>
          <button type="button" className="btn" disabled={!!busy} onClick={() => pull('merge')}>Pull with a merge</button>
          <button type="button" className="btn quiet" disabled={!!busy} onClick={() => pull('rebase')}>Pull with a rebase</button>
        </div>
      )}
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
            if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && msg.trim() && !busy) (e.preventDefault(), nStaged || amend ? void commit(false) : setNote('Nothing is staged: stage files below, or use Commit all changes.'));
          }}
        />
        <label className="row muted scm-hint" style={{ gap: 6 }} title={st.pushed ? 'The last commit is already pushed: it is not rewritten' : 'Change the last commit instead of making a new one'}>
          <input type="checkbox" checked={amend} disabled={st.pushed || !st.head} onChange={(e) => setAmend(e.target.checked)} /> Amend the last commit
        </label>
        <span className="row" style={{ gap: 6 }}>
          {nStaged > 0 || nAll === 0 || amend ? (
            <button type="button" className="btn primary" disabled={!msg.trim() || (!nStaged && !amend) || !!busy || st.busy === 'rebasing'} onClick={() => commit(false)}>{busy === 'commit' ? 'Committing…' : amend ? 'Amend' : `Commit${nStaged ? ` ${nStaged} staged` : ''}`}</button>
          ) : (
            <button type="button" className="btn primary" disabled={!msg.trim() || !!busy || !!st.busy} onClick={() => commit(true)}>{busy === 'commit' ? 'Committing…' : `Commit all ${nAll} changes`}</button>
          )}
          {st.remote && st.branch && !onMain && !amend && (
            <button type="button" className="btn" disabled={!msg.trim() || (!nStaged && !nAll) || !!busy || !!st.busy} title={`Commit, then ${st.upstream ? 'push' : 'publish'} ${st.branch}`} onClick={() => commit(!nStaged, true)}>{st.upstream ? 'Commit and push' : 'Commit and publish'}</button>
          )}
        </span>
        {!nStaged && nAll > 0 && !amend && <span className="muted scm-hint">Nothing is staged: this stages every change, new files too, then commits. Or stage files one by one below.</span>}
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

      <div className="ide-sec scm-head">
        <span>Stashes{st.stashes ? ` (${st.stashes})` : ''}</span>
        <button type="button" className="icon-btn" disabled={!!busy || !!st.busy || (!nStaged && !nAll)} title="Stash your changes, new files too" aria-label="Stash your changes" onClick={() => run('stash', () => api.call('workspaces.gitStash', { id, message: msg.trim() }), 'Stashed: your folder is back to the last commit.').then(() => loadStashes())}><Archive size={13} aria-hidden /></button>
      </div>
      {st.stashes === 0 && <div className="muted ide-empty">No stashes. Stash puts your changes aside (the message above names it).</div>}
      {stashList.map((x) => (
        <div key={x.index} className="ide-row scm-file">
          <span className="ide-name" title={`${x.message} · ${ago(x.at)} ago`}>{x.message || `stash ${x.index}`} <span className="muted">{ago(x.at)} ago</span></span>
          <span className="scm-acts">
            <button type="button" className="icon-btn" title="Apply (keep the stash)" aria-label={`Apply ${x.message}`} disabled={!!busy || !!st.busy} onClick={() => run('unstash', () => api.call('workspaces.gitUnstash', { id, index: x.index, pop: false }), 'Applied.').then(() => loadStashes())}><Undo2 size={13} aria-hidden /></button>
            <button type="button" className="icon-btn" title="Pop (apply, then drop it)" aria-label={`Pop ${x.message}`} disabled={!!busy || !!st.busy} onClick={() => run('unstash', () => api.call('workspaces.gitUnstash', { id, index: x.index, pop: true }), 'Popped.').then(() => loadStashes())}><ArrowUp size={13} aria-hidden /></button>
            <button type="button" className="icon-btn" title="Drop (cannot be undone)" aria-label={`Drop ${x.message}`} disabled={!!busy} onClick={() => run('drop', () => api.call('workspaces.gitDropStash', { id, index: x.index }), 'Dropped.').then(() => loadStashes())}><Trash2 size={13} aria-hidden /></button>
          </span>
        </div>
      ))}

      <BranchPr id={id} st={st} remote={c.remote} push={() => api.call('workspaces.gitPush', { id }).then(setSt)} />

      <div className="ide-sec">More</div>
      <button type="button" className="ide-row" disabled={!!busy || !!st.busy || st.pushed || !st.head} title={st.pushed ? 'The last commit is already pushed: it is not undone here' : 'Undo the last commit; its changes stay, staged'} onClick={() => run('undo', () => api.call('workspaces.gitUndoCommit', { id }), 'Undid the last commit: its changes are staged.')}><span className="ide-name">Undo the last commit</span></button>
      <button type="button" className={`ide-row${current === 'history' ? ' on' : ''}`} onClick={() => show('history', true)}><span className="ide-name">History</span><span className="muted ide-meta mono">{st.branch ?? ''}</span></button>
      <button type="button" className={`ide-row${current === 'branches' ? ' on' : ''}`} onClick={() => show('branches', true)}><span className="ide-name">Branches and pull requests</span><span className="muted ide-meta">{c.branches.length}</span></button>
    </div>
  );
}

type PrLine = { number: number; url: string; state: string; title: string; base: string; draft: boolean };
type BranchPrInfo = { server: string | null; ready: boolean; reason?: string; repo?: string; base?: string; pr?: PrLine | null };

/** The current branch's pull request on GitHub (or Gitea), opened there with your token: shown with its link, or opened from here once the branch is pushed. Never from the main branch. */
function BranchPr({ id, st, remote, push }: { id: string; st: RepoStatus; remote: string | null; push: () => Promise<void> }) {
  const branch = st.branch;
  const onMain = !!branch && branch === st.main;
  const [info, setInfo] = useState<BranchPrInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [writing, setWriting] = useState(false);
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [busy, setBusy] = useState(false);
  const load = () =>
    !branch || !remote || onMain
      ? Promise.resolve(setInfo(null))
      : api.call('tools.call', { tool: 'git.branch_pr', args: { workspace: id, branch, remote } }).then(
          (r) => (setInfo(r.result as BranchPrInfo), setError(null)),
          (e) => (setInfo(null), setError(/no tool|not enabled|unknown tool/i.test(message(e)) ? null : message(e))),
        );
  useEffect(() => {
    void load();
  }, [id, branch, remote, st.upstream]);
  if (!remote || !branch) return null;
  const open = async () => {
    setBusy(true);
    setError(null);
    try {
      // the branch goes up first, as an IDE does: a pull request needs it on the server
      if (!st.upstream || st.ahead > 0) await push();
      const pr = (await api.call('tools.call', { tool: 'git.open_pr', args: { workspace: id, branch, remote, title: title.trim() || branch, body } })).result as PrLine;
      setInfo((x) => (x ? { ...x, pr } : x));
      setWriting(false);
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <div className="ide-sec">Pull request</div>
      {onMain && <div className="muted ide-empty">You are on {branch}, the main branch: Drydock never pushes to it. Make a branch for your work; its pull request opens here.</div>}
      {error && <pre className="error scm-error" role="alert">{error}</pre>}
      {!onMain && info && !info.ready && <div className="muted ide-empty">No pull requests here: {info.reason}.</div>}
      {!onMain && info?.ready && info.pr && (
        <a className="ide-row" href={info.pr.url} target="_blank" rel="noreferrer" title={`Open it on ${info.server}`}>
          <GitPullRequest size={13} aria-hidden /> <span className="ide-name">#{info.pr.number} {info.pr.title}</span>
          <span className="muted ide-meta">{info.pr.draft ? 'draft · ' : ''}{info.pr.state} · into {info.pr.base}</span>
        </a>
      )}
      {!onMain && info?.ready && (!info.pr || info.pr.state !== 'open') && !writing && (
        <button type="button" className="ide-row" onClick={() => (setWriting(true), setTitle(st.branch ?? ''))}>
          <GitPullRequest size={13} aria-hidden /> <span className="ide-name">Open a pull request on {info.server}</span><span className="muted ide-meta">{branch} → {info.base}</span>
        </button>
      )}
      {writing && info?.ready && (
        <form className="scm-commit" onSubmit={(e) => (e.preventDefault(), void open())}>
          <input className="input" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Title" aria-label="Pull request title" autoFocus />
          <textarea className="input" rows={3} value={body} onChange={(e) => setBody(e.target.value)} placeholder="What it changes, and why (Markdown)" aria-label="Pull request description" />
          <span className="row" style={{ gap: 6 }}>
            <button className="btn primary" disabled={busy || !title.trim()}>{busy ? 'Opening…' : `${!st.upstream || st.ahead > 0 ? 'Push and open' : 'Open'} on ${info.server}`}</button>
            <button type="button" className="btn quiet" onClick={() => setWriting(false)}>Cancel</button>
          </span>
          <span className="muted scm-hint">{branch} into {info.base}, on {info.repo}.</span>
        </form>
      )}
    </>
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
