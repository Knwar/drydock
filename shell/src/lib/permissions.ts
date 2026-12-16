// What the permission tray and the chat say about a permission an agent asks
// for, decided from what the daemon says (agents.waiting, an approval post's
// card): which wait and in what order, what each asks in plain words, whether
// the command guard marked it dangerous, the tab's title while any waits, and
// the one line a decided request leaves in the chat.
import { actionOf, type StatusItem, type WaitingPermission } from '@drydock/sdk';
import { kindOf } from './overview';

/** An approval post's card data: the request as it was asked, and once it stopped waiting, how (the daemon writes `answer`). */
export interface ApprovalData {
  request: string;
  title: string;
  detail?: string | null;
  options?: { optionId: string; name: string; kind: string }[];
  guard?: string;
  /** what it does and what could go wrong, in everyday words (the safety check's, else the guard rule's) */
  plain?: Plain | null;
  /** the tool call's kind (execute, edit, …), on posts since the tray */
  kind?: string | null;
  answer?: { optionId: string | null; name: string | null; kind: string | null; by: 'you' | 'stopped'; at: string };
}

export type Plain = { says: string; risk: string; checked: boolean };
type Asked = { title: string; detail?: string | null; kind?: string | null; plain?: Plain | null };

/** Oldest first; requests asked at the same moment keep the daemon's order. */
export const ordered = (list: WaitingPermission[]): WaitingPermission[] =>
  list.map((p, n) => ({ p, n })).sort((a, b) => a.p.at.localeCompare(b.p.at) || a.n - b.n).map((x) => x.p);

/** What an agent asks to do, in words (the SDK's `actionOf`, shared with the daemon and the phone). */
export const whatOf = (a: Asked): string => actionOf(a);

/** What the exact text behind a request is called, for the button that shows it. */
export const fullNameOf = (a: Asked): string => (a.kind === 'execute' ? 'command' : a.kind === 'edit' ? 'change' : 'request');

type Option = { optionId: string; name: string; kind: string };

/**
 * A permission's answers in Drydock's words, not the agent engine's ("Yes, and
 * bypass permissions"): what each does, and for how long. "Don't ask again"
 * from Claude Code is kept in the project folder's own settings, so it lasts
 * for this project, not just this run.
 */
export function optionLabel(o: Option): string {
  const always = /don't ask again for (.+?)( commands)?$/i.exec(o.name);
  if (always) {
    const thing = always[1].replace(/:\*$/, '');
    return `Always allow ${always[2] ? `${thing} commands` : thing} in this project`;
  }
  switch (o.optionId) {
    case 'exit-plan-default':
      return 'Start building, asking me before each change';
    case 'exit-plan-accept-edits':
      return 'Start building: change files without asking me';
    case 'exit-plan-auto':
      return 'Start building: ask me only when it is risky';
    case 'exit-plan-bypass':
      return 'Start building without asking me anything';
    case 'exit-plan-clear-accept-edits':
    case 'exit-plan-clear-auto':
    case 'exit-plan-clear-bypass':
      return 'Start fresh from the plan, without asking me';
  }
  if (/enter plan mode/i.test(o.name)) return 'Let it plan first';
  if (/start implementing now/i.test(o.name)) return 'No, start building now';
  if (/keep planning/i.test(o.name)) return 'Keep planning';
  if (o.kind === 'allow_once') return 'Allow';
  if (o.kind === 'allow_always') return 'Always allow this in this project';
  if (o.kind.startsWith('reject')) return 'Refuse';
  return o.name;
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
export const shownWhole = (p: Asked & { guard?: string | null }, expanded: boolean) => (isDangerous(p) && !explained(p)) || expanded || !isLong(fullOf(p));

/** The safety check put it in everyday words: then the exact command is there to open, not read first. */
export const explained = (p: Asked) => !!p.plain?.checked;

/** What could go wrong, in a sentence, when anything could. */
export const riskOf = (p: Asked): string | null => p.plain?.risk?.trim() || null;

/** What it asks, as a phrase after "to": "run npm install", "hand work to another agent", "change a file (Edit plan.md)". */
export function phraseOf(a: Asked): string {
  const what = whatOf(a);
  if (a.plain?.says || /^mcp__|^mcp\.drydock\./.test(a.title)) return what;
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
  if (!a) return { state: 'gone', text: `${agent} asked to ${phrase}; it no longer needs an answer`, at: null };
  if (a.by === 'stopped') return { state: 'ended', text: `${agent} asked to ${phrase}; it stopped working before you answered`, at: a.at };
  if (a.optionId && a.kind?.startsWith('allow')) return { state: 'allowed', text: `You allowed ${agent} to ${phrase}${a.kind === 'allow_always' ? ', always, in this project' : ''}`, at: a.at };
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
