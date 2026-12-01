// A reply as it is written: the runs at work in a conversation, each with its
// steps folded into one line and the text it is writing, followed live from
// its transcript until its post lands in the conversation.
import type { Entity, PendingPermission, Post, TranscriptEntry } from '@drydock/sdk';
import { useEffect, useRef, useState } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { api, onAgentUpdate, useQuery } from '../lib/api';
import { Markdown } from './Markdown';

const LIVE = ['starting', 'running', 'waiting'];

/** The runs at work in a conversation's scope, and their agents' names. */
export function useLiveRuns(scope: string) {
  const sessions = useQuery(() => api.call('entities.list', { collection: 'sessions', limit: 200 }), [], ['sessions']);
  const profiles = useQuery(() => api.call('entities.list', { collection: 'agent_profiles', limit: 200 }), [], ['agent_profiles']);
  const names = new Map((profiles.data ?? []).map((p) => [p.id, String(p.props.name)]));
  const runs = (sessions.data ?? []).filter((s) => (String(s.props.scope ?? 'home') === scope) && LIVE.includes(String(s.props.status)));
  return { runs, nameOf: (s: Entity) => names.get(String(s.props.profile)) ?? String(s.props.label ?? 'Agent').split(' · ')[0] };
}

/** A run's transcript, followed live (the last entry grows as text streams), and what it asks you now. */
export function useTranscript(sessionId: string | null) {
  const [entries, setEntries] = useState<TranscriptEntry[]>([]);
  const [pending, setPending] = useState<PendingPermission[]>([]);
  const busy = useRef(false);
  const again = useRef(false);
  useEffect(() => {
    setEntries([]);
    setPending([]);
    if (!sessionId) return;
    let alive = true;
    const had = { current: [] as TranscriptEntry[] };
    // read again from the last entry on each update: it grows as text streams
    const load = async () => {
      if (busy.current) return void (again.current = true);
      busy.current = true;
      try {
        const from = Math.max(0, had.current.length - 1);
        const t = await api.call('agents.transcript', { session: sessionId, after: from });
        if (!alive) return;
        had.current = [...had.current.slice(0, from), ...t.entries];
        setEntries(had.current);
        setPending(t.pending);
      } catch {
        /* gone: its post or its end will show */
      } finally {
        busy.current = false;
        if (again.current && alive) (again.current = false), void load();
      }
    };
    void load();
    const off = onAgentUpdate((s) => s === sessionId && void load());
    return () => {
      alive = false;
      off();
    };
  }, [sessionId]);
  return { entries, pending };
}

/** This turn of a transcript: everything after the last prompt, and when it began. */
export function turnOf(entries: TranscriptEntry[]) {
  const start = entries.map((e) => e.kind).lastIndexOf('user');
  return { turn: start === -1 ? entries : entries.slice(start + 1), since: start === -1 ? '' : entries[start].at };
}

/** What one step says, short: "Read web_search_state.dart", "flutter test". */
export const stepText = (e: TranscriptEntry) => (e.text ?? '').replace(/^mcp__drydock__|^mcp\.drydock\./, '').replace(/_/g, ' ').slice(0, 120);

export function LiveReply({ session, name, posts }: { session: Entity; name: string; posts: Post[] }) {
  const { entries } = useTranscript(session.id);
  const [open, setOpen] = useState(false);
  const { turn, since } = turnOf(entries);
  // its answer has landed: the post replaces this
  if (posts.some((p) => p.session === session.id && p.author !== 'user' && p.kind === 'text' && p.at >= since)) return null;
  const steps = turn.filter((e) => e.kind === 'tool');
  const text = [...turn].reverse().find((e) => e.kind === 'text')?.text?.trim() ?? '';
  const last = turn.at(-1);
  const waiting = session.props.status === 'waiting';
  const doing = waiting ? 'waits for your answer' : last?.kind === 'tool' ? stepText(last) : last?.kind === 'thought' ? 'thinking' : text ? 'writing' : 'starting';
  return (
    <div className="live-reply" aria-live="polite">
      <div className="hm-who">
        <span className="dot-live" aria-hidden /><b>{name}</b><span>{doing}…</span>
      </div>
      {steps.length > 0 && (
        <div className="live-steps">
          <button className="live-steps-head" aria-expanded={open} onClick={() => setOpen(!open)}>
            {open ? <ChevronDown size={13} aria-hidden /> : <ChevronRight size={13} aria-hidden />}
            {steps.length} step{steps.length === 1 ? '' : 's'}
            <span className="muted">· {stepText(steps.at(-1)!)}</span>
          </button>
          {open && (
            <ol>
              {steps.map((s, i) => {
                const st = String((s.data as { status?: string })?.status ?? '');
                return <li key={i} className={st === 'failed' ? 'bad' : st === 'completed' ? 'ok' : ''}>{stepText(s)}</li>;
              })}
            </ol>
          )}
        </div>
      )}
      {text && (
        <div className={`live-text${!waiting && last?.kind === 'text' ? ' typing' : ''}`}>
          <Markdown text={text} />
        </div>
      )}
    </div>
  );
}

/** Every run at work in a conversation, as it writes. */
export function LiveReplies({ live, posts }: { live: ReturnType<typeof useLiveRuns>; posts: Post[] }) {
  return <>{live.runs.map((s) => <LiveReply key={s.id} session={s} name={live.nameOf(s)} posts={posts} />)}</>;
}

const DECISION_CARDS = ['approval', 'brief', 'team', 'vertical', 'workspace', 'stopped', 'review', 'phase', 'question'];

/** A post that asks the user for something: a card to answer, or an agent's message ending on a question. */
export function isDecision(p: Post): boolean {
  if (p.author === 'user') return false;
  if (p.card) return DECISION_CARDS.includes(p.card.kind) || !!p.card.package;
  const text = (p.text ?? '').trim();
  const lastPara = text.split(/\n\s*\n/).at(-1) ?? '';
  return /\?\s*$/.test(lastPara) || /\b(decision for you|your decision|needs you|waiting on you)\b/i.test(text);
}

/** All, or only what asks you: above a conversation. */
export function FeedFilter({ value, onChange }: { value: 'all' | 'decisions'; onChange: (v: 'all' | 'decisions') => void }) {
  return (
    <div className="feed-filter" role="group" aria-label="Show">
      <button aria-pressed={value === 'all'} onClick={() => onChange('all')}>All</button>
      <button aria-pressed={value === 'decisions'} onClick={() => onChange('decisions')}>Decisions</button>
    </div>
  );
}
