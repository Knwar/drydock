// Home: the user talks to the main agent (or any agent) in one feed. Answers,
// delegated tasks and what agents wait on arrive as posts: messages, one-line
// updates and cards. A card opens in a sheet over the feed (the sidebar steps
// aside). The Pulse sidebar shows what needs the user, who is working, what is
// next, and how much of each plan is used.
import { looksLikeKey } from '../lib/keys';
import { ArrowUp, FileText, Paperclip, X } from 'lucide-react';
import type { AgentUsage, Entity, PendingPermission, Post } from '@drydock/sdk';
import { useEffect, useRef, useState } from 'react';
import { View } from '../components/Catalog';
import { Markdown } from '../components/Markdown';
import { api, message, onAgentUpdate, useQuery } from '../lib/api';
import { useFeed } from '../lib/feed';
import { FeedFilter, LiveReplies, isDecision, useLiveRuns } from '../components/LiveReply';
import { go, href } from '../lib/router';
import { useUi } from '../lib/ui';
import { SessionView } from './AgentsView';
import { ReviewSheet } from './ReviewSheet';
import { BriefCard, TeamCard, VerticalCard, WorkspaceCard, WorkspaceProposalCard } from './WorkspacesView';

const when = (iso: string) => new Date(iso).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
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

function ApprovalCard({ post }: { post: Post }) {
  const session = post.follows?.slice(9) ?? '';
  const data = (post.card?.data ?? {}) as { request: string; title: string; detail?: string | null; options: PendingPermission['options']; guard?: string };
  // Drydock's own tools read as what they do: "delegate", not "mcp__drydock__delegate"
  const tool = /^(mcp__drydock__|mcp\.drydock\.)(.+)$/.exec(data.title);
  const what = tool ? (tool[2] === 'delegate' ? 'hand work to another agent' : `use Drydock’s ${tool[2].replace(/_/g, ' ')}`) : 'go on';
  const [pending, setPending] = useState<boolean | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const load = () => api.call('agents.transcript', { session, after: 0 }).then((t) => setPending(t.pending.some((p) => p.id === data.request)), () => setPending(false));
    load();
    return onAgentUpdate((s) => s === session && load());
  }, [session, data.request]);
  return (
    <article className={`card hm-card${pending ? ' hm-wait' : ''}`} aria-label="Permission">
      <div className="row"><span className={`pill ${pending ? 'a' : ''}`}>{pending ? 'Needs you' : 'Answered'}</span><b>{post.authorName}</b><span>asks to {what}</span></div>
      <div className="mono hm-cmd" style={{ whiteSpace: 'pre-wrap' }}>{data.detail ?? data.title}</div>
      {data.guard && <div className="guard-note"><b>Command guard:</b> {data.guard}. It always asks for this, even in auto mode.</div>}
      {pending && (
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          {[...data.options].reverse().map((o) => (
            <button key={o.optionId} className={`btn ${o.kind === 'allow_once' ? 'primary' : ''}`} onClick={() => api.call('agents.permit', { session, request: data.request, optionId: o.optionId }).catch((e) => setError(message(e)))}>{o.name}</button>
          ))}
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
        {!checks && code.length > 0 && <span className="pill a" title="This workspace has no checks set up: nothing ran its tests on this change. Set them up in Code.">nothing checks this change</span>}
        {fresh?.conflicts?.length ? <span className="pill r">conflicts with its target</span> : null}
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

export function PostView({ post, open, working }: { post: Post; open: () => void; working: boolean }) {
  if (post.author === 'user') {
    return (
      <div className="hm-you-wrap">
        <div className="hm-you">{post.text}</div>
        {working && <div className="muted hm-typing">Working on it…</div>}
      </div>
    );
  }
  if (post.kind === 'line') return <div className="row muted hm-line"><Avatar name={post.authorName} /> {post.text} <span style={{ fontSize: 12 }}>· {when(post.at)}</span></div>;
  if (post.kind === 'text') {
    return (
      <div>
        <div className="hm-who"><Avatar name={post.authorName} dark={post.author === 'agent:main'} /><b>{post.authorName}</b><span>{when(post.at)}</span></div>
        <Markdown text={post.text ?? ''} />
      </div>
    );
  }
  const c = post.card!;
  if (c.package) return <PackageCard post={post} open={open} />;
  if (c.kind === 'task') return <TaskCard post={post} open={open} />;
  if (c.kind === 'approval') return <ApprovalCard post={post} />;
  if (c.kind === 'text') return <TextCard post={post} />;
  if (c.kind === 'learning') return <LearningCard post={post} />;
  if (c.kind === 'stopped') return <StoppedCard post={post} />;
  if (c.kind === 'findings') return <FindingsCard post={post} />;
  if (c.kind === 'report') return <ReportCard post={post} />;
  if (c.kind === 'workspace') return <WorkspaceCard id={String((c.data as { workspace?: unknown })?.workspace ?? '')} />;
  if (c.kind === 'brief') return <BriefCard post={post} />;
  if (c.kind === 'team') return <TeamCard post={post} />;
  if (c.kind === 'vertical') return <VerticalCard post={post} />;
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
export function Composer({ workspace, pm, team = [], scope, lead }: { workspace?: string; pm?: string | null; team?: string[]; scope?: string; lead?: string | null } = {}) {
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
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  };
  const u = usage.data as AgentUsage | undefined;
  const week = u?.windows.find((w) => w.label === 'Weekly, all models') ?? u?.windows[0];

  return (
    <form className="hm-composer" aria-label="Message" onSubmit={(e) => (e.preventDefault(), send())}>
      <label htmlFor="hm-text" className="sr-only">Message</label>
      <textarea id="hm-text" rows={2} value={text} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && !e.shiftKey && (e.preventDefault(), send())} placeholder={scope && to === lead ? `Talk it through with ${agent?.props.name ?? 'the agent'}…` : to === 'main' ? 'Ask anything, or hand Drydock a task…' : workspace && to === pm ? `Talk to ${agent?.props.name ?? 'the PM'}: what you want, decisions, questions…` : `Message ${agent?.props.name ?? 'the agent'}…`} />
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
        <span className="hm-usage">{u?.label ? `${u.model ?? u.label.split(' · ')[0]}${u.plan ? ` · ${u.plan} plan` : ''}${week?.usedPercent != null ? ` · ${Math.round(week.usedPercent)}% of the week used` : ''}` : ''}</span>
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
        {posts.map((p) => <PostView key={p.id} post={p} open={() => {}} working={p.author === 'user' && !!p.session && busy.has(p.session) && !answered.has(p.session) && !live.runs.some((r) => r.id === p.session)} />)}
        <LiveReplies live={live} posts={posts} />
      </section>
      <Composer scope={scope} lead={lead.data?.profile ?? null} />
    </aside>
  );
}

// ── Pulse ──

function Pulse() {
  const sessions = useQuery(() => api.call('entities.list', { collection: 'sessions', limit: 100 }), [], ['sessions']);
  const proposals = useQuery(() => api.call('entities.query', { collection: 'agent_proposals', where: { status: 'proposed' }, limit: 100 }), [], ['agent_proposals']);
  const queued = useQuery(() => api.call('entities.query', { collection: 'cards', where: { lane: 'queued' }, limit: 6 }).catch(() => [] as Entity[]), [], ['cards']);
  const options = useQuery(() => api.call('agents.options'), []);
  const plans = (options.data?.options ?? []).filter((o) => o.available && o.via === 'subscription');
  const waiting = (sessions.data ?? []).filter((s) => s.props.status === 'waiting');
  const working = (sessions.data ?? []).filter((s) => s.props.status === 'running' || s.props.status === 'starting');
  const props = proposals.data?.length ?? 0;
  // reviews waiting for the user: the Home review cards whose change sets are all ready
  const ready = useQuery(() => api.call('entities.query', { collection: 'changesets', where: { status: 'ready' }, limit: 200 }), [], ['changesets']);
  const feed = useQuery(() => api.call('home.feed', { scope: 'home', limit: 200 }), [], ['posts']);
  const readyIds = new Set((ready.data ?? []).map((c) => c.id));
  const reviews = (feed.data ?? []).filter((p) => p.card?.kind === 'review' && (p.card.data as { ids: string[] }).ids.every((id) => readyIds.has(id)));
  const needs = waiting.length + props + reviews.length;
  return (
    <aside className="hm-rail" aria-label="Pulse">
      <section>
        <div className="row hm-rail-h"><b>Needs you</b><span className={`pill ${needs ? 'a' : ''}`}>{needs}</span></div>
        <div className="card hm-rail-card">
          {reviews.map((p) => <a key={p.id} className="hm-rail-item" href={`#/home/${p.id}`}><span className="pill a">review</span>{(p.card!.data as { title: string }).title}</a>)}
          {waiting.map((s) => <a key={s.id} className="hm-rail-item" href={href('agents', s.id)}><span className="pill a">permission</span>{String(s.props.label).split(' · ')[0]}: {String(s.props.title)}</a>)}
          {props > 0 && <a className="hm-rail-item" href={href('settings', 'agents')}><span className="pill">learning</span>{props} memor{props === 1 ? 'y' : 'ies'} to approve</a>}
          {!needs && <div className="muted">Nothing.</div>}
        </div>
      </section>
      <section>
        <div className="row hm-rail-h"><b>Working</b><span className="muted">{working.length}</span></div>
        <div className="card hm-rail-card">
          {working.map((s) => <a key={s.id} className="hm-rail-item" href={href('agents', s.id)}><span className="pill">{String(s.props.label).split(' · ')[0]}</span>{String(s.props.title)}</a>)}
          {!working.length && <div className="muted">Nobody right now.</div>}
        </div>
      </section>
      {(queued.data?.length ?? 0) > 0 && (
        <section>
          <div className="row hm-rail-h"><b>Up next</b></div>
          <div className="card hm-rail-card">{queued.data!.map((c) => <div key={c.id} className="hm-rail-item"><span className="pill">queued</span>{String(c.props.title)}</div>)}</div>
        </section>
      )}
      {plans.length > 0 && (
        <section>
          <b>Plans this week</b>
          <div className="card hm-rail-card" style={{ marginTop: 6 }}>{plans.map((o) => <PlanMeter key={o.id} option={o.id} label={o.label} />)}</div>
        </section>
      )}
    </aside>
  );
}

function PlanMeter({ option, label }: { option: string; label: string }) {
  const u = useQuery(() => api.call('agents.usage', { option }), [option]);
  const w = u.data?.windows.find((x) => x.label === 'Weekly, all models') ?? u.data?.windows[0];
  if (!w) return null;
  const pct = Math.round(w.usedPercent ?? 0);
  return (
    <div style={{ margin: '4px 0 8px' }}>
      <div className="row" style={{ justifyContent: 'space-between', fontSize: 13 }}><span>{label.split(' · ')[0]}{u.data?.plan ? ` · ${u.data.plan}` : ''}</span><span className="muted">{pct}% used</span></div>
      <div className="aw-bar" style={{ marginTop: 4 }}><div className={`aw-fill ${pct >= 80 ? 'r' : pct >= 50 ? 'a' : 'g'}`} style={{ width: `${pct}%` }} /></div>
    </div>
  );
}

// ── the page ──

export function HomeView({ open }: { open?: string }) {
  const feed = useFeed('home');
  const sessions = useQuery(() => api.call('entities.list', { collection: 'sessions', limit: 100 }), [], ['sessions']);
  const live = useLiveRuns('home');
  const [show, setShow] = useState<'all' | 'decisions'>('all');
  const all = feed.posts ?? [];
  const posts = show === 'decisions' ? all.filter(isDecision) : all;
  const sheet = open ? posts.find((p) => p.id === open) : undefined;
  // a post opened from a link, older than what is loaded: load back to it
  const reached = useRef<string | null>(null);
  useEffect(() => {
    if (open && feed.posts && !sheet && reached.current !== open) (reached.current = open), feed.reach(open);
  }, [open, feed.posts, sheet, feed.reach]);
  const busy = new Set((sessions.data ?? []).filter((s) => ['starting', 'running', 'waiting'].includes(String(s.props.status))).map((s) => s.id));
  const answered = new Set(posts.filter((p) => p.author !== 'user' && p.kind === 'text' && p.session).map((p) => p.session));
  const working = (sessions.data ?? []).filter((s) => ['running', 'starting'].includes(String(s.props.status))).length;
  const waiting = (sessions.data ?? []).filter((s) => s.props.status === 'waiting').length;

  return (
    <div className="hm">
      <div className="hm-main">
        <header className="hm-head">
          <div style={{ fontSize: 20, fontWeight: 600 }}>{greeting()}</div>
          <div className="row" style={{ justifyContent: 'space-between' }}>
            <div className="muted">{working} agent{working === 1 ? '' : 's'} working · {waiting} waiting on you</div>
            <FeedFilter value={show} onChange={setShow} />
          </div>
        </header>
        <section ref={feed.box} className="hm-feed" aria-label="Conversation" aria-live="polite">
          {feed.error && <div className="error">{feed.error}</div>}
          <Older feed={feed} />
          {feed.posts && posts.length === 0 && (
            <div className="muted hm-empty">Ask Drydock anything, or hand it a task. It knows your workspaces and agents, gives work to the right agent, and tells you what changed and what needs you.</div>
          )}
          {posts.map((p) => <PostView key={p.id} post={p} open={() => go('home', p.id)} working={p.author === 'user' && !!p.session && busy.has(p.session) && !answered.has(p.session) && !live.runs.some((r) => r.id === p.session)} />)}
          {show === 'decisions' && posts.length === 0 && <div className="muted hm-empty">Nothing here asks you anything.</div>}
          {show === 'all' && <LiveReplies live={live} posts={all} />}
        </section>
        <Composer />
      </div>
      {sheet ? <Sheet post={sheet} close={() => go('')} /> : <Pulse />}
    </div>
  );
}
