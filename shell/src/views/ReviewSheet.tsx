// The review sheet: what a card, or a phase of cards, changed, held until the
// user approves. It says first what it is: the card or spec it is for, the
// agent on it (and its run, when one is live), its branch and where it lands,
// and what happens next. Changes are grouped by card; each gets the preview its
// kind needs (a code diff, a note with tracked changes, a record before and
// after, an image); what the agent has in its worktree and has not submitted is
// shown apart, read-only. A comment goes back to the card's worker (the lead is
// told), and the next version can show only what changed since. Approve,
// request changes and turn down show only when there is a version to decide
// on. Keyboard: J and K move, C comments, A approves.
import type { ChangeItem, ChangeProgress, ChecksRun } from '@drydock/sdk';
import { useEffect, useMemo, useRef, useState } from 'react';
import { api, message, useQuery } from '../lib/api';
import { View } from '../components/Catalog';
import { DiffText } from '../components/DiffText';
import { nextStep } from '../lib/code';
import { href } from '../lib/router';
import { inSlot, useUi, type Ui } from '../lib/ui';
import { ago } from '../lib/when';
import { CopyButton, editorLink } from './WorkspaceCode';

const STATUS: Record<string, [string, string]> = { open: ['', 'open'], checking: ['', 'being checked'], in_review: ['', 'with the reviewer'], changes_requested: ['a', 'changes asked'], ready: ['a', 'waiting for you'], applied: ['g', 'added to your project'], rejected: ['', 'turned down'], reverted: ['', 'undone'] };

/** The page a scope (cards/<id>, specs/<id>) opens on: a package page whose conversation is that scope, else the record itself. */
function scopePage(ui: Ui | undefined, scope: string): { href: string; kind: string } | null {
  const i = scope.indexOf('/');
  if (i < 1) return null;
  const [collection, id] = [scope.slice(0, i), scope.slice(i + 1)];
  const page = inSlot(ui, 'shell.pages').find((p) => p.chat === `${collection}/{{params.0}}`);
  if (page) return { href: href('p', page.package, page.id, id), kind: (page.label ?? collection).toLowerCase() };
  return { href: href('c', collection, id), kind: collection === 'cards' ? 'card' : collection.replace(/s$/, '') };
}

/** A change set: what it is for, who works on it, where it goes, what happens next; its checks, how it stands against its target, its versions. */
function PrHead({ s }: { s: Info }) {
  const ui = useUi();
  const p = s.changeset.props;
  const checks = p.checks as ChecksRun | undefined;
  const fresh = p.fresh as { target: string; behind: number; conflicts: string[] } | undefined;
  const st = STATUS[String(p.status)] ?? ['', String(p.status)];
  // a card's work is in its own worktree; a pull request you started is your branch, in your folder
  const where = s.worktree;
  const note = guidance(s);
  const target = String(p.target ?? fresh?.target ?? '');
  const forPage = p.pr ? null : scopePage(ui.data, String(p.scope));
  const version = Number(p.version);
  return (
    <div className="pr-set">
      <div className="row">
        <span className={`pill ${st[0]}`}>{st[1]}</span>
        <h2 className="pr-title">{s.title}</h2>
        <span className="muted" style={{ fontSize: 12 }}>{version ? `v${version}` : 'nothing submitted yet'}{p.pr ? ' · pull request' : ''}</span>
      </div>
      <div className="pr-about">
        {p.pr ? <span>A pull request you started from your branch.</span> : (
          <span>
            The work on {forPage ? <>the {forPage.kind} <a href={forPage.href}>{s.title}</a></> : s.title}
            {s.worker ? <>, by <b>{s.worker}</b></> : ''}
            {s.run ? <> · <a href={href('agents', s.run)}>working now: watch the run</a></> : s.worker ? ' · not running now' : ''}
            {s.since ? <span className="muted"> · since {ago(s.since)} ago</span> : ''}
          </span>
        )}
        <span className="pr-next">{nextStep({ status: String(p.status), version, pr: !!p.pr, worker: s.worker, live: !!s.run, target: target || 'its target' })}</span>
      </div>
      {p.branch ? (
        <div className="row muted" style={{ fontSize: 13 }}>
          <span>Changes on <span className="mono">{String(p.branch)}</span>, to go into <span className="mono">{target}</span></span>
          {fresh && (fresh.conflicts.length ? <span className="pill r" title="Someone else changed the same parts of these files">clashes in {fresh.conflicts.join(', ')}</span> : fresh.behind ? <span className="pill" title={`${target} has ${fresh.behind} newer change${fresh.behind === 1 ? '' : 's'} this does not have yet`}>{fresh.behind} newer change{fresh.behind === 1 ? '' : 's'} to catch up on</span> : <span className="pill g">up to date</span>)}
          <span style={{ flex: 1 }} />
          {where && editorLink(where) && <a className="btn quiet" href={editorLink(where)!}>Open in editor</a>}
          <CopyButton text={`git switch ${p.branch}`} label="Copy checkout" />
        </div>
      ) : null}
      {p.summary && version > 0 ? <div className="pr-desc"><div className="pr-label">{p.pr ? 'Description' : 'What changed and why'}</div>{String(p.summary)}</div> : null}
      {note && <div className={`pr-note${note.bad ? ' bad' : ''}`}>{note.text}</div>}
      {checks && checks.version === p.version && (
        <div className="pr-checks">
          <div className="row" style={{ fontSize: 13 }}>
            <span className={`pill ${checks.status === 'passed' ? 'g' : checks.status === 'failed' ? 'r' : ''}`}>checks {checks.status === 'running' ? 'running' : checks.status}</span>
            {checks.results.map((r) => <span key={r.name} className="muted">{r.ok ? '✓' : '✕'} {r.name} <span style={{ fontSize: 11 }}>({Math.round(r.ms / 100) / 10} s)</span></span>)}
          </div>
          {checks.results.filter((r) => !r.ok).map((r) => (
            <details key={r.name} open>
              <summary>{r.name}: <span className="mono">{r.command}</span></summary>
              <pre className="mono">{r.output || '(no output)'}</pre>
            </details>
          ))}
        </div>
      )}
      {/* what packages show about it: its pull request on GitHub, its CI */}
      {inSlot(ui.data, 'review.panels').map((x) => <View key={`${x.package}:${x.id}`} pkg={x.package} view={x.view!} context={{ changeset: s.changeset.id }} />)}
      {s.versions.length > 1 && (
        <details className="pr-versions">
          <summary className="muted">{s.versions.length} versions</summary>
          <ul style={{ margin: '4px 0 0', paddingLeft: 18 }}>{s.versions.map((v) => <li key={v.version}>v{v.version}: {v.summary}</li>)}</ul>
        </details>
      )}
    </div>
  );
}

type Info = Awaited<ReturnType<typeof api.call<'changes.get'>>>;

/** What a change set that cannot simply be approved is, and what you can do about it: one that conflicts with its target, one nothing was submitted to yet, one that changes nothing. */
function guidance(s: Info): { text: string; bad: boolean } | null {
  const p = s.changeset.props;
  const st = String(p.status);
  if (['applied', 'rejected', 'reverted'].includes(st)) return null;
  const fresh = p.fresh as { target: string; conflicts: string[] } | undefined;
  const target = String(p.target ?? fresh?.target ?? 'its target');
  const files = fresh?.conflicts ?? [];
  const where = files.length > 3 ? `${files.slice(0, 3).join(', ')} and ${files.length - 3} more` : files.join(', ');
  const unsubmitted = !p.pr && Number(p.version) === 0;
  if (files.length) {
    if (p.pr) return { bad: true, text: `Someone else changed the same parts of ${where} in ${target}. Bring ${target} into your branch (git merge ${target}), settle the clashes and save: the next version shows here.` };
    if (unsubmitted) return { bad: true, text: `Someone else already changed the same parts of ${where}. Its agent sorts that out before it hands the work in; nothing to do yet.` };
    if (st === 'changes_requested') return { bad: true, text: `It clashes with other changes to ${where}. Drydock sent it back to its agent to sort out; it comes back to you when it is handed in again. If it is no longer wanted, turn it down.` };
    return { bad: true, text: `Someone else changed the same parts of ${where}, so this can’t be added to your project yet. Ask for changes (its agent sorts it out), or turn it down.` };
  }
  if (unsubmitted) return null;
  if (!s.items.length && p.pr) return { bad: false, text: `Its branch has nothing new compared with ${target}, so there is nothing to add. Save changes on ${p.branch} and the next version shows here, or turn it down.` };
  if (!s.items.length) return { bad: false, text: 'This version changes nothing: it was handed in with no files, notes or records. Ask for changes to get the work, or turn it down.' };
  return null;
}

/** Word-level tracked changes between two texts (a longest common subsequence over words). */
function tracked(before: string, after: string) {
  const a = before.split(/(\s+)/);
  const b = after.split(/(\s+)/);
  if (a.length * b.length > 4_000_000) return [{ op: 'del' as const, t: before }, { op: 'add' as const, t: after }];
  const dp = Array.from({ length: a.length + 1 }, () => new Uint32Array(b.length + 1));
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  const out: { op: 'same' | 'add' | 'del'; t: string }[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) out.push({ op: 'same', t: a[i++] }), j++;
    else if (dp[i + 1][j] >= dp[i][j + 1]) out.push({ op: 'del', t: a[i++] });
    else out.push({ op: 'add', t: b[j++] });
  }
  while (i < a.length) out.push({ op: 'del', t: a[i++] });
  while (j < b.length) out.push({ op: 'add', t: b[j++] });
  return out;
}

function Preview({ id, item, since }: { id: string; item: ChangeItem; since: boolean }) {
  const [d, setD] = useState<{ kind: string; diff: string | null; before: string | null; after: string | null } | null>(null);
  const [img, setImg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    setD(null);
    setImg(null);
    setError(null);
    if (item.kind === 'media' && item.op !== 'delete') api.call('changes.file', { id, path: item.path }).then((f) => setImg(`data:${f.mime};base64,${f.data}`), (e) => setError(message(e)));
    else api.call('changes.diff', { id, path: item.path, since: since ? 'comment' : 'base' }).then(setD, (e) => setError(message(e)));
  }, [id, item.path, item.kind, item.op, since]);
  if (error) return <div className="error">{error}</div>;
  if (item.kind === 'media') return img ? <img className="rv-img" src={img} alt={item.path} /> : <div className="muted">Loading…</div>;
  if (!d) return <div className="muted">Loading…</div>;
  if (d.diff !== null) {
    if (!d.diff.trim()) return <div className="muted">{since ? 'Nothing changed in this file since your comment.' : 'No change to its text: only its mode changed, or it is a binary file.'}</div>;
    return <DiffText diff={d.diff} />;
  }
  if (item.kind === 'note') {
    if (d.after === null) return <div className="rv-doc"><del>{d.before}</del></div>;
    return <div className="rv-doc">{tracked(d.before ?? '', d.after).map((p, i) => (p.op === 'same' ? <span key={i}>{p.t}</span> : p.op === 'add' ? <ins key={i}>{p.t}</ins> : <del key={i}>{p.t}</del>))}</div>;
  }
  return (
    <div className="rv-two">
      <div><div className="muted" style={{ fontSize: 12 }}>Before</div><pre className="rv-diff mono">{d.before ?? '(new)'}</pre></div>
      <div><div className="muted" style={{ fontSize: 12 }}>After</div><pre className="rv-diff mono">{d.after ?? '(deleted)'}</pre></div>
    </div>
  );
}

const CLOSED = ['applied', 'rejected', 'reverted'];
const live = (s: Info) => !s.changeset.props.pr && !CLOSED.includes(String(s.changeset.props.status));

/** Why there is nothing in the worktree to show. */
function nothingYet(s: Info, w: ChangeProgress): string {
  const p = s.changeset.props;
  const who = s.worker ?? 'Its agent';
  if (w.gone) return 'The agent’s copy of the project is gone (the work was closed or turned down), so there is nothing left to show.';
  if (!w.worktree) return `${who} has not started yet: there is nothing to show.`;
  if (w.from === 'base') return `Nothing changed yet: ${who} has not changed a file.`;
  return '';
}

export function ReviewSheet({ ids, title }: { ids: string[]; title: string }) {
  const sets = useQuery(() => Promise.all(ids.map((id) => api.call('changes.get', { id }))), [ids.join(',')], ['changesets']);
  // what each card's agent has in its worktree and has not submitted (looked at again while a run works on it)
  const progress = useQuery(() => Promise.all(ids.map((id) => api.call('changes.progress', { id }).catch(() => null))), [ids.join(',')], ['changesets']);
  const [sel, setSel] = useState<{ set: string; path: string; wip?: boolean } | null>(null);
  const [since, setSince] = useState(false);
  const [comment, setComment] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [seen, setSeen] = useState<Set<string>>(new Set());
  const [confirm, setConfirm] = useState(false);
  const box = useRef<HTMLTextAreaElement>(null);
  const wipOf = (id: string) => {
    const s = sets.data?.find((x) => x.changeset.id === id);
    return s && live(s) ? (progress.data?.[ids.indexOf(id)] ?? null) : null;
  };
  const all = useMemo(() => (sets.data ?? []).flatMap((s) => s.items.map((it) => ({ set: s.changeset.id, it }))), [sets.data]);
  const wipAll = useMemo(() => (sets.data ?? []).flatMap((s) => (wipOf(s.changeset.id)?.files ?? []).map((f) => ({ set: s.changeset.id, f }))), [sets.data, progress.data]);
  const current = sel ?? (all[0] ? { set: all[0].set, path: all[0].it.path } : wipAll[0] ? { set: wipAll[0].set, path: wipAll[0].f.path, wip: true } : null);
  // with nothing to show, the (first) change set itself, so it can still be sent back with a comment
  const curSet = sets.data?.find((s) => s.changeset.id === current?.set) ?? (all.length ? undefined : sets.data?.[0]);
  const curItem = current?.wip ? undefined : curSet?.items.find((it) => it.path === current?.path);
  const curWip = current?.wip ? wipOf(current.set)?.files.find((f) => f.path === current.path) : undefined;
  const status = new Set((sets.data ?? []).map((s) => String(s.changeset.props.status)));
  const ready = sets.data?.every((s) => s.changeset.props.status === 'ready');
  const closed = sets.data?.every((s) => CLOSED.includes(String(s.changeset.props.status)));
  // there is a version to decide on: only then approve, request changes and turn down
  const decide = !!sets.data?.some((s) => Number(s.changeset.props.version) > 0 && !CLOSED.includes(String(s.changeset.props.status)));
  const unsubmitted = !decide && !closed && !!sets.data?.length && sets.data.every((s) => !s.changeset.props.pr && Number(s.changeset.props.version) === 0);
  const runs = (sets.data ?? []).map((s) => s.run).filter((r): r is string => !!r);

  useEffect(() => {
    if (!runs.length) return;
    const t = setInterval(progress.reload, 8000);
    return () => clearInterval(t);
  }, [runs.join(',')]);

  useEffect(() => {
    if (current) setSeen((x) => new Set(x).add(`${current.set}:${current.path}`));
  }, [current?.set, current?.path]);

  const act = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  };
  const move = (step: number) => {
    const i = all.findIndex((x) => x.set === current?.set && x.it.path === current?.path);
    const n = all[Math.min(all.length - 1, Math.max(0, i + step))];
    if (n) setSel({ set: n.set, path: n.it.path });
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // only keys meant for the page: not typed in a field, the file tree or a dialog, nor taken by them already
      if (!decide || e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || (e.target as HTMLElement)?.closest?.('input, textarea, select, [role="tree"], [role="dialog"], [contenteditable="true"]')) return;
      if (e.key === 'j') move(1);
      else if (e.key === 'k') move(-1);
      else if (e.key === 'c') (e.preventDefault(), box.current?.focus());
      else if (e.key === 'a' && ready) void act(() => api.call('changes.approve', { ids }));
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  if (sets.error) return <div className="page error">{sets.error}</div>;
  if (!sets.data) return <div className="page muted">Loading…</div>;
  const hasComments = (curSet?.comments.length ?? 0) > 0;

  return (
    <div className="rv">
      <div className="pr-head">
        {sets.data.map((s: Info) => <PrHead key={s.changeset.id} s={s} />)}
        <div className="row rv-strip" style={{ padding: 0, border: 0 }}>
          {ready ? <span className="pill a">Held: nothing is applied until you approve</span> : <span className="pill">{[...status].map((x) => STATUS[x]?.[1] ?? x).join(', ')}</span>}
          {sets.data.length > 1 && <span className="muted" style={{ fontSize: 13 }}>{title}</span>}
        </div>
      </div>
      <div className="rv-body">
        <nav className="rv-list" aria-label="Changes">
          {sets.data.map((s: Info) => {
            const w = wipOf(s.changeset.id);
            const v = Number(s.changeset.props.version);
            return (
              <div key={s.changeset.id}>
                <div className="rv-grp"><span>{s.title}</span><span className="muted">{v ? `v${v}` : ''}</span></div>
                {s.items.map((it) => {
                  const key = `${s.changeset.id}:${it.path}`;
                  const on = !current?.wip && current?.set === s.changeset.id && current.path === it.path;
                  return (
                    <button key={key} className={`rv-it${on ? ' on' : ''}`} aria-current={on} onClick={() => setSel({ set: s.changeset.id, path: it.path })}>
                      <span className="rv-dot" style={{ background: seen.has(key) ? 'var(--g-fg)' : 'transparent' }} />
                      <span className="mono" style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis' }}>{it.path}</span>
                      <span className="muted">{it.additions !== null ? `+${it.additions} −${it.deletions}` : it.op}</span>
                    </button>
                  );
                })}
                {s.versions.at(-1) && <div className="muted rv-sum">{s.versions.at(-1)!.summary}</div>}
                {w && w.files.length > 0 && (
                  <>
                    <div className="rv-grp rv-wip"><span>Not handed in yet{v ? ` (after v${v})` : ''}</span></div>
                    {w.files.map((f) => {
                      const on = !!current?.wip && current.set === s.changeset.id && current.path === f.path;
                      return (
                        <button key={`wip:${f.path}`} className={`rv-it${on ? ' on' : ''}`} aria-current={on} onClick={() => setSel({ set: s.changeset.id, path: f.path, wip: true })} title={f.committed ? 'Saved in its copy, not handed in' : 'Only in its copy, not saved yet'}>
                          <span className="rv-dot rv-dot-wip" />
                          <span className="mono" style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis' }}>{f.path}</span>
                          <span className="muted">{f.additions !== null ? `+${f.additions} −${f.deletions}` : f.status}</span>
                        </button>
                      );
                    })}
                  </>
                )}
              </div>
            );
          })}
          {all.length > 0 && <div className="muted" style={{ fontSize: 12, margin: '12px 8px 0' }}>{[...seen].filter((k) => all.some((x) => `${x.set}:${x.it.path}` === k)).length} of {all.length} viewed</div>}
        </nav>
        <div className="rv-view">
          {curSet && curWip ? (
            <>
              <div className="pr-note">Not handed in yet: this can still change. {curWip.committed ? 'Saved in its copy' : 'Not saved yet'}; {wipOf(curSet.changeset.id)?.from === 'base' ? 'shown against where it started' : `shown against ${wipOf(curSet.changeset.id)?.from}, the last version handed in`}.</div>
              <div className="row"><span className="mono">{curWip.path}</span></div>
              {curWip.diff.trim() ? <DiffText diff={curWip.diff} /> : <div className="muted">{progress.data && wipOf(curSet.changeset.id)?.truncated ? 'Too much changed to show this file here: open the agent’s copy in your editor.' : 'Its text did not change: only its file settings did, or it is not a text file.'}</div>}
            </>
          ) : curSet && curItem ? (
            <>
              <div className="row" style={{ justifyContent: 'space-between' }}>
                <div className="row"><span className="pill">{curItem.kind}</span><span className="mono">{curItem.path}</span><span className="muted" style={{ fontSize: 12 }}>{curSet.title} · v{String(curSet.changeset.props.version)}</span></div>
                {hasComments && curItem.kind === 'code' && <label className="row" style={{ gap: 4, fontSize: 13 }}><input type="checkbox" checked={since} onChange={(e) => setSince(e.target.checked)} /> only what changed since your comment</label>}
              </div>
              <Preview id={curSet.changeset.id} item={curItem} since={since} />
              {curSet.comments.map((c, i) => <div key={i} className="rv-comment"><b>You</b> <span className="muted">on v{c.version}{c.anchor ? ` · ${c.anchor}` : ''}</span><div>{c.text}</div></div>)}
              {decide && (
                <>
                  <label htmlFor="rv-c" className="sr-only">Comment</label>
                  <textarea id="rv-c" ref={box} className="input" rows={2} placeholder={curSet.changeset.props.pr ? `Comment on ${curItem.path}: kept on the pull request` : `Comment on ${curItem.path}: it goes back to the worker, the lead is told`} value={comment} onChange={(e) => setComment(e.target.value)} style={{ width: '100%', boxSizing: 'border-box', resize: 'vertical' }} />
                </>
              )}
            </>
          ) : (
            <>
              {sets.data.map((s) => {
                const w = wipOf(s.changeset.id);
                const why = Number(s.changeset.props.version) === 0 && !s.changeset.props.pr ? (w ? nothingYet(s, w) : progress.data ? '' : 'Looking at its worktree…') : '';
                return why ? <div key={s.changeset.id} className="muted">{ids.length > 1 ? `${s.title}: ` : ''}{why}</div> : null;
              })}
              {!unsubmitted && <div className="muted">Nothing in this version.</div>}
              {curSet && decide && Number(curSet.changeset.props.version) > 0 && (
                <>
                  <label htmlFor="rv-c" className="sr-only">Comment</label>
                  <textarea id="rv-c" ref={box} className="input" rows={2} placeholder="What should it do? It goes back to the worker, the lead is told" value={comment} onChange={(e) => setComment(e.target.value)} style={{ width: '100%', boxSizing: 'border-box', resize: 'vertical' }} />
                </>
              )}
            </>
          )}
        </div>
      </div>
      {decide ? (
        <div className="row rv-foot">
          <span className="muted" style={{ fontSize: 12 }}><kbd>J</kbd> <kbd>K</kbd> move · <kbd>C</kbd> comment{ready ? <> · <kbd>A</kbd> approve</> : ''}</span>
          {error && <span className="error" style={{ margin: 0 }}>{error}</span>}
          <button className="btn danger" disabled={busy} onClick={() => act(() => api.call('changes.reject', { ids }))}>Turn down</button>
          <button className="btn" disabled={busy || !comment.trim() || !curSet} title={comment.trim() ? undefined : 'Write what should change first'} onClick={() => act(async () => { await api.call('changes.comment', { id: curSet!.changeset.id, text: comment.trim(), anchor: curItem?.path }); setComment(''); })}>{curSet?.changeset.props.pr ? 'Comment' : 'Request changes'}</button>
          {ready && <button className="btn primary" disabled={busy} onClick={() => act(() => api.call('changes.approve', { ids }))}>{busy ? 'Applying…' : `Approve${ids.length > 1 ? ` all ${ids.length}` : ''}`}</button>}
        </div>
      ) : unsubmitted ? (
        <div className="row rv-foot">
          {error && <span className="error" style={{ margin: 0 }}>{error}</span>}
          {confirm ? (
            <>
              <span className="rv-confirm">Throw this work away? Anything the agent hasn’t handed in is deleted. What it handed in is kept for a week, in case you change your mind. {runs.length ? 'Stop the agent first, or it keeps working with nowhere to save. ' : ''}This cannot be undone.</span>
              <button className="btn" onClick={() => setConfirm(false)}>Keep it</button>
              <button className="btn danger" disabled={busy} autoFocus onClick={() => act(() => api.call('changes.reject', { ids })).then(() => setConfirm(false))}>Turn it down</button>
            </>
          ) : (
            <>
              {runs.length > 0 && <button className="btn" disabled={busy} title="Stops what the agent is doing now; what it has done is kept" onClick={() => act(() => Promise.all(runs.map((session) => api.call('agents.cancel', { session }))))}>Stop the agent</button>}
              <button className="btn danger" disabled={busy} onClick={() => setConfirm(true)}>Turn down…</button>
            </>
          )}
        </div>
      ) : null}
    </div>
  );
}
