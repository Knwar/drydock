// Scopes and the hierarchy. Packages declare which records are scopes (and the
// field naming the scope above); agents are assigned to scopes with a role.
// Who reports to whom follows: a worker → its scope's reviewer or senior → the
// lead of the nearest scope above → … → the main agent on Home. An agent posts
// and writes only in its own scope and below, and reports up one level: its
// summary stays on its scope, its headline goes to its parent, who is woken to
// act on it (batched; at once when something blocks). Blocking issues also go
// straight to Home. A lead's scope may have a budget of runs a day.
import { ASSIGNMENTS_SCHEMA, ROLE_RANK, type Caller, type Entity, type Issue, type Role, type ScopeInfo } from '@drydock/sdk';
import type { Agents } from './agents.js';
import type { Home } from './home.js';
import { newId } from './files.js';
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
  env: NodeJS.ProcessEnv;
  log: (msg: string, data?: object) => void;
}

interface Wake {
  reasons: string[];
  timer: NodeJS.Timeout | null;
}

const today = () => new Date().toISOString().slice(0, 10);

/** A workspace is a scope: its PM (lead) posts and reports there; packages' scopes (Board's cards) sit inside it. */
const WORKSPACE_SCOPE = { collection: 'workspaces', title: 'name' };
/** A vertical's team: inside its workspace; the PM is above its lead. */
const TEAM_SCOPE = { collection: 'teams', title: 'name', parent: { field: 'workspace', collection: 'workspaces' } };

export class Scopes {
  private wakes = new Map<string, Wake>();

  constructor(private d: ScopesDeps) {
    if ((d.store.schema('assignments')?.version ?? 0) < ASSIGNMENTS_SCHEMA.version) d.store.defineCollection(ASSIGNMENTS_SCHEMA);
  }

  /** Reports wait this long for others to join them before the parent is woken (0: at once). */
  private get batchMs(): number {
    return Number(this.d.env.DRYDOCK_WAKE_MS ?? 120_000);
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
    const reviewer = role === 'reviewer' || [scope, ...this.chain(scope)].some((s) => this.assignmentsOf(s).some((x) => x.props.profile === profile && x.props.role === 'reviewer'));
    // on a card of a workspace whose folder is a git repository: the card's own branch, in its own worktree
    const cwd = this.d.changes().workdir(scope, profile) ?? undefined;
    // a small card's change is reviewed on a lighter model (changes.ts reviewLevel)
    const level = reviewer ? this.d.changes().reviewLevel(scope) : null;
    // the same agent on the same scope carries on its last conversation (agents.ts keptFor); a reviewer never does
    const { session } = await this.d.agents.run({ prompt, profile, worktree: false, ...(cwd ? { cwd } : {}), ...(level ? { level } : {}), resume: resume ?? (() => prompt) }, caller, false, null, {
      title,
      delegates: role === 'lead' || role === 'senior',
      props: { scope, role, origin, startedAt: new Date().toISOString(), ...extra, ...(reviewer ? { fresh: true } : {}), ...(level ? { level } : {}) },
    });
    return session;
  }

  /** Wake an agent on a scope to act on new reports: soon (so reports batch), or at once. */
  wake(profile: string, scope: string, reason: string, now: boolean, byUser = false): void {
    if (profile === MAIN) return; // the main agent reads what reached Home when the user next writes
    const key = `${profile}@${scope}`;
    // background work paused: what Drydock would wake an agent for is kept, and handed over when the user next writes there
    if (!byUser && this.d.background?.() === false) {
      this.held.set(key, [...(this.held.get(key) ?? []), reason]);
      return;
    }
    const w = this.wakes.get(key) ?? { reasons: [], timer: null };
    // what was held for it (reports while the workspace waited on the user) comes first, with this
    w.reasons.push(...(this.held.get(key) ?? []), reason);
    this.held.delete(key);
    this.wakes.set(key, w);
    if (w.timer && !now) return;
    if (w.timer) clearTimeout(w.timer);
    w.timer = setTimeout(() => void this.fire(profile, scope), now ? 0 : this.batchMs);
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
    const busy = this.d.store.index.list('sessions', 500, 0).some((s) => s.props.scope === scope && s.props.profile === profile && ['starting', 'running', 'waiting'].includes(String(s.props.status)));
    if (busy) {
      w.timer = setTimeout(() => void this.fire(profile, scope), Math.max(this.batchMs, 1000));
      w.timer.unref?.();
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
      // a card between its developer and its reviewer (submitted, being checked, sent back) moves on without the one above: told when it lands or is stuck
      const looping = !issues.length && scope.startsWith('cards/') && this.d.store.index.query('changesets', { scope }, 50).some((c) => ['checking', 'in_review', 'changes_requested'].includes(String(c.props.status)));
      if (looping || (!issues.length && ws && to.scope === `workspaces/${ws}` && this.d.waitsOnUser?.(ws))) this.hold(to.profile, to.scope, reason);
      else this.wake(to.profile, to.scope, reason, issues.some((i) => i.blocking));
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
