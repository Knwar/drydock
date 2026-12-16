// Scopes and the hierarchy. Packages declare which records are scopes (and the
// field naming the scope above); agents are assigned to scopes with a role.
// Who reports to whom follows: a worker → its scope's reviewer or senior → the
// lead of the nearest scope above → … → the main agent on Home. An agent posts
// and writes only in its own scope and below, and reports up one level: its
// summary stays on its scope, its headline goes to its parent, who is woken to
// act on it (batched; at once when something blocks). Blocking issues also go
// straight to Home. A lead's scope may have a budget of runs a day.
import { ASSIGNMENTS_SCHEMA, ROLE_RANK, type Caller, type Entity, type Issue, type Role, type PlanUse, type RunLimits, type ScopeInfo } from '@drydock/sdk';
import type { Agents } from './agents.js';
import type { Home } from './home.js';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { newId, writeAtomic } from './files.js';
import type { Packages } from './packages.js';
import { MAIN } from './profiles.js';
import type { Changes } from './changes.js';
import { sayCheck } from './say.js';
import type { Store } from './store.js';

export class ScopeError extends Error {
  constructor(
    message: string,
    readonly kind: 'invalid' | 'not-found' | 'forbidden' = 'invalid',
  ) {
    super(message);
  }
}

export interface ScopesDeps {
  changes: () => Changes;
  /** does Drydock start agent runs by itself (reports up, send-backs, the keeper)? Off when the user pauses background work: they are held until the user next writes */
  background?: () => boolean;
  store: Store;
  packages: Packages;
  agents: Agents;
  home: () => Home;
  /** why automated runs may not start now, or null when they may (providers.ts) */
  automated: () => string | null;
  /** what an agent in a workspace is told before anything else (the Brief, the team, the recent thread, what the user said): pm.ts */
  context?: (wsId: string, profile: string) => string;
  /** what is new in a workspace for an agent carrying on its last conversation there (pm.since) */
  since?: (wsId: string, profile: string, since: string) => string;
  /** is this workspace parked on the user: all that is left in it waits on them (as its live panel last said): pm.ts */
  waitsOnUser?: (wsId: string) => boolean;
  /** how many agent runs Drydock starts at once, and at what share of the plan's 5-hour limit it stops starting new work (config.json `runs`) */
  runs?: () => Partial<RunLimits>;
  /** how much of the plan's 5-hour limit is used, when the agent can tell (agents.usage) */
  planUsage?: () => Promise<{ usedPercent: number | null; resetsAt: string | null; source: 'plan' | 'measured'; used?: number } | null>;
  env: NodeJS.ProcessEnv;
  log: (msg: string, data?: object) => void;
}

interface Wake {
  profile: string;
  scope: string;
  reasons: string[];
  timer: NodeJS.Timeout | null;
  /** when its timer fires */
  due: number;
  /** only things that can wait for a batch (cards landed, notes in reports): fired early when the workspace has room and nothing queued */
  digest: boolean;
  /** held back by the run limit: drain() fires it when there is room */
  blocked: boolean;
}

/** How a wake is sent: at once (something blocks, the user wrote), soon (reports batch for a couple of minutes), or with the next digest. */
export type Urgency = boolean | 'digest';

/** Agent runs at once in one workspace and in all; past holdAtPercent of the 5-hour limit no new card starts (work already started goes on to 95%). */
const RUN_LIMITS: RunLimits = { perWorkspace: 3, total: 4, holdAtPercent: 85, budget: 0 };

/** A run that waits for room: started by drain(), best first (lowest priority number), then oldest. */
interface Queued {
  id: string;
  scope: string;
  profile: string;
  prompt: string;
  origin: 'wake' | 'delegate';
  caller: Caller;
  title: string;
  extra: Record<string, unknown>;
  priority: number;
  at: number;
}

/** What goes first when room frees: work on a card already under way (fix-ups), then reviews, then leads' wakes, then new cards. */
const PRIORITY = { followUp: 0, review: 1, lead: 2, newCard: 3 } as const;
/** Runs that count against the limit: those thinking now (one waiting on the user's permission costs nothing meanwhile). */
const BUSY = ['starting', 'running'];
const LIVE = ['starting', 'running', 'waiting'];
const USAGE_MS = 5 * 60_000;

const today = () => new Date().toISOString().slice(0, 10);

/** A workspace is a scope: its PM (lead) posts and reports there; packages' scopes (Board's cards) sit inside it. */
const WORKSPACE_SCOPE = { collection: 'workspaces', title: 'name' };
/** A vertical's team: inside its workspace; the PM is above its lead. */
const TEAM_SCOPE = { collection: 'teams', title: 'name', parent: { field: 'workspace', collection: 'workspaces' } };

export class Scopes {
  private wakes = new Map<string, Wake>();

  constructor(private d: ScopesDeps) {
    if ((d.store.schema('assignments')?.version ?? 0) < ASSIGNMENTS_SCHEMA.version) d.store.defineCollection(ASSIGNMENTS_SCHEMA);
    // a run's turn ended: its room may go to what waits
    d.agents.onTurnEnd?.(() => void setTimeout(() => void this.drain(), 200).unref?.());
    setInterval(() => void this.drain(), Number(d.env.DRYDOCK_DRAIN_MS ?? 15_000)).unref?.();
  }

  /** Reports wait this long for others to join them before the parent is woken (0: at once). */
  private get batchMs(): number {
    return Number(this.d.env.DRYDOCK_WAKE_MS ?? 120_000);
  }

  /** What can wait for a batch (a card landed) reaches a lead at most this late. */
  private get digestMs(): number {
    return Number(this.d.env.DRYDOCK_DIGEST_MS ?? 10 * 60_000);
  }

  limits(): RunLimits {
    const c = this.d.runs?.() ?? {};
    const n = (env: string | undefined, v: number | undefined, def: number) => {
      const x = Number(env ?? v ?? def);
      return Number.isFinite(x) && x > 0 ? x : def;
    };
    return {
      perWorkspace: n(this.d.env.DRYDOCK_RUNS_PER_WORKSPACE, c.perWorkspace, RUN_LIMITS.perWorkspace),
      total: n(this.d.env.DRYDOCK_RUNS_TOTAL, c.total, RUN_LIMITS.total),
      holdAtPercent: n(undefined, c.holdAtPercent, RUN_LIMITS.holdAtPercent),
      budget: Number.isFinite(Number(c.budget)) && Number(c.budget) >= 0 ? Number(c.budget) : RUN_LIMITS.budget,
    };
  }

  // ── what a scope is ──

  /** What makes a collection a scope: the core's (workspaces), else the package's that declares it. */
  spec(collection: string): { collection: string; title: string; parent?: { field: string; collection: string } } | null {
    if (collection === 'workspaces') return WORKSPACE_SCOPE;
    if (collection === 'teams') return TEAM_SCOPE;
    for (const p of this.d.packages.list()) {
      const a = this.d.packages.active(p.name);
      const s = a?.manifest.provides.scopes.find((x) => x.collection === collection);
      if (s) return s;
    }
    return null;
  }

  private record(scope: string): Entity | null {
    const i = scope.indexOf('/');
    return i > 0 ? this.d.store.index.get(scope.slice(0, i), scope.slice(i + 1)) : null;
  }

  /** The scope must be home or a record a started package declares as a scope. */
  check(scope: string): void {
    if (scope === 'home') return;
    const i = scope.indexOf('/');
    if (i < 0 || !this.spec(scope.slice(0, i))) throw new ScopeError(`${scope} is not a scope (home, a workspace, or collection/id of a collection a package declares as one)`);
    if (!this.record(scope)) throw new ScopeError(`there is no ${scope}`, 'not-found');
  }

  title(scope: string): string {
    if (scope === 'home') return 'Home';
    const r = this.record(scope);
    const s = r && this.spec(r.collection);
    return r && s ? String(r.props[s.title] ?? r.id) : scope;
  }

  parentOf(scope: string): string {
    const r = this.record(scope);
    return (r && this.parentFor(r.collection, r.props)) ?? 'home';
  }

  /** The scope a record with these props sits in: its parent field's, or, for a vertical with a team of its own (a card), that team. */
  private parentFor(collection: string, props: Record<string, unknown>): string | null {
    const s = this.spec(collection);
    const v = s?.parent ? props[s.parent.field] : null;
    if (!s?.parent || typeof v !== 'string' || !v) return null;
    if (s.parent.collection === 'workspaces' && collection !== 'teams' && typeof props.vertical === 'string' && props.vertical) {
      const team = this.d.store.index.query('teams', { workspace: v, vertical: props.vertical }, 1)[0];
      if (team) return `teams/${team.id}`;
    }
    return `${s.parent.collection}/${v}`;
  }

  /** The scopes above, nearest first, ending with home. */
  chain(scope: string): string[] {
    const out: string[] = [];
    for (let s = scope; s !== 'home' && out.length < 16; ) {
      s = this.parentOf(s);
      out.push(s);
    }
    return out.length ? out : scope === 'home' ? [] : ['home'];
  }

  /** Whoever leads a scope: its lead, else the nearest lead above (Home's main agent is not one). */
  leadOf(scope: string): string | null {
    for (const s of [scope, ...this.chain(scope)]) {
      if (s === 'home') return null;
      const lead = this.assignmentsOf(s).find((a) => a.props.role === 'lead');
      if (lead) return String(lead.props.profile);
    }
    return null;
  }

  /** The workspace a scope is in (workspaces/<id> itself, or the nearest above it), if any. */
  workspaceOf(scope: string): string | null {
    const s = [scope, ...this.chain(scope)].find((x) => x.startsWith('workspaces/'));
    return s ? s.slice('workspaces/'.length) : null;
  }

  /** Is `target` this scope or below it? */
  within(target: string, scope: string): boolean {
    return scope === 'home' || target === scope || this.chain(target).includes(scope);
  }

  // ── who is where ──

  assignmentsOf(scope: string): Entity[] {
    return this.d.store.index.query('assignments', { scope }, 200);
  }

  /** A submit stands for a worker's report (it is told not to send one): its headline is kept where a report's is. */
  submitted(scope: string, profile: string, headline: string): void {
    const a = this.assignment(scope, profile);
    if (a) this.d.store.write('assignments', a.id, { ...a.props, headline: headline.split('\n')[0].slice(0, 200), reportedAt: new Date().toISOString() }, null, { kind: 'daemon' });
  }

  private assignment(scope: string, profile: string): Entity | null {
    return this.assignmentsOf(scope).find((a) => a.props.profile === profile) ?? null;
  }

  assign(scope: string, profile: string, role: Role, budget?: number): string {
    this.check(scope);
    if (scope === 'home') throw new ScopeError('Home is the main agent’s; assign agents to a workspace or a card');
    if (!this.d.store.index.get('agent_profiles', profile)) throw new ScopeError(`no agent ${profile}`, 'not-found');
    if (profile === MAIN) throw new ScopeError('the main agent works on Home, above every scope');
    const all = this.assignmentsOf(scope);
    if (role === 'lead') for (const a of all) if (a.props.role === 'lead' && a.props.profile !== profile) this.d.store.write('assignments', a.id, { ...a.props, role: 'senior' }, null, { kind: 'daemon' });
    const before = all.find((a) => a.props.profile === profile);
    const id = before?.id ?? newId();
    this.d.store.write('assignments', id, { ...(before?.props ?? {}), scope, profile, role, ...(budget ? { budget } : {}) }, null, { kind: 'daemon' });
    return id;
  }

  /** Drop places on teams whose agent is gone: left by an older Drydock, or in a folder brought from another library. */
  prune(): number {
    const gone = this.d.store.index.list('assignments', 100_000, 0).filter((a) => !this.d.store.index.get('agent_profiles', String(a.props.profile)));
    for (const a of gone) this.d.store.delete(a, { kind: 'daemon' });
    return gone.length;
  }

  unassign(scope: string, profile: string): boolean {
    const a = this.assignment(scope, profile);
    if (a) this.d.store.delete(a, { kind: 'daemon' });
    return Boolean(a);
  }

  /** Whom a run reports to: whoever handed it the work (from a scope at or above it), else the chain of its scope. */
  private reportTarget(s: Entity, scope: string, role: Role): { profile: string; scope: string } {
    const by = typeof s.props.delegatedBy === 'string' ? this.d.store.index.get('sessions', s.props.delegatedBy) : null;
    const profile = by?.props.profile;
    const at = by?.props.scope;
    if (typeof profile === 'string' && typeof at === 'string' && profile !== s.props.profile && this.within(scope, at)) return { profile, scope: at };
    return this.reportsTo(scope, role);
  }

  /** Whom an agent on a scope reports to: a higher role on the same scope, else the lead of the nearest scope above, else the main agent. */
  reportsTo(scope: string, role: Role): { profile: string; scope: string } {
    const here = this.assignmentsOf(scope)
      // a reviewer checks a worker's changes (they reach it through submit); it is not whom the worker reports to
      .filter((a) => ROLE_RANK[a.props.role as Role] > ROLE_RANK[role] && !(role === 'worker' && a.props.role === 'reviewer'))
      // the nearest rank above; a senior before a reviewer (a worker's manager, not its checker)
      .sort((a, b) => ROLE_RANK[a.props.role as Role] - ROLE_RANK[b.props.role as Role] || Number(b.props.role === 'senior') - Number(a.props.role === 'senior'))[0];
    if (here) return { profile: String(here.props.profile), scope };
    for (const s of this.chain(scope)) {
      if (s === 'home') break;
      const lead = this.assignmentsOf(s).find((a) => a.props.role === 'lead');
      if (lead) return { profile: String(lead.props.profile), scope: s };
    }
    return { profile: MAIN, scope: 'home' };
  }

  private nameOf(profile: string): string {
    return String(this.d.store.index.get('agent_profiles', profile)?.props.name ?? profile);
  }

  /** The nearest lead's budget over a scope, and how much of it today's runs used. */
  budget(scope: string): ScopeInfo['budget'] {
    for (const s of [scope, ...this.chain(scope)]) {
      if (s === 'home') return null;
      const lead = this.assignmentsOf(s).find((a) => a.props.role === 'lead' && typeof a.props.budget === 'number');
      if (lead) {
        const used = this.d.store.index.list('sessions', 2000, 0).filter((x) => typeof x.props.scope === 'string' && String(x.props.startedAt ?? '').startsWith(today()) && this.within(String(x.props.scope), s)).length;
        return { limit: Number(lead.props.budget), used, scope: s };
      }
    }
    return null;
  }

  info(scope: string): ScopeInfo {
    this.check(scope);
    const assignments = this.assignmentsOf(scope)
      .sort((a, b) => ROLE_RANK[b.props.role as Role] - ROLE_RANK[a.props.role as Role])
      .map((a) => {
        const to = this.reportsTo(scope, a.props.role as Role);
        return {
          id: a.id,
          profile: String(a.props.profile),
          name: this.nameOf(String(a.props.profile)),
          role: a.props.role as Role,
          reportsTo: `${this.nameOf(to.profile)}${to.scope === scope ? '' : ` (${this.title(to.scope)})`}`,
          headline: (a.props.headline as string) ?? null,
          summary: (a.props.summary as string) ?? null,
          reportedAt: (a.props.reportedAt as string) ?? null,
        };
      });
    return { scope, title: this.title(scope), chain: this.chain(scope).map((s) => ({ scope: s, title: this.title(s) })), assignments, budget: this.budget(scope) };
  }

  // ── running agents on scopes ──

  /** Run an agent on a scope, in its role there, within the budget. */
  async run(scope: string, profile: string, prompt: string, origin: 'wake' | 'delegate', caller: Caller, title: string, extra: Record<string, unknown> = {}, resume?: (since: string) => string): Promise<string> {
    const a = this.assignment(scope, profile);
    if (!a) throw new ScopeError(`${this.nameOf(profile)} is not assigned to ${this.title(scope)}`, 'not-found');
    const b = this.budget(scope);
    if (b && b.used >= b.limit) {
      this.d.home().post(this.d.home().workspaceOf(b.scope) ?? 'home', { author: 'daemon', authorName: 'Drydock', kind: 'line', text: `${this.title(b.scope)} has used its ${b.limit} agent runs for today; ${this.nameOf(profile)} waits until tomorrow, or raise the budget on its lead.` });
      throw new ScopeError(`${this.title(b.scope)} has used its ${b.limit} agent runs for today`, 'forbidden');
    }
    const refused = this.d.automated();
    if (refused) throw new ScopeError(refused, 'forbidden');
    const role = a.props.role as Role;
    // a reviewer always reads with fresh eyes: its soul and skill, not what it remembers (a reviewer here, or on the workspace above, whoever asked)
    const reviewer = role === 'reviewer' || this.isReviewer(scope, profile);
    // on a card of a workspace whose folder is a git repository: the card's own branch, in its own worktree
    const cwd = this.d.changes().workdir(scope, profile) ?? undefined;
    // on a card, the model is chosen by its size and whether this run builds or reviews it (Settings › AI accounts › Card work)
    const card = this.d.changes().cardWork(scope, reviewer);
    // the same agent on the same scope carries on its last conversation (agents.ts keptFor); a reviewer never does
    const token = newId();
    this.starting.set(token, { scope, profile });
    const { session } = await this.d.agents.run({ prompt, profile, worktree: false, ...(cwd ? { cwd } : {}), ...(card ? { card } : {}), resume: resume ?? (() => prompt) }, caller, false, null, {
      title,
      delegates: role === 'lead' || role === 'senior',
      props: { scope, role, origin, startedAt: new Date().toISOString(), ...extra, ...(reviewer ? { fresh: true } : {}), ...(card ? { cardSize: card.size } : {}) },
    }).finally(() => this.starting.delete(token));
    return session;
  }

  /** Runs between run() being called and their session being recorded: counted against the limit too. */
  private starting = new Map<string, { scope: string; profile: string }>();

  // ── how many run at once (docs/calm-plan.md: one burst of 8 to 12 agents at once used a 5-hour limit in 75 minutes) ──

  private busyRuns(): { scope: string; profile: string }[] {
    const live = this.d.store.index
      .list('sessions', 1000, 0)
      .filter((s) => BUSY.includes(String(s.props.status)) && (s.props.origin === 'wake' || s.props.origin === 'delegate') && typeof s.props.scope === 'string')
      .map((s) => ({ scope: String(s.props.scope), profile: String(s.props.profile) }));
    return [...live, ...this.starting.values()];
  }

  /** Is this agent at work on this scope now (a run of it thinking, or waiting on the user)? */
  private atWork(scope: string, profile: string): boolean {
    return [...this.starting.values()].some((s) => s.scope === scope && s.profile === profile) || this.d.store.index.list('sessions', 1000, 0).some((s) => s.props.scope === scope && s.props.profile === profile && LIVE.includes(String(s.props.status)));
  }

  /** What the plan's 5-hour limit was, last read. */
  private usage: { at: number; percent: number | null; resetsAt: string | null; source: 'plan' | 'measured'; used?: number } | null = null;

  private async refreshUsage(force = false): Promise<void> {
    if (!this.d.planUsage) return;
    if (!force && this.usage && Date.now() - this.usage.at < USAGE_MS) return;
    if (!force && !this.queue.length && !this.busyRuns().length && ![...this.wakes.values()].some((w) => w.blocked)) return;
    const u = await this.d.planUsage().catch(() => null);
    this.usage = { at: Date.now(), percent: u?.usedPercent ?? null, resetsAt: u?.resetsAt ?? null, source: u?.source ?? 'plan', ...(u?.used !== undefined ? { used: u.used } : {}) };
  }

  /** The plan's usage read once before the first decision (a few seconds at most: unknown, nothing waits for it). */
  private async firstUsage(): Promise<void> {
    if (this.usage || !this.d.planUsage) return;
    await Promise.race([this.refreshUsage(true), new Promise((r) => setTimeout(r, 3000).unref?.())]);
  }

  /** The 5-hour limit as last read (Settings › Background work shows it), read afresh when asked to. */
  async planUse(fresh = false): Promise<PlanUse | null> {
    if (fresh || !this.usage || Date.now() - this.usage.at >= USAGE_MS) await Promise.race([this.refreshUsage(true), new Promise((r) => setTimeout(r, 3000).unref?.())]);
    const u = this.usage;
    return u && u.percent !== null ? { percent: u.percent, resetsAt: u.resetsAt, source: u.source, ...(u.used !== undefined ? { used: u.used } : {}) } : null;
  }

  /** Is starting new work on hold for the plan's limit? Its plain reason, or null. */
  private holdReason(priority: number): string | null {
    const u = this.usage;
    if (!u || u.percent === null) return null;
    const at = this.limits().holdAtPercent;
    if (u.percent < 95 && (priority < PRIORITY.newCard || u.percent < at)) return null;
    const when = u.resetsAt ? new Date(u.resetsAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : null;
    return `${Math.round(u.percent)}% of the 5-hour limit is used${when ? `; it resets at ${when}` : ''}`;
  }

  /** Why a run may not start now (in plain words), or null when it may. */
  private why(scope: string, profile: string, priority: number): string | null {
    if (this.atWork(scope, profile)) return `${this.nameOf(profile)} is still at work on ${this.title(scope)}; this follows when it finishes`;
    const hold = this.holdReason(priority);
    if (hold) return hold;
    const lim = this.limits();
    const busy = this.busyRuns();
    if (busy.length >= lim.total) return `${busy.length} of ${lim.total} agents are at work`;
    const ws = this.workspaceOf(scope);
    const here = ws ? busy.filter((b) => this.workspaceOf(b.scope) === ws).length : 0;
    if (ws && here >= lim.perWorkspace) return `${here} of ${lim.perWorkspace} agents are at work in this workspace`;
    return null;
  }

  private isReviewer(scope: string, profile: string): boolean {
    return [scope, ...this.chain(scope)].some((s) => this.assignmentsOf(s).some((x) => x.props.profile === profile && x.props.role === 'reviewer'));
  }

  private priorityOf(scope: string, profile: string): number {
    if (!scope.startsWith('cards/')) return PRIORITY.lead;
    if (this.isReviewer(scope, profile)) return PRIORITY.review;
    // a card already under way (a change on it, or this agent has run there): finishing it lands it and frees its worktree
    const started = this.d.store.index.query('changesets', { scope }, 5).length > 0 || this.d.store.index.query('sessions', { scope }, 50).some((s) => s.props.profile === profile);
    return started ? PRIORITY.followUp : PRIORITY.newCard;
  }

  // the queue, kept on disk: a restart does not lose a task handed out
  private queueList: Queued[] | null = null;

  private get queue(): Queued[] {
    if (!this.queueList) {
      try {
        const f = this.queueFile();
        this.queueList = existsSync(f) ? (JSON.parse(readFileSync(f, 'utf8')) as Queued[]) : [];
      } catch {
        this.queueList = [];
      }
    }
    return this.queueList;
  }

  private queueFile(): string {
    return join(this.d.store.lib.data, 'run-queue.json');
  }

  private saveQueue(): void {
    try {
      writeAtomic(this.queueFile(), JSON.stringify(this.queue));
    } catch (e) {
      this.d.log('run queue not saved', { error: String(e) });
    }
  }

  /** A card's note of why its work has not started (the board shows it as "waits"); null clears it. */
  private markWaiting(scope: string, why: string | null): void {
    if (!scope.startsWith('cards/')) return;
    const c = this.record(scope);
    if (!c || (c.props.waiting ?? null) === why) return;
    const { waiting: _, ...rest } = c.props;
    this.d.store.write(c.collection, c.id, why ? { ...rest, waiting: why } : rest, c.body ?? null, { kind: 'daemon' });
  }

  /**
   * Start a run within the limits (a task handed out, or a wake): at once when there is room, else queued and started
   * by drain() when there is, best first. A task for an agent still at work on the same scope waits for that run to end:
   * two runs of one agent on one card worked in the same folder at once.
   */
  async start(scope: string, profile: string, prompt: string, origin: 'wake' | 'delegate', caller: Caller, title: string, extra: Record<string, unknown> = {}): Promise<{ session: string } | { queued: string }> {
    if (!this.assignment(scope, profile)) throw new ScopeError(`${this.nameOf(profile)} is not assigned to ${this.title(scope)}`, 'not-found');
    await this.firstUsage();
    void this.refreshUsage();
    const priority = this.priorityOf(scope, profile);
    const ahead = this.queue.some((q) => q.priority <= priority && this.workspaceOf(q.scope) === this.workspaceOf(scope));
    const why = this.why(scope, profile, priority) ?? (ahead ? 'other work waits ahead of it' : null);
    if (!why) return { session: await this.run(scope, profile, prompt, origin, caller, title, extra) };
    this.queue.push({ id: newId(), scope, profile, prompt, origin, caller, title, extra, priority, at: Date.now() });
    this.saveQueue();
    this.markWaiting(scope, `Waits to start: ${why}`);
    this.d.log('run queued', { scope, profile, priority, why });
    // queued only behind others: they may have room now
    setTimeout(() => void this.drain(), 0).unref?.();
    return { queued: why };
  }

  /** How much waits to start in a workspace (queued runs and wakes held back): the keeper does not call that stalled. */
  waitingIn(wsId: string): number {
    const mine = (scope: string) => this.workspaceOf(scope) === wsId;
    return this.queue.filter((q) => mine(q.scope)).length + [...this.wakes.values()].filter((w) => w.blocked && mine(w.scope)).length;
  }

  private draining = false;
  /** Workspaces told that new work is on hold for the plan's limit (once each time it holds). */
  private holdTold = new Set<string>();

  /** Start what waits, best first, while there is room; then let leads' digests out where a workspace has room and nothing waits. */
  async drain(): Promise<void> {
    if (this.draining) return;
    this.draining = true;
    try {
      await this.refreshUsage();
      if (this.d.background?.() === false || this.d.automated()) return;
      this.tellHold();
      type Item = { priority: number; at: number; q?: Queued; w?: Wake };
      const items: Item[] = [
        ...this.queue.map((q) => ({ priority: q.priority, at: q.at, q })),
        ...[...this.wakes.values()].filter((w) => w.blocked).map((w) => ({ priority: this.priorityOf(w.scope, w.profile), at: w.due, w })),
      ].sort((a, b) => a.priority - b.priority || a.at - b.at);
      for (const it of items) {
        if (it.q) {
          const q = it.q;
          if (this.why(q.scope, q.profile, q.priority)) continue;
          this.queueList = this.queue.filter((x) => x.id !== q.id);
          this.saveQueue();
          this.markWaiting(q.scope, null);
          try {
            await this.run(q.scope, q.profile, q.prompt, q.origin, q.caller, q.title, q.extra);
          } catch (e) {
            this.d.log('queued run did not start', { scope: q.scope, profile: q.profile, error: String(e) });
            const ws = this.workspaceOf(q.scope);
            this.d.home().post(ws ? `workspaces/${ws}` : q.scope, { author: 'daemon', authorName: 'Drydock', kind: 'line', text: `${this.nameOf(q.profile)} could not start on ${this.title(q.scope)}: ${(e as Error).message}` });
          }
        } else if (it.w) {
          if (this.why(it.w.scope, it.w.profile, it.priority)) continue;
          it.w.blocked = false;
          await this.fire(it.w.profile, it.w.scope);
        }
      }
      // a lead's digest goes out early once its workspace has room and nothing of it waits: it may have work to hand out
      for (const w of [...this.wakes.values()]) {
        if (!w.digest || w.blocked || !w.timer) continue;
        const ws = this.workspaceOf(w.scope);
        if (!ws || this.waitingIn(ws)) continue;
        if (this.busyRuns().filter((b) => this.workspaceOf(b.scope) === ws).length >= this.limits().perWorkspace) continue;
        clearTimeout(w.timer);
        w.timer = null;
        await this.fire(w.profile, w.scope);
      }
    } catch (e) {
      this.d.log('drain failed', { error: String(e) });
    } finally {
      this.draining = false;
    }
  }

  /** While new work is on hold for the plan's limit, each workspace with work waiting hears it once. */
  private tellHold(): void {
    const hold = this.holdReason(PRIORITY.newCard);
    if (!hold) {
      this.holdTold.clear();
      return;
    }
    const waiting = [...this.queue.map((q) => q.scope), ...[...this.wakes.values()].filter((w) => w.blocked).map((w) => w.scope)];
    for (const ws of new Set(waiting.map((s) => this.workspaceOf(s)).filter((x): x is string => !!x))) {
      if (this.holdTold.has(ws)) continue;
      this.holdTold.add(ws);
      this.d.home().post(`workspaces/${ws}`, { author: 'daemon', authorName: 'Drydock', kind: 'line', text: `New work waits: ${hold}. Work already started goes on; the rest starts by itself when there is room.` });
    }
  }

  /**
   * Wake an agent on a scope to act on new reports: at once (`true`: something blocks, the user wrote), soon (`false`:
   * reports batch for a couple of minutes), or with the next digest (`'digest'`: what can wait, like a card that landed;
   * it goes out when the workspace has room and nothing waits, or after DRYDOCK_DIGEST_MS, or with anything sooner).
   */
  wake(profile: string, scope: string, reason: string, now: Urgency, byUser = false): void {
    if (profile === MAIN) return; // the main agent reads what reached Home when the user next writes
    const key = `${profile}@${scope}`;
    // background work paused: what Drydock would wake an agent for is kept, and handed over when the user next writes there
    if (!byUser && this.d.background?.() === false) {
      this.held.set(key, [...(this.held.get(key) ?? []), reason]);
      return;
    }
    const w = this.wakes.get(key) ?? { profile, scope, reasons: [], timer: null, due: 0, digest: true, blocked: false };
    // what was held for it (reports while the workspace waited on the user) comes first, with this
    w.reasons.push(...(this.held.get(key) ?? []), reason);
    this.held.delete(key);
    this.wakes.set(key, w);
    if (now !== 'digest') w.digest = false;
    // held back by the run limit: drain() fires it when there is room
    if (w.blocked) return;
    const delay = now === true ? 0 : now === 'digest' ? this.digestMs : this.batchMs;
    const due = Date.now() + delay;
    if (w.timer && w.due <= due) return;
    if (w.timer) clearTimeout(w.timer);
    w.due = due;
    w.timer = setTimeout(() => {
      w.timer = null;
      void this.fire(profile, scope);
    }, delay);
    w.timer.unref?.();
  }

  /** Reports kept for an agent until it is next woken. */
  private held = new Map<string, string[]>();

  /** What was held for an agent, handed over once (a run of it that was not a wake: the user wrote, or approved something). */
  takeHeld(profile: string, scope: string): string[] {
    const key = `${profile}@${scope}`;
    const out = this.held.get(key) ?? [];
    this.held.delete(key);
    return out;
  }

  /** What is held for an agent, left in place (taken once its run has started). */
  peekHeld(profile: string, scope: string): string[] {
    return this.held.get(`${profile}@${scope}`) ?? [];
  }

  private hold(profile: string, scope: string, reason: string): void {
    const key = `${profile}@${scope}`;
    this.held.set(key, [...(this.held.get(key) ?? []), reason].slice(-20));
    this.d.log('report held while the workspace waits on the user', { profile, scope });
  }

  private async fire(profile: string, scope: string): Promise<void> {
    const key = `${profile}@${scope}`;
    const w = this.wakes.get(key);
    if (!w) return;
    // one run at a time per agent and scope: if it is still at work, try again later
    if (this.atWork(scope, profile)) {
      if (w.timer) clearTimeout(w.timer);
      const retry = Math.max(this.batchMs, 1000);
      // its due time too: something more pressing that comes in meanwhile brings it forward
      w.due = Date.now() + retry;
      w.timer = setTimeout(() => {
        w.timer = null;
        void this.fire(profile, scope);
      }, retry);
      w.timer.unref?.();
      return;
    }
    // no room under the run limit (or new work is on hold): drain() fires it, best first, when there is
    await this.firstUsage();
    if (this.why(scope, profile, this.priorityOf(scope, profile))) {
      if (w.timer) clearTimeout(w.timer);
      w.timer = null;
      w.blocked = true;
      return;
    }
    this.wakes.delete(key);
    // reports that arrived while it worked may be done already (it handed the cards out, started the check): waking it for those only costs a run
    const fresh = w.reasons.filter((r) => !this.done(r));
    if (fresh.length < w.reasons.length) this.d.log('wake: dropped what was done already', { profile, scope, dropped: w.reasons.length - fresh.length, left: fresh.length });
    if (!fresh.length) return;
    w.reasons = fresh;
    const a = this.assignment(scope, profile);
    if (!a) return;
    const role = a.props.role as Role;
    const to = this.reportsTo(scope, role);
    // a woken agent starts fresh: without the workspace's thread it asks the user again what they already answered
    const ws = this.workspaceOf(scope);
    let context = '';
    try {
      context = ws && this.d.context ? this.d.context(ws, profile) : '';
    } catch (e) {
      this.d.log('wake: no context', { profile, scope, error: String(e) });
    }
    const body = `You are the ${role} of ${this.title(scope)}. Since you last looked:\n${w.reasons.map((r) => `- ${r}`).join('\n')}\n\nDecide what to do next. ${role === 'lead' || role === 'senior' ? 'Hand out follow-up work with `delegate` (an agent, on a card below you), ' : ''}Answer in your scope with \`post\` if needed, and report up to ${this.nameOf(to.profile)} with \`report\`: one headline, and only the issues they must handle. Never ask the user again for what they already told you above, or for a decision they already made: act on it. If something still waits on the user and you have asked already, do not ask again: say it waits on them in one line.`;
    const prompt = `${context ? `${context}\n\n` : ''}${body}`;
    const resume = (since: string) => {
      let news = '';
      try {
        news = ws && this.d.since ? this.d.since(ws, profile, since) : '';
      } catch {}
      return `${news ? `${news}\n\n` : ''}${body}`;
    };
    try {
      await this.run(scope, profile, prompt, 'wake', { kind: 'daemon' }, `${this.nameOf(profile)} catches up`, {}, resume);
    } catch (e) {
      this.d.log('wake failed', { profile, scope, error: String(e) });
    }
  }

  /**
   * A report that asks for what has happened since: cards it says are queued
   * that are all out of the queue now (handed out), or a drift check that has
   * a run already. Anything it cannot tell is not done.
   */
  private done(reason: string): boolean {
    if (/\bqueued\b/.test(reason)) {
      const ids = [...reason.matchAll(/cards\/([0-9a-z]{10,})/g)].map((m) => m[1]);
      if (ids.length && ids.every((id) => {
        const c = this.d.store.index.get('cards', id);
        return !!c && c.props.lane !== 'queued' && c.props.lane !== 'backlog';
      })) return true;
    }
    const drift = /with the task "(Drift check for [^"]+)"/.exec(reason);
    if (drift) return this.d.store.index.list('sessions', 500, 0).some((s) => String(s.props.title ?? '').includes(drift[1]));
    return false;
  }

  // ── reports ──

  private sessionOf(caller: Caller): Entity {
    const m = caller.kind === 'agent' ? /^session:(.+)$/.exec(caller.id) : null;
    const s = m ? this.d.store.index.get('sessions', m[1]) : null;
    if (!s?.props.profile || !s.props.scope || s.props.scope === 'home') throw new ScopeError('only an agent working on a scope reports up', 'forbidden');
    return s;
  }

  /** An agent reports up: kept on its scope, sent to whom it reports to, blocking issues straight to Home. */
  report(caller: Caller, headline: string, summary: string | undefined, issues: Issue[]): { post: string; to: string } {
    const s = this.sessionOf(caller);
    // the headline is what the user reads (Home, the overview): plain; the summary keeps the record (say.ts)
    const said = sayCheck.check(s.id, 'headline', headline, 'summary');
    if (!said.ok) throw new ScopeError(said.message);
    const scope = String(s.props.scope);
    const profile = String(s.props.profile);
    const name = this.nameOf(profile);
    const a = this.assignment(scope, profile);
    const role = (a?.props.role ?? s.props.role ?? 'worker') as Role;
    const home = this.d.home();
    const post = home.post(scope, { author: `agent:${profile}`, authorName: name, kind: 'card', summary: headline, card: { package: null, kind: 'report', data: { headline, summary: summary ?? null, issues } }, session: s.id });
    if (a) this.d.store.write('assignments', a.id, { ...a.props, headline, ...(summary ? { summary } : {}), reportedAt: new Date().toISOString() }, null, { kind: 'daemon' });
    const to = this.reportTarget(s, scope, role);
    const where = this.title(scope);
    const issueLine = issues.length ? ` (${issues.map((i) => `${i.blocking ? 'blocking: ' : ''}${i.text}`).join('; ')})` : '';
    // the project's own chat holds what its agents report; Home holds only the main agent's own work
    const project = home.workspaceOf(scope);
    const there = project ?? 'home';
    if (to.profile === MAIN) {
      // a report on the project itself is its card above; one on a part of it is a line in the project
      if (there !== scope) home.post(there, { author: `agent:${profile}`, authorName: name, kind: 'line', text: `${where}: ${headline}`, session: s.id });
    }
    else {
      home.post(to.scope, { author: `agent:${profile}`, authorName: name, kind: 'line', text: `${name}${to.scope === scope ? '' : ` (${where})`}: ${headline}`, session: s.id });
      const reason = `${name}, ${role} on ${where}, reports: ${headline}${issueLine}${summary ? ` (summary on ${where})` : ''}`;
      // nothing for it to decide while all that is left waits on the user: held, and handed over with its next wake (the user's answer
      // wakes it). Before, a third of PM runs only said again that the work waits on the user.
      const ws = this.workspaceOf(to.scope);
      const pressing = issues.some((i) => i.blocking || i.needs === 'user');
      // a card between its developer and its reviewer (submitted, being checked, sent back) moves on without the one above: told when it lands or is stuck.
      // Notes that block nothing ride along with its next wake (they used to wake it, and most of a PM's wakes were these)
      const looping = !pressing && scope.startsWith('cards/') && this.d.store.index.query('changesets', { scope }, 50).some((c) => ['checking', 'in_review', 'changes_requested'].includes(String(c.props.status)));
      if (looping || (!issues.length && ws && to.scope === `workspaces/${ws}` && this.d.waitsOnUser?.(ws))) this.hold(to.profile, to.scope, reason);
      // what blocks, at once; a card's report otherwise (it landed, a note) with the lead's next digest; anything else soon
      else this.wake(to.profile, to.scope, reason, pressing ? true : scope.startsWith('cards/') && to.scope.startsWith('workspaces/') ? 'digest' : false);
    }
    // what blocks, or needs the user, is said at once in the project's chat (its line on Home shows it), whatever the chain
    const urgent = issues.filter((i) => i.blocking || i.needs === 'user');
    const attention = urgent.some((i) => i.needs === 'user') ? ('needs-you' as const) : ('update' as const);
    if (urgent.length && to.profile !== MAIN)
      home.post(there, { author: `agent:${profile}`, authorName: name, kind: 'card', attention, summary: `${where}: ${urgent.length} issue${urgent.length > 1 ? 's' : ''} need${urgent.length > 1 ? '' : 's'} attention`, card: { package: null, kind: 'findings', data: { title: `${where}: needs attention`, items: urgent.map((i) => ({ severity: i.blocking ? 'high' : i.severity, text: i.text, where: `${name} · ${i.needs === 'user' ? 'needs you' : `needs ${i.needs}`}` })) } }, session: s.id });
    if (urgent.length && to.profile === MAIN)
      home.post(there, { author: `agent:${profile}`, authorName: name, kind: 'card', attention, summary: `${where}: needs attention`, card: { package: null, kind: 'findings', data: { title: `${where}: needs attention`, items: urgent.map((i) => ({ severity: i.blocking ? 'high' : i.severity, text: i.text, where: name })) } }, session: s.id });
    return { post, to: `${this.nameOf(to.profile)}${to.scope === 'home' ? '' : ` (${this.title(to.scope)})`}` };
  }

  /** The user writes in a scope: posted there, and the agent named (or the top one) is woken to answer at once. */
  say(scope: string, text: string, to: string | undefined): string {
    this.check(scope);
    const post = this.d.home().post(scope, { author: 'user', authorName: 'You', kind: 'text', text });
    const all = this.assignmentsOf(scope).sort((a, b) => ROLE_RANK[b.props.role as Role] - ROLE_RANK[a.props.role as Role]);
    const target = to ? all.find((a) => a.props.profile === to) : all[0];
    if (target) this.wake(String(target.props.profile), scope, `The user says in ${this.title(scope)}: ${text}`, true, true);
    return post;
  }

  /** An agent on a scope may write a record only inside its scope (or below); records of other collections, as its grant allows. */
  guard(caller: Caller, collection: string, id: string | undefined, props: Record<string, unknown>): void {
    const m = caller.kind === 'agent' ? /^session:(.+)$/.exec(caller.id) : null;
    const s = m ? this.d.store.index.get('sessions', m[1]) : null;
    const mine = s?.props.scope;
    if (typeof mine !== 'string' || mine === 'home') return;
    const spec = this.spec(collection);
    if (!spec) return;
    // where the record is: itself if it exists, else the scope its parent field names
    const target = id && this.d.store.index.get(collection, id) ? `${collection}/${id}` : this.parentFor(collection, props);
    if (!target || !this.within(target, mine)) throw new ScopeError(`an agent on ${this.title(mine)} may not change ${collection} outside it`, 'forbidden');
  }
}
