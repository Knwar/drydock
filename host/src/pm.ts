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
import { existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { StatusItem, type ActivityRun, type Caller, type Entity, type MemberCard, type Phase, type ProposedMember, type WorkspaceActivity, type WorkspaceState } from '@drydock/sdk';
import type { Agents } from './agents.js';
import type { HookBus } from './hook-bus.js';
import { newId, writeAtomic } from './files.js';
import type { Home } from './home.js';
import type { Packages } from './packages.js';
import { levelOf, type Profiles } from './profiles.js';
import type { Scopes } from './scopes.js';
import type { Store } from './store.js';

export class PmError extends Error {
  constructor(
    message: string,
    readonly kind: 'invalid' | 'not-found' | 'forbidden' | 'conflict' = 'invalid',
  ) {
    super(message);
  }
}

const DAEMON: Caller = { kind: 'daemon' };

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
After each answer, rewrite the Brief with \`write_brief\` (the whole Brief, in Markdown, with those headings; what is not known yet goes under "Open questions"). When every heading has an answer or an agreed open question, summarise it and ask the user to approve it with \`submit_brief\`. Do not propose a team before the Brief is approved.`;

const DISCOVERY = `Phase: Discovery. This workspace's folder already holds work. Understand it before asking anything. Read, in its folder: the README, the manifest files (package.json, pyproject.toml, Cargo.toml, go.mod, …), the top two levels of folders, and the last 20 commits. Read files and list folders with your file tools, not shell commands (those ask the user each time); the one command to run is \`git log --oneline -20\`. Read no more than about 15 files. Then:
- write the Brief with \`write_brief\` from what you found: what it is, how it is built, what state it is in, and "Open questions" for what the files cannot tell;
- propose the verticals you see (\`propose_vertical\`, one each; see below) and a first team (\`propose_members\`);
- ask the user your open questions with \`ask_user\`, two or three at a time.
When they are answered, ask the user to approve the Brief with \`submit_brief\`.

${VERTICALS}`;

const ACTIVE = `Phase: under way (the Brief is approved). Keep the Brief current with \`write_brief\` when requirements change, and tell the user what changed. As the work grows, propose members (\`propose_members\`) when a role is missing, and a vertical (\`propose_vertical\`) when a new line of work appears (a web app that adds an API and a mobile app has three; a channel that adds film scripts has a new one). Something new that comes up is a new vertical here, never a new workspace: only the user and the main agent start workspaces. A new idea for this workspace that is not settled yet goes on an idea board first if a package offers one (\`ideaboard.start\`; it stays in this workspace; show the user the card it returns with \`show_card\`), and is discussed there before it becomes work. When a vertical has grown enough to need people of its own, propose a team for it with \`propose_team\`: a team lead (role lead) who reports to you, and its members; that vertical's cards then sit under its lead. Put work on the board as cards, each with its vertical (the card's \`vertical\` field), and hand cards to your team with \`delegate\` (an agent, on a card). Pick agents for a card by what they are good at. When a piece of work is bigger than a few cards, plan it with the planning tools packages offer (e.g. plan.propose: phases, what each waits for, and cards sized within plan.settings), and let the user approve the outline.

You drive this workspace: nobody else moves it on. When a step is done (the team is added, a spec reading comes back, a spec or plan is approved, a card lands), start the next one yourself in the same run: start the spec and delegate it to the architect, hand a reading back to its author, propose the plan, hand out the cards. Saying something is handed over is not handing it over: call the tool (\`delegate\`, \`techspec.start\`, \`plan.propose\`) before you say so. Ask the user only what only they can decide (an approval the tools ask for, a choice between real options). A choice goes on a card with \`ask_user\` (the options as its answers), not in prose; then end your turn with one line saying what you need from them. Drydock checks every few minutes for work nobody is on, and wakes you for it.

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
  log: (msg: string, data?: object) => void;
  /** an item with an agent and no run on it for this long has stalled */
  stallMs: number;
  /** the keeper wakes the PM for one stalled item at most this often */
  nudgeGapMs: number;
}

const LIVE = ['starting', 'running', 'waiting'];
/** The keeper wakes the PM for a stalled item this many times, then says it needs the user. */
const NUDGE_MAX = 3;

/** A transcript step in words: what a run is doing now. */
export function stepOf(e: { kind: string; text?: string } | undefined): string | null {
  if (!e) return null;
  if (e.kind === 'thought') return 'Thinking';
  if (e.kind === 'text') return 'Writing its answer';
  if (e.kind !== 'tool' || !e.text) return null;
  const mcp = /^mcp__[^_]+__(.+)$/.exec(e.text);
  if (mcp) return `Using ${mcp[1].replace('_', '.')}`;
  if (/^(Read|Write|Edit|Grep|Glob|ToolSearch|Search|Fetch)\b/.test(e.text)) return e.text.slice(0, 120);
  return `Running ${e.text.replace(/\s+/g, ' ').slice(0, 100)}`;
}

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

  setBrief(wsId: string, text: string): void {
    const w = this.ws(wsId);
    const f = this.briefFile(w);
    mkdirSync(dirname(f), { recursive: true });
    writeAtomic(f, text.endsWith('\n') ? text : `${text}\n`);
    // the workspace changes with it, so whoever shows it hears
    this.d.store.write('workspaces', wsId, { ...w.props, briefAt: new Date().toISOString() }, null, DAEMON);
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

  /** What is going on in a workspace now: who works on what, what waits on the user or on an agent, and what just ran. */
  async activity(wsId: string): Promise<WorkspaceActivity> {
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
          doing = t.pending[0] ? `Asks you: ${t.pending[0].title}` : (stepOf([...t.entries].reverse().find((e) => ['tool', 'text', 'thought'].includes(e.kind))) ?? 'Starting');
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
      if (cards('brief').length) items.push({ text: 'The Brief is ready: read it, and approve it to start the work', waiting: 'you', href: `workspaces/${wsId}/brief`, ...at(cards('brief').at(-1)), source: 'core' });
      else items.push({ text: `${phase === 'discovery' ? 'Discovery' : 'Kickoff'}: answer ${pmName} in Chat; it writes the Brief from what you say`, waiting: 'you', href: `workspaces/${wsId}/chat`, ...at(pm ? posts.filter((p) => p.props.author === `agent:${pm.id}`).sort((x, y) => String(x.props.at).localeCompare(String(y.props.at))).at(-1) : undefined), source: 'core' });
    }
    for (const p of cards('team')) {
      const n = ((p.props.card as { data?: { members?: MemberCard[] } }).data?.members ?? []).filter((m) => m.status === 'proposed').length;
      if (n) items.push({ text: `${n === 1 ? 'A proposed team member waits' : `${n} proposed team members wait`} for you to add or turn down`, waiting: 'you', href: `workspaces/${wsId}/chat/${p.id}`, since: String(p.props.at ?? ''), source: 'core' });
    }
    for (const p of cards('vertical')) {
      const d = (p.props.card as { data?: { name?: string; status?: string } }).data;
      if (d?.status === 'proposed') items.push({ text: `A proposed vertical, ${d.name}, waits for you`, waiting: 'you', href: `workspaces/${wsId}/chat/${p.id}`, since: String(p.props.at ?? ''), source: 'core' });
    }
    // what an agent asked on a card (ask_user) waits on the user until it is answered there, or in words after it
    const lastSaid = posts.filter((p) => p.props.author === 'user' && p.props.kind === 'text').map((p) => String(p.props.at)).sort().at(-1) ?? '';
    const questions = cards('question').filter((p) => (p.props.card as { data?: { status?: string } }).data?.status === 'open' && String(p.props.at) > lastSaid);
    for (const p of questions) {
      const qs = (p.props.card as { data: { questions: { question: string }[] } }).data.questions;
      items.push({ text: `${p.props.authorName} asks you: ${qs[0]?.question ?? 'a question'}${qs.length > 1 ? ` (and ${qs.length - 1} more)` : ''}`, waiting: 'you', href: `workspaces/${wsId}/chat/${p.id}`, since: String(p.props.at), source: 'core' });
    }
    const team = scopes.assignmentsOf(home).filter((a) => a.props.role !== 'lead');
    if (phase === 'active' && pm && !team.length && !cards('team').some((p) => ((p.props.card as { data?: { members?: MemberCard[] } }).data?.members ?? []).length)) {
      const approved = posts.filter((p) => p.props.kind === 'line' && p.props.text === 'Approved the Brief').at(-1);
      items.push({ text: `${pmName} proposes the first team for the approved Brief`, waiting: 'agent', agent: pmName, scope: home, ...(approved ? { since: String(approved.props.at) } : {}), source: 'core' });
    }
    // nothing verifies agents' changes until the workspace has checks: the user sets them up (or saves none, for work that has nothing to run)
    if (phase === 'active' && typeof w.props.folder === 'string' && (w.props.git as { checks?: unknown } | undefined)?.checks === undefined) items.push({ text: 'Choose how agents’ changes are tested: the checks Drydock suggests from the project, or none', waiting: 'you', href: `workspaces/${wsId}/checks`, source: 'core' });
    for (const c of this.d.store.index.query('changesets', { workspace: home }, 500)) {
      const card = scopes.title(String(c.props.scope));
      if (c.props.status === 'ready') items.push({ text: `Changes on “${card}” are ready for your review`, waiting: 'you', href: `pr/${c.id}`, since: new Date(c.updatedAt).toISOString(), source: 'core' });
      else if (c.props.status === 'in_review') items.push({ text: `The reviewer reads the changes on “${card}”`, waiting: 'agent', agent: 'The reviewer', scope: String(c.props.scope), since: new Date(c.updatedAt).toISOString(), source: 'core' });
      else if (c.props.status === 'changes_requested') items.push({ text: `Changes were asked for on “${card}”`, waiting: 'agent', agent: 'Its agent', scope: String(c.props.scope), since: new Date(c.updatedAt).toISOString(), source: 'core' });
    }
    // a permission names the run that asks: the shell answers it in its permission tray
    for (const r of working.filter((r) => r.status === 'waiting')) {
      const s = sessions.find((x) => x.id === r.session);
      items.push({ text: `${r.agent} asks your permission: ${r.doing?.replace(/^Asks you: /, '') ?? 'a tool'}`, waiting: 'you', href: `agents/${r.session}`, ...(s ? { since: new Date(s.updatedAt).toISOString() } : {}), source: 'core' });
    }

    // and what packages know (a spec with its architect, a plan to approve)
    let all = items;
    const out = await this.d.bus.filter('workspace.status', { workspace: wsId, items });
    if ('value' in out) all = (out.value.items as unknown[]).flatMap((i) => {
      const ok = StatusItem.safeParse(i);
      return ok.success ? [ok.data] : [];
    });
    // whoever spoke last in Chat is waited on: the PM's question (or "Decision for you") waits on you, whatever else does, unless it is answering already;
    // with nothing under way and nothing waiting, the PM decides the next step
    if (phase === 'active' && pm) {
      const said = posts.filter((p) => p.props.kind !== 'line' || p.props.author === 'user').sort((x, y) => String(x.props.at).localeCompare(String(y.props.at))).at(-1);
      const text = String(said?.props.text ?? '');
      const asked = !questions.length && said && String(said.props.author) === `agent:${pm.id}` && !working.some((r) => r.scope === home) && (/\?\s*$|\?\s*\n|\?[*_]*\s*$/m.test(text) || /\b(decision for you|your decision)\b/i.test(text));
      if (asked) all = [...all, { text: `${pmName} asked you something in Chat and waits for your answer`, waiting: 'you', href: `workspaces/${wsId}/chat`, since: String(said!.props.at), source: 'core' }];
      else if (!all.length && !working.length) all = [...all, { text: `Nothing is under way: ${pmName} decides the next step from the Brief`, waiting: 'agent', agent: pmName, scope: home, ...(said ? { since: String(said.props.at) } : {}), source: 'core' }];
    }
    const busy = (scope: string) => working.some((r) => r.scope === scope || inside(r.scope) && scopes.chain(r.scope).includes(scope)) || working.some((r) => r.scope === home && r.agent === pmName);
    return {
      working,
      items: all.map((i) => ({ ...i, nudged: this.nudged(wsId, i.text), stalled: i.waiting === 'agent' && !!i.scope && !busy(i.scope) && (!i.since || Date.now() - Date.parse(i.since) > this.d.stallMs) })),
      recent,
    };
  }

  /** The PM is told what the user decided; a few decisions in a row reach it as one wake. */
  private tellPm(wsId: string, reason: string): void {
    const pm = this.pmOf(wsId);
    if (pm) this.d.scopes().wake(pm.id, `workspaces/${wsId}`, reason, false);
  }

  // ── keeping workspaces moving ──

  private nudges = new Map<string, { count: number; at: number }>();

  /**
   * The keeper, every minute: in each workspace under way, work an agent has
   * and nobody is on (stalled) wakes the PM for it, at most every nudgeGapMs
   * and NUDGE_MAX times; past that, the thread says it needs the user.
   */
  async keep(): Promise<void> {
    for (const w of this.d.store.index.query('workspaces', { status: 'active' }, 500)) {
      const pm = this.pmOf(w.id);
      if (!pm || this.phaseOf(w) !== 'active') continue;
      let a: WorkspaceActivity;
      try {
        a = await this.activity(w.id);
      } catch (e) {
        this.d.log('keeper: no activity', { workspace: w.id, error: String(e) });
        continue;
      }
      if (a.working.length) continue;
      // a question to the user is open: what is stuck waits on their answer, and waking the PM only has it ask again
      if (this.asking(w.id)) continue;
      for (const i of a.items.filter((x) => x.stalled)) {
        const key = `${w.id}|${i.text}`;
        const n = this.nudges.get(key) ?? { count: 0, at: 0 };
        if (Date.now() - n.at < this.d.nudgeGapMs) continue;
        if (n.count >= NUDGE_MAX) {
          if (n.count === NUDGE_MAX) {
            this.d.home().post(`workspaces/${w.id}`, { author: 'daemon', authorName: 'Drydock', kind: 'line', text: `Drydock woke ${pm.props.name} ${NUDGE_MAX} times for “${i.text}”, and it has not moved: it needs you. Tell ${pm.props.name} in Chat what to do with it.` });
            this.nudges.set(key, { count: n.count + 1, at: Date.now() });
          }
          continue;
        }
        this.nudges.set(key, { count: n.count + 1, at: Date.now() });
        this.d.scopes().wake(pm.id, `workspaces/${w.id}`, `Stalled: ${i.text}${i.since ? ` (nobody has worked on it since ${i.since})` : ''}. Move it on now: hand it to whoever has it with delegate, or do it yourself.`, true);
      }
    }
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
  private nudged(wsId: string, text: string): number {
    return Math.min(this.nudges.get(`${wsId}|${text}`)?.count ?? 0, NUDGE_MAX);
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
    const out = await this.d.home().converse({ scope, profile: profile.id, context: this.context(wsId, profile.id), text, attachments, cwd: this.cwdOf(w), ...(isPm ? { role: 'lead' } : {}) });
    return { post: out.post!, session: out.session };
  }

  /** The PM speaks first: it opens the first phase, or picks up after the Brief is approved. */
  async prompt(wsId: string, words: string, title: string): Promise<string> {
    const w = this.ws(wsId);
    const pm = this.ensure(wsId);
    const { session } = await this.d.home().converse({ scope: `workspaces/${wsId}`, profile: pm.id, context: `${this.context(wsId, pm.id)}\n\n${words}`, text: null, cwd: this.cwdOf(w), role: 'lead', title });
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

  private postAs(c: { ws: Entity; pm: Entity; session: Entity }, post: { summary: string; card: { kind: string; data: unknown }; text?: string }): string {
    return this.d.home().post(`workspaces/${c.ws.id}`, { author: `agent:${c.pm.id}`, authorName: String(c.pm.props.name), kind: 'card', summary: post.summary, card: { package: null, kind: post.card.kind, data: post.card.data }, session: c.session.id });
  }

  writeBrief(caller: Caller, text: string): void {
    const c = this.mine(caller);
    this.setBrief(c.ws.id, text);
  }

  submitBrief(caller: Caller, summary: string): string {
    const c = this.mine(caller);
    if (!this.brief(c.ws.id).trim()) throw new PmError('write the Brief first (write_brief)');
    if (this.phaseOf(c.ws) === 'active') throw new PmError('the Brief is approved already; keep it current with write_brief');
    return this.postAs(c, { summary: `The Brief for ${c.ws.props.name} is ready for your approval${summary ? `: ${summary}` : ''}`, card: { kind: 'brief', data: { workspace: c.ws.id, summary } } });
  }

  async approveBrief(wsId: string): Promise<WorkspaceState> {
    const w = this.ws(wsId);
    if (!this.brief(wsId).trim()) throw new PmError('there is no Brief to approve yet', 'conflict');
    if (this.phaseOf(w) !== 'active') {
      this.d.store.write('workspaces', wsId, { ...w.props, phase: 'active' }, null, { kind: 'user' });
      this.d.home().post(`workspaces/${wsId}`, { author: 'user', authorName: 'You', kind: 'line', text: 'Approved the Brief' });
      await this.prompt(wsId, 'The user approved the Brief. Now propose the first team for it with `propose_members` (a few members, each with its role and why), and the verticals you see with `propose_vertical`. Then say in a few lines what happens next.', 'Proposes the team').catch((e) => this.d.log('the PM could not be woken', { workspace: wsId, error: String(e) }));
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
    if (done.length || declined.length) this.tellPm(wsId, `The user ${[done.length ? `added to ${card.data.vertical ? `the ${card.data.vertical} team` : 'the team'}: ${done.join(', ')}` : '', declined.length ? `turned down: ${declined.join(', ')}` : ''].filter(Boolean).join('; ')}${members.some((m) => m.status === 'proposed') ? '' : '. Every proposed member is decided'}. Carry on with the next step.`);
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
    return this.postAs(c, { summary: `${c.pm.props.name} proposes a new vertical: ${name.trim()}${why ? ` (${why})` : ''}`, card: { kind: 'vertical', data: { workspace: c.ws.id, name: name.trim(), why, status: 'proposed' } } });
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
      this.tellPm(wsId, `The user ${add ? 'added' : 'turned down'} the vertical ${card.data.name}. Carry on with the next step.`);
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
}
