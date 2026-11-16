// The board read question by question: open questions first, each with what
// belongs to it (options, risks, sources, points, notes) and what was decided,
// then the answered ones, then what is about the idea as a whole. Built from the
// idea's record, the same elements the board shows; nothing is kept twice.
import { useState, type FormEvent, type ReactNode } from 'react';

export type Brief = { understood: string; build: string[]; by: string; at: string };
export type Decision = { id: string; text: string; status: 'decided' | 'open'; answer?: string; item?: string; question?: string; chosen?: string[]; told?: boolean; led?: string[]; by: string; at: string };

const KINDS = ['option', 'risk', 'source', 'point', 'note'] as const;
const GROUP: Record<string, string> = { option: 'Options', risk: 'Risks', source: 'Sources', point: 'Points', note: 'Notes' };
const CARD = new Set(['question', ...KINDS]);
const when = (iso: string) => new Date(iso).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
const host = (url: string) => {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
};

// the same reading of the board as the daemon's (src/index.ts): cards, the question each belongs to, its column
const live = (els: readonly any[]) => els.filter((e) => !e.isDeleted);
export const textOf = (els: readonly any[], e: any): string => (e.type === 'text' ? String(e.originalText ?? e.text ?? '') : String(live(els).find((t) => t.containerId === e.id && t.type === 'text')?.originalText ?? ''));
export const cardsOf = (els: readonly any[]) => live(els).filter((e) => e.type === 'rectangle' && CARD.has(e.customData?.kind) && !e.frameId);
const isQuestion = (e: any) => e?.customData?.kind === 'question';
export function aboutOf(els: readonly any[], e: any): any {
  if (isQuestion(e)) return undefined;
  const byId = (id: string) => els.find((x) => x.id === id && !x.isDeleted);
  const named = e.customData?.about ? byId(e.customData.about) : undefined;
  if (named) return isQuestion(named) ? named : undefined;
  if (e.customData?.general) return undefined;
  const joined = new Set<any>();
  for (const a of live(els)) {
    if (a.type !== 'arrow') continue;
    const other = a.startBinding?.elementId === e.id ? a.endBinding?.elementId : a.endBinding?.elementId === e.id ? a.startBinding?.elementId : undefined;
    const q = other ? byId(other) : undefined;
    if (isQuestion(q)) joined.add(q);
  }
  return joined.size === 1 ? [...joined][0] : undefined;
}
/** A question and its cards (or, for null, the cards about the idea as a whole). */
export function columnOf(els: readonly any[], q: any | null): any[] {
  const mine = cardsOf(els).filter((e) => !isQuestion(e) && (aboutOf(els, e) ?? null) === q);
  return q ? [q, ...mine] : mine;
}
const settles = (d: Decision, q: any) => d.item === q.id || d.question === q.id;
export const isAnswered = (q: any, decisions: Decision[]) => !!q.customData?.decided || decisions.some((d) => d.status === 'decided' && settles(d, q));
export const openCount = (els: readonly any[], decisions: Decision[]) =>
  cardsOf(els).filter((q) => isQuestion(q) && !isAnswered(q, decisions)).length + decisions.filter((d) => d.status === 'open' && !(d.item && els.some((e) => e.id === d.item && !e.isDeleted))).length;

interface Props {
  elements: readonly any[];
  decisions: Decision[];
  /** the agent's brief of the idea, if it wrote one */
  brief?: Brief;
  readOnly: boolean;
  decide: (args: Record<string, unknown>) => Promise<unknown>;
  /** send the answers not yet sent to the agent, together */
  send: () => Promise<unknown>;
  show: (ids: string[]) => void;
}

export function Outline({ elements, decisions, brief, readOnly, decide, send, show }: Props) {
  const [question, setQuestion] = useState('');
  const cards = cardsOf(elements);
  const questions = cards.filter(isQuestion);
  const open = questions.filter((q) => !isAnswered(q, decisions));
  const answered = questions.filter((q) => isAnswered(q, decisions));
  const general = columnOf(elements, null);
  // decisions recorded without a card (before questions were cards, or about the idea as a whole)
  const loose = decisions.filter((d) => !(d.item && elements.some((e) => e.id === d.item && !e.isDeleted)) && !(d.question && elements.some((e) => e.id === d.question && !e.isDeleted)));
  const inColumns = new Set(cards);
  const others = live(elements).filter((e) => e.type !== 'arrow' && e.type !== 'frame' && !(e.type === 'text' && e.containerId) && e.customData?.part !== 'tag' && !inColumns.has(e) && textOf(elements, e).trim());
  const sketches = live(elements).filter((e) => e.type === 'freedraw' || e.type === 'image').length;
  const add = (e: FormEvent) => {
    e.preventDefault();
    if (question.trim()) decide({ text: question.trim(), open: true }).then(() => setQuestion(''));
  };

  if (!cards.length && !decisions.length && !others.length && !brief)
    return (
      <div className="ob">
        {!readOnly && <AddQuestion value={question} set={setQuestion} add={add} />}
        <p className="ob-empty">Nothing here yet. Talk the idea through with Drydock in the chat: what you discuss goes on the board, and reads here question by question.</p>
      </div>
    );

  const unsent = decisions.filter((d) => d.told === false).length;
  return (
    <div className="ob">
      {!readOnly && unsent > 0 && (
        <div className="ob-unsent" role="status">
          <span><b>{unsent} answer{unsent === 1 ? '' : 's'} in this round.</b> Drydock reviews them together, for what they settle and what they raise: when you send them, or on their own once no question is left open.</span>
          <button className="ib-btn primary" onClick={() => send()}>Send answers</button>
        </div>
      )}
      {!readOnly && <AddQuestion value={question} set={setQuestion} add={add} />}
      {open.length + loose.filter((d) => d.status === 'open').length > 0 && (
        <Section title="Open questions" count={open.length + loose.filter((d) => d.status === 'open').length}>
          {open.map((q) => <Thread key={q.id} q={q} {...{ elements, decisions, readOnly, decide, show }} />)}
          {loose.filter((d) => d.status === 'open').map((d) => (
            <article key={d.id} className="ob-q open">
              <div className="ob-q-head"><span className="ob-state open">Open</span><h3>{d.text}</h3></div>
              <div className="ob-meta">{d.by} · {when(d.at)}</div>
              {!readOnly && <Settle label="Record the decision" onSave={(text) => decide({ settle: d.id, ...(text ? { text } : {}) })} onDrop={() => decide({ drop: d.id })} />}
            </article>
          ))}
        </Section>
      )}
      <Whole brief={brief} decisions={decisions} general={general} {...{ elements, readOnly, decide, show }} />
      {(answered.length > 0 || loose.some((d) => d.status === 'decided')) && (
        <Section title="Answered questions" count={answered.length + loose.filter((d) => d.status === 'decided').length}>
          {answered.map((q) => <Thread key={q.id} q={q} {...{ elements, decisions, readOnly, decide, show }} />)}
          {loose.filter((d) => d.status === 'decided').map((d) => (
            <article key={d.id} className="ob-q answered">
              <div className="ob-q-head"><span className="ob-state done">Decided ✓</span><h3>{d.answer ? `${d.text}: ${d.answer}` : d.text}</h3></div>
              <div className="ob-meta">{d.by} · {when(d.at)}{!readOnly && <button className="ob-link quiet" onClick={() => decide({ drop: d.id })}>Drop</button>}</div>
            </article>
          ))}
        </Section>
      )}
      {(others.length > 0 || sketches > 0) && (
        <Section title="Elsewhere on the board" count={others.length}>
          <article className="ob-q plain">
            <ul className="ob-list">
              {others.map((e) => (
                <li key={e.id}>
                  <span className="ob-text">{textOf(elements, e)}</span>
                  <span className="ob-meta">{e.customData?.by === 'agent' ? e.customData.author : 'You'} · <button className="ob-link" onClick={() => show([e.id])}>Show on board</button></span>
                </li>
              ))}
            </ul>
            {sketches > 0 && <p className="ob-meta">{sketches} drawing{sketches === 1 ? '' : 's'} or image{sketches === 1 ? '' : 's'}: see the board.</p>}
          </article>
        </Section>
      )}
    </div>
  );
}

/** The idea as a whole: the agent's brief (what it understands, what will be built), every decision made, and the notes about the whole idea. */
function Whole({ brief, decisions, general, elements, readOnly, decide, show }: { brief?: Brief; decisions: Decision[]; general: any[]; elements: readonly any[]; readOnly: boolean; decide: Props['decide']; show: Props['show'] }) {
  const decided = decisions.filter((d) => d.status === 'decided');
  const questionOf = (d: Decision) => {
    const q = d.question ? cardsOf(elements).find((e) => e.id === d.question) : undefined;
    return q ? textOf(elements, q) : null;
  };
  // the brief predates answers given since: the agent brings it up to date when it reviews them
  const stale = !!brief && decided.some((d) => d.at > brief.at);
  return (
    <section className="ob-sec" aria-label="The idea as a whole">
      <h2>The idea as a whole</h2>
      <article className="ob-q whole">
        {brief ? (
          <div className="ob-part">
            <h4>What Drydock understands</h4>
            <p className="ob-brief">{brief.understood}</p>
          </div>
        ) : (
          <p className="ob-meta">Drydock writes a brief of the idea here as the discussion goes: what it understands the idea to be, and what will be built.</p>
        )}
        {decided.length > 0 && (
          <div className="ob-part">
            <h4>Decided <span className="ib-count">{decided.length}</span></h4>
            <ul className="ob-bullets">
              {decided.map((d) => {
                const q = questionOf(d);
                const said = d.answer ?? d.text;
                return <li key={d.id}>{q && said !== q ? <><span className="ob-q-label">{q}</span> {said}</> : said}</li>;
              })}
            </ul>
          </div>
        )}
        {brief && brief.build.length > 0 && (
          <div className="ob-part">
            <h4>What will be built</h4>
            <ul className="ob-bullets">{brief.build.map((b, i) => <li key={i}>{b}</li>)}</ul>
          </div>
        )}
        {brief && <div className="ob-meta">{stale ? 'Written before your latest answers: Drydock brings it up to date when it reviews them. ' : ''}{brief.by} · {when(brief.at)}</div>}
        {general.length > 0 && (
          <div className="ob-part">
            <h4>Notes on the idea as a whole</h4>
            <Groups cards={general} elements={elements} readOnly={readOnly} decide={decide} show={show} />
          </div>
        )}
      </article>
    </section>
  );
}

function AddQuestion({ value, set, add }: { value: string; set: (v: string) => void; add: (e: FormEvent) => void }) {
  return (
    <form className="ob-add" onSubmit={add}>
      <label className="sr-only" htmlFor="ob-q">Add a question</label>
      <input id="ob-q" className="ib-input" placeholder="Add a question to settle…" value={value} onChange={(e) => set(e.target.value)} />
      <button className="ib-btn" disabled={!value.trim()}>Add</button>
    </form>
  );
}

function Section({ title, count, children }: { title: string; count: number; children: ReactNode }) {
  return (
    <section className="ob-sec" aria-label={title}>
      <h2>{title} <span className="ib-count">{count}</span></h2>
      {children}
    </section>
  );
}

/** A question: where it stands, what was decided, its cards by kind, and (while open) a form to answer it. */
function Thread({ q, elements, decisions, readOnly, decide, show }: Omit<Props, 'decisions' | 'send'> & { q: any; decisions: Decision[] }) {
  const done = isAnswered(q, decisions);
  const decided = decisions.filter((d) => d.status === 'decided' && settles(d, q));
  const col = columnOf(elements, q);
  const options = col.filter((c) => c.customData.kind === 'option');
  const by = q.customData.by === 'user' ? 'You' : q.customData.author;
  const parent = q.customData.follows ? cardsOf(elements).find((e) => e.id === q.customData.follows) : undefined;
  const followUps = cardsOf(elements).filter((e) => e.customData?.follows === q.id);
  return (
    <article className={`ob-q ${done ? 'answered' : 'open'}`} id={`q-${q.id}`}>
      <div className="ob-q-head">
        <span className={`ob-state ${done ? 'done' : 'open'}`}>{done ? 'Answered ✓' : 'Open'}</span>
        <h3>{textOf(elements, q)}</h3>
      </div>
      <div className="ob-meta">
        {parent && <>Follows up <a className="ob-link" href={`#q-${parent.id}`} onClick={(e) => (e.preventDefault(), document.getElementById(`q-${parent.id}`)?.scrollIntoView({ behavior: 'smooth' }))}>{textOf(elements, parent)}</a>{' · '}</>}
        {by} · <button className="ob-link" onClick={() => show(col.map((e) => e.id))}>Show on board</button>
      </div>
      {decided.map((d) => (
        <div key={d.id} className="ob-decision">
          <span className="ib-yes" aria-hidden>✓</span>
          <span className="ob-text">{d.answer ?? d.text}</span>
          <span className="ob-meta">{d.told === false && <span className="ob-chip wait">not sent yet</span>}{d.by} · {when(d.at)}{!readOnly && <button className="ob-link quiet" aria-label={`Drop the decision ${d.answer ?? d.text}`} onClick={() => decide({ drop: d.id })}>Drop</button>}</span>
        </div>
      ))}
      {!readOnly && !done ? <Answer q={q} options={options} elements={elements} decide={decide} /> : null}
      <Groups cards={done || readOnly ? col.slice(1) : col.slice(1).filter((c) => c.customData.kind !== 'option')} elements={elements} readOnly={readOnly} decide={decide} show={show} />
      {followUps.length > 0 && (
        <div className="ob-meta">Led to: {followUps.map((f, i) => <span key={f.id}>{i ? ' · ' : ''}<a className="ob-link" href={`#q-${f.id}`} onClick={(e) => (e.preventDefault(), document.getElementById(`q-${f.id}`)?.scrollIntoView({ behavior: 'smooth' }))}>{textOf(elements, f)}</a></span>)}</div>
      )}
    </article>
  );
}

/** What happens on answering: a branch asks its follow-up at once; Drydock reviews the round's answers together. */
function answerHint(options: any[]): string {
  return options.some((o) => o.customData.then) ? 'Some picks ask their follow-up at once. Drydock reviews all your answers together when the round ends.' : 'Drydock reviews this with your other answers when the round ends.';
}

/** Answer an open question: pick from its options (one, or any where several apply), and/or in your own words. */
function Answer({ q, options, elements, decide }: { q: any; options: any[]; elements: readonly any[]; decide: Props['decide'] }) {
  const multiple = !!q.customData.multiple;
  const [picked, setPicked] = useState<string[]>([]);
  const [words, setWords] = useState('');
  const [busy, setBusy] = useState(false);
  const toggle = (id: string) => setPicked((p) => (multiple ? (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]) : [id]));
  const submit = (e: { preventDefault(): void }) => {
    e.preventDefault();
    setBusy(true);
    const text = words.trim();
    decide(picked.length ? { choose: picked, ...(text ? { text } : {}) } : { item: q.id, text })
      .then(() => (setPicked([]), setWords('')))
      .finally(() => setBusy(false));
  };
  const name = `a-${q.id}`;
  return (
    <form className="ob-answer" onSubmit={submit} aria-label={`Answer: ${textOf(elements, q)}`}>
      {options.length > 0 && (
        <fieldset>
          <legend>{multiple ? 'Pick any that apply' : 'Pick one'}</legend>
          {options.map((o) => (
            <label key={o.id} className={`ob-choice${picked.includes(o.id) ? ' on' : ''}`}>
              <input type={multiple ? 'checkbox' : 'radio'} name={name} checked={picked.includes(o.id)} onChange={() => toggle(o.id)} />
              <span>{textOf(elements, o)}</span>
              {o.customData.then?.question && <span className="ob-meta">then asks: {o.customData.then.question}</span>}
            </label>
          ))}
        </fieldset>
      )}
      <label className="sr-only" htmlFor={`${name}-w`}>{options.length ? 'Or in your own words' : 'Your answer'}</label>
      <textarea id={`${name}-w`} className="ib-input" rows={options.length ? 1 : 2} placeholder={options.length ? 'Or add your own words…' : 'Your answer…'} value={words} onChange={(e) => setWords(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && (e.metaKey || e.ctrlKey) && (picked.length || words.trim()) && submit(e)} />
      <div className="ob-acts">
        <button className="ib-btn primary" disabled={busy || (!picked.length && !words.trim())}>{busy ? 'Saving…' : 'Answer'}</button>
        <span className="ob-meta">{answerHint(options)}</span>
      </div>
    </form>
  );
}

function Groups({ cards, elements, show }: { cards: any[]; elements: readonly any[]; readOnly: boolean; decide: Props['decide']; show: Props['show'] }) {
  if (!cards.length) return null;
  return (
    <div className="ob-groups">
      {KINDS.filter((k) => cards.some((c) => c.customData.kind === k)).map((k) => (
        <div key={k} className={`ob-group k-${k}`}>
          <h4>{GROUP[k]}</h4>
          <ul className="ob-list">
            {cards.filter((c) => c.customData.kind === k).map((c) => {
              const text = textOf(elements, c).replace(/\n— [^\n]+$/, '');
              return (
                <li key={c.id} className={c.customData.decided ? 'chosen' : ''}>
                  <span className="ob-text">
                    {k === 'source' && c.link ? <a href={c.link} target="_blank" rel="noreferrer noopener">{text}</a> : text}
                    {c.customData.decided && <span className="ob-chip">{k === 'option' ? 'Chosen ✓' : 'Decided ✓'}</span>}
                  </span>
                  <span className="ob-meta">
                    {k === 'source' && c.link ? `${c.customData.source ?? host(c.link)} · ` : ''}
                    {c.customData.by === 'user' ? 'You' : c.customData.author} · <button className="ob-link" onClick={() => show([c.id])}>Show</button>
                  </span>
                </li>
              );
            })}
          </ul>
        </div>
      ))}
    </div>
  );
}

/** Record what was decided on a question, in words (optional), or drop it. */
function Settle({ label, onSave, onDrop }: { label: string; onSave: (text: string) => Promise<unknown>; onDrop?: () => void }) {
  const [on, setOn] = useState(false);
  const [text, setText] = useState('');
  if (!on)
    return (
      <div className="ob-acts">
        <button className="ib-btn sm" onClick={() => setOn(true)}>{label}</button>
        {onDrop && <button className="ib-btn sm" onClick={onDrop}>Drop</button>}
      </div>
    );
  return (
    <form className="ob-add" onSubmit={(e) => (e.preventDefault(), onSave(text.trim()).then(() => (setOn(false), setText(''))))}>
      <label className="sr-only">What was decided</label>
      <input className="ib-input" autoFocus placeholder="What was decided?" value={text} onChange={(e) => setText(e.target.value)} />
      <button className="ib-btn primary">Save</button>
      <button type="button" className="ib-btn" onClick={() => setOn(false)}>Cancel</button>
    </form>
  );
}
