// What the permission tray and the chat say about a permission an agent asks
// for, decided from what the daemon says (agents.waiting, an approval post's
// card): which wait and in what order, what each asks in plain words, whether
// the command guard marked it dangerous, the tab's title while any waits, and
// the one line a decided request leaves in the chat.
import type { StatusItem, WaitingPermission } from '@drydock/sdk';
import { kindOf } from './overview';

/** An approval post's card data: the request as it was asked, and once it stopped waiting, how (the daemon writes `answer`). */
export interface ApprovalData {
  request: string;
  title: string;
  detail?: string | null;
  options?: { optionId: string; name: string; kind: string }[];
  guard?: string;
  /** the tool call's kind (execute, edit, …), on posts since the tray */
  kind?: string | null;
  answer?: { optionId: string | null; name: string | null; kind: string | null; by: 'you' | 'stopped'; at: string };
}

type Asked = { title: string; detail?: string | null; kind?: string | null };

/** Oldest first; requests asked at the same moment keep the daemon's order. */
export const ordered = (list: WaitingPermission[]): WaitingPermission[] =>
  list.map((p, n) => ({ p, n })).sort((a, b) => a.p.at.localeCompare(b.p.at) || a.n - b.n).map((x) => x.p);

/** What an agent asks to do, in words: Drydock's own tools as what they do ("hand work to another agent", not mcp__drydock__delegate), another MCP server's tools with where they come from. */
export function whatOf(a: Asked): string {
  const tool = /^(mcp__drydock__|mcp\.drydock\.)(.+)$/.exec(a.title);
  if (tool) return tool[2] === 'delegate' ? 'hand work to another agent' : `use Drydock’s ${tool[2].replace(/_/g, ' ')}`;
  const other = /^mcp__(.+?)__(.+)$/.exec(a.title);
  if (other) return `use ${other[2].replace(/_/g, ' ')} from ${other[1]}, a tool from outside Drydock`;
  const kinds: Record<string, string> = { execute: 'run a command', edit: 'change a file', delete: 'delete a file', move: 'move a file', fetch: 'fetch from the web' };
  return kinds[a.kind ?? ''] ?? 'go on';
}

/** The exact thing asked for, in full: the command or the tool's input, else its title. */
export const fullOf = (a: Asked): string => a.detail || a.title;

/** The thing asked for in a few words: a command's first line, else the title (without Markdown's backticks). */
export function shortOf(a: Asked): string {
  const raw = a.kind === 'execute' ? (a.detail || a.title) : a.title;
  return raw.split('\n')[0].replace(/^`+|`+$/g, '').trim();
}

/** Text cut to at most n characters, ending in an ellipsis. */
export const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 2).trimEnd()} …` : s);

/** Long enough to be shown cut, with a way to see it whole. */
export const isLong = (s: string) => s.length > 160 || s.split('\n').length > 3;

/** Dangerous: the command guard brought it to the user (a risky command: it always asks), with its reason. */
export const isDangerous = (p: { guard?: string | null }) => !!p.guard;

/** Whether the request shows in full: a dangerous one always (so it is read whole before it can be allowed), a short one too; otherwise once expanded. */
export const shownWhole = (p: Asked & { guard?: string | null }, expanded: boolean) => isDangerous(p) || expanded || !isLong(fullOf(p));

/** What it asks, as a phrase after "to": "run npm install", "hand work to another agent", "change a file (Edit plan.md)". */
export function phraseOf(a: Asked): string {
  const what = whatOf(a);
  if (/^mcp__|^mcp\.drydock\./.test(a.title)) return what;
  if (a.kind === 'execute') return `run ${clip(shortOf(a), 60)}`;
  return `${what} (${clip(shortOf(a), 60)})`;
}

/** Where it is asked: "in Garage", "on “Bookings” in Garage", or outside any project. */
export const whereOf = (p: Pick<WaitingPermission, 'project' | 'on'>) => (p.project ? `${p.on ? `on “${p.on}” in ` : 'in '}${p.project}` : 'outside any project');

/** The tab's title while requests wait: "(2) Drydock"; the bare title when none do. */
export const titleWith = (count: number, title: string) => {
  const bare = title.replace(/^\(\d+\) /, '');
  return count > 0 ? `(${count}) ${bare}` : bare;
};

/** The collapsed tray's words. */
export const pillOf = (count: number) => `${count} permission${count === 1 ? '' : 's'} waiting`;

/**
 * The one line a permission leaves in the chat: waiting (answered in the tray),
 * allowed or refused by you, or not answered because the run ended first.
 * Posts from before answers were recorded say only that it no longer waits.
 */
export function recordOf(d: ApprovalData, agent: string, waiting: boolean): { state: 'waiting' | 'allowed' | 'refused' | 'ended' | 'gone'; text: string; at: string | null } {
  const phrase = phraseOf(d);
  const a = d.answer;
  if (waiting && !a) return { state: 'waiting', text: `${agent} asks your permission to ${phrase}`, at: null };
  if (!a) return { state: 'gone', text: `${agent} asked to ${phrase}; it no longer waits`, at: null };
  if (a.by === 'stopped') return { state: 'ended', text: `${agent} asked to ${phrase}; the run ended before you answered`, at: a.at };
  if (a.optionId && a.kind?.startsWith('allow')) return { state: 'allowed', text: `You ${a.kind === 'allow_always' ? 'always allowed' : 'allowed'} ${agent} to ${phrase}`, at: a.at };
  return { state: 'refused', text: `You refused to let ${agent} ${phrase}`, at: a.at };
}

/** The request a Home or Overview item stands for: the oldest of the run it names (agents/<session>). */
export function requestFor(item: StatusItem, list: WaitingPermission[]): WaitingPermission | null {
  if (kindOf(item) !== 'Permission') return null;
  const [at, session] = (item.href ?? '').split('/');
  return at === 'agents' && session ? (ordered(list).find((p) => p.session === session) ?? null) : null;
}

/** A Home or Overview item that is a permission, answered in the tray. */
export const isPermission = (item: StatusItem) => kindOf(item) === 'Permission';
