// A workspace's Brief, laid out to read (docs/workspaces-plan.md W2): where it
// stands and the one thing to do about it, what packages show on it (the
// Visual brief's diagram, workspace.brief), what changed since you last read
// it, each section as a card, and the open questions each with a way to
// answer. The Brief itself stays one Markdown file the PM writes; Edit opens
// it as text.
import { useEffect, useMemo, useState } from 'react';
import { View } from '../components/Catalog';
import { Status } from '../components/Controls';
import { Markdown } from '../components/Markdown';
import { api, message, useQuery } from '../lib/api';
import { changedSince, markOf, parseBrief, questionsOf, type BriefSection, type ReadMark } from '../lib/brief';
import { inSlot, useUi } from '../lib/ui';
import { ago } from '../lib/when';

const KEY = (ws: string) => `drydock-brief-read:${ws}`;
const readMark = (ws: string): ReadMark | null => {
  try {
    return JSON.parse(localStorage.getItem(KEY(ws)) ?? 'null');
  } catch {
    return null;
  }
};
const saveMark = (ws: string, m: ReadMark) => {
  try {
    localStorage.setItem(KEY(ws), JSON.stringify(m));
  } catch {
    // private browsing: nothing is remembered, nothing is marked
  }
};

/** One open question, with a box to answer it: the answer goes to the PM, who writes it into the Brief. */
function Question({ ws, q, pm }: { ws: string; q: string; pm: string }) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const send = () => {
    setBusy(true);
    api.call('workspaces.send', { id: ws, text: `About the open question in the Brief, “${q}”: ${text.trim()}` }).then(
      () => (setSent(true), setOpen(false), setError(null)),
      (e) => setError(message(e)),
    ).finally(() => setBusy(false));
  };
  return (
    <li className="brief-q">
      <div className="row" style={{ alignItems: 'flex-start', gap: 10 }}>
        <span style={{ flex: 1 }}><Markdown text={q} /></span>
        {sent ? <Status tone="good">Sent to {pm}</Status> : !open && <button className="btn" onClick={() => setOpen(true)}>Answer</button>}
      </div>
      {open && (
        <form className="stack" style={{ gap: 8, marginTop: 8 }} onSubmit={(e) => (e.preventDefault(), text.trim() && send())}>
          <textarea className="input" rows={3} autoFocus aria-label={`Your answer to: ${q}`} value={text} onChange={(e) => setText(e.target.value)} placeholder="Your answer, in a few words" />
          <div className="row" style={{ gap: 8 }}>
            <button className="btn primary" disabled={busy || !text.trim()}>{busy ? 'Sending…' : `Send to ${pm}`}</button>
            <button type="button" className="btn" onClick={() => setOpen(false)}>Cancel</button>
            <span className="muted" style={{ fontSize: 12.5 }}>{pm} writes it into the Brief.</span>
          </div>
          {error && <div className="error">{error}</div>}
        </form>
      )}
    </li>
  );
}

function Section({ s, mark, ws, pm }: { s: BriefSection; mark?: 'new' | 'changed'; ws: string; pm: string | null }) {
  const qs = s.kind === 'questions' ? questionsOf(s.body) : [];
  return (
    <section className={`brief-sec ${s.kind}${mark ? ' marked' : ''}`} aria-label={s.heading}>
      <header>
        <h3>{s.heading}</h3>
        {s.kind === 'questions' && qs.length > 0 && <span className="tag">{qs.length} open</span>}
        {mark && <span className="tag brief-mark">{mark === 'new' ? 'New' : 'Changed'}</span>}
      </header>
      {qs.length && pm ? <ul className="brief-qs">{qs.map((q) => <Question key={q} ws={ws} q={q} pm={pm} />)}</ul> : s.body ? <Markdown text={s.body} /> : <span className="muted">Nothing yet.</span>}
    </section>
  );
}

export function BriefView({ id }: { id: string }) {
  const ui = useUi();
  const state = useQuery(() => api.call('workspaces.state', { id }), [id], ['workspaces']);
  const info = useQuery(() => api.call('workspaces.brief', { id }), [id], ['workspaces']);
  const [draft, setDraft] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [mark, setMark] = useState<ReadMark | null>(() => readMark(id));
  const s = state.data;
  const text = s?.brief ?? '';
  const parsed = useMemo(() => parseBrief(text), [text]);
  // a first reading has nothing to compare: remember it, mark nothing
  useEffect(() => {
    if (text.trim() && !readMark(id)) saveMark(id, markOf(parsed));
  }, [id, text]);
  if (state.error) return <div className="error">{state.error}</div>;
  if (!s) return <div className="muted">Loading…</div>;
  const act = (fn: () => Promise<unknown>) => fn().then(() => (setError(null), state.reload(), info.reload()), (e) => setError(message(e)));
  const changed = changedSince(parsed, mark);
  const approved = s.phase === 'active';
  const pm = s.pm?.name ?? null;
  const placed = inSlot(ui.data, 'workspace.brief');
  const scope = parsed.sections.find((x) => x.kind === 'scope');
  const out = parsed.sections.find((x) => x.kind === 'out');
  const paired = scope && out;
  const read = () => {
    const m = markOf(parsed);
    saveMark(id, m);
    setMark(m);
  };
  const tone = approved ? 'good' : text.trim() ? 'warn' : 'plain';
  const label = approved ? 'Approved' : text.trim() ? 'Waiting for your approval' : 'Being written';
  const hint = approved
    ? `${pm ?? 'The PM'} keeps it current as requirements change.`
    : text.trim()
      ? `A draft: ${pm ?? 'the PM'} fills it in as you talk. Approve it, and the team is picked and work starts. You can still change it later.`
      : `Empty so far: ${pm ?? 'the PM'} writes it as you talk in Chat.`;

  return (
    <div className="stack brief" style={{ maxWidth: 900 }}>
      <div className="brief-bar">
        <Status tone={tone}>{label}</Status>
        {info.data?.changedAt && <span className="muted" style={{ fontSize: 13 }}>Changed {ago(info.data.changedAt)} ago</span>}
        <span className="spacer" />
        {draft === null && <button className="btn" onClick={() => setDraft(s.brief)}>Edit</button>}
        {!approved && text.trim() && draft === null && <button className="btn primary" onClick={() => act(() => api.call('workspaces.approveBrief', { id }))}>Approve the Brief</button>}
      </div>
      <span className="muted" style={{ fontSize: 13 }}>{hint}</span>
      {error && <div className="error">{error}</div>}

      {draft !== null ? (
        <>
          <label htmlFor="ws-brief" className="sr-only">The Brief</label>
          <textarea id="ws-brief" className="input mono" rows={24} value={draft} onChange={(e) => setDraft(e.target.value)} style={{ width: '100%', boxSizing: 'border-box' }} />
          <div className="row">
            <button className="btn primary" onClick={() => act(async () => { await api.call('workspaces.setBrief', { id, text: draft }); setDraft(null); })}>Save</button>
            <button className="btn" onClick={() => setDraft(null)}>Cancel</button>
          </div>
        </>
      ) : text.trim() ? (
        <>
          {placed.map((p) => <View key={`${p.package}:${p.id}`} pkg={p.package} view={p.view!} context={{ workspace: id }} />)}
          {changed.size > 0 && (
            <div className="brief-changed" role="status">
              <span>{changed.size === 1 ? 'One section changed' : `${changed.size} sections changed`} since you last read it: {[...changed.keys()].join(', ')}.</span>
              <button className="btn" onClick={read}>Mark as read</button>
            </div>
          )}
          {parsed.title && <h2 className="brief-title">{parsed.title}</h2>}
          {parsed.intro && <div className="brief-intro"><Markdown text={parsed.intro} /></div>}
          <div className="brief-secs">
            {parsed.sections.map((x) => {
              if (paired && x === out) return null;
              if (paired && x === scope) return (
                <div key="scope" className="brief-pair">
                  <Section s={scope} mark={changed.get(scope.heading)} ws={id} pm={pm} />
                  <Section s={out} mark={changed.get(out.heading)} ws={id} pm={pm} />
                </div>
              );
              return <Section key={x.heading} s={x} mark={changed.get(x.heading)} ws={id} pm={pm} />;
            })}
          </div>
        </>
      ) : null}
    </div>
  );
}
