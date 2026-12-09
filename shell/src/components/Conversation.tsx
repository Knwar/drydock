// A conversation drawn readable (docs/plain-language-plan.md, R1): the posts as
// `foldPosts` arranges them for the mode chosen, each folded line opening on a
// click. The mode is remembered, so a user who wants everything open keeps it.
import type { Post } from '@drydock/sdk';
import { useState, type ReactNode } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { foldPosts, type ChatMode } from '../lib/fold';
import { when } from '../lib/when';

const KEY = 'drydock.chat.mode';

/** The mode a conversation is shown in, remembered on this device. */
export function useChatMode(): [ChatMode, (m: ChatMode) => void] {
  const read = (): ChatMode => {
    try {
      const v = localStorage.getItem(KEY);
      return v === 'everything' || v === 'needs-you' ? v : 'readable';
    } catch {
      return 'readable';
    }
  };
  const [mode, setMode] = useState<ChatMode>(read);
  return [
    mode,
    (m) => {
      setMode(m);
      try {
        localStorage.setItem(KEY, m);
      } catch {
        /* private mode: it lasts this page */
      }
    },
  ];
}

/** Readable, Everything, or only what needs you: above a conversation. */
export function ChatModes({ value, onChange }: { value: ChatMode; onChange: (m: ChatMode) => void }) {
  const b = (m: ChatMode, label: string, title: string) => (
    <button aria-pressed={value === m} title={title} onClick={() => onChange(m)}>{label}</button>
  );
  return (
    <div className="feed-filter" role="group" aria-label="Show">
      {b('readable', 'Readable', 'What needs you and what you talk about, open; progress folded')}
      {b('everything', 'Everything', 'Every message open')}
      {b('needs-you', 'Needs you', 'Only what asks you to decide, answer or allow')}
    </div>
  );
}

/** One folded line: how many, from whom, when; opens on a click to the posts inside. */
function Fold({ label, from, to, fyi, children }: { label: string; from: string; to: string; fyi: boolean; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const time = from === to ? when(from) : `${when(from)} – ${when(to)}`;
  return (
    <div className={`chat-fold${fyi ? ' fyi' : ''}`}>
      <button className="chat-fold-head" aria-expanded={open} onClick={() => setOpen(!open)}>
        {open ? <ChevronDown size={13} aria-hidden /> : <ChevronRight size={13} aria-hidden />}
        <span className="chat-fold-label">{label}</span>
        <span className="chat-fold-time">{time}</span>
      </button>
      {open && <div className="chat-fold-body">{children}</div>}
    </div>
  );
}

/** The posts of a conversation in a mode, each drawn by `draw`. */
export function Conversation({ posts, mode, draw }: { posts: Post[]; mode: ChatMode; draw: (p: Post) => ReactNode }) {
  return (
    <>
      {foldPosts(posts, mode).map((e) =>
        e.kind === 'post' ? (
          <div key={e.post.id}>{draw(e.post)}</div>
        ) : (
          <Fold key={e.id} label={e.label} from={e.from} to={e.to} fyi={e.fyi}>
            {e.posts.map((p) => <div key={p.id}>{draw(p)}</div>)}
          </Fold>
        ),
      )}
    </>
  );
}
