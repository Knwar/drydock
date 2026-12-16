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

/** Cards that stand for one record, posted again as it changes (a spec each round, a plan, a phase, a review): what they are about. */
function recordOf(p: Post): string | null {
  if (p.kind !== 'card' || !p.card) return null;
  const d = (p.card.data ?? {}) as Record<string, unknown>;
  const id = d.spec ?? d.plan ?? d.phase ?? (p.card.kind === 'review' ? d.title : undefined);
  return typeof id === 'string' ? `${p.card.package ?? ''}:${p.card.kind}:${id}` : null;
}

/** Cards that are progress, whatever they say: reports, handed-out tasks, findings, what an agent wanted to learn. */
const PROGRESS = ['report', 'task', 'findings', 'learning'];

/**
 * How much a post asks of the user in the readable view. Posts from before attention was kept have none: the user's own
 * words and decision cards stay open, the rest is progress. A card for a record posted again later (an earlier round of a
 * spec) is progress now, as is a question that was answered, or asked again since.
 */
function attentionOf(p: Post, newest: Map<string, string>, lastQuestion: string | null, answers: boolean): Post['attention'] {
  const rec = recordOf(p);
  if (rec && newest.get(rec) !== p.id) return 'update';
  if (p.card?.kind === 'question') {
    const status = (p.card.data as { status?: string } | undefined)?.status;
    if (status !== 'open' || p.id !== lastQuestion) return 'update';
  }
  if (p.card && PROGRESS.includes(p.card.kind) && p.attention !== 'needs-you') return 'update';
  if (p.attention) return p.attention;
  // (an agent's words right after the user's are its answer to them)
  return p.author === 'user' || p.kind === 'card' || (answers && p.kind === 'text') ? 'conversation' : 'update';
}

/** The conversation as it is shown in a mode. */
export function foldPosts(posts: Post[], mode: ChatMode): ChatEntry[] {
  if (mode === 'everything') return posts.map((post) => ({ kind: 'post', post }));
  if (mode === 'needs-you') return posts.filter((p) => p.attention === 'needs-you').map((post) => ({ kind: 'post', post }));
  const newest = new Map<string, string>();
  for (const p of posts) {
    const rec = recordOf(p);
    if (rec) newest.set(rec, p.id);
  }
  const lastQuestion = posts.filter((p) => p.card?.kind === 'question').at(-1)?.id ?? null;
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
  let prev: Post | null = null;
  for (const p of posts) {
    const attention = attentionOf(p, newest, lastQuestion, prev?.author === 'user');
    prev = p;
    if (attention === 'update') {
      run.push(p);
      continue;
    }
    flush();
    if (attention === 'fyi') out.push({ kind: 'fold', id: p.id, posts: [p], fyi: true, from: p.at, to: p.at, label: `${lineOf(p)} · read when you like` });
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
