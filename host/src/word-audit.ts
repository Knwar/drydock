// The automated half of checking the words with people (docs/plain-language-plan.md,
// R6): from the chat history Drydock already keeps, how much of what the user reads
// first fails the plain-words check, which words come up most, and how much the
// readable chat folds away. Run before and after a change: `drydock words`.
import { attentionOf, plainProblems, type Post } from '@drydock/sdk';

export interface WordAudit {
  posts: number;
  /** shown open in the readable chat: what needs the user, and the conversation */
  open: number;
  /** folded into one line until opened: updates and notes */
  folded: number;
  /** of the open ones, by agents, how many fail the check */
  agentOpen: number;
  failing: number;
  /** the words and kinds of raw text found most, most first */
  top: { problem: string; count: number }[];
  /** a few failing examples, short */
  examples: string[];
}

/** What the user reads first of a post: a card's summary, or a message's first paragraph. */
const firstOf = (p: Post) => (p.kind === 'card' ? (p.summary ?? '') : (p.text ?? '').trim().split(/\n\s*\n/)[0] ?? '');

export function auditWords(posts: Post[]): WordAudit {
  // a daemon from before attention levels: worked out as Drydock would now
  const level = (p: Post) => p.attention ?? attentionOf({ author: p.author, kind: p.kind, text: p.text ?? null, card: p.card ?? null });
  const open = posts.filter((p) => level(p) === 'needs-you' || level(p) === 'conversation');
  const agents = open.filter((p) => p.author.startsWith('agent:'));
  const counts = new Map<string, number>();
  const examples: string[] = [];
  let failing = 0;
  for (const p of agents) {
    const text = firstOf(p);
    const problems = plainProblems(text);
    if (!problems.length) continue;
    failing++;
    if (examples.length < 5) examples.push(text.replace(/\s+/g, ' ').slice(0, 120));
    for (const pr of problems) {
      const key = pr.split(':')[0];
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
  }
  return {
    posts: posts.length,
    open: open.length,
    folded: posts.length - open.length,
    agentOpen: agents.length,
    failing,
    top: [...counts].sort((a, b) => b[1] - a[1]).slice(0, 10).map(([problem, count]) => ({ problem, count })),
    examples,
  };
}
