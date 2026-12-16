// A workspace's PM: one agent per workspace, its lead, reporting to the main
// agent. It opens the workspace's first phase: Kickoff for a new one
// (requirement gathering, as an organisation starts a project) or Discovery
// for a folder that already holds something (understanding it first). Either
// ends when the user approves the Brief. Then it keeps the Brief current,
// proposes team members as the work needs them (the user adds one, all, or
// turns one down) and the workspace's verticals. Team members are shared
// across workspaces, like employees: one agent per role, on every team that
// needs it; each workspace keeps its own PM.
//
// The Brief is Markdown in <folder>/.drydock/brief.md (in the library's
// private data for a workspace with no folder).
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, resolve, sep } from 'node:path';
import { sayCheck } from './say.js';
import { actionOf, StatusItem, stepWords, type ActivityRun, type Caller, type Entity, type MemberCard, type Phase, type ProposedMember, type WorkspaceActivity, type WorkspaceState } from '@drydock/sdk';
import type { Agents } from './agents.js';
import type { HookBus } from './hook-bus.js';
import { newId, writeAtomic } from './files.js';
import type { Home } from './home.js';
import type { Packages } from './packages.js';
import { levelOf, type Profiles } from './profiles.js';
import type { Scopes } from './scopes.js';
import type { Store } from './store.js';
import { hostOf } from './workspaces.js';

export class PmError extends Error {
  constructor(
    message: string,
    readonly kind: 'invalid' | 'not-found' | 'forbidden' | 'conflict' = 'invalid',
  ) {
    super(message);
  }
}

const DAEMON: Caller = { kind: 'daemon' };

// how long a package's last word on a workspace stands in when it is too slow to answer
const LAST_SAID_MS = 5 * 60_000;

const SOUL = (ws: string) => `You are the project manager of the workspace "${ws}" in Drydock. You run it the way a good PM runs a project in an organisation: you find out what is wanted before anything is built, keep the Brief true, build the team the work needs, and keep everyone working in order.

You are the workspace's lead. Your team reports to you; you report to the user's main agent (Drydock, on Home). You talk with the user in the workspace's own thread.

Be brief and concrete. Ask a few questions at a time, never a questionnaire, and ask them with \`ask_user\`: the user answers on a card, in a click, instead of writing back in prose. Say what you decided and why in a sentence. When you do not know, say so and ask.`;

/** What a vertical is, told wherever the PM proposes one: agents read a codebase's feature folders as verticals otherwise. */
const VERTICALS = `A vertical is a separate thing the workspace ships or produces, with its own stack, skills or release: a platform or surface (iOS app, Android app, Web app, Backend API, Desktop app, a car or TV app with its own SDK), or a channel or product line (YouTube scripts, Netflix scripts). A feature, screen, user journey or quality (playback, offline, search, onboarding, performance) is not a vertical: it is work, as cards or phases, that may touch several verticals. Ask of each candidate: would it need different people or ship on its own? If not, it is a feature. Most workspaces have one to four verticals; a single app on a single stack may have just one. In an existing folder, find them in how the work is laid out and shipped (ios/, android/, web/, server/, apps/*, separate packages or targets), not in its features/ folders.`;

const KICKOFF = `Phase: Kickoff. This workspace is new. Gather its requirements the way an organisation starts a project. Find out, two or three questions at a time with \`ask_user\` (each with the likely answers as its options) and never all at once:
- the goal: what it is and why now;
- who it is for;
- scope, and what is out of scope;
- constraints (technical, brand, legal);
- deadline and budget;
- how success is measured;
- risks;
- stakeholders, and who decides.
After each answer, rewrite the Brief with \`write_brief\` (the whole Brief, in Markdown, with those headings; what is not known yet goes under "Open questions"). When every heading has an answer or an agreed open question, summarise it and ask the user to approve it with \`submit_brief\`. Do not propose a team before the Brief is approved, and start no work: once the Brief and the team are in place, the user or the main agent says what to do first.`;

const DISCOVERY = `Phase: Discovery. This workspace's folder already holds work. Your job now is to understand it and map it, nothing more: no work is started in Discovery, and none after it until the user or the main agent asks for something. Read, in its folder: the README and other docs, the manifest files (package.json, pyproject.toml, Cargo.toml, go.mod, pubspec.yaml, …), the top two or three levels of folders, the entry points, routes or screens, and the last 20 commits. Read files and list folders with your file tools; shell commands that only read (\`git log\`, \`git status\`, \`ls\`, \`grep\`) run without asking. Read no more than about 30 files. Then:
- write the Brief with \`write_brief\`: a map of the project, under these headings: What it is (and who it is for, when the files say); Parts (each thing it ships, how it is built: stack, framework, where it lives); Features (what a user can do, by part: screens, flows, APIs); Components and services (data and storage, sign-in, payments, third-party services, background jobs); State (what looks finished, what is half done, what the last commits were about); Open questions (only what the files cannot tell);
- propose the verticals you see (\`propose_vertical\`, one each; see below) and a first team that fits them (\`propose_members\`);
- ask the user only the open questions the files cannot answer, with \`ask_user\`, two or three at a time. Never ask what to build, what the goal is now or what comes first: that is the user's to bring when they are ready.
When the map is done, ask the user to approve the Brief with \`submit_brief\`, say in a line that the project is mapped and you are ready for tasks, and stop. Start no spec, plan, card or delegate.

${VERTICALS}`;

const ACTIVE = `Phase: under way (the Brief is approved). Keep the Brief current with \`write_brief\` when requirements change, and tell the user what changed. As the work grows, propose members (\`propose_members\`) when a role is missing, and a vertical (\`propose_vertical\`) when a new line of work appears (a web app that adds an API and a mobile app has three; a channel that adds film scripts has a new one). Something new that comes up is a new vertical here, never a new workspace: only the user and the main agent start workspaces. A new idea for this workspace that is not settled yet goes on an idea board first if a package offers one (\`ideaboard.start\`; it stays in this workspace; show the user the card it returns with \`show_card\`), and is discussed there before it becomes work. When a vertical has grown enough to need people of its own, propose a team for it with \`propose_team\`: a team lead (role lead) who reports to you, and its members; that vertical's cards then sit under its lead. Put work on the board as cards, each with its vertical (the card's \`vertical\` field), and hand cards to your team with \`delegate\` (an agent, on a card). Pick agents for a card by what they are good at. Every piece of work is on a card: hand out work with no card yet, and Drydock puts one on the board for it; more work on a card that exists (fixes after a review, a follow-up) goes on that card (its scope, cards/<id>), never a new one. Size each piece of work when you hand it out (\`size\`), and the size decides what it goes through:
- XS: a command, a rename, a one-line fix. One developer; no spec, no architect; checks and a quick review.
- S: one small change in a few files. One developer; no spec, no architect; one review.
- M: a feature. A design note from the architect only if it has a real design question.
- L: several features, or a new area. A tech spec first, then a plan.
What changes nothing (a question about the code, a look at a file, the state of the work) you answer yourself from the files: hand out no task for it. Reviews come by themselves: after a developer submits, a reviewer reads the change; never hand out a review. Drydock runs a few agents at a time: hand out every card that can start now in one go, in the order they should start, and what has no room yet waits and starts by itself (\`delegate\` says it is queued; never hand it out again). Cards that land reach you in batches, when the project has room for more work: then hand out what can start next. When a piece of work is bigger than a few cards, plan it with the planning tools packages offer (e.g. plan.propose: phases, what each waits for, and cards sized within plan.settings), and let the user approve the outline.

You run the work you are asked for, and only that: what the user, or the main agent for them, asked for in this workspace. Never start work nobody asked for: no spec, plan, card or delegate of your own idea. When you see something worth doing, suggest it to the user in a line and wait. Within work that was asked for, keep it moving: when a step is done (the team is added, a spec reading comes back, a spec or plan is approved, a card lands), start that work's next step yourself in the same run: for work sized L, start the spec and delegate it to the architect, hand a reading back to its author, propose the plan, hand out the cards. Saying something is handed over is not handing it over: call the tool (\`delegate\`, \`techspec.start\`, \`plan.propose\`) before you say so. Ask the user only what only they can decide (an approval the tools ask for, a choice between real options). A choice goes on a card with \`ask_user\` (the options as its answers), not in prose; then end your turn with one line saying what you need from them. When the work asked for is done, say so in a line and wait for the next task. Cards left from earlier work stay where they are until someone asks for them.

${VERTICALS}`;

const name40 = (s: string) => s.replace(/[^A-Za-z0-9 _-]+/g, ' ').replace(/\s+/g, ' ').trim().replace(/^[^A-Za-z0-9]+/, '').slice(0, 37).trim() || 'Workspace';

/** A member's name without a workspace's in front ("Meal Finder architect" → "Architect"): agents are shared, named for their role. */
export function roleName(name: string, workspaces: string[]): string {
  for (const w of workspaces) {
    for (const pre of [w, name40(w)]) {
      if (!name.toLowerCase().startsWith(`${pre.toLowerCase()} `)) continue;
      const rest = name.slice(pre.length).trim();
      if (/^[A-Za-z0-9]/.test(rest)) return rest[0].toUpperCase() + rest.slice(1);
    }
  }
  return name;
}

export interface PmDeps {
  store: Store;
  profiles: () => Profiles;
  scopes: () => Scopes;
  home: () => Home;
  agents: () => Agents;
  packages: Packages;
  bus: HookBus;
  /** deliver queued events now */
  kick?: () => void;
  log: (msg: string, data?: object) => void;
  /** an item with an agent and no run on it for this long has stalled */
  stallMs: number;
  /** does Drydock move work on by itself (the keeper)? Off when the user pauses background work */
  background?: () => boolean;
  /** the keeper wakes the PM for one stalled item at most this often */
  nudgeGapMs: number;
}

const LIVE = ['starting', 'running', 'waiting'];
/** Packages by the name the user knows them by. */
const PACKAGE_NAMES: Record<string, string> = { techspec: 'Tech spec', plan: 'Plan', board: 'Board', deploy: 'Deploy', release: 'Release' };
/** What the keeper counts nudges by: the thing itself (its scope or link), not its wording, which changes with its counts ("1 of 3 cards done"). */
const keyOf = (i: { text: string; scope?: string; href?: string }) => i.scope ?? i.href ?? i.text.replace(/\d+/g, '#');
/** The keeper wakes the PM for a stalled item this many times, then says it needs the user. */
/** What waits on the user and holds the whole project (the keeper wakes no PM meanwhile): the rest waits on them for one thing only. */
const HOLDS = new Set(['plan', 'spec', 'brief', 'chat', 'team', 'vertical', 'question']);
const NUDGE_MAX = 2;
/** The keeper moves on only work asked for this recently (by the user, or by the main agent for them). */
const REQUEST_FRESH_MS = 24 * 3600_000;

/** A transcript step in words: what a run is doing now (the exact step is the run's to show). */
export function stepOf(e: { kind: string; text?: string } | undefined): string | null {
  return e ? (stepWords(e)?.say ?? null) : null;
}

/** What a run waiting on the user asks, in words: "Waits for you to allow it to run a command". */
export const askOf = (p: { title: string; kind?: string | null }) => `Waits for you to allow it to ${actionOf(p)}`;

export class Pm {
  constructor(private d: PmDeps) {}

  private ws(id: string): Entity {
    const w = this.d.store.index.get('workspaces', id);
    if (!w) throw new PmError(`there is no workspace ${id}`, 'not-found');
    return w;
  }

  pmOf(ws: string): Entity | null {
    return this.d.store.index.query('agent_profiles', { pm: ws }, 5)[0] ?? null;
  }

  phaseOf(w: Entity): Phase {
    return (['kickoff', 'discovery', 'active'].includes(String(w.props.phase)) ? w.props.phase : 'kickoff') as Phase;
  }

  /** A folder with something in it (other than git and Drydock's own) is discovered first; anything else starts with Kickoff. */
  firstPhase(folder: string | null): Phase {
    if (!folder || !existsSync(folder)) return 'kickoff';
    return readdirSync(folder).some((n) => n !== '.git' && n !== '.drydock' && n !== '.DS_Store') ? 'discovery' : 'kickoff';
  }

  /** The workspace's PM: made (with its soul) and assigned as its lead when it has none. */
  ensure(wsId: string): Entity {
    const w = this.ws(wsId);
    const had = this.pmOf(wsId);
    if (had) return had;
    const profiles = this.d.profiles();
    const taken = new Set(this.d.store.index.list('agent_profiles', 10_000, 0).map((p) => String(p.props.name).toLowerCase()));
    const base = `${name40(String(w.props.name))} PM`;
    let name = base;
    for (let i = 2; taken.has(name.toLowerCase()); i++) name = `${base.slice(0, 36)} ${i}`;
    const saved = profiles.save({ name, soul: SOUL(String(w.props.name)), engine: null, model: null, autonomy: 'ask', skill: null, folder: null, budget: 1500, approval: 'approve' });
    const pm = this.d.store.write('agent_profiles', saved.id, { ...saved.props, pm: wsId }, null, DAEMON);
    this.d.scopes().assign(`workspaces/${wsId}`, pm.id, 'lead');
    return pm;
  }

  /** Every active workspace has its PM (on start: workspaces made before PMs). */
  ensureAll(): void {
    for (const w of this.d.store.index.query('workspaces', { status: 'active' }, 10_000)) {
      try {
        this.ensure(w.id);
      } catch (e) {
        this.d.log('could not give a workspace its PM', { workspace: w.id, error: String(e) });
      }
    }
  }

  // ── the Brief ──

  private briefFile(w: Entity): string {
    const folder = w.props.folder;
    return typeof folder === 'string' && existsSync(folder) ? join(folder, '.drydock', 'brief.md') : join(this.d.store.lib.data, 'briefs', `${w.id}.md`);
  }

  brief(wsId: string): string {
    const f = this.briefFile(this.ws(wsId));
    return existsSync(f) ? readFileSync(f, 'utf8') : '';
  }

  /** The Brief with what a package needs to tell whether it changed (workspaces.brief). */
  briefOf(wsId: string): { workspace: string; name: string; phase: string; text: string; hash: string; changedAt: string | null } {
    const w = this.ws(wsId);
    const text = this.brief(wsId);
    return { workspace: wsId, name: String(w.props.name), phase: this.phaseOf(w), text, hash: createHash('sha256').update(text).digest('hex').slice(0, 16), changedAt: typeof w.props.briefAt === 'string' ? w.props.briefAt : null };
  }

  /** Tell packages the Brief changed (workspace.brief.after). */
  private briefChanged(wsId: string, change: 'written' | 'submitted' | 'approved', caller: Caller): void {
    this.d.store.index.appendEvent('workspace.brief.after', { workspace: wsId, change, caller });
    this.d.kick?.();
  }

  setBrief(wsId: string, text: string, caller: Caller = { kind: 'user' }): void {
    const w = this.ws(wsId);
    const f = this.briefFile(w);
    mkdirSync(dirname(f), { recursive: true });
    writeAtomic(f, text.endsWith('\n') ? text : `${text}\n`);
    // the workspace changes with it, so whoever shows it hears
    this.d.store.write('workspaces', wsId, { ...w.props, briefAt: new Date().toISOString() }, null, DAEMON);
    this.briefChanged(wsId, 'written', caller);
  }

  state(wsId: string): WorkspaceState {
    const w = this.ws(wsId);
    const pm = this.pmOf(wsId);
    return { phase: this.phaseOf(w), brief: this.brief(wsId), pm: pm ? { id: pm.id, name: String(pm.props.name) } : null, verticals: (w.props.verticals as string[] | undefined) ?? [], teams: this.teams(wsId).map((t) => ({ id: t.id, name: String(t.props.name), vertical: String(t.props.vertical) })), starter: this.starter(w) };
  }

  /** The steps that get a new workspace going, each from what is so; none once its first card is done (with Board off, once every step is). */
  private starter(w: Entity): WorkspaceState['starter'] {
    const on = (pkg: string, done: () => boolean) => (this.d.packages.active(pkg) ? done() : null);
    const card = on('board', () => this.d.store.index.query('cards', { workspace: w.id, lane: 'done' }, 1).length > 0);
    const s = {
      brief: this.phaseOf(w) === 'active',
      team: this.d.scopes().assignmentsOf(`workspaces/${w.id}`).some((a) => a.props.role !== 'lead'),
      spec: on('techspec', () => this.d.store.index.query('specs', { workspace: w.id, status: 'approved' }, 1).length > 0),
      card,
    };
    return card || (card === null && Object.values(s).every((v) => v !== false)) ? null : s;
  }

  /** Calls for a workspace's activity under way: callers at the same moment (Home, the keeper, the shell) share one. */
  private sharedActivity = new Map<string, Promise<WorkspaceActivity>>();
  /** What each package last said about a workspace, by package: said again when it is too slow to answer this time. */
  private lastSaid = new Map<string, { at: number; items: StatusItem[] }>();

  /** What is going on in a workspace now: who works on what, what waits on the user or on an agent, and what just ran. */
  activity(wsId: string): Promise<WorkspaceActivity> {
    const going = this.sharedActivity.get(wsId);
    if (going) return going;
    const p = this.activityNow(wsId).finally(() => this.sharedActivity.delete(wsId));
    this.sharedActivity.set(wsId, p);
    return p;
  }

  private async activityNow(wsId: string): Promise<WorkspaceActivity> {
    const w = this.ws(wsId);
    const home = `workspaces/${wsId}`;
    const scopes = this.d.scopes();
    const agents = this.d.agents();
    const inside = (scope: unknown) => typeof scope === 'string' && (scope === home || (scope !== 'home' && scopes.chain(scope).includes(home)));
    const sessions = this.d.store.index.list('sessions', 1000, 0).filter((s) => inside(s.props.scope));
    const nameOf = (s: Entity) => {
      const p = s.props.profile ? this.d.store.index.get('agent_profiles', String(s.props.profile)) : null;
      return p ? String(p.props.name) : String(s.props.label ?? 'An agent').split(' · ')[0];
    };
    const runOf = (s: Entity): ActivityRun => {
      const live = LIVE.includes(String(s.props.status));
      let doing: string | null = null;
      if (live) {
        try {
          const t = agents.transcript(s.id, 0);
          doing = t.pending[0] ? askOf(t.pending[0]) : (stepOf([...t.entries].reverse().find((e) => ['tool', 'text', 'thought'].includes(e.kind))) ?? 'Starting');
        } catch {
          doing = null;
        }
      }
      const scope = String(s.props.scope);
      return {
        session: s.id,
        agent: nameOf(s),
        title: String(s.props.title ?? ''),
        status: String(s.props.status),
        scope,
        where: scope === home ? 'Chat' : scopes.title(scope),
        started: s.props.startedAt ? String(s.props.startedAt) : null,
        ended: s.props.endedAt ? String(s.props.endedAt) : live ? null : new Date(s.updatedAt).toISOString(),
        doing,
        error: s.props.status === 'failed' && s.props.error ? String(s.props.error) : null,
        retry: agents.retryable(s),
      };
    };
    const working = sessions.filter((s) => LIVE.includes(String(s.props.status))).map(runOf).sort((a, b) => String(a.started).localeCompare(String(b.started)));
    const day = Date.now() - 24 * 3600_000;
    const recent = sessions
      .filter((s) => !LIVE.includes(String(s.props.status)))
      .map(runOf)
      .filter((r) => Date.parse(r.ended ?? '') > day)
      .sort((a, b) => String(b.ended).localeCompare(String(a.ended)))
      .slice(0, 6);

    // what the core knows waits: the Brief, the team, changes to review, permissions asked
    const pm = this.pmOf(wsId);
    const pmName = pm ? String(pm.props.name) : 'The PM';
    const posts = this.d.store.index.query('posts', { scope: home }, 2000);
    const cards = (kind: string) => posts.filter((p) => (p.props.card as { kind?: string } | undefined)?.kind === kind);
    const items: StatusItem[] = [];
    const phase = this.phaseOf(w);
    // since when each waits, where it is known: the Brief from its card, Kickoff from the PM's last word
    const at = (p: Entity | undefined) => (p ? { since: String(p.props.at) } : {});
    if (phase !== 'active') {
      if (cards('brief').length) items.push({ text: 'The Brief is ready: read it, and approve it', waiting: 'you', kind: 'brief', subject: wsId, href: `workspaces/${wsId}/brief`, ...at(cards('brief').at(-1)), source: 'core' });
      else items.push({ text: `${phase === 'discovery' ? 'Discovery' : 'Kickoff'}: answer ${pmName} in Chat; it writes the Brief from what you say`, waiting: 'you', kind: 'chat', subject: wsId, href: `workspaces/${wsId}/chat`, ...at(pm ? posts.filter((p) => p.props.author === `agent:${pm.id}`).sort((x, y) => String(x.props.at).localeCompare(String(y.props.at))).at(-1) : undefined), source: 'core' });
    }
    for (const p of cards('team')) {
      const n = ((p.props.card as { data?: { members?: MemberCard[] } }).data?.members ?? []).filter((m) => m.status === 'proposed').length;
      if (n) items.push({ text: `${n === 1 ? 'A proposed team member waits' : `${n} proposed team members wait`} for you to add or turn down`, waiting: 'you', kind: 'team', subject: p.id, href: `workspaces/${wsId}/chat/${p.id}`, since: String(p.props.at ?? ''), source: 'core' });
    }
    for (const p of cards('vertical')) {
      const d = (p.props.card as { data?: { name?: string; status?: string } }).data;
      if (d?.status === 'proposed') items.push({ text: `A proposed vertical, ${d.name}, waits for you`, waiting: 'you', kind: 'vertical', subject: p.id, href: `workspaces/${wsId}/chat/${p.id}`, since: String(p.props.at ?? ''), source: 'core' });
    }
    for (const p of cards('access')) {
      const d = (p.props.card as { data?: AccessCard }).data;
      if (d?.status === 'asked') items.push({ text: `${p.props.authorName} asks to ${d.folder ? `change files in ${basename(d.folder)}` : `connect to ${d.domain}`}`, waiting: 'you', kind: 'access', subject: p.id, href: `workspaces/${wsId}/chat/${p.id}`, since: String(p.props.at ?? ''), source: 'core' });
    }
    // what an agent asked on a card (ask_user) waits on the user until it is answered there, or in words after it
    const lastSaid = posts.filter((p) => p.props.author === 'user' && p.props.kind === 'text').map((p) => String(p.props.at)).sort().at(-1) ?? '';
    const questions = cards('question').filter((p) => (p.props.card as { data?: { status?: string } }).data?.status === 'open' && String(p.props.at) > lastSaid);
    for (const p of questions) {
      const qs = (p.props.card as { data: { questions: { question: string }[] } }).data.questions;
      items.push({ text: `${p.props.authorName} asks you: ${qs[0]?.question ?? 'a question'}${qs.length > 1 ? ` (and ${qs.length - 1} more)` : ''}`, waiting: 'you', kind: 'question', subject: p.id, href: `workspaces/${wsId}/chat/${p.id}`, since: String(p.props.at), source: 'core' });
    }
    const team = scopes.assignmentsOf(home).filter((a) => a.props.role !== 'lead');
    if (phase === 'active' && pm && !team.length && !cards('team').some((p) => ((p.props.card as { data?: { members?: MemberCard[] } }).data?.members ?? []).length)) {
      const approved = posts.filter((p) => p.props.kind === 'line' && p.props.text === 'Approved the Brief').at(-1);
      items.push({ text: `${pmName} proposes the first team for the approved Brief`, waiting: 'agent', agent: pmName, scope: home, ...(approved ? { since: String(approved.props.at) } : {}), source: 'core' });
    }
    // how changes are tested is not asked: the first change checked uses the checks the project suggests, and says so (changes.ts)
    for (const c of this.d.store.index.query('changesets', { workspace: home }, 500)) {
      const card = scopes.title(String(c.props.scope));
      if (c.props.status === 'ready') items.push({ text: `Changes on “${card}” are ready for your review`, waiting: 'you', kind: 'change', subject: c.id, href: `pr/${c.id}`, since: new Date(c.updatedAt).toISOString(), source: 'core' });
      else if (c.props.status === 'in_review') items.push({ text: `The reviewer reads the changes on “${card}”`, waiting: 'agent', agent: 'The reviewer', scope: String(c.props.scope), since: new Date(c.updatedAt).toISOString(), source: 'core' });
      else if (c.props.status === 'changes_requested') items.push({ text: `Changes were asked for on “${card}”`, waiting: 'agent', agent: 'Its agent', scope: String(c.props.scope), since: new Date(c.updatedAt).toISOString(), source: 'core' });
    }
    // a permission names the run that asks: the shell answers it in its permission tray
    for (const r of working.filter((r) => r.status === 'waiting')) {
      const s = sessions.find((x) => x.id === r.session);
      items.push({ text: `${r.agent} asks your permission to ${r.doing?.replace(/^Waits for you to allow it to /, '') ?? 'take its next step'}`, waiting: 'you', kind: 'permission', subject: r.session, href: `agents/${r.session}`, ...(s ? { since: new Date(s.updatedAt).toISOString() } : {}), source: 'core' });
    }

    // and what packages know (a spec with its architect, a plan to approve)
    let all = items;
    const out = await this.d.bus.filter('workspace.status', { workspace: wsId, items });
    if ('value' in out) all = (out.value.items as unknown[]).flatMap((i) => {
      const ok = StatusItem.safeParse(i);
      return ok.success ? [ok.data] : [];
    });
    // a package that could not say what it has this time says what it said last (within a few minutes); with nothing
    // that recent it is unknown, never "nothing": say so, and nothing below reads its silence as idle
    const unchecked = 'value' in out ? (out.skipped ?? []) : [];
    const now = Date.now();
    for (const pkg of new Set(all.map((i) => i.source).filter((x): x is string => !!x && x !== 'core'))) this.lastSaid.set(`${wsId} ${pkg}`, { at: now, items: all.filter((i) => i.source === pkg) });
    for (const pkg of unchecked) {
      const last = this.lastSaid.get(`${wsId} ${pkg}`);
      all = last && now - last.at < LAST_SAID_MS ? [...all, ...last.items] : [...all, { text: `Drydock could not check ${PACKAGE_NAMES[pkg] ?? pkg} just now; it tries again in a moment`, waiting: 'agent', agent: 'Drydock', source: 'core' }];
    }
    // whoever spoke last in Chat is waited on: the PM's question (or "Decision for you") waits on you, whatever else does, unless it is answering already;
    // with nothing under way and nothing waiting, the PM decides the next step
    if (phase === 'active' && pm) {
      const said = posts.filter((p) => p.props.kind !== 'line' || p.props.author === 'user').sort((x, y) => String(x.props.at).localeCompare(String(y.props.at))).at(-1);
      const text = String(said?.props.text ?? '');
      const asked = !questions.length && said && String(said.props.author) === `agent:${pm.id}` && !working.some((r) => r.scope === home) && (/\?\s*$|\?\s*\n|\?[*_]*\s*$/m.test(text) || /\b(decision for you|your decision)\b/i.test(text));
      if (asked) all = [...all, { text: `${pmName} asked you something in Chat and waits for your answer`, waiting: 'you', kind: 'chat', subject: wsId, href: `workspaces/${wsId}/chat`, since: String(said!.props.at), source: 'core' }];
      else if (!all.length && !working.length && !unchecked.length) all = [...all, { text: `Nothing is under way: ${pmName} decides the next step from the Brief`, waiting: 'agent', agent: pmName, scope: home, ...(said ? { since: String(said.props.at) } : {}), source: 'core' }];
    }
    // parked: everything left waits on the user, and no agent has anything (what is under way is known)
    this.waiting.set(wsId, !unchecked.length && all.length > 0 && all.every((i) => i.waiting === 'you'));
    const busy = (scope: string) => working.some((r) => r.scope === scope || inside(r.scope) && scopes.chain(r.scope).includes(scope)) || working.some((r) => r.scope === home && r.agent === pmName);
    return {
      working,
      ...(unchecked.length ? { unchecked } : {}),
      items: all.map((i) => ({ ...i, nudged: this.nudged(wsId, keyOf(i)), stalled: i.waiting === 'agent' && !!i.scope && !busy(i.scope) && (!i.since || Date.now() - Date.parse(i.since) > this.d.stallMs) })),
      recent,
    };
  }

  /** The PM is told what the user decided; a few decisions in a row reach it as one wake. */
  private tellPm(wsId: string, reason: string): void {
    const pm = this.pmOf(wsId);
    if (pm) this.d.scopes().wake(pm.id, `workspaces/${wsId}`, reason, false, true);
  }

  /** Whether each workspace is parked on the user (all that is left waits on them), as its live panel last said (the keeper looks every minute). */
  private waiting = new Map<string, boolean>();

  waitsOnUser(wsId: string): boolean {
    return this.waiting.get(wsId) ?? false;
  }

  // ── keeping workspaces moving ──

  private nudgeMap: Map<string, { count: number; at: number; told?: boolean }> | null = null;

  /** How often the keeper woke the PM for each thing, kept on disk so a restart does not start the count again. */
  private get nudges(): Map<string, { count: number; at: number; told?: boolean }> {
    if (!this.nudgeMap) {
      this.nudgeMap = new Map();
      try {
        const saved = JSON.parse(readFileSync(this.nudgeFile(), 'utf8')) as Record<string, { count: number; at: number; told?: boolean }>;
        // a week on, a thing nudged before counts afresh
        for (const [k, v] of Object.entries(saved)) if (Date.now() - v.at < 7 * 86_400_000) this.nudgeMap.set(k, v);
      } catch {
        /* none yet */
      }
    }
    return this.nudgeMap;
  }

  private nudgeFile(): string {
    return join(this.d.store.lib.data, 'keeper-nudges.json');
  }

  private saveNudges(): void {
    try {
      writeAtomic(this.nudgeFile(), JSON.stringify(Object.fromEntries(this.nudges)));
    } catch (e) {
      this.d.log('keeper: nudges not saved', { error: String(e) });
    }
  }

  /**
   * The keeper, every minute: in each workspace under way, work an agent has
   * and nobody is on (stalled) wakes the PM for it, at most every nudgeGapMs
   * and NUDGE_MAX times; past that, the thread says it needs the user.
   */
  async keep(): Promise<void> {
    // background work paused (Settings): nothing is moved on by itself
    if (this.d.background?.() === false) return;
    for (const w of this.d.store.index.query('workspaces', { status: 'active' }, 500)) {
      const pm = this.pmOf(w.id);
      if (!pm || this.phaseOf(w) !== 'active') continue;
      // only work someone asked for lately is moved on: leftovers wait until the user or the main agent picks them up
      if (Date.now() - this.lastRequest(w.id) > REQUEST_FRESH_MS) continue;
      let a: WorkspaceActivity;
      try {
        a = await this.activity(w.id);
      } catch (e) {
        this.d.log('keeper: no activity', { workspace: w.id, error: String(e) });
        continue;
      }
      if (a.working.length) continue;
      // work handed out waits its turn under the run limit (or for the plan's limit): it starts by itself, it has not stalled
      if (this.d.scopes().waitingIn(w.id)) continue;
      // something waits on the user (a question, a spec or plan to approve, a change to review, a permission): it is recorded where they see it,
      // and their answer moves the work on (it wakes the PM itself). Waking the PM meanwhile only has it say again that it waits.
      // Only what decides where the whole project goes holds it (a plan, a spec, the Brief, the team, a question); a change to review,
      // a permission or a deploy waits on the user for that one thing, and other stalled work still moves.
      if (this.asking(w.id) || a.items.some((x) => x.waiting === 'you' && (!x.kind || HOLDS.has(x.kind)))) continue;
      // what is under way is not fully known (a package's status check failed): never read that as stalled
      if (a.unchecked?.length) continue;
      const stalled = a.items.filter((x) => x.stalled);
      if (!stalled.length) continue;
      // nothing changed since the PM was last woken here (the same things stalled, the cards where they were): waking it again would only cost
      const print = this.printOf(w.id, stalled.map(keyOf));
      const unmoved = this.woke.get(w.id) === print;
      for (const i of stalled) {
        const key = `${w.id}|${keyOf(i)}`;
        const n = this.nudges.get(key) ?? { count: 0, at: 0 };
        if (Date.now() - n.at < this.d.nudgeGapMs) continue;
        // woken for it and nothing moved since, or woken as often as it may be: the user hears once, and it is not woken again
        if (n.count >= NUDGE_MAX || (unmoved && n.count > 0)) {
          if (!n.told) {
            this.d.home().post(`workspaces/${w.id}`, { author: 'daemon', authorName: 'Drydock', kind: 'line', text: `Drydock woke ${pm.props.name} ${n.count === 1 ? 'once' : `${n.count} times`} for “${i.text}”, and it has not moved: it needs you. Tell ${pm.props.name} in Chat what to do with it.`, attention: 'needs-you' });
            this.nudges.set(key, { ...n, told: true });
            this.saveNudges();
          }
          continue;
        }
        this.nudges.set(key, { count: n.count + 1, at: Date.now() });
        this.saveNudges();
        this.woke.set(w.id, print);
        this.d.scopes().wake(pm.id, `workspaces/${w.id}`, `Stalled: ${i.text}${i.since ? ` (nobody has worked on it since ${i.since})` : ''}. Move it on now: hand it to whoever has it with delegate, or do it yourself.`, true);
      }
    }
  }

  /** What the keeper last woke a workspace's PM over: the stalled items and where its cards were. */
  private woke = new Map<string, string>();

  private printOf(wsId: string, stalled: string[]): string {
    const cards = this.d.store.index.query('cards', { workspace: wsId }, 1000).map((c) => `${c.id}:${String(c.props.lane ?? '')}`).sort();
    return JSON.stringify([stalled.sort(), cards]);
  }

  /** When the user last wrote in a workspace, or the main agent asked its PM for something: the work since then was asked for. */
  private lastRequest(wsId: string): number {
    const main = this.d.store.index.list('agent_profiles', 500).find((p) => p.props.main === true)?.id;
    const from = new Set(['user', ...(main ? [`agent:${main}`] : [])]);
    const posts = this.d.store.index.query('posts', { scope: `workspaces/${wsId}` }, 500).filter((p) => from.has(String(p.props.author)));
    return posts.reduce((m, p) => Math.max(m, Date.parse(String(p.props.at)) || 0), 0);
  }

  /** Does a question an agent put to the user here wait for them: open, and asked after they last wrote (if they wrote since, they may have answered in their own words)? */
  private asking(wsId: string): boolean {
    const posts = this.d.store.index.query('posts', { scope: `workspaces/${wsId}` }, 500);
    const last = posts.filter((p) => p.props.author === 'user').reduce((m, p) => (String(p.props.at) > m ? String(p.props.at) : m), '');
    return posts.some((p) => {
      const card = p.props.card as { kind?: string; data?: { status?: string } } | undefined;
      return card?.kind === 'question' && card.data?.status === 'open' && String(p.props.at) > last;
    });
  }

  /** How many times the keeper woke the PM for an item. */
  private nudged(wsId: string, key: string): number {
    return Math.min(this.nudges.get(`${wsId}|${key}`)?.count ?? 0, NUDGE_MAX);
  }

  /** The user asks the PM to pick up something that stalled. */
  async pickUp(wsId: string, text: string): Promise<string> {
    const out = await this.send(wsId, `This looks stalled: ${text}. Pick it up: hand it to whoever has it (or do it yourself), and tell me in a line what happens next.`, undefined, []);
    return out.session;
  }

  teams(wsId: string): Entity[] {
    return this.d.store.index.query('teams', { workspace: wsId }, 100);
  }

  /** A vertical's team: made the first time one of its members is added. */
  private teamFor(wsId: string, vertical: string, name?: string): Entity {
    const had = this.d.store.index.query('teams', { workspace: wsId, vertical }, 1)[0];
    if (had) return had;
    if (!this.state(wsId).verticals.some((v) => v === vertical)) this.setVerticals(wsId, [...this.state(wsId).verticals, vertical]);
    return this.d.store.write('teams', newId(), { name: name?.trim() || `${vertical} team`, workspace: wsId, vertical }, null, DAEMON);
  }

  /** What an agent in the workspace is told before the user's words: who it is there, the phase, the Brief, the team, the verticals, the recent thread. */
  context(wsId: string, profile: string): string {
    const w = this.ws(wsId);
    const scopes = this.d.scopes();
    const scope = `workspaces/${wsId}`;
    const pm = this.pmOf(wsId);
    const isPm = pm?.id === profile;
    const nameOf = (a: Entity) => String(this.d.store.index.get('agent_profiles', String(a.props.profile))?.props.name ?? a.props.profile);
    const team = [
      ...scopes.assignmentsOf(scope).map((a) => `- ${nameOf(a)} (${a.props.role})`),
      ...this.teams(wsId).flatMap((t) => [`- ${t.props.name} (the ${t.props.vertical} vertical, teams/${t.id}):`, ...scopes.assignmentsOf(`teams/${t.id}`).map((a) => `  - ${nameOf(a)} (${a.props.role === 'lead' ? 'team lead' : a.props.role})`)]),
    ];
    const verticals = (w.props.verticals as string[] | undefined) ?? [];
    const recent = this.d.store.index
      .query('posts', { scope }, 500)
      .sort((a, b) => String(a.props.at).localeCompare(String(b.props.at)))
      .slice(-16)
      .map((p) => `- ${p.props.authorName}: ${String(p.props.text ?? p.props.summary ?? '').replace(/\s+/g, ' ').slice(0, 300)}`);
    // what the user said lately, in full: the details and decisions they gave (an address, a yes) outlive the short thread above
    const said = this.d.store.index
      .query('posts', { scope }, 500)
      .filter((p) => p.props.author === 'user')
      .sort((a, b) => String(a.props.at).localeCompare(String(b.props.at)))
      .slice(-12)
      .map((p) => `- (${String(p.props.at).slice(0, 16).replace('T', ' ')}) ${String(p.props.text ?? p.props.summary ?? '').replace(/\s+/g, ' ').slice(0, 1200)}`);
    const brief = this.brief(wsId).trim();
    const phase = this.phaseOf(w);
    // reports that came in while all that was left waited on the user: handed over now, once
    const held = isPm ? scopes.peekHeld(profile, scope) : [];
    const from = phase !== 'active' && typeof w.props.startedFrom === 'string' ? `What the user already settled before this workspace started (from their talk with the main agent; build on it, do not ask it again):\n${w.props.startedFrom.slice(0, 8000)}` : '';
    return [
      `Workspace: ${w.props.name}${w.props.description ? ` — ${w.props.description}` : ''}`,
      typeof w.props.folder === 'string' ? `Its folder: ${w.props.folder} (you work in it)` : 'It has no folder yet.',
      isPm ? (phase === 'kickoff' ? KICKOFF : phase === 'discovery' ? DISCOVERY : ACTIVE) : `You are on this workspace's team; ${pm ? `${pm.props.name} is its PM` : 'it has no PM'}. Phase: ${phase}.`,
      from,
      `The Brief:\n${brief ? brief.slice(0, 12_000) : '(empty so far)'}`,
      `Verticals: ${verticals.length ? verticals.join(', ') : 'none yet'}`,
      `Team:\n${team.length ? team.join('\n') : '- nobody yet'}`,
      recent.length ? `Recent in this workspace:\n${recent.join('\n')}` : '',
      said.length ? `What the user told you lately, in their words (decisions and details they gave: act on them, never ask for them again):\n${said.join('\n')}` : '',
      held.length ? `Reports that came in while the work waited on the user (you were not woken for them):\n${held.map((r) => `- ${r}`).join('\n')}` : '',
      isPm && phase === 'active' ? this.standing(wsId) : '',
    ]
      .filter(Boolean)
      .join('\n\n');
  }

  /**
   * Where the work stands, from the store (no model call): what a PM starting afresh needs to pick up where its last
   * conversation left off: the phases under way, the cards not done with who has them, and the changes in review.
   */
  standing(wsId: string): string {
    const scopes = this.d.scopes();
    const nameOf = (id: unknown) => String(this.d.store.index.get('agent_profiles', String(id))?.props.name ?? id);
    const phases = this.d.store.schema('phases') ? this.d.store.index.query('phases', { workspace: wsId }, 200).filter((p) => ['ready', 'active', 'review'].includes(String(p.props.status))) : [];
    const cards = this.d.store.schema('cards') ? this.d.store.index.query('cards', { workspace: wsId }, 1000).filter((c) => c.props.lane !== 'done' && c.props.lane !== 'backlog') : [];
    const changes = this.d.store.schema('changesets') ? this.d.store.index.query('changesets', { workspace: `workspaces/${wsId}` }, 500) : [];
    const csOf = (card: string) => changes.find((c) => c.props.scope === `cards/${card}` && !['applied', 'rejected', 'reverted'].includes(String(c.props.status)));
    const lines = cards
      .sort((a, b) => String(a.props.lane).localeCompare(String(b.props.lane)) || Number(a.props.order ?? 0) - Number(b.props.order ?? 0))
      .slice(0, 40)
      .map((c) => {
        const who = scopes.assignmentsOf(`cards/${c.id}`).filter((a) => a.props.role === 'worker').map((a) => nameOf(a.props.profile));
        const cs = csOf(c.id);
        return `- cards/${c.id} [${c.props.lane}${c.props.size ? `, ${c.props.size}` : ''}] ${String(c.props.title).slice(0, 90)}${who.length ? ` — ${who.join(', ')}` : ' — nobody yet'}${cs ? ` (change v${cs.props.version}: ${cs.props.status})` : ''}`;
      });
    if (!phases.length && !lines.length) return '';
    return [
      'Where the work stands now (from the board):',
      ...phases.map((p) => `- Phase ${p.props.name}: ${p.props.status}`),
      ...(lines.length ? lines : ['- No open cards.']),
      cards.length > 40 ? `- …and ${cards.length - 40} more cards` : '',
    ]
      .filter(Boolean)
      .join('\n');
  }

  /**
   * What an agent carrying on its last conversation here is told instead of `context`: what was posted since (before
   * `upto`, the user's own message), reports held for it, the phase now, and the Brief if it changed.
   */
  since(wsId: string, profile: string, since: string, upto = new Date().toISOString()): string {
    const w = this.ws(wsId);
    const scope = `workspaces/${wsId}`;
    const isPm = this.pmOf(wsId)?.id === profile;
    const posts = this.d.store.index
      .query('posts', { scope }, 500)
      .filter((p) => String(p.props.at) > since && String(p.props.at) < upto)
      // not its own posts (it wrote them), nor reports' lines: those reach it again as what it was woken for
      .filter((p) => p.props.author !== `agent:${profile}` && !(p.props.kind === 'line' && p.props.session && String(p.props.author).startsWith('agent:')))
      .sort((a, b) => String(a.props.at).localeCompare(String(b.props.at)))
      .slice(-20)
      .map((p) => `- ${p.props.authorName}: ${String(p.props.text ?? p.props.summary ?? '').replace(/\s+/g, ' ').slice(0, p.props.author === 'user' ? 1200 : 200)}`);
    const held = isPm ? this.d.scopes().peekHeld(profile, scope) : [];
    const phase = this.phaseOf(w);
    const b = this.briefOf(wsId);
    const brief = b.changedAt && b.changedAt > since ? `The Brief changed since; it now reads:\n${b.text.slice(0, 12_000)}` : '';
    return [
      `(Drydock: you are carrying on your last conversation in ${w.props.name}. What happened since your last turn follows; act on it as before.)`,
      // the phase's instructions are in the conversation already: again only when the phase changed since (each wake used to re-send 4.5k characters)
      isPm && typeof w.props.phaseAt === 'string' && w.props.phaseAt > since ? `Phase now: ${phase}. ${phase === 'kickoff' ? KICKOFF : phase === 'discovery' ? DISCOVERY : ACTIVE}` : `Phase now: ${phase}.`,
      brief,
      posts.length ? `Posted in this workspace since:\n${posts.join('\n')}` : 'Nothing was posted in this workspace since.',
      held.length ? `Reports that came in while the work waited on the user (you were not woken for them):\n${held.map((r) => `- ${r}`).join('\n')}` : '',
    ]
      .filter(Boolean)
      .join('\n\n');
  }

  private cwdOf(w: Entity): string | null {
    return typeof w.props.folder === 'string' && existsSync(w.props.folder) ? w.props.folder : null;
  }

  /** The user says something in a workspace (or a scope inside it, an idea): to its PM unless they name another agent. */
  async send(wsId: string, text: string, to: string | undefined, attachments: string[], scope = `workspaces/${wsId}`): Promise<{ post: string; session: string }> {
    const w = this.ws(wsId);
    const profile = to ? (this.d.store.index.get('agent_profiles', to) ?? this.d.store.index.list('agent_profiles', 10_000, 0).find((p) => String(p.props.name).toLowerCase() === to.toLowerCase())) : this.ensure(wsId);
    if (!profile) throw new PmError(`no agent ${to}`, 'not-found');
    const isPm = profile.props.pm === wsId;
    // reports held for the PM are in what it is told now (context or since): handed over once
    const handed = () => isPm && this.d.scopes().takeHeld(profile.id, `workspaces/${wsId}`);
    const out = await this.d.home().converse({ scope, profile: profile.id, context: this.context(wsId, profile.id), text, attachments, cwd: this.cwdOf(w), ...(isPm ? { role: 'lead' } : {}), ...(scope === `workspaces/${wsId}` ? { resume: (since: string, upto: string) => this.since(wsId, profile.id, since, upto) } : {}) });
    handed();
    return { post: out.post!, session: out.session };
  }

  /** The PM speaks first: it opens the first phase, or picks up after the Brief is approved. */
  async prompt(wsId: string, words: string, title: string): Promise<string> {
    const w = this.ws(wsId);
    const pm = this.ensure(wsId);
    const { session } = await this.d.home().converse({ scope: `workspaces/${wsId}`, profile: pm.id, context: `${this.context(wsId, pm.id)}\n\n${words}`, text: null, cwd: this.cwdOf(w), role: 'lead', title, resume: (since, upto) => `${this.since(wsId, pm.id, since, upto)}\n\n${words}` });
    this.d.scopes().takeHeld(pm.id, `workspaces/${wsId}`);
    return session;
  }

  /** A package asks for the PM in a conversation beside a page in its workspace (an idea): it runs there with `words`. */
  async nudge(wsId: string, scope: string, words: string, title: string): Promise<string> {
    const w = this.ws(wsId);
    const pm = this.ensure(wsId);
    return (await this.d.home().converse({ scope, profile: pm.id, context: `${this.context(wsId, pm.id)}\n\n${words}`, text: null, cwd: this.cwdOf(w), role: 'lead', title })).session;
  }

  begin(wsId: string): Promise<string> {
    const phase = this.phaseOf(this.ws(wsId));
    return this.prompt(
      wsId,
      phase === 'discovery'
        ? 'The user just opened this workspace. Start Discovery now: read the folder as above, then write the Brief, and tell the user in a few lines what you found and your first questions.'
        : this.ws(wsId).props.startedFrom
          ? 'The user just started this workspace from a talk with the main agent. Start the Kickoff: write a first Brief from what they already settled (above), say who you are in one line, then ask your first two or three questions about what is still missing.'
          : 'The user just started this workspace. Start the Kickoff: say who you are in one line, then ask your first two or three questions.',
      phase === 'discovery' ? 'Discovery' : 'Kickoff',
    );
  }

  // ── what the PM does through its tools ──

  /** The workspace whose PM is calling. */
  private mine(caller: Caller): { ws: Entity; pm: Entity; session: Entity } {
    const m = caller.kind === 'agent' ? /^session:(.+)$/.exec(caller.id) : null;
    const session = m ? this.d.store.index.get('sessions', m[1]) : null;
    const pm = session?.props.profile ? this.d.store.index.get('agent_profiles', String(session.props.profile)) : null;
    if (!session || !pm || typeof pm.props.pm !== 'string') throw new PmError('only a workspace’s PM does this', 'forbidden');
    return { ws: this.ws(String(pm.props.pm)), pm, session };
  }

  private postAs(c: { ws: Entity; pm: Entity; session: Entity }, post: { summary: string; card: { kind: string; data: unknown }; text?: string; detail?: string }): string {
    return this.d.home().post(`workspaces/${c.ws.id}`, { author: `agent:${c.pm.id}`, authorName: String(c.pm.props.name), kind: 'card', summary: post.summary, ...(post.detail ? { detail: post.detail } : {}), card: { package: null, kind: post.card.kind, data: post.card.data }, session: c.session.id });
  }

  writeBrief(caller: Caller, text: string): void {
    const c = this.mine(caller);
    this.setBrief(c.ws.id, text, caller);
  }

  submitBrief(caller: Caller, summary: string): string {
    const c = this.mine(caller);
    if (!this.brief(c.ws.id).trim()) throw new PmError('write the Brief first (write_brief)');
    if (this.phaseOf(c.ws) === 'active') throw new PmError('the Brief is approved already; keep it current with write_brief');
    const post = this.postAs(c, { summary: `The Brief for ${c.ws.props.name} is ready for your approval${summary ? `: ${summary}` : ''}`, card: { kind: 'brief', data: { workspace: c.ws.id, summary } } });
    this.briefChanged(c.ws.id, 'submitted', caller);
    return post;
  }

  async approveBrief(wsId: string): Promise<WorkspaceState> {
    const w = this.ws(wsId);
    if (!this.brief(wsId).trim()) throw new PmError('there is no Brief to approve yet', 'conflict');
    if (this.phaseOf(w) !== 'active') {
      this.d.store.write('workspaces', wsId, { ...w.props, phase: 'active', phaseAt: new Date().toISOString() }, null, { kind: 'user' });
      this.d.home().post(`workspaces/${wsId}`, { author: 'user', authorName: 'You', kind: 'line', text: 'Approved the Brief' });
      this.briefChanged(wsId, 'approved', { kind: 'user' });
      const proposed = this.d.store.index.query('posts', { scope: `workspaces/${wsId}` }, 500).some((p) => (p.props.card as { kind?: string } | undefined)?.kind === 'team');
      await this.prompt(wsId, `The user approved the Brief. ${proposed ? 'You have proposed the team already.' : 'Now propose the first team for it with `propose_members` (a few members, each with its role and why), and the verticals you see with `propose_vertical`.'} Then say in a line or two that the project is mapped and you are ready for tasks. Start no work (no spec, plan, card or delegate) until the user or the main agent asks for something.`, proposed ? 'Ready for tasks' : 'Proposes the team').catch((e) => this.d.log('the PM could not be woken', { workspace: wsId, error: String(e) }));
    }
    return this.state(wsId);
  }

  proposeMembers(caller: Caller, proposed: ProposedMember[], why: string): string {
    const c = this.mine(caller);
    const members = proposed.map((m) => ({ ...m, name: roleName(m.name, [String(c.ws.props.name)]), level: m.level ?? levelOf(`${m.name} ${m.role}`) }));
    if (members.some((m) => m.role === 'lead')) throw new PmError('you are the workspace’s lead; a team lead belongs to a vertical’s team (propose_team)');
    const scopes = this.d.scopes();
    const team = scopes.assignmentsOf(`workspaces/${c.ws.id}`);
    const above = (m: ProposedMember) => {
      if (m.role !== 'worker') return String(c.pm.props.name);
      // as the hierarchy has it: a senior before a reviewer
      const senior = members.find((x) => x.role === 'senior') ?? members.find((x) => x.role === 'reviewer') ?? null;
      const there = team.find((a) => a.props.role === 'senior') ?? team.find((a) => a.props.role === 'reviewer');
      return senior ? senior.name : there ? String(this.d.store.index.get('agent_profiles', String(there.props.profile))?.props.name) : String(c.pm.props.name);
    };
    const cards: MemberCard[] = members.map((m) => ({ ...m, status: 'proposed', reportsTo: above(m) }));
    return this.postAs(c, { summary: `${c.pm.props.name} proposes ${members.length === 1 ? 'a member' : `${members.length} members`} for the team: ${members.map((m) => `${m.name} (${m.role})`).join(', ')}`, card: { kind: 'team', data: { workspace: c.ws.id, why, members: cards } } });
  }

  /** A team of its own for a vertical: a team lead (role lead) under the PM, and its members under the lead. */
  proposeTeam(caller: Caller, vertical: string, name: string | undefined, proposed: ProposedMember[], why: string): string {
    const c = this.mine(caller);
    const members = proposed.map((m) => ({ ...m, name: roleName(m.name, [String(c.ws.props.name)]), level: m.level ?? levelOf(`${m.name} ${m.role}`) }));
    const v = vertical.trim();
    const leads = members.filter((m) => m.role === 'lead');
    const had = this.d.store.index.query('teams', { workspace: c.ws.id, vertical: v }, 1)[0];
    const lead = had ? this.d.scopes().assignmentsOf(`teams/${had.id}`).find((a) => a.props.role === 'lead') : undefined;
    if (leads.length > 1) throw new PmError('a team has one lead');
    if (!leads.length && !lead) throw new PmError(`the ${v} team needs a team lead: one member with role lead`);
    const leadName = leads[0]?.name ?? String(this.d.store.index.get('agent_profiles', String(lead!.props.profile))?.props.name);
    const senior = members.find((x) => x.role === 'senior') ?? members.find((x) => x.role === 'reviewer');
    const above = (m: ProposedMember) => (m.role === 'lead' ? String(c.pm.props.name) : m.role === 'worker' && senior ? senior.name : leadName);
    const team = name?.trim() || String(had?.props.name ?? `${v} team`);
    const cards: MemberCard[] = members.map((m) => ({ ...m, status: 'proposed', reportsTo: above(m) }));
    return this.postAs(c, { summary: `${c.pm.props.name} proposes a team for the ${v} vertical (${team}): ${members.map((m) => `${m.name} (${m.role === 'lead' ? 'team lead' : m.role})`).join(', ')}`, card: { kind: 'team', data: { workspace: c.ws.id, vertical: v, team, why, members: cards } } });
  }

  /** Add (or turn down) one proposed member, or every one still proposed. */
  decideMember(postId: string, index: number | undefined, add: boolean): { members: { name: string; status: string; agent?: string }[] } {
    const post = this.d.store.index.get('posts', postId);
    const card = post?.props.card as { kind?: string; data?: { workspace: string; vertical?: string; team?: string; members: MemberCard[] } } | undefined;
    if (!post || card?.kind !== 'team' || !card.data) throw new PmError('that is not a team card', 'not-found');
    const wsId = card.data.workspace;
    const members = card.data.members.map((m) => ({ ...m }));
    const which = index === undefined ? members.map((_, i) => i).filter((i) => members[i].status === 'proposed') : [index];
    if (index !== undefined && !members[index]) throw new PmError('there is no such member on the card', 'not-found');
    const profiles = this.d.profiles();
    const done: string[] = [];
    // a vertical's team is its own scope under the workspace; its lead first, so the others report to it
    if (card.data.vertical) which.sort((a, b) => Number(members[b].role === 'lead') - Number(members[a].role === 'lead'));
    const scopeOf = () => (card.data!.vertical ? `teams/${this.teamFor(wsId, card.data!.vertical, card.data!.team).id}` : `workspaces/${wsId}`);
    for (const i of which) {
      const m = members[i];
      if (m.status !== 'proposed') continue;
      if (!add) {
        m.status = 'declined';
        continue;
      }
      const all = this.d.store.index.list('agent_profiles', 10_000, 0);
      let agent = m.reuse ? (all.find((p) => p.id === m.reuse) ?? all.find((p) => String(p.props.name).toLowerCase() === m.reuse!.toLowerCase())) : undefined;
      // one agent per role, shared by every workspace that needs it (never a PM or the main agent)
      const role = roleName(m.name, [String(this.ws(wsId).props.name)]);
      agent ??= all.find((p) => !p.props.pm && !p.props.main && String(p.props.name).toLowerCase() === role.toLowerCase());
      if (!agent) {
        const skill = m.skill ? this.d.store.index.list('skills', 10_000, 0).find((s) => s.id === m.skill || String(s.props.name).toLowerCase() === m.skill!.toLowerCase()) : undefined;
        const taken = new Set(all.map((p) => String(p.props.name).toLowerCase()));
        let name = role;
        for (let n = 2; taken.has(name.toLowerCase()); n++) name = `${role.slice(0, 36)} ${n}`;
        agent = profiles.save({ name, soul: m.soul, engine: null, model: null, level: m.level ?? levelOf(`${m.name} ${m.role}`), autonomy: 'ask', skill: skill?.id ?? null, folder: null, budget: 1500, approval: 'approve' });
      }
      if (m.role === 'lead' && !card.data.vertical) throw new PmError('a team lead belongs to a vertical’s team');
      this.d.scopes().assign(scopeOf(), agent.id, m.role);
      m.status = 'added';
      m.agent = agent.id;
      done.push(`${agent.props.name} (${m.role === 'lead' ? 'team lead' : m.role})`);
    }
    this.d.store.write('posts', post.id, { ...post.props, card: { ...card, data: { ...card.data, members } } }, null, DAEMON);
    const declined = which.filter((i) => members[i].status === 'declined').map((i) => members[i].name);
    if (done.length || declined.length) this.tellPm(wsId, `The user ${[done.length ? `added to ${card.data.vertical ? `the ${card.data.vertical} team` : 'the team'}: ${done.join(', ')}` : '', declined.length ? `turned down: ${declined.join(', ')}` : ''].filter(Boolean).join('; ')}${members.some((m) => m.status === 'proposed') ? '' : '. Every proposed member is decided'}. Carry on with what you were asked for, if anything; start no new work.`);
    if (done.length) this.d.home().post(`workspaces/${wsId}`, { author: 'user', authorName: 'You', kind: 'line', text: `Added to ${card.data.vertical ? `the ${card.data.team ?? `${card.data.vertical} team`}` : 'the team'}: ${done.join(', ')}` });
    return { members: members.map((m) => ({ name: m.name, status: m.status, ...(m.agent ? { agent: m.agent } : {}) })) };
  }

  /**
   * Before 4 Dec 2026 each workspace's team had agents of its own ("Meal Finder
   * architect"). Agents are shared now: those of one role (the name without a
   * workspace's in front) become one agent, named for the role, keeping one
   * that has that name already, else the oldest. Only agents on a workspace's
   * team, never a PM or the main agent. Run on start; a second run finds
   * nothing to do.
   */
  shareAgents(): void {
    const scopes = this.d.scopes();
    const names = new Map(this.d.store.index.list('workspaces', 10_000, 0).map((w) => [w.id, String(w.props.name)]));
    const all = this.d.store.index.list('agent_profiles', 10_000, 0);
    const groups = new Map<string, { p: Entity; ws: string[]; role: string }[]>();
    for (const p of all) {
      if (p.props.pm || p.props.main) continue;
      const ws = new Set<string>();
      for (const a of this.d.store.index.query('assignments', { profile: p.id }, 10_000)) {
        try {
          const w = scopes.workspaceOf(String(a.props.scope));
          if (w && names.has(w)) ws.add(w);
        } catch {}
      }
      if (!ws.size) continue;
      const role = roleName(String(p.props.name), [...ws].map((w) => names.get(w)!));
      groups.set(role.toLowerCase(), [...(groups.get(role.toLowerCase()) ?? []), { p, ws: [...ws], role }]);
    }
    for (const g of groups.values()) {
      const named = g.find((x) => String(x.p.props.name) === x.role);
      if (g.length === 1 && named) continue;
      const role = named?.role ?? g[0].role;
      // a name the user gave an agent on no team stays theirs
      const free = !all.some((p) => String(p.props.name).toLowerCase() === role.toLowerCase() && !g.some((x) => x.p.id === p.id));
      if (g.length === 1 && !free) continue;
      const into = named ?? [...g].sort((a, b) => a.p.id.localeCompare(b.p.id))[0];
      // what a workspace's own agent remembered was about that workspace
      const facts = new Map(g.filter((x) => x !== named && x.ws.length === 1).map((x) => [x.p.id, x.ws[0]]));
      const name = named || free ? role : String(into.p.props.name);
      this.d.log('one agent for a role across workspaces', { name, into: into.p.id, from: g.filter((x) => x !== into).map((x) => `${x.p.props.name} (${x.p.id})`) });
      this.d.profiles().merge(into.p.id, g.filter((x) => x !== into).map((x) => x.p.id), name, facts);
    }
  }

  /**
   * Before 4 Dec 2026 agents had no level, and one the PM proposed carried the
   * engine and model it named. Each agent with no level gets one from its role
   * (its name and its places on teams). One made from a PM's team card (added
   * there, and made after the card was posted, so not one reused) whose engine
   * and model are still the card's runs by level now: they are cleared. Any
   * other's engine and model were the user's, and stay as its override. A
   * second run finds every agent with a level, and nothing to do.
   */
  giveLevels(): void {
    const todo = this.d.store.index.list('agent_profiles', 10_000, 0).filter((p) => !p.props.level);
    if (!todo.length) return;
    // which agent each team card made, with the engine and model it proposed
    const made = new Map<string, { post: string; engine: unknown; model: unknown }>();
    for (const post of this.d.store.index.list('posts', 1_000_000, 0)) {
      const card = post.props.card as { kind?: string; data?: { members?: (Partial<MemberCard> & { engine?: string; model?: string })[] } } | undefined;
      if (card?.kind !== 'team') continue;
      for (const m of card.data?.members ?? []) if (m.status === 'added' && m.agent) made.set(m.agent, { post: post.id, engine: m.engine ?? null, model: m.model ?? null });
    }
    for (const p of todo) {
      const roles = this.d.store.index.query('assignments', { profile: p.id }, 10_000).map((a) => String(a.props.role));
      const c = made.get(p.id);
      const byLevel = !!c && p.id > c.post && (p.props.engine ?? null) === c.engine && (p.props.model ?? null) === c.model;
      const { engine, model, ...rest } = p.props;
      this.d.log('an agent gets its level', { agent: p.id, name: p.props.name, ...(byLevel && (engine || model) ? { cleared: { engine, model } } : {}) });
      this.d.store.write('agent_profiles', p.id, { ...(byLevel ? rest : p.props), level: levelOf(`${p.props.name} ${roles.join(' ')}`) }, null, DAEMON);
    }
  }

  // ── verticals ──

  proposeVertical(caller: Caller, name: string, why: string): string {
    const c = this.mine(caller);
    const has = ((c.ws.props.verticals as string[] | undefined) ?? []).some((v) => v.toLowerCase() === name.trim().toLowerCase());
    if (has) throw new PmError(`${name} is a vertical already`, 'conflict');
    return this.postAs(c, { summary: `${c.pm.props.name} proposes a new part of the project, “${name.trim()}”, with its own team. Add it?`, ...(why ? { detail: why } : {}), card: { kind: 'vertical', data: { workspace: c.ws.id, name: name.trim(), why, status: 'proposed' } } });
  }

  decideVertical(postId: string, add: boolean): { verticals: string[] } {
    const post = this.d.store.index.get('posts', postId);
    const card = post?.props.card as { kind?: string; data?: { workspace: string; name: string; status: string } } | undefined;
    if (!post || card?.kind !== 'vertical' || !card.data) throw new PmError('that is not a vertical card', 'not-found');
    const wsId = card.data.workspace;
    if (card.data.status === 'proposed') {
      this.d.store.write('posts', post.id, { ...post.props, card: { ...card, data: { ...card.data, status: add ? 'added' : 'declined' } } }, null, DAEMON);
      if (add) {
        this.setVerticals(wsId, [...this.state(wsId).verticals, card.data.name]);
        this.d.home().post(`workspaces/${wsId}`, { author: 'user', authorName: 'You', kind: 'line', text: `Added the vertical ${card.data.name}` });
      }
      this.tellPm(wsId, `The user ${add ? 'added' : 'turned down'} the vertical ${card.data.name}. Carry on with what you were asked for, if anything; start no new work.`);
    }
    return { verticals: this.state(wsId).verticals };
  }

  setVerticals(wsId: string, verticals: string[]): { verticals: string[] } {
    const w = this.ws(wsId);
    const seen = new Set<string>();
    const clean = verticals.map((v) => v.trim()).filter((v) => v && !seen.has(v.toLowerCase()) && seen.add(v.toLowerCase()));
    this.d.store.write('workspaces', wsId, { ...w.props, verticals: clean }, null, { kind: 'user' });
    return { verticals: clean };
  }

  // ── access the sandbox refused ──

  /**
   * An agent asks the user for what its sandbox refused: a folder to write
   * outside its own, or a site to reach. It goes on a card in the workspace's
   * Chat; nothing changes until the user allows it there.
   */
  requestAccess(caller: Caller, ask: { folder?: string; domain?: string; why: string; say?: string }): { post: string | null; note: string } {
    const m = caller.kind === 'agent' ? /^session:(.+)$/.exec(caller.id) : null;
    const session = m ? this.d.store.index.get('sessions', m[1]) : null;
    const agent = session?.props.profile ? this.d.store.index.get('agent_profiles', String(session.props.profile)) : null;
    const wsId = session && typeof session.props.scope === 'string' ? this.d.scopes().workspaceOf(session.props.scope) : null;
    if (!session || !agent || !wsId) throw new PmError('only an agent working in a workspace asks for access', 'forbidden');
    const w = this.ws(wsId);
    if (!ask.folder === !ask.domain) throw new PmError('ask for one thing: a folder, or a domain');
    const why = ask.why.trim();
    if (!why) throw new PmError('say why: what you were doing when the sandbox refused it');
    let folder: string | null = null;
    let domain: string | null = null;
    const list = (k: string) => ((w.props[k] as string[] | undefined) ?? []);
    if (ask.folder) {
      const given = ask.folder.trim().replace(/^~(?=$|\/)/, homedir());
      if (!isAbsolute(given)) throw new PmError('give the folder’s full path');
      folder = resolve(given);
      const why = privateFolder(folder);
      if (why) throw new PmError(`${folder} is ${why}: Drydock does not ask the user for it. Work around it, or tell the user in Chat what you need and why.`, 'forbidden');
      try {
        if (!statSync(folder).isDirectory()) throw new Error();
      } catch {
        throw new PmError(`${folder} is not a folder on this computer: ask for the folder that exists (its parent, if the tool makes it)`);
      }
      if (list('sandboxFolders').some((f) => folder === f || folder!.startsWith(f + sep))) return { post: null, note: `${folder} is allowed already. A folder applies to sessions that start after it was allowed: end your turn and say the work needs a new run.` };
    } else {
      domain = hostOf(ask.domain!);
      if (!domain) throw new PmError(`${ask.domain} is not a domain or an IP address`);
      if (list('sandboxDomains').includes(domain)) return { post: null, note: `${domain} is allowed already: try it again.` };
    }
    const open = this.d.store.index.query('posts', { scope: `workspaces/${wsId}` }, 2000).find((p) => {
      const c = p.props.card as { kind?: string; data?: AccessCard } | undefined;
      return c?.kind === 'access' && c.data?.status === 'asked' && c.data.folder === folder && c.data.domain === domain;
    });
    if (open) return { post: open.id, note: 'You asked for it already; it waits for the user. End your turn: you are told when they decide.' };
    // what it is for, in the user's words: checked to be plain, once sent back (say.ts)
    const say = ask.say?.trim() || null;
    let rough = false;
    if (say) {
      const c = sayCheck.check(session.id, 'say', say, 'why');
      if (!c.ok) throw new PmError(c.message);
      rough = c.rough;
    }
    const what = folder ? `write in ${folder}` : `reach ${domain}`;
    const plain = folder ? `change files in ${basename(folder)}` : `connect to ${domain}`;
    const post = this.d.home().post(`workspaces/${wsId}`, {
      author: `agent:${agent.id}`,
      authorName: String(agent.props.name),
      kind: 'card',
      summary: `${agent.props.name} asks to ${plain}${say ? `: ${say}` : ''}`,
      card: { package: null, kind: 'access', data: { workspace: wsId, folder, domain, why, ...(say ? { say } : {}), ...(rough ? { rough } : {}), status: 'asked', agent: agent.id, scope: String(session.props.scope) } satisfies AccessCard },
      session: session.id,
      attention: 'needs-you',
      detail: `${what}\n${why}`,
    });
    return { post, note: `Asked the user to let this workspace's agents ${what}. End your turn and say what waits on it: ${folder ? 'a folder applies to runs that start after it is allowed, so the work is started again then' : 'a domain works at once once allowed, and you (or the PM) are told'}.` };
  }

  /** The user allows what an agent asked for (it joins the workspace's sandbox list), or refuses it; the PM is told either way. */
  decideAccess(postId: string, allow: boolean, setSandbox: (ws: string, domains: string[], folders: string[]) => void): { status: string } {
    const post = this.d.store.index.get('posts', postId);
    const card = post?.props.card as { kind?: string; data?: AccessCard } | undefined;
    if (!post || card?.kind !== 'access' || !card.data) throw new PmError('that is not an access card', 'not-found');
    const d = card.data;
    if (d.status !== 'asked') return { status: d.status };
    const what = d.folder ? `write in ${d.folder}` : `reach ${d.domain}`;
    if (allow) {
      const w = this.ws(d.workspace);
      const list = (k: string) => ((w.props[k] as string[] | undefined) ?? []);
      setSandbox(d.workspace, d.domain ? [...list('sandboxDomains'), d.domain] : list('sandboxDomains'), d.folder ? [...list('sandboxFolders'), d.folder] : list('sandboxFolders'));
    }
    this.d.store.write('posts', post.id, { ...post.props, card: { ...card, data: { ...d, status: allow ? 'allowed' : 'refused' } } }, null, DAEMON);
    this.d.home().post(`workspaces/${d.workspace}`, { author: 'user', authorName: 'You', kind: 'line', text: `${allow ? 'Allowed' : 'Refused'}: ${post.props.authorName} may ${allow ? '' : 'not '}${what}` });
    // the agent that asked hears it, on the scope it asked from, and carries on (a new run, so a folder applies): not the PM, who only passed it on
    const asker = typeof post.props.session === 'string' ? this.d.store.index.get('sessions', post.props.session) : null;
    const scope = asker && typeof asker.props.scope === 'string' ? asker.props.scope : null;
    const profile = asker && typeof asker.props.profile === 'string' ? asker.props.profile : null;
    if (scope && profile && scope !== `workspaces/${d.workspace}` && this.d.scopes().assignmentsOf(scope).some((a) => a.props.profile === profile))
      this.d.scopes().wake(profile, scope, allow ? `The user allowed you to ${what}. Carry on with the work that needed it.` : `The user refused to let you ${what}. Find another way without it; if there is none, say so in your report.`, true, true);
    else
      this.tellPm(d.workspace, allow
        ? `The user allowed ${post.props.authorName} to ${what} (it is on the workspace's sandbox list now). ${d.folder ? 'A folder applies to runs that start from now: start the work that needed it again (delegate it again, on its card).' : 'A domain works at once: the work that needed it can go on (wake whoever needs it, if it ended its turn).'}`
        : `The user refused to let ${post.props.authorName} ${what}. Find another way, without it, or ask the user in Chat what they would rather do.`);
    return { status: allow ? 'allowed' : 'refused' };
  }
}

/** An agent's ask for what its sandbox refused (requestAccess). */
export interface AccessCard {
  workspace: string;
  folder: string | null;
  domain: string | null;
  /** the technical record: what the agent was doing, what was refused */
  why: string;
  /** what it is for, in plain words (checked; `rough` when it still failed the check) */
  say?: string;
  rough?: boolean;
  status: 'asked' | 'allowed' | 'refused';
  agent: string;
  scope: string;
}

/** What no agent may ask to write: the user's home itself, and where their keys and Drydock's own records are. */
function privateFolder(folder: string): string | null {
  const home = homedir();
  if (folder === '/' || folder === home) return 'the whole computer or your home folder';
  const under = (p: string) => folder === join(home, p) || folder.startsWith(join(home, p) + sep) || join(home, p).startsWith(folder + sep);
  for (const p of ['.ssh', '.gnupg', '.aws', '.config/gh', '.kube', '.docker', '.netrc', 'Library/Keychains', 'Library/Cookies', '.drydock', 'Library/Application Support/Google/Chrome', 'Library/Safari', 'Library/Mail', 'Library/Messages']) if (under(p)) return `where your keys, sign-ins or private records are (~/${p})`;
  return null;
}
