// A conversation kept readable (docs/plain-language-plan.md, R1): what needs the
// user and what they talk about stays open; progress folds, a stretch of
// updates into one line that says how many and that nothing waits on them;
// something to read when they like folds to its own line. Folded is never
// hidden: a line opens on a click, and "Everything" opens them all.
import type { Post } from '@drydock/sdk';

export type ChatMode = 'readable' | 'everything' | 'needs-you';

export type ChatEntry =
  | { kind: 'post'; post: Post }
  | { kind: 'fold'; id: string; posts: Post[]; label: string; fyi: boolean; from: string; to: string };

const firstLine = (s: string) => (s.split('\n').find((l) => l.trim()) ?? '').replace(/^#+\s*|[*_`]/g, '').trim();
const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);

/** What a post says, in one line. */
export const lineOf = (p: Post): string => cut(firstLine(p.summary ?? p.text ?? p.card?.kind ?? ''), 120);

/** The names in a stretch, as said: "Ann", "Ann and Builder", "Ann, Builder and 2 more". */
function whoOf(posts: Post[]): string {
  const names = [...new Set(posts.map((p) => p.authorName))];
  if (names.length <= 2) return names.join(' and ');
  return `${names.slice(0, 2).join(', ')} and ${names.length - 2} more`;
}

/** The conversation as it is shown in a mode. */
export function foldPosts(posts: Post[], mode: ChatMode): ChatEntry[] {
  if (mode === 'everything') return posts.map((post) => ({ kind: 'post', post }));
  if (mode === 'needs-you') return posts.filter((p) => p.attention === 'needs-you').map((post) => ({ kind: 'post', post }));
  const out: ChatEntry[] = [];
  let run: Post[] = [];
  const flush = () => {
    if (!run.length) return;
    const [first, last] = [run[0], run.at(-1)!];
    // one short line is already folded as far as it goes
    if (run.length === 1 && first.kind === 'line') out.push({ kind: 'post', post: first });
    else out.push({ kind: 'fold', id: first.id, posts: run, fyi: false, from: first.at, to: last.at, label: run.length === 1 ? `${first.authorName}: ${lineOf(first)}` : `${run.length} updates from ${whoOf(run)} · nothing for you` });
    run = [];
  };
  for (const p of posts) {
    if (p.attention === 'update') {
      run.push(p);
      continue;
    }
    flush();
    if (p.attention === 'fyi') out.push({ kind: 'fold', id: p.id, posts: [p], fyi: true, from: p.at, to: p.at, label: `${lineOf(p)} · read when you like` });
    else out.push({ kind: 'post', post: p });
  }
  flush();
  return out;
}

/** "Thought for 14 seconds · 5 steps": how an answer was worked out, folded above it. */
export function workOf(p: Post): string | null {
  if (p.took === null && !p.steps) return null;
  const t = p.took ?? 0;
  const time = t < 60 ? `${t} second${t === 1 ? '' : 's'}` : `${Math.round(t / 60)} minute${Math.round(t / 60) === 1 ? '' : 's'}`;
  const steps = p.steps ? ` · ${p.steps} step${p.steps === 1 ? '' : 's'}` : '';
  return p.took === null ? `${p.steps} step${p.steps === 1 ? '' : 's'}` : `Worked for ${time}${steps}`;
}
