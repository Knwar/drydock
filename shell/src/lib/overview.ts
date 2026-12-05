// What a workspace's Overview leads with, decided from what the daemon says:
// how the project stands (its health mark), the one next step for the user and
// the rest grouped by what they do with it, and the starter list's steps.
import type { StatusItem, WorkspaceState } from '@drydock/sdk';

export type Kind = 'Review' | 'Permission' | 'Approve' | 'Answer' | 'Decide' | 'Stuck';
/** What an item asks of you, from what it links to and says. */
export const kindOf = (item: StatusItem): Kind => (item.href?.startsWith('pr/') ? 'Review' : /permission/i.test(item.text) ? 'Permission' : /stuck on the Board/.test(item.text) ? 'Stuck' : /approv/i.test(item.text) ? 'Approve' : /ask(s|ed) you|answer/i.test(item.text) ? 'Answer' : 'Decide');
export const TONE: Record<Kind, string> = { Review: 'v', Approve: 'b', Permission: 'a', Answer: 'a', Decide: 'a', Stuck: 'r' };
/** What the user does with each kind, as a heading, in the order they come. */
export const VERB: Record<Kind, string> = { Approve: 'Approve', Review: 'Review', Permission: 'Allow', Answer: 'Answer', Decide: 'Decide', Stuck: 'Unblock' };
const ORDER = Object.keys(VERB) as Kind[];

export const isBrief = (i: StatusItem, ws: string) => i.href === `workspaces/${ws}/brief`;

/** What waits on you, most important first: the Brief, then reviews, permissions, answers, decisions, stuck cards; a general "answer in Chat" after a particular question. */
export function ranked(you: StatusItem[], ws: string): StatusItem[] {
  const rank = (i: StatusItem) => (isBrief(i, ws) ? -1 : ORDER.indexOf(kindOf(i))) * 2 + (i.href === `workspaces/${ws}/chat` ? 1 : 0);
  return you.map((i, n) => ({ i, n })).sort((a, b) => rank(a.i) - rank(b.i) || a.n - b.n).map((x) => x.i);
}

/** The rest, grouped under what the user does with them, in order. */
export function grouped(rest: StatusItem[]): [string, StatusItem[]][] {
  return ORDER.map((k) => [VERB[k], rest.filter((i) => kindOf(i) === k)] as [string, StatusItem[]]).filter(([, l]) => l.length > 0);
}

/** The next step an item asks for, in words: what to do, and what doing it unlocks where that is known. */
export function stepOf(i: StatusItem, ws: string, pm: string): { title: string; why: string; button: string } {
  const named = /[“"](.+?)[”"]/.exec(i.text)?.[1];
  const who = /^(.+?) (asks|asked) you\b/.exec(i.text)?.[1];
  switch (isBrief(i, ws) ? 'Brief' : kindOf(i)) {
    case 'Brief': return { title: 'Read and approve the Brief', why: `Approving it lets ${pm} propose the team and start the work. If something in it is wrong, say so and ${pm} rewrites it.`, button: 'Read the Brief' };
    case 'Review': return { title: `Review the change${named ? `: ${named}` : ''}`, why: 'Approving it lands the change on your project. If it is not right, send it back with what to fix.', button: 'Review' };
    case 'Approve': return { title: `Read and approve ${named ? `“${named}”` : 'it'}`, why: i.text, button: 'Open' };
    case 'Permission': return { title: 'Allow or refuse a step', why: `${i.text}. It waits until you answer.`, button: 'Open' };
    case 'Answer': {
      const q = /asks you: (.+)$/.exec(i.text)?.[1];
      return { title: `Answer ${who ?? pm}`, why: q ? `${q} ${who} carries on when you answer.` : `${who ?? pm} waits for your answer in Chat, and carries on from what you say.`, button: 'Answer' };
    }
    case 'Stuck': return { title: 'Move the stuck cards on', why: i.text, button: 'Open' };
    default: return { title: 'Decide what happens next', why: i.text, button: 'Open' };
  }
}

export type Health = { label: string; tone: 'a' | 'b' | 'g' | '' };
const DAY = 86_400_000;

/**
 * How the project stands, in a word or two: waiting on you (the Brief to approve, or anything once
 * under way), just started (Kickoff or Discovery), on track (work going on, or ended in the last
 * day), else quiet since the last thing said.
 */
export function healthOf(o: { phase: string; you: StatusItem[]; ws: string; working: number; recent: number; lastAt: string | null; now: number }): Health {
  if (o.you.some((i) => isBrief(i, o.ws)) || (o.phase === 'active' && o.you.length)) return { label: 'Waiting on you', tone: 'a' };
  if (o.phase !== 'active') return { label: 'Just started', tone: 'b' };
  if (o.working || o.recent) return { label: 'On track', tone: 'g' };
  if (!o.lastAt) return { label: 'Nothing has happened yet', tone: '' };
  const days = Math.floor((o.now - Date.parse(o.lastAt)) / DAY);
  return { label: days === 0 ? 'Quiet today' : `Quiet for ${days} day${days === 1 ? '' : 's'}`, tone: '' };
}

export type Step = { label: string; what: string; done: boolean; current: boolean };
/** The starter list's steps, leaving out those whose package is off; the first not done is the current one. */
export function starterSteps(s: NonNullable<WorkspaceState['starter']>): Step[] {
  const all: [boolean | null, string, string][] = [
    [s.brief, 'The Brief is approved', 'The PM writes what the project is and what comes next. You read it and approve.'],
    [s.team, 'The team is added', 'The PM proposes who is needed. You add them one by one or all at once.'],
    [s.spec, 'The first tech spec is approved', 'How the first piece of work will be built, agreed with you before anything is planned.'],
    [s.card, 'The first card is done', 'The team builds it, a reviewer checks it, and you approve the change.'],
  ];
  const on = all.filter(([d]) => d !== null);
  const at = on.findIndex(([d]) => !d);
  return on.map(([d, label, what], n) => ({ label, what, done: !!d, current: n === at }));
}
