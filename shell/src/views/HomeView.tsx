// Home: every project as one line (what happened, your desk, what comes next),
// so what waits on the user is seen across all of them at once and decided in
// place, under its line (lib/home.ts decides what a line says). The main agent
// is a message box at the foot; its conversation (Chat) and what agents report
// (Activity) open in a dock beside the lines. A card opened from a link opens
// in a sheet there instead.
import { HomeWorking } from './HomeWorking';
import { GlossaryLink } from '../components/Term';
import { looksLikeKey } from '../lib/keys';
import { ArrowUp, ChevronDown, ChevronRight, FileText, Paperclip, X } from 'lucide-react';
import type { AgentUsage, Entity, Post, Question, QuestionAnswer, StatusItem } from '@drydock/sdk';
import { Fragment, useEffect, useRef, useState, type ReactNode } from 'react';
import { View } from '../components/Catalog';
import { Markdown } from '../components/Markdown';
import { api, message, useQuery } from '../lib/api';
import { useFeed } from '../lib/feed';
import { finishedToday, gateOf, lineOf, ordered, short, summary, trail, waitOf, waitWidth, type Line, type LineIn } from '../lib/home';
import { stepOf } from '../lib/overview';
import { fullOf, isPermission, recordOf, type ApprovalData } from '../lib/permissions';
import { PermissionPointer, usePermissions } from '../components/PermissionTray';
import { routeOf, when } from '../lib/when';
import { workOf } from '../lib/fold';
import { LiveReplies, useLiveRuns } from '../components/LiveReply';
import { Conversation } from '../components/Conversation';
import { go, href } from '../lib/router';
import { useUi } from '../lib/ui';
import { SessionView } from './AgentsView';
import { ReviewSheet } from './ReviewSheet';
import { Detail, keyOf } from './WorkspaceOverview';
import { AccessCard, BriefCard, TeamCard, VerticalCard, WorkspaceCard, WorkspaceProposalCard } from './WorkspacesView';

const STATUS: Record<string, [string, string]> = { starting: ['run', 'starting'], running: ['run', 'working'], waiting: ['wait', 'needs you'], ready: ['ok', 'ready'], closed: ['ok', 'done'], failed: ['bad', 'failed'] };
const greeting = () => {
  const h = new Date().getHours();
  return h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening';
};

function Avatar({ name, dark }: { name: string; dark?: boolean }) {
  return <span className="hm-av" style={{ background: dark ? 'var(--text)' : 'var(--accent)' }} aria-hidden="true">{name.slice(0, 1).toUpperCase()}</span>;
}

// ── cards ──

function useSession(follows: string | null) {
  const id = follows?.startsWith('sessions/') ? follows.slice(9) : null;
  return useQuery(() => (id ? api.call('entities.get', { collection: 'sessions', id }) : Promise.resolve(null)), [id], ['sessions']);
}

function TaskCard({ post, open }: { post: Post; open: () => void }) {
  const s = useSession(post.follows).data;
  const data = (post.card?.data ?? {}) as { agent?: string; task?: string };
  const st = STATUS[String(s?.props.status ?? 'starting')] ?? ['', String(s?.props.status)];
  return (
    <article className="card hm-card" aria-label={`Task for ${data.agent}`}>
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <div className="row"><span className="pill">Task</span><b>{data.agent}</b><span className={`pill ${st[0] === 'run' ? '' : st[0] === 'wait' ? 'a' : st[0] === 'bad' ? 'r' : 'g'}`}>{st[1]}</span></div>
        <span className="muted" style={{ fontSize: 12 }}>{s ? String(s.props.label ?? '').split(' · ').slice(1).join(' · ') : ''}</span>
      </div>
      <div style={{ margin: '6px 0' }}>{data.task}</div>
      {s?.props.headline ? <div className="hm-result">{String(s.props.headline)}</div> : null}
      <div className="row" style={{ justifyContent: 'flex-end' }}><button className="btn" onClick={open}>Open</button></div>
    </article>
  );
}

/** A permission an agent asked for, as the chat keeps it: one line (asked, allowed, refused, or the run ended first), opening to the whole command. It is answered in the permission tray, never here. */
function PermissionRecord({ post }: { post: Post }) {
  const data = (post.card?.data ?? {}) as ApprovalData;
  const { list } = usePermissions();
  const [open, setOpen] = useState(false);
  const r = recordOf(data, post.authorName, list.some((p) => p.id === data.request));
  // while it waits it is answered in the tray; chat only keeps what was decided
  if (r.state === 'waiting') return null;
  return (
    <div className={`hm-line pt-rec ${r.state}`}>
      <button className="pt-rec-line" aria-expanded={open} onClick={() => setOpen(!open)}>
        {open ? <ChevronDown size={13} aria-hidden /> : <ChevronRight size={13} aria-hidden />}
        <span>{r.text}</span>
        <span className="muted">· {when(r.at ?? post.at)}</span>
      </button>
      {open && (
        <div className="pt-rec-full">
          <div className="mono hm-cmd" style={{ whiteSpace: 'pre-wrap' }}>{fullOf(data)}</div>
          {data.guard && <div className="guard-note"><b>Drydock’s safety check:</b> {data.guard}.</div>}
        </div>
      )}
    </div>
  );
}

/** An agent's questions (ask_user): a button per answer and room for your own words, sent back to it as your reply. One question with one answer to pick goes in a click. */
function QuestionCard({ post }: { post: Post }) {
  const data = (post.card?.data ?? {}) as { questions?: Question[]; status?: string; answers?: QuestionAnswer[]; via?: { name: string }[] };
  const qs = data.questions ?? [];
  const open = data.status === 'open';
  const [answers, setAnswers] = useState<QuestionAnswer[]>(() => qs.map(() => ({ picked: [], text: '' })));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const shown = open ? answers : (data.answers ?? []);
  const send = (list: QuestionAnswer[]) => {
    setBusy(true);
    api.call('home.answer', { post: post.id, answers: list }).then(() => setError(null), (e) => setError(message(e))).finally(() => setBusy(false));
  };
  const pick = (i: number, o: string) => {
    const q = qs[i];
    const had = answers[i].picked;
    const picked = q.multiple ? (had.includes(o) ? had.filter((x) => x !== o) : [...had, o]) : had[0] === o ? [] : [o];
    const next = answers.map((a, j) => (j === i ? { ...a, picked } : a));
    setAnswers(next);
    if (qs.length === 1 && !q.multiple && picked.length) send(next);
  };
  const any = answers.some((a) => a.picked.length || a.text.trim());
  return (
    <article className={`card hm-card${open ? ' hm-wait' : ''}`} aria-label={`${post.authorName} asks`}>
      <div className="row"><span className={`pill ${open ? 'a' : 'g'}`}>{open ? (qs.length === 1 ? 'Question' : `${qs.length} questions`) : 'Answered'}</span><b>{post.authorName}</b><span className="muted" style={{ fontSize: 13 }}>asks you{data.via?.length ? ` (passed up by ${data.via.map((v) => v.name).join(', ')})` : ''}</span></div>
      <div className="qc">
        {qs.map((q, i) => (
          <fieldset key={i} className="qc-q" disabled={!open || busy}>
            <legend>{q.question}</legend>
            {q.options.length > 0 && (
              <div className="qc-opts" role="group" aria-label={q.question}>
                {q.options.map((o) => <button type="button" key={o} className={`qc-opt${shown[i]?.picked.includes(o) ? ' on' : ''}`} aria-pressed={!!shown[i]?.picked.includes(o)} onClick={() => pick(i, o)}>{o}</button>)}
                {q.multiple && open && <span className="muted qc-hint">any that apply</span>}
              </div>
            )}
            {open ? (
              <input className="input qc-own" aria-label={`Your own answer to: ${q.question}`} placeholder={q.options.length ? 'Or say it in your own words' : 'Your answer'} value={answers[i].text} onChange={(e) => setAnswers(answers.map((a, j) => (j === i ? { ...a, text: e.target.value } : a)))} onKeyDown={(e) => e.key === 'Enter' && any && (e.preventDefault(), send(answers))} />
            ) : shown[i]?.text ? (
              <div className="qc-said">“{shown[i].text}”</div>
            ) : !shown[i]?.picked.length ? (
              <div className="muted qc-said">Skipped</div>
            ) : null}
          </fieldset>
        ))}
      </div>
      {open && (
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          <span className="muted" style={{ fontSize: 12, flex: 1 }}>Goes to {post.authorName} as your reply.</span>
          <button className="btn primary" disabled={busy || !any} onClick={() => send(answers)}>{busy ? 'Sending…' : 'Send answer'}</button>
        </div>
      )}
      {error && <div className="error">{error}</div>}
    </article>
  );
}

/** An agent wants to remember or learn something: kept only if the user says so. */
function LearningCard({ post }: { post: Post }) {
  const id = post.follows?.slice('agent_proposals/'.length) ?? '';
  const pr = useQuery(() => api.call('entities.get', { collection: 'agent_proposals', id }), [id], ['agent_proposals']).data;
  const [error, setError] = useState<string | null>(null);
  if (!pr) return <article className="card hm-card">{post.summary}</article>;
  const p = pr.props;
  const open = p.status === 'proposed';
  const decide = (approve: boolean) => api.call('profiles.decide', { proposal: id, approve }).catch((e) => setError(message(e)));
  return (
    <article className="card hm-card" aria-label="Learning">
      <div className="row">
        <span className="pill">{p.kind === 'memory' ? 'Memory' : 'Learning'}</span>
        <b>{post.authorName}</b><span>wants to {p.kind === 'memory' ? 'remember' : 'learn'}</span>
        {p.risk !== 'none' && <span className={`pill ${p.risk === 'low' ? '' : 'r'}`} title={(p.findings as string[] | undefined)?.join('; ')}>{String(p.risk)} risk</span>}
        {!open && <span className={`pill ${p.status === 'approved' ? 'g' : ''}`}>{p.status === 'approved' ? 'kept' : 'turned down'}</span>}
      </div>
      <p style={{ margin: '8px 0' }}>“{String(p.text)}”</p>
      {p.why ? <div className="muted" style={{ fontSize: 13 }}>Why: {String(p.why)}</div> : null}
      {open && <div className="row" style={{ justifyContent: 'flex-end' }}><a className="btn quiet" href={href('settings', 'agents')}>Edit</a><button className="btn" onClick={() => decide(false)}>Turn down</button><button className="btn primary" onClick={() => decide(true)}>Keep</button></div>}
      {error && <div className="error">{error}</div>}
    </article>
  );
}

/** A run cut off before it finished (Drydock stopped, or the agent quit): what it was doing, and a way to run it again. */
function StoppedCard({ post }: { post: Post }) {
  const d = (post.card?.data ?? {}) as { session: string; agent: string; title: string; error: string };
  const s = useQuery(() => api.call('entities.get', { collection: 'sessions', id: d.session }), [d.session], ['sessions']).data;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const again = s?.props.retried ? String(s.props.retried) : null;
  const can = s?.props.interrupted === true && !again && ['home', 'wake'].includes(String(s.props.origin)) && !s.props.worktree;
  const retry = () => {
    setBusy(true);
    api.call('agents.retry', { session: d.session }).then(() => setError(null), (e) => setError(message(e))).finally(() => setBusy(false));
  };
  return (
    <article className={`card hm-card${can ? ' hm-wait' : ''}`} aria-label="A run stopped">
      <div className="row"><span className={`pill ${again ? 'g' : 'r'}`}>{again ? 'Run again' : 'Stopped'}</span><b>{d.agent}</b><span className="muted">“{d.title}”</span></div>
      <p style={{ margin: '6px 0' }}>{d.agent} stopped before finishing: {d.error || 'the run was cut off'}. Nothing it was asked to do here has happened yet.</p>
      <div className="row" style={{ justifyContent: 'flex-end' }}>
        <a className="btn quiet" href={href('agents', again ?? d.session)}>{again ? 'See the new run' : 'See what it did'}</a>
        {can && <button className="btn primary" disabled={busy} onClick={retry}>{busy ? 'Starting…' : 'Run it again'}</button>}
      </div>
      {error && <div className="error">{error}</div>}
    </article>
  );
}

/** Work on a card, submitted: its version and where its review stands. */
function ChangeCard({ post, open }: { post: Post; open: () => void }) {
  const id = post.follows?.slice('changesets/'.length) ?? '';
  const cs = useQuery(() => api.call('entities.get', { collection: 'changesets', id }), [id], ['changesets']).data;
  const st = String(cs?.props.status ?? '');
  const label: Record<string, [string, string]> = { checking: ['', 'being checked'], in_review: ['', 'with the reviewer'], changes_requested: ['a', 'changes asked'], ready: ['a', 'waiting for you'], applied: ['g', 'landed'], rejected: ['', 'turned down'], reverted: ['', 'undone'], open: ['', 'open'] };
  // the version's brief: what it changed, in which files, and how its checks and branch stand
  const items = ((cs?.props.items as { kind: string; path: string; additions: number | null; deletions: number | null }[]) ?? []);
  const code = items.filter((i) => i.kind === 'code');
  const checks = cs?.props.checks as { version: number; status: string; results: { name: string; ok: boolean }[] } | undefined;
  const fresh = cs?.props.fresh as { conflicts: string[] } | undefined;
  return (
    <article className="card hm-card" aria-label="Submitted work">
      <div className="row"><span className="pill">Change</span><b>{post.authorName}</b>{st && <span className={`pill ${label[st]?.[0] ?? ''}`}>{label[st]?.[1] ?? st}</span>}</div>
      <div style={{ margin: '6px 0' }}>{post.summary}</div>
      {items.length > 0 && (
        <div className="muted" style={{ fontSize: 13 }}>
          {code.length > 0 && <span>{code.length} file{code.length === 1 ? '' : 's'} +{code.reduce((n, i) => n + (i.additions ?? 0), 0)} −{code.reduce((n, i) => n + (i.deletions ?? 0), 0)}: <span className="mono">{code.slice(0, 4).map((i) => i.path).join(', ')}{code.length > 4 ? ', …' : ''}</span></span>}
          {items.length > code.length && <span> · {items.length - code.length} note(s) or record(s)</span>}
        </div>
      )}
      <div className="row" style={{ justifyContent: 'flex-end', marginTop: 6 }}>
        {checks && checks.version === cs?.props.version && <span className={`pill ${checks.status === 'passed' ? 'g' : checks.status === 'failed' ? 'r' : ''}`} title={checks.results.map((r) => `${r.ok ? '✓' : '✕'} ${r.name}`).join('\n')}>checks {checks.status === 'running' ? 'running' : checks.status}</span>}
        {!checks && code.length > 0 && <span className="pill a" title="This workspace has no tests set up to run on agents’ changes. Choose them on its Overview, or in Workspace settings.">not tested</span>}
        {fresh?.conflicts?.length ? <span className="pill r" title="Someone else changed the same parts of these files">clashes with other changes</span> : null}
        <span style={{ flex: 1 }} />
        <button className="btn" onClick={() => go('pr', id)}>Open pull request</button>
      </div>
    </article>
  );
}

/** Ready for the user: a card, or a phase of cards, held until approved. */
function ReviewCard({ post, open }: { post: Post; open: () => void }) {
  const data = (post.card?.data ?? {}) as { ids: string[]; title: string; counts: string; phase: string | null };
  const sets = useQuery(() => Promise.all(data.ids.map((id) => api.call('entities.get', { collection: 'changesets', id }))), [data.ids.join(',')], ['changesets']).data;
  const ready = sets?.every((s) => s?.props.status === 'ready');
  const applied = sets?.every((s) => s?.props.status === 'applied');
  const [error, setError] = useState<string | null>(null);
  return (
    <article className={`card hm-card${ready ? ' hm-wait' : ''}`} aria-label="Ready for review">
      <div className="row"><span className={`pill ${ready ? 'a' : applied ? 'g' : ''}`}>{ready ? 'Ready for review' : applied ? 'Applied' : sets?.every((s) => s?.props.status === 'reverted') ? 'Undone' : sets?.some((s) => s?.props.status === 'rejected') ? 'Turned down' : 'Reviewed'}</span><b>{data.title}</b>{data.phase && <span className="muted" style={{ fontSize: 12 }}>· phase of {data.ids.length} cards</span>}</div>
      <div className="muted" style={{ margin: '6px 0', fontSize: 13 }}>{data.counts}</div>
      <div className="row" style={{ justifyContent: 'flex-end' }}>
        <button className="btn" onClick={open}>Open review</button>
        {ready && <button className="btn primary" onClick={() => api.call('changes.approve', { ids: data.ids }).catch((e) => setError(message(e)))}>Approve{data.ids.length > 1 ? ' phase' : ''}</button>}
      </div>
      {error && <div className="error">{error}</div>}
    </article>
  );
}

/** Something applied: a change set (undo reverts it) or a note an agent made (undo removes it). */
function AppliedCard({ post }: { post: Post }) {
  const data = (post.card?.data ?? {}) as { changeset?: string; collection?: string; id?: string };
  const cs = useQuery(() => (data.changeset ? api.call('entities.get', { collection: 'changesets', id: data.changeset }) : Promise.resolve(null)), [data.changeset], ['changesets']).data;
  const [undone, setDone] = useState<string | null>(null);
  const done = undone ?? (cs && cs.props.status !== 'applied' ? 'Undone.' : null);
  const undo = () => (data.changeset ? api.call('changes.undo', { id: data.changeset }) : api.call('changes.undoAuto', { post: post.id })).then(() => setDone('Undone.'), (e) => setDone(message(e)));
  return (
    <div className="row muted hm-line">
      <span style={{ color: 'var(--g-fg)' }}>✓</span>
      {data.collection === 'notes' && data.id ? <span>{post.authorName} added the note <a href={href('notes', data.id)}>{data.id}</a></span> : <span>{post.summary}</span>}
      {done ? <span>{done}</span> : <button className="btn quiet" style={{ padding: '0 4px', textDecoration: 'underline' }} onClick={undo}>Undo</button>}
    </div>
  );
}

/** An agent's report up: a headline, its summary, and issues. */
function ReportCard({ post }: { post: Post }) {
  const data = (post.card?.data ?? {}) as { headline?: string; summary?: string | null; issues?: { text: string; severity?: string; blocking?: boolean; needs?: string }[] };
  return (
    <article className="card hm-card" aria-label="Report">
      <div className="row"><span className="pill">Report</span><b>{post.authorName}</b></div>
      <div style={{ margin: '6px 0', fontWeight: 600 }}>{data.headline}</div>
      {data.summary && <div className="muted" style={{ whiteSpace: 'pre-wrap', fontSize: 13 }}>{data.summary}</div>}
      {(data.issues ?? []).map((it, i) => (
        <div key={i} className="row hm-finding"><span className={`pill ${it.blocking ? 'r' : it.severity === 'high' ? 'r' : it.severity === 'medium' ? 'a' : ''}`}>{it.blocking ? 'blocking' : (it.severity ?? 'issue')}</span><span style={{ flex: 1 }}>{it.text}</span>{it.needs && <span className="muted" style={{ fontSize: 12 }}>needs {it.needs}</span>}</div>
      ))}
    </article>
  );
}

/** What an agent found: a title and items by severity. */
function FindingsCard({ post }: { post: Post }) {
  const data = (post.card?.data ?? {}) as { title?: string; items?: { severity?: string; text?: string; where?: string }[] };
  const tone = (s?: string) => (s === 'high' || s === 'critical' ? 'r' : s === 'medium' ? 'a' : '');
  return (
    <article className="card hm-card" aria-label={data.title ?? 'Findings'}>
      <div className="row" style={{ justifyContent: 'space-between' }}><b>{data.title ?? post.summary}</b><span className="muted" style={{ fontSize: 12 }}>{data.items?.length ?? 0} found</span></div>
      {(data.items ?? []).map((it, i) => (
        <div key={i} className="row hm-finding"><span className={`pill ${tone(it.severity)}`}>{it.severity ?? 'note'}</span><span style={{ flex: 1 }}>{it.text}</span>{it.where && <span className="mono muted">{it.where}</span>}</div>
      ))}
    </article>
  );
}

function TextCard({ post }: { post: Post }) {
  const data = (post.card?.data ?? {}) as { title?: string; body?: string };
  return (
    <article className="card hm-card" aria-label={data.title ?? 'Card'}>
      {data.title && <b>{data.title}</b>}
      <div style={{ whiteSpace: 'pre-wrap', marginTop: data.title ? 4 : 0 }}>{data.body ?? post.summary}</div>
    </article>
  );
}

/** A package's card: its compact view, or its summary when the package is off. */
function PackageCard({ post, open, expanded }: { post: Post; open?: () => void; expanded?: boolean }) {
  const ui = useUi();
  const spec = ui.data?.cards?.find((c) => c.package === post.card!.package && c.kind === post.card!.kind);
  if (!spec) return <article className="card hm-card"><span className="pill">{post.card!.package}</span> {post.summary}</article>;
  const view = expanded ? (spec.expanded ?? spec.compact) : spec.compact;
  return (
    <article className="card hm-card" aria-label={post.summary ?? 'Card'}>
      <View pkg={spec.package} view={view} context={{ data: post.card!.data, post: post.id, follows: post.follows }} />
      {/* Open shows a larger view: only when the package draws one */}
      {!expanded && open && spec.expanded && <div className="row" style={{ justifyContent: 'flex-end' }}><button className="btn quiet" onClick={open}>Open</button></div>}
    </article>
  );
}

/** The technical record behind a plain message, folded under it. */
export function TechDetail({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="post-detail">
      <button className="link" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? 'Hide the technical details' : 'Technical details'}</button>
      {open && (
        <>
          <pre>{text}</pre>
          <GlossaryLink />
        </>
      )}
    </div>
  );
}

export function PostView({ post, open, working }: { post: Post; open: () => void; working: boolean }) {
  if (post.author === 'user') {
    return (
      <div className="hm-you-wrap">
        <div className="hm-you">{post.text}</div>
        {working && <div className="muted hm-typing">Working on it…</div>}
      </div>
    );
  }
  if (post.kind === 'line') return <div className="muted hm-line-wrap"><div className="row hm-line"><Avatar name={post.authorName} /> {post.text} <span style={{ fontSize: 12 }}>· {when(post.at)}</span></div>{post.detail && <TechDetail text={post.detail} />}</div>;
  if (post.kind === 'text') {
    const work = workOf(post);
    return (
      <div>
        <div className="hm-who"><Avatar name={post.authorName} dark={post.author === 'agent:main'} /><b>{post.authorName}</b><span>{when(post.at)}</span></div>
        {work && post.session && <a className="post-work" href={href('agents', post.session)} title="See every step it took">{work}</a>}
        <Markdown text={post.text ?? ''} />
        {post.detail && <TechDetail text={post.detail} />}
      </div>
    );
  }
  const c = post.card!;
  if (c.package) return <PackageCard post={post} open={open} />;
  if (c.kind === 'task') return <TaskCard post={post} open={open} />;
  if (c.kind === 'approval') return <PermissionRecord post={post} />;
  if (c.kind === 'question') return <QuestionCard post={post} />;
  if (c.kind === 'text') return <TextCard post={post} />;
  if (c.kind === 'learning') return <LearningCard post={post} />;
  if (c.kind === 'stopped') return <StoppedCard post={post} />;
  if (c.kind === 'findings') return <FindingsCard post={post} />;
  if (c.kind === 'report') return <ReportCard post={post} />;
  if (c.kind === 'workspace') return <WorkspaceCard id={String((c.data as { workspace?: unknown })?.workspace ?? '')} />;
  if (c.kind === 'brief') return <BriefCard post={post} />;
  if (c.kind === 'team') return <TeamCard post={post} />;
  if (c.kind === 'vertical') return <VerticalCard post={post} />;
  if (c.kind === 'access') return <AccessCard post={post} />;
  if (c.kind === 'new-workspace') return <WorkspaceProposalCard post={post} />;
  if (c.kind === 'change') return <ChangeCard post={post} open={open} />;
  if (c.kind === 'review') return <ReviewCard post={post} open={open} />;
  if (c.kind === 'applied') return <AppliedCard post={post} />;
  return <article className="card hm-card">{post.summary}</article>;
}

// ── the sheet ──

export function Sheet({ post, close }: { post: Post; close: () => void }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && close();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [close]);
  const session = post.follows?.startsWith('sessions/') ? post.follows.slice(9) : null;
  return (
    <section className="hm-sheet" role="dialog" aria-label={post.summary ?? 'Card'}>
      <div className="row hm-sheet-head">
        <b style={{ flex: 1 }}>{post.summary ?? post.authorName}</b>
        {session && <a className="btn quiet" href={href('agents', session)}>Pop out</a>}
        <button className="btn quiet" aria-label="Close" onClick={close}>✕</button>
      </div>
      <div className="hm-sheet-body">
        {post.card?.package ? (
          <PackageCard post={post} expanded />
        ) : post.card?.kind === 'review' ? (
          <ReviewSheet ids={(post.card.data as { ids: string[] }).ids} title={(post.card.data as { title: string }).title} />
        ) : post.card?.kind === 'change' && post.follows ? (
          <ReviewSheet ids={[post.follows.slice('changesets/'.length)]} title={post.summary ?? ''} />
        ) : session ? (
          <SessionView id={session} />
        ) : post.card && post.card.kind !== 'text' ? (
          // a core card opened on its own (a proposed vertical, a team, the Brief): the card itself, with its buttons
          <div className="page"><PostView post={post} open={close} working={false} /></div>
        ) : (
          <div className="page"><TextCard post={post} /></div>
        )}
      </div>
    </section>
  );
}

// ── the message box ──

/** The message box: to the main agent on Home; in a workspace, to its PM (its team listed first). */
/** The message box: on Home (the main agent), in a workspace (its PM), or in another scope's conversation (`scope`: its `lead` answers by default). */
export function Composer({ workspace, pm, team = [], scope, lead, onSent }: { workspace?: string; pm?: string | null; team?: string[]; scope?: string; lead?: string | null; onSent?: () => void } = {}) {
  const profiles = useQuery(() => api.call('entities.list', { collection: 'agent_profiles', limit: 200 }), [], ['agent_profiles']);
  const [picked, setTo] = useState<string | null>(null);
  const to = picked ?? (scope ? (lead ?? '') : workspace ? (pm ?? '') : 'main');
  const [text, setText] = useState('');
  const [files, setFiles] = useState<{ name: string; path: string }[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const agent = profiles.data?.find((p) => p.id === to);
  const usage = useQuery(() => api.call('agents.usage', agent?.props.engine ? { option: String(agent.props.engine) } : {}), [agent?.props.engine]);
  const rank = (p: Entity) => (scope ? (p.id === lead ? 0 : 1) : workspace ? (p.id === pm ? 0 : team.includes(p.id) ? 1 : 2) : p.props.main ? 0 : 1);
  const all = (profiles.data ?? []).sort((a, b) => rank(a) - rank(b) || String(a.props.name).localeCompare(String(b.props.name)));

  const attach = async (list: FileList | null) => {
    for (const f of Array.from(list ?? [])) {
      const data = await new Promise<string>((ok) => {
        const r = new FileReader();
        r.onload = () => ok(String(r.result).split(',')[1] ?? '');
        r.readAsDataURL(f);
      });
      try {
        const { path } = await api.call('home.attach', { name: f.name, data });
        setFiles((x) => [...x, { name: f.name, path }]);
      } catch (e) {
        setError(message(e));
      }
    }
  };
  const [keyWarn, setKeyWarn] = useState<string | null>(null);
  const send = async (anyway = false) => {
    if (!text.trim() || busy) return;
    // a key pasted in goes to the agent and its provider: ask first
    const key = anyway ? null : looksLikeKey(text);
    if (key) return setKeyWarn(key);
    setKeyWarn(null);
    setBusy(true);
    setError(null);
    try {
      if (scope) await api.call('chat.send', { scope, text: text.trim(), ...(to && to !== lead ? { to } : {}), attachments: files.map((f) => f.path) });
      else if (workspace) await api.call('workspaces.send', { id: workspace, text: text.trim(), ...(to && to !== pm ? { to } : {}), attachments: files.map((f) => f.path) });
      else await api.call('home.send', { text: text.trim(), to, attachments: files.map((f) => f.path) });
      setText('');
      setFiles([]);
      onSent?.();
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  };
  const u = usage.data as AgentUsage | undefined;

  return (
    <form className="hm-composer" aria-label="Message" onSubmit={(e) => (e.preventDefault(), send())}>
      <label htmlFor="hm-text" className="sr-only">Message</label>
      <textarea id="hm-text" rows={2} value={text} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && !e.shiftKey && (e.preventDefault(), send())} placeholder={scope && to === lead ? `Talk it through with ${agent?.props.name ?? 'the agent'}…` : to === 'main' ? 'Ask anything, or hand Drydock a task…' : workspace && to === pm ? `Tell ${agent?.props.name ?? 'the PM'} what you want, in your own words…` : `Message ${agent?.props.name ?? 'the agent'}…`} />
      {files.length > 0 && (
        <div className="hm-files">
          {files.map((f) => (
            <span key={f.path} className="hm-file">
              <FileText size={14} aria-hidden />
              {f.name}
              <button type="button" className="hm-x" aria-label={`Remove ${f.name}`} onClick={() => setFiles((x) => x.filter((y) => y.path !== f.path))}><X size={13} aria-hidden /></button>
            </span>
          ))}
        </div>
      )}
      <div className="hm-tools">
        <button type="button" className="icon-btn" aria-label="Attach files" title="Attach files" onClick={() => fileInput.current?.click()}><Paperclip size={16} aria-hidden /></button>
        <input ref={fileInput} type="file" multiple hidden onChange={(e) => (attach(e.target.files), (e.target.value = ''))} />
        <label htmlFor="hm-to" className="sr-only">Talk to</label>
        <select id="hm-to" className="hm-to" value={to} onChange={(e) => setTo(e.target.value)}>
          {all.map((p) => <option key={p.id} value={p.id}>{String(p.props.name)}{p.props.main ? ' · main agent' : p.id === pm || (scope && p.id === lead && p.props.pm) ? ' · PM' : team.includes(p.id) ? ' · team' : ''}</option>)}
        </select>
        <span className="hm-usage">{u?.label ? `${u.model ?? u.label.split(' · ')[0]}${u.plan ? ` · ${u.plan} plan` : ''}` : ''}</span>
        <button className="hm-send" type="submit" aria-label={busy ? 'Sending' : 'Send'} title="Send (Enter)" disabled={busy || !text.trim()}><ArrowUp size={16} aria-hidden /></button>
      </div>
      {keyWarn && (
        <div className="error hm-error" role="alert">
          This looks like {keyWarn}. Sent here, the agent and its provider see it. Keys belong in Settings, or in a deploy’s variables, where agents never see them.{' '}
          <button type="button" className="btn" onClick={() => setKeyWarn(null)}>Keep it out</button>{' '}
          <button type="button" className="btn" onClick={() => send(true)}>Send anyway</button>
        </div>
      )}
      {error && <div className="error hm-error">{error}</div>}
    </form>
  );
}

/** The top of a conversation: where older messages load as it is scrolled up. */
export function Older({ feed }: { feed: ReturnType<typeof useFeed> }) {
  if (!feed.more) return null;
  return (
    <div ref={feed.top} className="muted hm-older">
      {feed.loadingOlder ? 'Loading earlier messages…' : <button className="btn quiet" onClick={() => void feed.loadOlder()}>Load earlier messages</button>}
    </div>
  );
}

/** A scope's conversation beside a package page (an idea's board): its posts, and the message box to whoever answers there. */
export function ScopeChat({ scope }: { scope: string }) {
  const feed = useFeed(scope);
  const sessions = useQuery(() => api.call('entities.list', { collection: 'sessions', limit: 200 }), [], ['sessions']);
  const lead = useQuery(() => api.call('chat.agent', { scope }), [scope], ['agent_profiles']);
  const posts = feed.posts ?? [];
  const live = useLiveRuns(scope);
  const busy = new Set((sessions.data ?? []).filter((s) => s.props.scope === scope && ['starting', 'running', 'waiting'].includes(String(s.props.status))).map((s) => s.id));
  const answered = new Set(posts.filter((p) => p.author !== 'user' && p.kind === 'text' && p.session).map((p) => p.session));
  return (
    <aside className="chat-side" aria-label="Discussion">
      <section ref={feed.box} className="hm-feed" aria-label="Conversation" aria-live="polite">
        {feed.error && <div className="error">{feed.error}</div>}
        <Older feed={feed} />
        {feed.posts && posts.length === 0 && <div className="muted hm-empty">{lead.data ? `Talk it through with ${lead.data.name}. What you discuss goes on the board.` : ''}</div>}
        <Conversation posts={posts} mode="readable" draw={(p) => <PostView post={p} open={() => {}} working={p.author === 'user' && !!p.session && busy.has(p.session) && !answered.has(p.session) && !live.runs.some((r) => r.id === p.session)} />} />
        <LiveReplies live={live} posts={posts} />
      </section>
      <Composer scope={scope} lead={lead.data?.profile ?? null} />
    </aside>
  );
}

// ── the lines: every project, and what waits at your desk ──

/** What agents want to remember, decided here: one by one, or all of one agent's at once. */
function Learnings({ list }: { list: Entity[] }) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const profiles = useQuery(() => api.call('entities.list', { collection: 'agent_profiles', limit: 200 }), [], ['agent_profiles']);
  const nameOf = (id: unknown) => String(profiles.data?.find((p) => p.id === id)?.props.name ?? 'An agent');
  const decide = (ids: string[], approve: boolean) => {
    setBusy(true);
    setError(null);
    return Promise.all(ids.map((proposal) => api.call('profiles.decide', { proposal, approve })))
      .catch((e) => setError(message(e)))
      .finally(() => setBusy(false));
  };
  const byAgent = new Map<string, Entity[]>();
  for (const p of list) byAgent.set(String(p.props.profile), [...(byAgent.get(String(p.props.profile)) ?? []), p]);
  return (
    <div className="hm-learn">
      {[...byAgent].map(([agent, items]) => (
        <section key={agent}>
          <div className="row hm-learn-h">
            <b>{nameOf(agent)}</b>
            <span className="spacer" />
            {items.some((p) => p.props.risk && p.props.risk !== 'none') ? null : <button className="btn quiet" disabled={busy} onClick={() => void decide(items.map((p) => p.id), true)}>Keep all {items.length}</button>}
          </div>
          {items.map((p) => (
            <div key={p.id} className="hm-learn-item">
              <div>“{String(p.props.text)}”</div>
              {p.props.why ? <div className="muted">Why: {String(p.props.why)}</div> : null}
              <div className="row">
                {p.props.risk && p.props.risk !== 'none' ? <span className={`pill ${p.props.risk === 'low' ? '' : 'r'}`} title={(p.props.findings as string[] | undefined)?.join('; ')}>{String(p.props.risk)} risk</span> : null}
                <span className="spacer" />
                <button className="btn quiet" disabled={busy} onClick={() => void decide([p.id], false)}>Turn down</button>
                <button className="btn" disabled={busy} onClick={() => void decide([p.id], true)}>Keep</button>
              </div>
            </div>
          ))}
        </section>
      ))}
      {error && <div className="error">{error}</div>}
    </div>
  );
}

const none = <T,>(p: Promise<T[]>) => p.catch(() => [] as T[]);
const LEARNINGS = 'learnings';
/** The project a proposal came from (before `project` was kept: the workspace its memory is for). */
const projectOf = (pr: Entity) => String(pr.props.project ?? pr.props.workspace ?? '');
const isLearnings = (i: StatusItem) => i.href === LEARNINGS || !!i.href?.startsWith(`${LEARNINGS}/`);

/**
 * Everything Home's lines are drawn from: each project's live panel
 * (workspaces.activity: who works, what waits on whom, runs just ended), its
 * state (the PM, the starter list) and the last posts of its chat; cards
 * queued; and what waits on the user outside any project (the main agent's
 * questions, permissions, reviews, memories to approve).
 */
function useLines() {
  const workspaces = useQuery(() => api.call('entities.query', { collection: 'workspaces', where: { status: 'active' }, limit: 100 }), [], ['workspaces']);
  const list = workspaces.data ?? [];
  const per = useQuery(
    async () =>
      Object.fromEntries(
        await Promise.all(
          list.map(async (w) => {
            const [activity, state, posts] = await Promise.all([
              api.call('workspaces.activity', { id: w.id }).catch(() => null),
              api.call('workspaces.state', { id: w.id }).catch(() => null),
              none(api.call('home.feed', { scope: `workspaces/${w.id}`, limit: 4 })),
            ]);
            return [w.id, { activity, state, posts }] as const;
          }),
        ),
      ),
    [list.map((w) => w.id).join(',')],
    ['sessions', 'posts', 'changesets', 'workspaces', 'cards', 'specs', 'phases', 'plans', 'assignments', 'agent_profiles'],
  );
  const sessions = useQuery(() => api.call('entities.list', { collection: 'sessions', limit: 200 }), [], ['sessions']);
  const proposals = useQuery(() => api.call('entities.query', { collection: 'agent_proposals', where: { status: 'proposed' }, limit: 200 }), [], ['agent_proposals']);
  const ready = useQuery(() => api.call('entities.query', { collection: 'changesets', where: { status: 'ready' }, limit: 200 }), [], ['changesets']);
  const finished = useQuery(() => none(api.call('entities.query', { collection: 'cards', where: { lane: 'done' }, limit: 200 })), [], ['cards']);
  const queued = useQuery(() => none(api.call('entities.query', { collection: 'cards', where: { lane: 'queued' }, limit: 200 })), [], ['cards']);
  const feed = useQuery(() => api.call('home.feed', { scope: 'home', limit: 200 }), [], ['posts']);
  const profiles = useQuery(() => api.call('entities.list', { collection: 'agent_profiles', limit: 200 }), [], ['agent_profiles']);
  const main = String(profiles.data?.find((p) => p.props.main)?.props.name ?? 'Drydock');
  const now = Date.now();
  const all = sessions.data ?? [];
  const runOf = (s: Entity) => ({ agent: String(s.props.label ?? 'An agent').split(' · ')[0], title: String(s.props.title ?? ''), where: 'Chat', status: String(s.props.status), started: s.props.startedAt ? String(s.props.startedAt) : null, ended: s.props.endedAt ? String(s.props.endedAt) : null });

  const lines: LineIn[] = list.map((w) => {
    const p = per.data?.[w.id];
    return {
      id: w.id,
      name: String(w.props.name),
      pm: p?.state?.pm?.name ?? 'the PM',
      ws: w.id,
      items: p?.activity?.items ?? [],
      working: p?.activity?.working ?? [],
      recent: p?.activity?.recent ?? [],
      posts: p?.posts ?? [],
      starter: p?.state?.starter ?? null,
      queued: (queued.data ?? []).filter((c) => c.props.workspace === w.id).map((c) => String(c.props.title)),
    };
  });
  // what a project's agents want to remember is that project's to decide
  const learn = proposals.data ?? [];
  for (const l of lines) {
    const n = learn.filter((pr) => projectOf(pr) === l.ws).length;
    if (n) l.items = [...l.items, { text: `Agents want to remember ${n} thing${n === 1 ? '' : 's'}: keep or turn down each`, waiting: 'you', href: `${LEARNINGS}/${l.ws}`, source: 'core' }];
  }

  // what waits on the user outside any project: a run asking that no project lists, the main agent's questions, reviews of changes in no project, memories
  const inProjects = new Set(Object.values(per.data ?? {}).flatMap((p) => p.activity?.working.map((r) => r.session) ?? []));
  const readyIds = new Set((ready.data ?? []).filter((c) => !c.props.workspace).map((c) => c.id));
  const mine: StatusItem[] = [];
  for (const p of feed.data ?? []) {
    const q = p.card?.kind === 'question' ? (p.card.data as { status?: string; questions?: Question[] }) : null;
    if (q?.status === 'open') mine.push({ text: `${p.authorName} asks you: ${q.questions?.[0]?.question ?? 'a question'}${(q.questions?.length ?? 0) > 1 ? ` (and ${q.questions!.length - 1} more)` : ''}`, waiting: 'you', href: `home/${p.id}`, since: p.at, source: 'core' });
    const r = p.card?.kind === 'review' ? (p.card.data as { ids: string[]; title: string }) : null;
    if (r && r.ids.length && r.ids.every((id) => readyIds.has(id))) mine.push({ text: `Changes on “${r.title}” are ready for your review`, waiting: 'you', href: `pr/${r.ids.join(',')}`, since: p.at, source: 'core' });
  }
  for (const s of all.filter((x) => x.props.status === 'waiting' && !inProjects.has(x.id))) mine.push({ text: `${String(s.props.label).split(' · ')[0]} asks your permission for “${String(s.props.title)}”`, waiting: 'you', href: `agents/${s.id}`, since: new Date(s.updatedAt).toISOString(), source: 'core' });
  const projectIds = new Set(list.map((w) => w.id));
  const outside = learn.filter((pr) => !projectIds.has(projectOf(pr))).length;
  if (outside) mine.push({ text: `Agents want to remember ${outside} thing${outside === 1 ? '' : 's'}: keep or turn down each`, waiting: 'you', href: LEARNINGS, source: 'core' });
  const mainId = profiles.data?.find((p) => p.props.main)?.id;
  const home: LineIn = {
    id: 'home',
    name: main,
    pm: main,
    ws: '',
    items: mine,
    working: all.filter((s) => s.props.scope === 'home' && ['starting', 'running', 'waiting'].includes(String(s.props.status))).map(runOf),
    recent: [],
    // only the main agent's own work, the user's and Drydock's: a project's agents post in their project
    posts: (feed.data ?? []).filter((p) => p.author === 'user' || p.author === 'daemon' || (mainId !== undefined && p.author === `agent:${mainId}`)).slice(-4),
    starter: null,
    queued: [],
  };
  const done = finishedToday(finished.data ?? [], now);
  const shown = ordered([...(mine.length ? [lineOf(home, now)] : []), ...lines.map((l) => lineOf(l, now))]);
  return {
    main,
    loaded: !!workspaces.data && !!per.data && !!feed.data && !!sessions.data,
    lines: shown,
    projects: new Set(list.map((w) => w.id)),
    workspaces: list,
    pms: Object.fromEntries(list.map((w) => [w.id, per.data?.[w.id]?.state?.pm ?? null])),
    posts: feed.data ?? [],
    learnings: learn,
    done,
    now,
  };
}

/** Where a decision is made, opened under its line: the real thing, with its buttons (a review, a spec, the Brief, the card that asks, the memories); a permission opens the permission tray on it. */
function Decision({ item, ws, pm, posts, learnings }: { item: StatusItem; ws: Entity | null; pm: { id: string; name: string } | null; posts: Post[]; learnings: Entity[] }) {
  const to = (item.href ?? '').split('/');
  if (isLearnings(item)) return <Learnings list={learnings} />;
  if (ws) return <Detail item={item} ws={ws} pm={pm} />;
  if (to[0] === 'home') {
    const post = posts.find((p) => p.id === to[1]);
    return post ? <div className="ov-post"><PostView post={post} open={() => go('home', post.id)} working={false} /></div> : null;
  }
  if (to[0] === 'pr' && to[1]) return <ReviewSheet key={to[1]} ids={to[1].split(',')} title={item.text} />;
  // a permission is answered in the tray, which this opens on it
  if (isPermission(item)) return <PermissionPointer item={item} />;
  if (to[0] === 'agents' && to[1]) return <SessionView key={to[1]} id={to[1]} />;
  return null;
}

/** A line opened at the desk: what is asked, why, the decision itself, and the others waiting on the same line. */
function Opened({ l, item, pick, d }: { l: Line; item: StatusItem; pick: (key: string) => void; d: ReturnType<typeof useLines> }) {
  const ws = d.workspaces.find((w) => w.id === l.id) ?? null;
  const pm = ws ? d.pms[ws.id] : null;
  const s = isLearnings(item) ? { title: 'Keep or turn down what agents want to remember', why: 'Agents keep only what you approve. Each is shown with why the agent wants it.' } : stepOf(item, ws?.id ?? '', pm?.name ?? 'the PM');
  const waited = waitOf(item, d.now);
  const open = isLearnings(item) ? href('settings', 'agents') : ws ? href('workspaces', ws.id, 'overview', keyOf(item)) : item.href ? routeOf(item.href) : null;
  return (
    <section className="hl-open" aria-label={`${l.name}: ${s.title}`}>
      <div className="hl-open-head">
        <div className="ov-label you">{l.name}{item.agent ? ` · ${item.agent}` : ''}{waited ? ` · waiting ${waited}` : ''}</div>
        <h3 className="hl-open-title">{s.title}</h3>
        <p className="ov-next-why">{s.why}</p>
        <div className="ov-acts">
          {l.desk.length > 1 && (
            <div className="hl-also" role="group" aria-label="Also waiting here">
              <span className="muted">Also waiting:</span>
              {l.desk.filter((x) => keyOf(x) !== keyOf(item)).map((x) => <button key={keyOf(x)} className="btn quiet" onClick={() => pick(keyOf(x))}>{gateOf(x, ws?.id ?? '', pm?.name ?? 'the PM')}</button>)}
            </div>
          )}
          {open && <a className="ov-ask" href={open}>Open in {ws ? l.name : 'its own page'}</a>}
        </div>
      </div>
      <div className="hl-detail">
        <Decision key={keyOf(item)} item={item} ws={ws} pm={pm} posts={d.posts} learnings={d.learnings.filter((pr) => (ws ? projectOf(pr) === ws.id : !d.projects.has(projectOf(pr))))} />
      </div>
    </section>
  );
}

/** One project as a line: its name and how it stands, what happened, your desk, what comes next; on a narrow page, the same as a strip. */
function LineRow({ l, open, toggle, children }: { l: Line; open: boolean; toggle: () => void; children: ReactNode }) {
  const stopped = l.state === 'stopped';
  const more = l.desk.length - 1;
  const name = l.id === 'home' ? <span>{l.name}</span> : <a href={href('workspaces', l.id)}>{l.name}</a>;
  const status = <span className={`hl-status${l.busy ? ' live' : ''}`}>{l.status}</span>;
  const wait = l.waited ? `Waiting ${l.waited}` : 'Waiting on you';
  const live = l.next.find((x) => x.live);
  return (
    <section className={`hl-line ${l.state}${open ? ' open' : ''}`} aria-label={l.name}>
      <div className="hl-lane">
        <div className="hl-name"><h2>{name}</h2>{status}</div>
        <div className="hl-cell hl-past">
          <span className="hl-rail" aria-hidden />
          {l.happened.map((c, i) => (
            <span key={i} className={`hl-chip${c.you ? ' you' : ''}`} title={`${c.who}: ${c.what}, ${c.when}`}><span className="hl-chip-top"><b>{c.who}</b><span className="hl-when">{c.when}</span></span><span className="hl-chip-what">{c.what}</span></span>
          ))}
          {!l.happened.length && <span className="hl-none">Nothing yet</span>}
          {stopped && <span className="hl-wait" style={{ flexBasis: waitWidth(l.waitedMs) }}>{wait}</span>}
        </div>
        <div className="hl-cell hl-desk">
          {stopped ? (
            <button className="hl-gate" aria-expanded={open} onClick={toggle}>
              <span>{l.gate}</span>
              {more > 0 && <span className="hl-more"><span aria-hidden>+{more}</span><span className="sr-only">and {more} more</span></span>}
            </button>
          ) : (
            <>
              <span className="hl-rail" aria-hidden />
              <span className="hl-clear">Nothing needed</span>
            </>
          )}
        </div>
        <div className="hl-cell hl-next">
          <span className="hl-rail dashed" aria-hidden />
          {l.next.map((n, i) => <span key={i} className={`hl-chip ${n.live ? 'live' : 'ghost'}`} title={n.text}>{n.live && <><span className="dot-live" aria-hidden /><span className="sr-only">Working now: </span></>}<span className="hl-chip-what">{n.text}</span></span>)}
        </div>
      </div>

      <div className="hl-strip">
        <div className="hl-strip-head"><h2>{name}</h2>{status}</div>
        <div className="hl-strip-grid">
          <span className="hl-r" aria-hidden />
          <div className="hl-trail">{l.happened.length ? trail(l.happened.slice(-2)) : 'Nothing has happened yet.'}</div>
          <span className={`hl-r${stopped ? ' hatch' : ''}`} aria-hidden />
          <div>
            {stopped ? (
              <button className="hl-gate" aria-expanded={open} onClick={toggle}>
                <span>{l.gate}{more > 0 ? ` +${more}` : ''}</span>
                <span className="hl-when">{l.waitedMs !== null ? `waiting ${short(l.waitedMs)}` : 'waiting'}</span>
              </button>
            ) : (
              <div className="hl-clear-box">{live ? <><span className="dot-live" aria-hidden /><span className="sr-only">Working now: </span>{live.text}</> : 'Nothing needed'}</div>
            )}
          </div>
          {l.next.filter((x) => x !== live).length > 0 && (
            <>
              <span className="hl-r dashed" aria-hidden />
              <div className="hl-then">Then: {l.next.filter((x) => x !== live).map((x) => x.text).join('; ')}</div>
            </>
          )}
        </div>
      </div>
      {children}
    </section>
  );
}

// ── the page ──

/** Your conversation: what you said, what the main agent said and did, and any agent's full answer. The rest is activity. */
const isChat = (p: Post) => p.author === 'user' || p.author === 'agent:main' || p.kind === 'text';

const dayOf = (iso: string) => new Date(iso).toDateString();
const dayLabel = (iso: string) => {
  const d = new Date(iso);
  const days = Math.round((new Date(new Date().toDateString()).getTime() - new Date(d.toDateString()).getTime()) / 86_400_000);
  return days === 0 ? 'Today' : days === 1 ? 'Yesterday' : d.toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric' });
};

/** Activity as it is read: an agent that said the same kind of thing several times in a row shows its latest, with how many came before. */
function folded(posts: Post[]): { post: Post; earlier: number }[] {
  const out: { post: Post; earlier: number }[] = [];
  for (const p of posts) {
    const last = out.at(-1);
    if (last && p.kind === 'line' && last.post.kind === 'line' && last.post.author === p.author && dayOf(last.post.at) === dayOf(p.at)) out[out.length - 1] = { post: p, earlier: last.earlier + 1 };
    else out.push({ post: p, earlier: 0 });
  }
  return out;
}

/** The main agent beside the lines: the conversation (Chat) and what agents reported (Activity), live, with the message box. */
function HomeDock({ name, show, setShow, close }: { name: string; show: 'chat' | 'activity'; setShow: (s: 'chat' | 'activity') => void; close: () => void }) {
  const feed = useFeed('home');
  const sessions = useQuery(() => api.call('entities.list', { collection: 'sessions', limit: 100 }), [], ['sessions']);
  const live = useLiveRuns('home');
  const all = feed.posts ?? [];
  const chat = all.filter(isChat);
  const activity = all.filter((p) => !isChat(p));
  const posts = show === 'chat' ? chat : activity;
  // activity not looked at yet: what arrived since the Activity side was last open (kept in this browser)
  const [seen, setSeen] = useState(() => localStorage.getItem('drydock.home.activitySeen') ?? '');
  const latest = activity.at(-1)?.at ?? '';
  useEffect(() => {
    if (show === 'activity' && latest > seen) (localStorage.setItem('drydock.home.activitySeen', latest), setSeen(latest));
  }, [show, latest, seen]);
  const unseen = activity.filter((p) => p.at > seen).length;
  const busy = new Set((sessions.data ?? []).filter((s) => ['starting', 'running', 'waiting'].includes(String(s.props.status))).map((s) => s.id));
  const answered = new Set(all.filter((p) => p.author !== 'user' && p.kind === 'text' && p.session).map((p) => p.session));
  const rows = show === 'chat' ? posts.map((post) => ({ post, earlier: 0 })) : folded(posts);
  return (
    <aside className="ov-dock hl-dock" aria-label={`Chat with ${name}`}>
      <div className="ov-dock-head">
        <b>{name}</b>
        <span className="muted">{live.runs.length ? 'writing…' : 'your main agent'}</span>
        <div className="feed-filter" role="group" aria-label="Show">
          <button aria-pressed={show === 'chat'} onClick={() => setShow('chat')}>Chat</button>
          <button aria-pressed={show === 'activity'} onClick={() => setShow('activity')}>Activity{show !== 'activity' && unseen > 0 ? <span className="hm-unseen">{unseen}</span> : null}</button>
        </div>
        <button className="btn quiet" aria-label="Close the chat" onClick={close}>✕</button>
      </div>
      <section ref={feed.box} className="hm-feed ov-dock-feed" aria-label={show === 'chat' ? 'Conversation' : 'Activity'} aria-live="polite">
        {feed.error && <div className="error">{feed.error}</div>}
        <Older feed={feed} />
        {feed.posts && posts.length === 0 && (
          <div className="muted hm-empty">{show === 'chat' ? `Ask ${name} anything, or hand it a task. It knows your projects and agents, gives work to the right agent, and tells you what changed and what needs you.` : 'Nothing yet. What your projects’ agents report, change and learn shows here.'}</div>
        )}
        {rows.map(({ post: p, earlier }, i) => (
          <Fragment key={p.id}>
            {(i === 0 || dayOf(rows[i - 1].post.at) !== dayOf(p.at)) && <div className="hm-day" role="separator">{dayLabel(p.at)}</div>}
            <PostView post={p} open={() => go('home', p.id)} working={p.author === 'user' && !!p.session && busy.has(p.session) && !answered.has(p.session) && !live.runs.some((r) => r.id === p.session)} />
            {earlier > 0 && <div className="muted hm-earlier">and {earlier} earlier update{earlier === 1 ? '' : 's'} from {p.authorName}</div>}
          </Fragment>
        ))}
        {show === 'chat' && <LiveReplies live={live} posts={all} />}
      </section>
      <Composer />
    </aside>
  );
}

export function HomeView({ open }: { open?: string }) {
  const d = useLines();
  const feed = useQuery(() => (open ? api.call('home.feed', { scope: 'home', from: open, limit: 1 }) : Promise.resolve([] as Post[])), [open], ['posts']);
  const sheet = open ? feed.data?.find((p) => p.id === open) : undefined;
  const [dock, setDock] = useState<'chat' | 'activity' | null>(null);
  // the line open at the desk: none until the user picks one, so every line shows first
  const [picked, setPicked] = useState<string | null>(null);
  const [item, setItem] = useState<Record<string, string>>({});
  const stopped = d.lines.filter((l) => l.state === 'stopped');
  const at = picked ? stopped.find((l) => l.id === picked) : undefined;
  const sum = summary(d.lines, d.projects);
  const main = d.main;

  return (
    <div className="hl">
      <div className="hl-main">
        <header className="hl-head">
          <div className="hl-greet">
            <span style={{ fontSize: 20, fontWeight: 600 }}>{greeting()}</span>
            <span className="muted" aria-live="polite"><span className={sum.desk.startsWith('Nothing') ? '' : 'hl-you'}>{sum.desk}</span> · {sum.work}</span>
          </div>
          <h1 className="hl-title">Work runs until it reaches you.</h1>
          <p className="hl-lede">Each project is a line. Agents carry it forward, and it waits on you only when you must decide.</p>
        </header>

        {!d.loaded ? (
          <>
            <div className="ov-skel" aria-hidden />
            <div className="ov-skel big" aria-hidden />
          </>
        ) : d.workspaces.length === 0 && d.lines.length === 0 ? (
          <section className="card hl-first">
            <h2>Start your first project</h2>
            <p className="ov-next-why">A project is a folder of work with its own PM. Tell the PM what you want; agents carry the work, and it comes to you here when you must decide.</p>
            <div className="ov-acts"><a className="btn primary" href={href('workspaces', 'new')}>New project</a></div>
          </section>
        ) : (
          <div className="hl-board">
            <div className="hl-lane hl-cap" aria-hidden>
              <div />
              <div className="hl-cap-cell"><span className="ov-label">What happened</span></div>
              <div className="hl-desk hl-desk-top"><span className="ov-label you">Your desk</span></div>
              <div className="hl-cap-cell hl-cap-next"><span className="ov-label">What comes next</span></div>
            </div>
            {d.lines.map((l) => {
              const on = at?.id === l.id;
              const shown = on ? (l.desk.find((x) => keyOf(x) === item[l.id]) ?? l.desk[0]) : undefined;
              return (
                <LineRow key={l.id} l={l} open={on} toggle={() => setPicked(on ? null : l.id)}>
                  {shown && <Opened l={l} item={shown} pick={(k) => setItem({ ...item, [l.id]: k })} d={d} />}
                </LineRow>
              );
            })}
            <div className="hl-lane hl-cap" aria-hidden><div /><div /><div className="hl-desk hl-desk-bottom" /><div /></div>
          </div>
        )}

        {d.loaded && d.workspaces.length > 0 && <HomeWorking />}

        {d.loaded && d.lines.length > 0 && (
          <div className="hl-legend">
            <span><span className="hl-chip hl-key" aria-hidden />Done by an agent</span>
            <span><span className="hl-wait hl-key" aria-hidden />Stopped, waiting on you</span>
            <span><span className="dot-live" aria-hidden />Working right now</span>
            <button className="ov-ask hl-done" onClick={() => setDock('activity')}>Cards done today: {d.done}</button>
            {!dock && <button className="ov-ask" onClick={() => setDock('chat')}>Your conversation with {main}</button>}
          </div>
        )}

        {!dock && !sheet && (
          <div className="hl-ask">
            <Composer onSent={() => setDock('chat')} />
          </div>
        )}
      </div>
      {sheet ? <Sheet post={sheet} close={() => go('')} /> : dock ? <HomeDock name={main} show={dock} setShow={setDock} close={() => setDock(null)} /> : null}
    </div>
  );
}
