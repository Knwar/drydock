// How Drydock talks to its user (docs/plain-language-plan.md): what an agent's
// step is, in words; the words that never stand in a plain message, with what
// to say instead; and the check a plain message (an agent's `say`, a card's
// summary) is held to. The technical record goes beside it, never into it.

const DRYDOCK_TOOLS: Record<string, string> = {
  delegate: 'hand work to another agent',
  request_access: 'ask you for access',
  post: 'post in the chat',
  ask_user: 'ask a question',
  show_card: 'show a card in the chat',
  submit: 'hand in its work for review',
  report: 'report back',
  answer: 'answer another agent',
};

const KINDS: Record<string, string> = { execute: 'run a command', edit: 'change a file', delete: 'delete a file', move: 'move a file', fetch: 'fetch something from the web', read: 'read a file' };

/** What an agent asks to do, in words: Drydock's own tools as what they do ("hand work to another agent", not mcp__drydock__delegate), another server's tools with where they come from, else by kind. */
export function actionOf(a: { title: string; kind?: string | null; plain?: { says: string } | null }): string {
  // the safety check's own words, when it read the request (agents.ts)
  if (a.plain?.says) return a.plain.says.charAt(0).toLowerCase() + a.plain.says.slice(1);
  const tool = /^(mcp__drydock__|mcp\.drydock\.)(.+)$/.exec(a.title);
  if (tool) return DRYDOCK_TOOLS[tool[2]] ?? `use one of Drydock’s tools (${tool[2].replace(/_/g, ' ')})`;
  const other = /^mcp__(.+?)__(.+)$/.exec(a.title);
  if (other) return `use “${other[2].replace(/_/g, ' ')}”, a tool from ${other[1]} (outside Drydock)`;
  return KINDS[a.kind ?? ''] ?? 'take its next step';
}

/** Words that never stand in a plain message, each with what to say instead. Matched as whole words, case ignored. */
export const JARGON: { word: string; say: string }[] = [
  { word: 'worktree', say: 'the agent’s copy of the project' },
  { word: 'branch', say: 'its changes' },
  { word: 'commit', say: 'saved changes' },
  { word: 'committed', say: 'saved' },
  { word: 'merge', say: 'add to your project' },
  { word: 'rebase', say: 'bring up to date' },
  { word: 'land', say: 'add to your project' },
  { word: 'landed', say: 'added to your project' },
  { word: 'sandbox', say: 'what agents can reach' },
  { word: 'sandboxed', say: 'kept to its folder' },
  { word: 'egress', say: 'the sites agents can reach' },
  { word: 'domain', say: 'site' },
  { word: 'allow-list', say: 'allowed sites' },
  { word: 'session', say: 'the agent working on it' },
  { word: 'vertical', say: 'part of the project' },
  { word: 'command guard', say: 'Drydock’s safety check' },
  { word: 'auto mode', say: 'without asking first' },
  { word: 'token', say: 'the agents’ own sign-in' },
  { word: 'MCP', say: 'what the tool does' },
  { word: 'stderr', say: 'what it printed' },
  { word: 'exit code', say: 'how it ended' },
  { word: 'force-push', say: 'overwrite what is on GitHub' },
  { word: 'Seatbelt', say: 'macOS’s app sandbox (in the details only)' },
  { word: 'bubblewrap', say: 'Linux’s app sandbox (in the details only)' },
];

const RAW: { re: RegExp; what: string }[] = [
  { re: /\bmcp__\w+/, what: 'a tool’s internal name' },
  { re: /`[^`]+`/, what: 'code in backticks' },
  { re: /(^|[\s(])((~|\.{1,2})?\/[\w.-]+\/[\w./-]+|[\w.-]+\/[\w./-]*\.[a-z]{1,5}\b)/i, what: 'a file path' },
  { re: /\b[0-9a-f]{12,}\b/i, what: 'a long id or hash' },
  { re: /[<>^~]=?\s?\d+\.\d+/, what: 'a version range' },
  { re: /\{\s*"[\w-]+"\s*:/, what: 'JSON' },
];

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const JARGON_RE = JARGON.map((j) => ({ ...j, re: new RegExp(`(^|[^\\w-])${escape(j.word)}(?![\\w-])`, 'i') }));

/**
 * What keeps a plain message from being plain: words from the list, with what
 * to say instead, and raw text (an internal tool name, code, a path, a long id,
 * a version range, JSON) that belongs in its detail. Empty when it is plain.
 */
export function plainProblems(text: string): string[] {
  const out: string[] = [];
  for (const j of JARGON_RE) if (j.re.test(text)) out.push(`“${j.word}”: say ${j.say}`);
  for (const r of RAW) if (r.re.test(text)) out.push(`${r.what}: put it in the detail`);
  return out;
}

const DRYDOCK_STEPS: Record<string, string> = {
  delegate: 'Handing work to another agent',
  request_access: 'Asking you for access',
  post: 'Posting an update',
  ask_user: 'Asking a question',
  show_card: 'Showing a card in the chat',
  submit: 'Handing in its work for review',
  report: 'Reporting back',
  answer: 'Answering another agent',
  read_brief: 'Reading the Brief',
  catalog: 'Looking at what Drydock has',
};

/** What a command does, when it is a common one: building, testing, installing, saving. */
function commandWords(cmd: string): string {
  const c = cmd.replace(/\s+/g, ' ').trim();
  if (/\b(test|pytest|jest|vitest|rspec)\b/.test(c)) return 'Running the tests';
  if (/\bflutter (build|run)\b|\bxcodebuild\b|\bgradlew?\b.*\b(assemble|build)\b|\b(npm|pnpm|yarn) (run )?build\b|\bcargo build\b|\bgo build\b|\bvite build\b|\btsc\b/.test(c)) return 'Building the app';
  if (/\b(npm|pnpm|yarn|bun) (install|i|add|ci)\b|\b(flutter|dart) pub (get|add|upgrade)\b|\bpod install\b|\bpip3? install\b|\buv (sync|add|pip)\b|\bcargo (add|fetch)\b|\bgo (get|mod)\b|\bbundle install\b/.test(c)) return 'Installing packages';
  if (/\b(lint|eslint|analyze|clippy|ruff|prettier|format)\b/.test(c)) return 'Checking the code';
  if (/\bgit (commit|add)\b/.test(c)) return 'Saving its changes';
  if (/\bgit (status|diff|log|show)\b/.test(c)) return 'Looking at what changed';
  if (/\bsimctl\b|\bdevicectl\b/.test(c)) return 'Working with the simulator';
  if (/^(ls|cat|head|tail|find|grep|rg|wc|sed -n)\b/.test(c)) return 'Looking through the project';
  return 'Running a command';
}

const base = (p: string) => p.trim().split('/').filter(Boolean).at(-1) ?? p.trim();

/**
 * A transcript step in plain words, with the exact step beside it: "Running the
 * tests" for `npm test -- --watch=false`, "Reading app.dart" for Read
 * lib/app.dart, "Handing work to another agent" for mcp__drydock__delegate.
 */
export function stepWords(e: { kind: string; text?: string | null }): { say: string; detail: string | null } | null {
  if (e.kind === 'thought') return { say: 'Thinking', detail: null };
  if (e.kind === 'text') return { say: 'Writing its answer', detail: null };
  if (e.kind !== 'tool' || !e.text) return null;
  const t = e.text.replace(/\s+/g, ' ').trim();
  const detail = t.slice(0, 300);
  const drydock = /^(mcp__drydock__|mcp\.drydock\.)(\w+)/.exec(t);
  if (drydock) return { say: DRYDOCK_STEPS[drydock[2]] ?? `Using one of Drydock’s tools`, detail };
  const other = /^mcp__(.+?)__(\w+)/.exec(t);
  if (other) return { say: `Using ${other[2].replace(/_/g, ' ')} (${other[1]})`, detail };
  const tool = /^(Read|Write|Edit|MultiEdit|Grep|Glob|ToolSearch|Search|Fetch|WebFetch|WebSearch|LS)\b\s*(.*)$/.exec(t);
  if (tool) {
    const [, name, rest] = tool;
    const file = rest.replace(/^`|`$/g, '');
    if (name === 'Read') return { say: file ? `Reading ${base(file)}` : 'Reading a file', detail };
    if (name === 'Write') return { say: file ? `Writing ${base(file)}` : 'Writing a file', detail };
    if (name === 'Edit' || name === 'MultiEdit') return { say: file ? `Changing ${base(file)}` : 'Changing a file', detail };
    if (name === 'Fetch' || name === 'WebFetch') return { say: 'Reading a web page', detail };
    if (name === 'WebSearch') return { say: 'Searching the web', detail };
    if (name === 'ToolSearch') return { say: 'Looking for a tool', detail };
    return { say: 'Searching the project', detail };
  }
  return { say: commandWords(t.replace(/^`|`$/g, '')), detail };
}

/**
 * An access request in the user's words, from what Drydock knows to be true:
 * the question, what it is for (the agent's plain `say`, else its technical
 * why), and what allowing and refusing do and where it is taken back. Sites
 * apply at once, to every agent of the workspace; folders to agents that start
 * after.
 */
export function accessWords(a: { agent: string; folder: string | null; domain: string | null; say?: string | null; why: string }): { question: string; forWhat: string; yes: string; no: string; undo: string } {
  const place = a.folder ? (a.folder.split('/').filter(Boolean).at(-1) ?? a.folder) : a.domain;
  return {
    question: a.folder ? `Let ${a.agent} change files in “${place}”?` : `Let ${a.agent} connect to ${place}?`,
    forWhat: a.say?.trim() || a.why,
    yes: a.folder
      ? `Every agent in this workspace will be able to change any file in that folder, from the next time one starts. Nothing else on your computer opens up.`
      : `Every agent in this workspace will be able to download from ${place} and send data to it, starting now. No other site opens up.`,
    no: `${a.agent} is told, and carries on without it.`,
    undo: 'You can take it back any time in Workspace settings › What agents can reach.',
  };
}

/**
 * Drydock's words, each with one plain line (docs/plain-language-plan.md, R5):
 * its own terms (Brief, task, part) and the technical words a Detail uses.
 * `also` are other names for the same thing. The shell shows a term's line on
 * hover, and the whole list on the glossary page each Detail links to.
 */
export const GLOSSARY: { term: string; also?: string[]; means: string; own?: boolean }[] = [
  { term: 'Brief', own: true, means: 'The plan for a project: what it is for, who it is for and what comes first. You approve it before the PM picks a team.' },
  { term: 'PM', own: true, means: 'The agent that leads a project: it keeps the Brief, plans the tasks and hands them to the team.' },
  { term: 'Task', also: ['card'], own: true, means: 'One piece of work on the project’s board, with a checklist of what “done” means.' },
  { term: 'Part', also: ['vertical'], own: true, means: 'A part of the project with its own team, such as the iPhone app or the server.' },
  { term: 'Change', also: ['change set'], own: true, means: 'What an agent hands in for a task: the files it changed, ready for tests and your review.' },
  { term: 'Review', own: true, means: 'Where you see a change before it is added to your project, and approve it or send it back.' },
  { term: 'Tests', also: ['checks'], own: true, means: 'Commands Drydock runs on each change before it reaches you, such as the project’s test suite.' },
  { term: 'What agents can reach', also: ['sandbox'], own: true, means: 'The folders agents may change and the sites they may connect to. Everything else is closed to them.' },
  { term: 'Drydock’s safety check', also: ['command guard'], own: true, means: 'Drydock looks at each command an agent runs, and stops or asks you about the dangerous ones.' },
  { term: 'The agents’ own sign-in', also: ['token'], own: true, means: 'The account agents use for Claude, kept apart from yours so they cannot read your own sign-ins.' },
  { term: 'Technical details', also: ['detail'], own: true, means: 'The exact record behind a message: commands, files and error lines. Agents work from it; you can read it any time.' },
  { term: 'Worktree', means: 'The agent’s own copy of the project, where it works without touching yours.' },
  { term: 'Branch', means: 'A line of changes kept apart from the main project until it is added.' },
  { term: 'Commit', means: 'A saved set of changes, with a note of what and why.' },
  { term: 'Merge', also: ['land'], means: 'Adding one line of changes to another: here, adding an agent’s change to your project.' },
  { term: 'Conflict', means: 'Two changes to the same lines; someone has to choose how they fit before they can be added.' },
  { term: 'Domain', also: ['host', 'egress'], means: 'A site’s name, such as dl.google.com. Egress is connecting out to one.' },
  { term: 'Session', also: ['run'], means: 'One time an agent works: from when it starts until it stops.' },
  { term: 'MCP tool', means: 'An action an agent can take through Drydock, such as handing work to another agent. Its name starts with mcp__.' },
  { term: 'Exit code', means: 'The number a command ends with: 0 when it went well, anything else when it failed.' },
  { term: 'Seatbelt', also: ['bubblewrap'], means: 'What macOS or Linux gives Drydock to keep agents in their folders and away from the rest of your computer.' },
];

/** A term's plain line, by any of its names (case ignored); null when it is not one. */
export function meaningOf(word: string): string | null {
  const w = word.trim().toLowerCase();
  return GLOSSARY.find((g) => g.term.toLowerCase() === w || g.also?.some((a) => a.toLowerCase() === w))?.means ?? null;
}

// ── what waits on the user, by its kind ──

/** How Home and the Overview group what waits on the user. */
export type WaitGroup = 'Review' | 'Permission' | 'Approve' | 'Answer' | 'Decide' | 'Stuck';

const GROUP: Record<string, WaitGroup> = { change: 'Review', permission: 'Permission', access: 'Permission', brief: 'Approve', spec: 'Approve', plan: 'Approve', question: 'Answer', chat: 'Answer', stuck: 'Stuck', phase: 'Decide', team: 'Decide', vertical: 'Decide', checks: 'Decide', memories: 'Decide', deploy: 'Decide', other: 'Decide' };

/**
 * What an item waiting on the user asks of them: from the kind whoever added it gave, else (an item from an older
 * package, with no kind) guessed from what it links to and says.
 */
export function waitGroup(i: { kind?: string; href?: string; text: string }): WaitGroup {
  if (i.kind && GROUP[i.kind]) return GROUP[i.kind];
  return i.href?.startsWith('pr/') ? 'Review' : /permission/i.test(i.text) ? 'Permission' : /stuck on the Board/.test(i.text) ? 'Stuck' : /approv/i.test(i.text) ? 'Approve' : /ask(s|ed) you|answer/i.test(i.text) ? 'Answer' : 'Decide';
}

/** The button's words for an item with a kind (null without one: the caller guesses, as before). */
export function waitButton(i: { kind?: string; text: string }, pm: string): string | null {
  switch (i.kind) {
    case 'brief': return 'Approve the Brief';
    case 'change': return 'Review the change';
    case 'spec': return /could not read/.test(i.text) ? 'Fix the reader' : 'Approve the spec';
    case 'plan': return 'Approve the plan';
    case 'phase': return /in review/.test(i.text) ? 'Review the changes' : 'Start it';
    case 'permission': return 'Allow or refuse';
    case 'access': return 'Allow access';
    case 'team': return 'Decide on the team';
    case 'vertical': return 'Decide on a new part';
    case 'checks': return 'Choose how changes are tested';
    case 'stuck': return 'Unblock stuck tasks';
    case 'deploy': return 'See the deploy';
    case 'memories': return 'Review what agents learned';
    case 'question': {
      const more = Number(/\(and (\d+) more\)/.exec(i.text)?.[1] ?? 0);
      if (more) return `Answer ${more + 1} questions`;
      return `Answer ${/^(.+?) (?:asks|asked) you\b/.exec(i.text)?.[1] ?? pm}`;
    }
    case 'chat': return `Answer ${pm}`;
    default: return null;
  }
}
