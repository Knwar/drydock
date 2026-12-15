// Home: the user talks to one main agent, which runs the others. Every message
// is a fresh run of the main agent with a digest Drydock keeps of what is going
// on (who is working, what waits on the user, what finished, the last few
// posts), so its context stays small however much happens. Its answer, the
// tasks it delegates, and the permissions agents wait on all arrive as posts
// in the feed. Agents post only in their own scope (the main agent: home).
import { mkdirSync, writeFileSync, existsSync } from 'node:fs';
import { basename, extname, join } from 'node:path';
import { Attention, actionOf, attentionOf, asksInProse, POSTS_SCHEMA, type Caller, type Catalog, type Entity, type Post, type PostCard, type Question, type QuestionAnswer, type Role, type WaitingPermission } from '@drydock/sdk';
import type { Agents } from './agents.js';
import { newId } from './files.js';
import { sayCheck } from './say.js';
import type { Packages } from './packages.js';
import { MAIN, type Profiles } from './profiles.js';
import type { Scopes } from './scopes.js';
import type { Store } from './store.js';

/** Post each memory proposal as a learning card in the chat (off: they wait in Settings › Agents). */
const SHOW_PROPOSALS = false;

export class HomeError extends Error {
  constructor(
    message: string,
    readonly kind: 'invalid' | 'not-found' | 'forbidden' = 'invalid',
  ) {
    super(message);
  }
}

export interface HomeDeps {
  scopes: () => Scopes;
  store: Store;
  agents: Agents;
  profiles: Profiles;
  packages: Packages;
  /** why automated runs may not start now, or null when they may (providers.ts) */
  automated: () => string | null;
  log: (msg: string, data?: object) => void;
}

const ago = (iso: unknown) => {
  const m = Math.round((Date.now() - new Date(String(iso)).getTime()) / 60_000);
  return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : `${Math.round(m / 60)} h ago`;
};
const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const saidOf = (a: QuestionAnswer) => [a.picked.join(', '), a.text.trim()].filter(Boolean).join('. ') || '(skipped)';
const listOf = (qs: Question[]) => qs.map((q, i) => `${i + 1}. ${q.question}${q.options.length ? ` (${q.multiple ? 'one or more of' : 'one of'}: ${q.options.join(' / ')})` : ''}`).join('\n');

/** A question on its way up the hierarchy: who first asked it, where, and what; who has had it since. */
interface Asked {
  session: string;
  scope: string;
  profile: string;
  questions: Question[];
  via: { profile: string; scope: string; name: string }[];
}
/** One asked a question has this long to answer it or pass it up. */
const QUESTION_MS = 15 * 60_000;
/** How big a piece of work is: what it needs (a spec, the architect, how much review) follows from it (docs/flow-plan.md §3). */
export type CardSize = 'XS' | 'S' | 'M' | 'L';

export class Home {
  constructor(private d: HomeDeps) {
    if ((d.store.schema('posts')?.version ?? 0) < POSTS_SCHEMA.version) d.store.defineCollection(POSTS_SCHEMA);
    d.profiles.ensureMain();
    d.agents.onTurnEnd((session, end) => this.turnEnded(session, end));
    // a run cut off (Drydock stopped, or the agent quit) is said where it worked, with a way to run it again
    d.agents.onInterrupted((session) => this.cutOff(session));
    for (const s of d.store.index.list('sessions', 1000, 0)) if (s.props.interrupted === true && !s.props.told) this.cutOff(s.id);
    d.agents.onWaiting((session, pending) => {
      const s = this.d.store.index.get('sessions', session);
      if (!s) return;
      // what waits on the user is posted where they look for it: the chat of the workspace the agent works in (on a spec, a card, a team, or the chat itself), else the conversation it runs in, else Home
      const scope = typeof s.props.scope === 'string' ? s.props.scope : 'home';
      const ws = this.workspaceOf(scope);
      const where = ws ?? (s.props.origin === 'home' ? scope : 'home');
      const on = ws && scope !== ws ? ` (on ${this.d.scopes().title(scope)})` : '';
      this.post(where, { author: `agent:${s.props.profile ?? ''}`, authorName: this.nameOf(s), kind: 'card', summary: `${this.nameOf(s)}${on} asks your permission to ${actionOf(pending)}${pending.plain?.risk ? `. ${pending.plain.risk.replace(/\.$/, '')}` : pending.guard ? `. Drydock’s safety check: ${pending.guard}` : ''}`, detail: [pending.title, pending.detail, pending.guard ? `command guard: ${pending.guard}` : ''].filter(Boolean).join('\n'), card: { package: null, kind: 'approval', data: { request: pending.id, title: pending.title, detail: pending.detail, options: pending.options, kind: pending.kind, ...(pending.guard ? { guard: pending.guard } : {}), ...(pending.plain ? { plain: pending.plain } : {}) } }, follows: `sessions/${session}`, session });
    });
    // once it stops waiting, its card keeps how: the user's answer, or that the run ended first (the chat shows it as a line)
    d.agents.onAnswered((session, request, answer) => {
      const post = this.d.store.index.query('posts', { session }, 500).find((p) => (p.props.card as PostCard | undefined)?.kind === 'approval' && ((p.props.card as PostCard).data as { request?: string }).request === request);
      if (!post) return;
      const card = post.props.card as PostCard & { data: Record<string, unknown> };
      this.d.store.write('posts', post.id, { ...post.props, card: { ...card, data: { ...card.data, status: 'answered', answer } } }, null, { kind: 'daemon' });
    });
  }

  /** Every permission waiting on the user, oldest first: who asks, in which workspace and on what there. */
  waiting(): WaitingPermission[] {
    return this.d.agents.waiting().map((p) => {
      const s = this.d.store.index.get('sessions', p.session);
      const scope = typeof s?.props.scope === 'string' ? s.props.scope : 'home';
      const ws = this.workspaceOf(scope);
      const w = ws ? this.d.store.index.get('workspaces', ws.slice('workspaces/'.length)) : null;
      return { ...p, agent: s ? this.nameOf(s) : 'An agent', workspace: w?.id ?? null, project: w ? String(w.props.name) : null, on: ws && scope !== ws ? this.d.scopes().title(scope) : null };
    });
  }

  private cutOff(session: string): void {
    const s = this.d.store.index.get('sessions', session);
    if (!s || s.props.told) return;
    this.d.store.write('sessions', s.id, { ...s.props, told: true }, null, { kind: 'daemon' });
    if (s.props.origin === 'agents') return; // the Agents page shows its own sessions
    if (s.props.asked) setImmediate(() => this.unanswered(s.id, 'was cut off'));
    const scope = typeof s.props.scope === 'string' ? s.props.scope : 'home';
    const name = this.nameOf(s);
    this.post(scope, { author: 'daemon', authorName: 'Drydock', kind: 'card', summary: `${name} stopped before finishing “${s.props.title}”: ${s.props.error ?? 'the run was cut off'}`, card: { package: null, kind: 'stopped', data: { session: s.id, agent: name, title: String(s.props.title), error: String(s.props.error ?? '') } }, session: s.id });
  }

  /** The workspace a scope is in (workspaces/<id>), or null. */
  workspaceOf(scope: string): string | null {
    if (scope.startsWith('workspaces/')) return scope;
    if (scope === 'home') return null;
    try {
      const found = this.d.scopes().chain(scope).find((s) => s.startsWith('workspaces/'));
      if (found) return found;
    } catch {}
    // a record of a package turned off is no scope: its own workspace field still says where it belongs
    const i = scope.indexOf('/');
    const v = i > 0 ? this.d.store.index.get(scope.slice(0, i), scope.slice(i + 1))?.props.workspace : null;
    const id = typeof v === 'string' ? v.replace(/^workspaces\//, '') : null;
    return id && this.d.store.index.get('workspaces', id) ? `workspaces/${id}` : null;
  }

  /**
   * An agent proposed a memory. No longer posted as a card in the chat (changed 9 Dec 2026): 182 such cards in three days
   * asked the user to decide each one. It waits in Settings › Agents instead, until scoring decides it (docs/agents.md).
   */
  proposed(proposalId: string): void {
    if (!SHOW_PROPOSALS) return;
    const pr = this.d.store.index.get('agent_proposals', proposalId);
    if (!pr || pr.props.status !== 'proposed') return;
    const p = this.d.store.index.get('agent_profiles', String(pr.props.profile));
    const name = p ? String(p.props.name) : 'An agent';
    // in the project it came from, where its line on Home shows it; Home only for an agent in no project
    const from = String(pr.props.project ?? pr.props.workspace ?? '');
    const ws = from && this.d.store.index.get('workspaces', from) ? `workspaces/${from}` : 'home';
    this.post(ws, { author: `agent:${pr.props.profile}`, authorName: name, kind: 'card', summary: `${name} wants to ${pr.props.kind === 'memory' ? 'remember' : 'learn'}: ${pr.props.text}`, card: { package: null, kind: 'learning', data: { proposal: proposalId } }, follows: `agent_proposals/${proposalId}`, ...(pr.props.session ? { session: String(pr.props.session) } : {}) });
  }

  private nameOf(s: Entity): string {
    const p = s.props.profile ? this.d.store.index.get('agent_profiles', String(s.props.profile)) : null;
    return p ? String(p.props.name) : String(s.props.label ?? 'An agent').split(' · ')[0];
  }

  private toPost(e: Entity): Post {
    const p = e.props;
    return {
      id: e.id,
      scope: String(p.scope),
      author: String(p.author),
      authorName: String(p.authorName),
      kind: p.kind as Post['kind'],
      text: (p.text as string) ?? null,
      summary: (p.summary as string) ?? null,
      card: (p.card as PostCard) ?? null,
      follows: (p.follows as string) ?? null,
      session: (p.session as string) ?? null,
      attention: Attention.safeParse(p.attention).success ? (p.attention as Attention) : attentionOf({ author: String(p.author), kind: p.kind as Post['kind'], text: (p.text as string) ?? null, card: (p.card as PostCard) ?? null }),
      detail: (p.detail as string) ?? null,
      took: typeof p.took === 'number' ? p.took : null,
      steps: typeof p.steps === 'number' ? p.steps : null,
      at: String(p.at),
    };
  }

  post(scope: string, p: { author: string; authorName: string; kind: Post['kind']; text?: string; summary?: string; card?: PostCard; follows?: string; session?: string; attention?: Attention; detail?: string; took?: number; steps?: number }): string {
    const id = newId();
    const props: Record<string, unknown> = { scope, author: p.author, authorName: p.authorName, kind: p.kind, at: new Date().toISOString() };
    for (const k of ['text', 'summary', 'card', 'follows', 'session', 'attention', 'detail', 'took', 'steps'] as const) if (p[k] !== undefined) props[k] = p[k];
    this.d.store.write('posts', id, props, null, { kind: 'daemon' });
    return id;
  }

  /**
   * A scope's posts, oldest first: the last `limit`; with `before` (a post id),
   * the last `limit` before it; with `from`, every post from it on (what a
   * conversation shows once older pages were loaded). A cursor that is gone
   * reads as none.
   */
  feed(scope: string, limit: number, at: { before?: string; from?: string } = {}): Post[] {
    const all = this.d.store.index.query('posts', { scope }, 5000).map((e) => this.toPost(e)).sort((a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id));
    const from = at.from ? all.findIndex((p) => p.id === at.from) : -1;
    if (from !== -1) return all.slice(from);
    const before = at.before ? all.findIndex((p) => p.id === at.before) : -1;
    if (at.before && before !== -1) return all.slice(Math.max(0, before - limit), before);
    return all.slice(-limit);
  }

  /** What the main agent is told is going on. Kept by Drydock, small, fresh each time. */
  digest(): string {
    const sessions = this.d.store.index.list('sessions', 300, 0);
    const working = sessions.filter((s) => s.props.status === 'running' || s.props.status === 'starting');
    const waiting = sessions.filter((s) => s.props.status === 'waiting');
    const finished = sessions.filter((s) => s.props.origin === 'delegate' && s.props.headline && Date.now() - s.updatedAt < 86_400_000).slice(0, 8);
    const recent = this.feed('home', 8);
    const lines = (xs: string[], none: string) => (xs.length ? xs.map((x) => `- ${x}`).join('\n') : `- ${none}`);
    return `## What is going on (kept by Drydock; look deeper with your tools)
Working now:
${lines(working.map((s) => `${this.nameOf(s)}: ${s.props.title} (session ${s.id})`), 'nobody')}
Waiting on the user:
${lines(waiting.map((s) => `${this.nameOf(s)} waits for a permission (session ${s.id})`), 'nothing')}
Finished in the last day:
${lines(finished.map((s) => `${this.nameOf(s)}: ${s.props.headline} (session ${s.id}, ${ago(new Date(s.updatedAt).toISOString())})`), 'nothing')}
Workspaces:
${lines(this.d.store.index.query('workspaces', { status: 'active' }, 100).map((w) => `${w.props.name} (workspaces/${w.id}, ${w.props.phase ?? 'kickoff'})`), 'none yet')}
The last posts on Home:
${lines(recent.map((p) => `${p.authorName}: ${cut((p.text ?? p.summary ?? '').replace(/\s+/g, ' '), 200)}`), 'none')}

When the user floats a new idea, capture it on an idea board if a package offers one (\`ideaboard.start\`: its title and the question at its heart), put what was said so far on it, then show the user the card it returns (\`show_card\` with that card's kind, package, data, follows and summary) rather than a link, with a line on what to do there; the discussion goes on there. Propose a workspace only when the user asks for one: then put it on a card with \`propose_workspace\` (its name, what it is, where its folder could come from, and what you have settled so far as context for its PM). Nothing is made until the user starts it. You never archive or delete workspaces.`;
  }

  /** A message on Home (or a scope above every workspace, an idea): posted, and answered by a fresh run of the agent it is for. */
  async send(text: string, to: string | undefined, attachments: string[], scope = 'home'): Promise<{ post: string; session: string }> {
    const profile = this.d.store.index.get('agent_profiles', to ?? MAIN);
    if (!profile) throw new HomeError(`no agent ${to}`, 'not-found');
    // the digest first: it tells what was going on before this message, not the message again
    // carrying on its conversation here (agents.ts keptFor): what is going on now, then the user's words; it remembers the rest
    const resume = (since: string, upto: string) => {
      const posts = this.d.store.index
        .query('posts', { scope }, 500)
        .filter((p) => String(p.props.at) > since && String(p.props.at) < upto && p.props.author !== `agent:${profile.id}`)
        .sort((a, b) => String(a.props.at).localeCompare(String(b.props.at)))
        .slice(-20)
        .map((p) => `- ${p.props.authorName}: ${cut(String(p.props.text ?? p.props.summary ?? '').replace(/\s+/g, ' '), 300)}`);
      return [`(Drydock: you are carrying on your conversation with the user here.)`, profile.props.main ? this.digest() : '', posts.length ? `Posted here since your last turn, by others:\n${posts.join('\n')}` : ''].filter(Boolean).join('\n\n');
    };
    const out = await this.converse({ scope, profile: profile.id, context: profile.props.main ? this.digest() : null, text, attachments, resume });
    return { post: out.post!, session: out.session };
  }

  /**
   * A message to an agent in a scope (Home, or a workspace): posted there, then a
   * fresh run with what the scope says about itself (`context`); its answer is
   * posted back there. With no text, the agent speaks first (a workspace's PM
   * opening its first phase).
   */
  async converse(c: { scope: string; profile: string; context: string | null; text: string | null; attachments?: string[]; cwd?: string | null; role?: string; title?: string; resume?: (since: string, upto: string) => string }): Promise<{ post: string | null; session: string }> {
    const attachments = c.attachments ?? [];
    const upto = new Date().toISOString();
    for (const a of attachments) if (!existsSync(a)) throw new HomeError(`${a} is not there`, 'not-found');
    const post = c.text === null ? null : this.post(c.scope, { author: 'user', authorName: 'You', kind: 'text', text: attachments.length ? `${c.text}\n\n${attachments.map((a) => `📎 ${basename(a)}`).join('\n')}` : c.text });
    const said = c.text === null ? '' : `The user says:\n${c.text}${attachments.length ? `\n\nAttached files (read them as needed):\n${attachments.map((a) => `- ${a}`).join('\n')}` : ''}`;
    const prompt = [c.context, said].filter(Boolean).join('\n\n');
    const title = c.title ?? cut((c.text ?? 'Starts').replace(/\s+/g, ' '), 80);
    // carrying on its last conversation here: only what is new, then the user's words
    const resume = c.resume ? (since: string) => [c.resume!(since, upto), said].filter(Boolean).join('\n\n') : undefined;
    const { session } = await this.d.agents.run({ prompt, profile: c.profile, worktree: false, ...(c.cwd ? { cwd: c.cwd } : {}), ...(resume ? { resume } : {}) }, { kind: 'user' }, true, null, { title, props: { scope: c.scope, origin: 'home', ...(c.role ? { role: c.role } : {}) }, ...(c.role === 'lead' ? { delegates: true } : {}) });
    if (post) this.d.store.write('posts', post, { ...this.d.store.index.get('posts', post)!.props, session }, null, { kind: 'daemon' });
    return { post, session };
  }

  /** When a turn ends: a Home message gets its answer posted; a delegated task's card already follows it. */
  private turnEnded(session: string, end: { text: string; headline: string | null; ok: boolean }): void {
    const s = this.d.store.index.get('sessions', session);
    if (!s) return;
    const work = this.workOf(s);
    if (s.props.origin === 'home') {
      // the answer to what the user said: conversation, unless it asks them something in prose
      this.post(String(s.props.scope ?? 'home'), { author: `agent:${s.props.profile ?? ''}`, authorName: this.nameOf(s), kind: 'text', text: end.text || '(No answer.)', session, attention: asksInProse(end.text) ? 'needs-you' : 'conversation', ...work });
      // fresh each time: the next message starts a new run
      setImmediate(() => this.d.agents.closeQuietly(session));
    } else if (s.props.origin === 'delegate' || s.props.origin === 'wake') {
      // on a workspace or a card, what it said is part of that scope's thread; on Home, its task card shows the result
      const scope = String(s.props.scope ?? 'home');
      // woken with a question, what it ends with is not the answer; having neither answered nor passed it up, it goes on up
      if (s.props.asked) this.unanswered(session, end.ok ? 'did not answer' : 'failed');
      // work it was handed or woken for: progress, folded, unless it ends asking the user something
      else if (scope !== 'home' && end.text) this.post(scope, { author: `agent:${s.props.profile ?? ''}`, authorName: this.nameOf(s), kind: 'text', text: end.text, session, attention: asksInProse(end.text) ? 'needs-you' : 'update', ...work });
      setImmediate(() => this.d.agents.closeQuietly(session));
    }
  }

  /** How long a run worked on its turn and in how many steps: shown folded above its answer. */
  private workOf(s: Entity): { took?: number; steps?: number } {
    try {
      const entries = this.d.agents.transcript(s.id, 0).entries;
      const start = entries.map((e) => e.kind).lastIndexOf('user');
      const turn = start === -1 ? entries : entries.slice(start + 1);
      const from = Date.parse((start === -1 ? entries[0] : entries[start])?.at ?? '');
      const took = Number.isFinite(from) ? Math.max(0, Math.round((Date.now() - from) / 1000)) : undefined;
      return { ...(took !== undefined ? { took } : {}), steps: turn.filter((e) => e.kind === 'tool').length };
    } catch {
      return {};
    }
  }

  /** A field the user reads first, held to the plain-words check: sent back once (thrown), then taken (say.ts). */
  plain(session: string, field: string, text: string, detailField: string): void {
    const c = sayCheck.check(session, field, text, detailField);
    if (!c.ok) throw new HomeError(c.message);
  }

  /** The session behind an agent's token, checked to be one that runs as an agent. */
  private sessionOf(caller: Caller): Entity {
    const m = caller.kind === 'agent' ? /^session:(.+)$/.exec(caller.id) : null;
    const s = m ? this.d.store.index.get('sessions', m[1]) : null;
    if (!s?.props.profile) throw new HomeError('only an agent session posts here', 'forbidden');
    return s;
  }

  /** An agent's progress post: an update, or `fyi` (ready to read when the user likes). Never needs-you: that is a card's, or ask_user's. */
  agentPost(caller: Caller, text: string, line: boolean, o: { fyi?: boolean; detail?: string } = {}): string {
    const s = this.sessionOf(caller);
    // what the user reads first is plain: a line whole, a message by its first paragraph (say.ts)
    this.plain(s.id, 'text', line ? text : (text.trim().split(/\n\s*\n/)[0] ?? ''), 'detail');
    return this.post(String(s.props.scope ?? 'home'), { author: `agent:${s.props.profile}`, authorName: this.nameOf(s), kind: line ? 'line' : 'text', text, session: s.id, attention: o.fyi ? 'fyi' : 'update', ...(o.detail ? { detail: o.detail } : {}) });
  }

  showCard(caller: Caller, c: { kind: string; package: string | null; data: unknown; summary: string; follows?: string }): string {
    const s = this.sessionOf(caller);
    this.plain(s.id, 'summary', c.summary, 'data');
    if (c.package === null && !['text', 'findings', 'workspace'].includes(c.kind)) throw new HomeError(`an agent shows core cards of kind text, findings or workspace; ${c.kind} is not one (name the package that draws it)`);
    if (c.package === null && c.kind === 'workspace' && !this.d.store.index.get('workspaces', String((c.data as { workspace?: unknown })?.workspace ?? ''))) throw new HomeError('a workspace card needs data.workspace: the id of a workspace');
    if (c.package === null && c.kind === 'findings' && !Array.isArray((c.data as { items?: unknown })?.items)) throw new HomeError('a findings card needs data.items: [{ severity, text, where }]');
    if (c.package !== null) {
      const problem = this.d.packages.checkCard(c.package, c.kind, c.data);
      if (problem) throw new HomeError(problem);
    }
    return this.post(String(s.props.scope ?? 'home'), { author: `agent:${s.props.profile}`, authorName: this.nameOf(s), kind: 'card', summary: c.summary, card: { package: c.package, kind: c.kind, data: c.data }, ...(c.follows ? { follows: c.follows } : {}), session: s.id });
  }

  /**
   * An agent asks whoever is above it on its scope (ask_user). An agent above is
   * woken with the question, to answer it (`reply`) or pass it up (ask_user
   * again); one that cannot run, or ends its turn having done neither, passes it
   * up by itself. With nobody above but the user (the PM, the main agent, an
   * agent with no place on its scope) it is a question card with a button per
   * answer, where approvals go (the chat of the workspace the asker works in,
   * else its own scope). The first asker's scope is kept, so the answer reaches
   * it there. The exchange is posted there as it goes.
   */
  ask(caller: Caller, questions: Question[], summary?: string): string {
    const s = this.sessionOf(caller);
    const me = { profile: String(s.props.profile), scope: String(s.props.scope ?? 'home'), name: this.nameOf(s) };
    const asked = s.props.asked as Asked | undefined;
    if (!asked) return this.up({ session: s.id, scope: me.scope, profile: me.profile, questions, via: [] }, me, null, summary);
    // woken with a question from below: it passes that one up, in its own words
    if (s.props.settled) throw new HomeError('you have answered or passed up that question already');
    this.settle(s.id);
    return this.up({ ...asked, questions, via: [...asked.via, me] }, me, { author: `agent:${me.profile}`, name: me.name, text: `Passes ${this.profileName(asked.profile)}’s question up to` }, summary);
  }

  /** Whom an agent asks on a scope: whom it reports to there; null when that is the user (it leads the workspace, works on Home, or has no place on the scope). */
  private above(profile: string, scope: string): { profile: string; scope: string } | null {
    if (scope === 'home') return null;
    const scopes = this.d.scopes();
    const a = scopes.assignmentsOf(scope).find((x) => x.props.profile === profile);
    const to = a ? scopes.reportsTo(scope, a.props.role as Role) : null;
    // the main agent stands between the PMs and the user (decided 9 Dec 2026): it settles what it can, like a manager
    if (to?.profile === MAIN) return this.d.store.index.get('agent_profiles', MAIN) ? to : null;
    return to;
  }

  private profileName(id: string): string {
    return String(this.d.store.index.get('agent_profiles', id)?.props.name ?? 'An agent');
  }

  /** A question goes to whoever is above `from`, or to the user on a card. `by` says who moved it on (none: its asker, asking). */
  private up(q: Asked, from: { profile: string; scope: string }, by: { author: string; name: string; text: string } | null, summary?: string): string {
    const scopes = this.d.scopes();
    const where = this.workspaceOf(q.scope) ?? q.scope;
    const asker = this.profileName(q.profile);
    const to = this.above(from.profile, from.scope);
    if (!to) {
      // it reaches the user: the questions and the card's summary are in plain words (say.ts)
      const session = by ? null : this.d.store.index.get('sessions', q.session);
      if (session) {
        this.plain(session.id, 'question', q.questions.map((x) => x.question).join(' '), 'the options or a follow-up message');
        if (summary?.trim()) this.plain(session.id, 'summary', summary, 'the questions');
      }
      if (by) this.post(where, { author: by.author, authorName: by.name, kind: 'line', text: `${by.text} you.` });
      const passed = q.via.length ? ` (passed up by ${q.via.map((v) => v.name).join(', ')})` : '';
      return this.post(where, { author: `agent:${q.profile}`, authorName: asker, kind: 'card', summary: summary?.trim() || `${asker} asks${passed}: ${q.questions.map((x) => x.question).join(' · ')}`, card: { package: null, kind: 'question', data: { scope: q.scope, profile: q.profile, questions: q.questions, status: 'open', ...(q.via.length ? { via: q.via } : {}) } }, session: q.session });
    }
    const name = this.profileName(to.profile);
    const head = by ?? { author: `agent:${q.profile}`, name: asker, text: 'Asks' };
    const post = this.post(where, { author: head.author, authorName: head.name, kind: 'text', text: `${head.text} ${name}:\n${listOf(q.questions)}`, session: q.session, attention: 'update' });
    const role = scopes.assignmentsOf(q.scope).find((a) => a.props.profile === q.profile)?.props.role ?? 'worker';
    if (to.profile === MAIN) return this.askMain(q, post, String(role), name);
    const prompt = `${asker}, ${role} on ${scopes.title(q.scope)}, asks you${q.via.length ? ` (passed up by ${q.via.map((v) => v.name).join(', ')})` : ''}:
${listOf(q.questions)}

Answer it if you can, from the Brief (\`read_brief\`), the specs, what is already decided and what you know: call \`answer\` with your answer to each question. It goes back to ${asker}, who carries on. If only someone above you can settle it, pass it up with \`ask_user\` (the same questions, with what you know added); the answer then reaches ${asker}. Do one or the other in this run.`;
    scopes.run(to.scope, to.profile, prompt, 'wake', { kind: 'daemon' }, `${asker} asks: ${cut(q.questions[0].question, 60)}`, { asked: q }).then(
      (session) => {
        // one that neither answers nor passes it up in time is stopped, and the question goes on up
        setTimeout(() => {
          this.unanswered(session, 'took too long');
          try {
            this.d.agents.cancel(session, { kind: 'daemon' }, true);
          } catch {
            // ended already
          }
        }, QUESTION_MS).unref?.();
      },
      (e) => this.up(q, to, { author: 'daemon', name: 'Drydock', text: `${name} cannot be run now (${(e as Error).message}), so ${asker}’s question goes to` }),
    );
    return post;
  }

  /**
   * A question reaches the main agent, the user's deputy above every PM: it decides like a manager. It answers what the
   * user settled already, and makes the judgement calls the user would likely agree with, saying why; it passes up to the
   * user only what is theirs: money, risk, the product's direction, and their own approvals.
   */
  private askMain(q: Asked, post: string, role: string, name: string): string {
    const asker = this.profileName(q.profile);
    const ws = this.workspaceOf(q.scope);
    const wsName = ws ? String(this.d.store.index.get('workspaces', ws)?.props.name ?? ws) : null;
    const said = ws
      ? this.d.store.index
          .query('posts', { scope: `workspaces/${ws}` }, 500)
          .filter((p) => p.props.author === 'user')
          .sort((a, b) => String(a.props.at).localeCompare(String(b.props.at)))
          .slice(-12)
          .map((p) => `- (${String(p.props.at).slice(0, 16).replace('T', ' ')}) ${String(p.props.text ?? '').replace(/\s+/g, ' ').slice(0, 1200)}`)
      : [];
    const startedFrom = ws ? this.d.store.index.get('workspaces', ws)?.props.startedFrom : null;
    const question = `${asker}, ${role} on ${this.d.scopes().title(q.scope)}${wsName && q.scope !== `workspaces/${ws}` ? ` in ${wsName}` : ''}, asks you${q.via.length ? ` (passed up by ${q.via.map((v) => v.name).join(', ')})` : ''}:
${listOf(q.questions)}

You are the user's deputy, above every workspace's PM. Decide like a manager would, so the user is not interrupted for what you can settle:
- Answer from what the user already said or decided: in your conversations, in this workspace, in other workspaces, in its Brief (\`read_brief\`) and specs. Look with your tools.
- Make the judgement calls the user would most likely agree with: a library or tool, the order of work, a technical trade-off, a default within the Brief. Say in one line why.
- Pass it up to the user with \`ask_user\` (the same questions, in plain words, with what you know and what you would choose) only when it costs money or signs up for a service, is risky (security, people's data, deleting, legal), changes the product's direction (what it is, for whom, its scope), or is one of the user's own approvals (the Brief, a tech spec, a plan, landing changes, permissions).
Call \`answer\` with your decision for each question (it goes back to ${asker}, who carries on, and the user is told what you decided), or \`ask_user\`. Do one or the other in this run.`;
    const fresh = [this.digest(), said.length ? `What the user told ${wsName ?? 'that workspace'} lately, in their words:\n${said.join('\n')}` : '', typeof startedFrom === 'string' ? `What the user settled before ${wsName} started:\n${startedFrom.slice(0, 6000)}` : '', question].filter(Boolean).join('\n\n');
    this.d.agents
      .run({ prompt: fresh, profile: MAIN, worktree: false, resume: () => question }, { kind: 'daemon' }, false, this.d.automated(), { title: `${asker} asks: ${cut(q.questions[0].question, 60)}`, props: { scope: 'home', origin: 'wake', role: 'lead', asked: q } })
      .then(
        ({ session }) => {
          setTimeout(() => {
            this.unanswered(session, 'took too long');
            try {
              this.d.agents.cancel(session, { kind: 'daemon' }, true);
            } catch {
              // ended already
            }
          }, QUESTION_MS).unref?.();
        },
        (e) => this.up(q, { profile: MAIN, scope: 'home' }, { author: 'daemon', name: 'Drydock', text: `${name} cannot be run now (${(e as Error).message}), so ${asker}’s question goes to` }),
      );
    return post;
  }

  private settle(session: string): void {
    const s = this.d.store.index.get('sessions', session)!;
    this.d.store.write('sessions', session, { ...s.props, settled: true }, null, { kind: 'daemon' });
  }

  /** One woken with a question ended its turn, failed, was cut off or ran out of time, having neither answered nor passed it up: it goes on up. */
  private unanswered(session: string, why: string): void {
    const s = this.d.store.index.get('sessions', session);
    const q = s?.props.asked as Asked | undefined;
    if (!s || !q || s.props.settled) return;
    this.settle(session);
    const me = { profile: String(s.props.profile), scope: String(s.props.scope), name: this.nameOf(s) };
    this.up({ ...q, via: [...q.via, me] }, me, { author: 'daemon', name: 'Drydock', text: `${me.name} ${why}, so ${this.profileName(q.profile)}’s question goes to` });
  }

  /** Those who passed a question up are told what was decided, in their own scopes. */
  private tell(q: Asked, text: string, skip: string | null): void {
    // the main agent passed it along from Home: no line there (the user answered it, or reads its decision there already)
    for (const scope of new Set(q.via.map((v) => v.scope))) if (scope !== skip && scope !== 'home') this.post(scope, { author: 'daemon', authorName: 'Drydock', kind: 'line', text });
  }

  /** The agent woken with a question answers it: the answer is posted, the first asker runs on with it, and those in between are told. */
  reply(caller: Caller, text: string): string {
    const s = this.sessionOf(caller);
    const q = s.props.asked as Asked | undefined;
    if (!q) throw new HomeError('no agent asked you a question in this run: answer the user in words', 'forbidden');
    if (s.props.settled) throw new HomeError('you have answered or passed up that question already');
    this.settle(s.id);
    const scopes = this.d.scopes();
    const name = this.nameOf(s);
    const asker = this.profileName(q.profile);
    const where = this.workspaceOf(q.scope) ?? q.scope;
    const post = this.post(where, { author: `agent:${s.props.profile}`, authorName: name, kind: 'text', text: `Answers ${asker}:\n${text}`, session: s.id, attention: 'update' });
    this.tell(q, `${name} answered ${asker}’s question: ${cut(text.replace(/\s+/g, ' '), 300)}`, where);
    // the main agent decided in the user's place: they are told on Home, to read when they like
    if (s.props.profile === MAIN) this.post('home', { author: `agent:${MAIN}`, authorName: name, kind: 'text', text: `Decided for ${asker}${where !== q.scope || where.startsWith('workspaces/') ? ` (${this.d.scopes().title(where)})` : ''}: ${listOf(q.questions)}\n${text}`, session: s.id, attention: 'fyi' });
    const was = this.d.store.index.get('sessions', q.session)?.props.title;
    const prompt = `${name} answers the question you asked on ${scopes.title(q.scope)}${was ? ` while on “${was}”` : ''}:
${listOf(q.questions)}

${name}’s answer:
${text}

Carry on with your work there from here.`;
    scopes.run(q.scope, q.profile, prompt, 'wake', { kind: 'daemon' }, `${asker} hears back from ${name}`).catch((e) => this.post(where, { author: 'daemon', authorName: 'Drydock', kind: 'line', text: `${asker} cannot be run on with the answer now: ${(e as Error).message}` }));
    return post;
  }

  /** The user's answers to a question card, checked, as the message the agent gets; and where and to whom it goes. */
  answerOf(postId: string, answers: QuestionAnswer[]): { scope: string; profile: string; text: string } {
    const post = this.d.store.index.get('posts', postId);
    const card = post?.props.card as { kind?: string; data?: { scope: string; profile: string; questions: Question[]; status: string } } | undefined;
    if (!post || card?.kind !== 'question' || !card.data) throw new HomeError('that is not a question card', 'not-found');
    if (card.data.status !== 'open') throw new HomeError('that question is answered already');
    const qs = card.data.questions;
    if (answers.length !== qs.length) throw new HomeError(`answer each of the ${qs.length} question${qs.length === 1 ? '' : 's'} (an empty answer skips one)`);
    answers.forEach((a, i) => {
      const bad = a.picked.find((p) => !qs[i].options.includes(p));
      if (bad) throw new HomeError(`“${bad}” is not one of the answers to “${qs[i].question}”`);
      if (a.picked.length > 1 && !qs[i].multiple) throw new HomeError(`pick one answer to “${qs[i].question}”`);
    });
    if (answers.every((a) => !a.picked.length && !a.text.trim())) throw new HomeError('answer at least one question');
    const text = qs.length === 1 ? `${qs[0].question}\n${saidOf(answers[0])}` : `My answers:\n${qs.map((q, i) => `${i + 1}. ${q.question}\n   ${saidOf(answers[i])}`).join('\n')}`;
    return { scope: card.data.scope, profile: card.data.profile, text };
  }

  /** A question card answered: it shows the answers and takes no more; those who passed it up are told. */
  answered(postId: string, answers: QuestionAnswer[], reply: string): void {
    const post = this.d.store.index.get('posts', postId)!;
    const card = post.props.card as { data: { scope: string; profile: string; questions: Question[]; via?: Asked['via'] } };
    this.d.store.write('posts', post.id, { ...post.props, card: { ...card, data: { ...card.data, status: 'answered', answers, reply } } }, null, { kind: 'daemon' });
    const d = card.data;
    if (d.via) this.tell({ session: '', ...d, via: d.via }, `The user answered ${this.profileName(d.profile)}’s question: ${cut(d.questions.map((q, i) => `${q.question} ${saidOf(answers[i])}`).join(' · '), 300)}`, null);
  }

  /** A package posts in a thread (capability post): text, or a card of its own kinds; `wake` tells whoever leads there. */
  packagePost(pkg: string, c: { scope: string; text?: string; summary?: string; card?: { kind: string; data: unknown }; wake?: string }): string {
    const scopes = this.d.scopes();
    if (c.scope === 'home') throw new HomeError('Home is the main agent’s: a package posts in a workspace’s, team’s or card’s thread');
    try {
      scopes.check(c.scope);
    } catch (e) {
      throw new HomeError((e as Error).message, 'not-found');
    }
    if (!c.text && !c.card) throw new HomeError('a post needs text or a card');
    if (c.card) {
      const problem = this.d.packages.checkCard(pkg, c.card.kind, c.card.data);
      if (problem) throw new HomeError(problem);
    }
    const name = pkg.charAt(0).toUpperCase() + pkg.slice(1);
    const id = c.card
      ? this.post(c.scope, { author: `package:${pkg}`, authorName: name, kind: 'card', summary: c.summary ?? c.text ?? c.card.kind, card: { package: pkg, kind: c.card.kind, data: c.card.data } })
      : this.post(c.scope, { author: `package:${pkg}`, authorName: name, kind: 'text', text: c.text! });
    if (c.wake) {
      const lead = scopes.leadOf(c.scope);
      if (lead) scopes.wake(lead, c.scope, `${name}: ${c.wake}`, true);
    }
    return id;
  }

  /** A package asks for the main agent in a conversation beside a page on Home (an idea): it runs there with `words`, and its answer is posted there. */
  async nudge(scope: string, words: string, title: string): Promise<string> {
    return (await this.converse({ scope, profile: MAIN, context: `${this.digest()}\n\n${words}`, text: null, title })).session;
  }

  /** The main agent suggests a new workspace: a card in its conversation; the user fills it in and starts it, or not. */
  proposeWorkspace(caller: Caller, w: { name: string; description: string; folder?: { mode: string; path?: string; url?: string }; context: string }): string {
    const s = this.sessionOf(caller);
    if (!this.d.store.index.get('agent_profiles', String(s.props.profile))?.props.main) throw new HomeError('only the main agent proposes workspaces; a PM proposes a vertical', 'forbidden');
    return this.post(String(s.props.scope ?? 'home'), { author: `agent:${s.props.profile}`, authorName: this.nameOf(s), kind: 'card', summary: `${this.nameOf(s)} suggests a new workspace: ${w.name}${w.description ? ` (${cut(w.description, 120)})` : ''}`, card: { package: null, kind: 'new-workspace', data: { name: w.name, description: w.description, folder: w.folder ?? { mode: 'new' }, context: w.context, status: 'proposed' } }, session: s.id });
  }

  catalog(): Catalog {
    const packages = this.d.packages
      .list()
      .filter((x) => this.d.packages.active(x.name))
      .map((x) => ({
        name: x.name,
        description: x.manifest?.description ?? null,
        tools: (x.manifest?.tools ?? []).map((t) => ({ name: t.name, description: t.description ?? null })),
        cards: (x.manifest?.provides.cards ?? []).map((c) => ({ kind: c.kind, description: c.description ?? null })),
      }));
    const skills = new Map(this.d.store.index.list('skills', 2000, 0).map((s) => [s.id, String(s.props.name)]));
    const agents = this.d.store.index.list('agent_profiles', 500, 0).map((p) => {
      const soul = (this.d.store.index.get('notes', `${p.props.notes}/SOUL`)?.body ?? '').trim();
      return {
        id: p.id,
        name: String(p.props.name),
        role: cut(soul.split('\n').find((l) => l.trim()) ?? '', 200),
        engine: (p.props.engine as string) ?? null,
        autonomy: String(p.props.autonomy),
        skill: p.props.skill ? (skills.get(String(p.props.skill)) ?? null) : null,
        main: Boolean(p.props.main),
      };
    });
    return { packages, agents };
  }

  /** Give an agent a task. Its card, in the delegator's scope, follows the run. */
  async delegate(caller: Caller, agent: string, task: string, scope?: string, fresh = false, size?: CardSize): Promise<{ session: string | null; post: string; queued?: string }> {
    const from = this.sessionOf(caller);
    const mine = String(from.props.scope ?? 'home');
    // work in a project is always on a card, so the board follows it: the card the task names, else a new one
    if (!scope || scope === mine) {
      const card = this.cardFor(mine, task, fresh, size);
      if (card) scope = `cards/${card}`;
    } else if (size && scope.startsWith('cards/')) this.sizeCard(scope.slice('cards/'.length), size);
    if (scope && scope !== mine) return this.delegateBelow(caller, from, agent, task, scope, fresh);
    const all = this.d.store.index.list('agent_profiles', 500, 0);
    const target = all.find((p) => p.id === agent) ?? all.find((p) => String(p.props.name).toLowerCase() === agent.toLowerCase());
    if (!target) throw new HomeError(`no agent ${agent}: the catalog lists them`, 'not-found');
    if (target.props.main) throw new HomeError('the main agent does not delegate to itself');
    const refused = this.d.automated();
    if (refused) throw new HomeError(refused, 'forbidden');
    const fromName = this.nameOf(from);
    const prompt = `${fromName} gives you this task:\n${task}\n\nWhen you are done, end with a short paragraph: what you did, what you found, and anything that needs a decision.`;
    const { session } = await this.d.agents.run({ prompt, profile: target.id, worktree: false }, caller, false, null, { title: cut(task.replace(/\s+/g, ' '), 80), props: { scope: String(from.props.scope ?? 'home'), origin: 'delegate', delegatedBy: from.id, ...(fresh ? { fresh: true } : {}) } });
    const post = this.post(String(from.props.scope ?? 'home'), { author: `agent:${from.props.profile}`, authorName: fromName, kind: 'card', summary: `${fromName} gave ${target.props.name} a task: ${cut(task, 200)}`, card: { package: null, kind: 'task', data: { agent: String(target.props.name), task: cut(task, 500) } }, follows: `sessions/${session}`, session });
    return { session, post };
  }

  /**
   * The card for work handed out on a project with none named: one the task points at (cards/<id>, still open),
   * else a new card in progress, sized as the delegator said (S when it did not), marked as made for it.
   * Null outside a project, without the Board, or for a fresh review (a review belongs to the card it reads).
   */
  private cardFor(scope: string, task: string, fresh: boolean, size?: CardSize): string | null {
    if (!scope.startsWith('workspaces/') || !this.d.store.schema('cards')) return null;
    const ws = scope.slice('workspaces/'.length);
    for (const m of task.matchAll(/cards\/([A-Za-z0-9_-]+)/g)) {
      const c = this.d.store.index.get('cards', m[1]);
      if (c && c.props.workspace === ws && c.props.lane !== 'done') {
        if (size) this.sizeCard(c.id, size);
        return c.id;
      }
    }
    if (fresh) return null;
    const first = task.split('\n').map((l) => l.replace(/^[#>*\-\s]+/, '').trim()).find(Boolean) ?? 'A task';
    const title = cut(first.split(/(?<=[.!?])\s/)[0], 90);
    const id = newId();
    const now = new Date().toISOString();
    this.d.store.write('cards', id, { title, workspace: ws, lane: 'in_progress', laneSince: now, size: size ?? 'S', kind: 'chore', adhoc: true, order: Date.now(), description: task }, null, { kind: 'daemon' });
    return id;
  }

  private sizeCard(id: string, size: CardSize): void {
    const c = this.d.store.index.get('cards', id);
    if (c && c.props.size !== size) this.d.store.write('cards', id, { ...c.props, size }, c.body ?? null, { kind: 'daemon' });
  }

  /** Hand work to an agent on a scope below the delegator's: it is assigned there as a worker if it is not yet. */
  private async delegateBelow(caller: Caller, from: Entity, agent: string, task: string, scope: string, fresh: boolean): Promise<{ session: string | null; post: string; queued?: string }> {
    const scopes = this.d.scopes();
    scopes.check(scope);
    const mine = String(from.props.scope ?? 'home');
    if (!scopes.within(scope, mine)) throw new HomeError(`${scopes.title(scope)} is not under ${scopes.title(mine)}`, 'forbidden');
    const all = this.d.store.index.list('agent_profiles', 500, 0);
    const target = all.find((p) => p.id === agent) ?? all.find((p) => String(p.props.name).toLowerCase() === agent.toLowerCase());
    if (!target || target.props.main) throw new HomeError(`no agent ${agent}: the catalog lists them`, 'not-found');
    if (!scopes.assignmentsOf(scope).some((a) => a.props.profile === target.id)) scopes.assign(scope, target.id, fresh ? 'reviewer' : 'worker');
    const fromName = this.nameOf(from);
    const prompt = `${fromName} gives you this task, on ${scopes.title(scope)}:
${task}

You work on ${scopes.title(scope)}: post there with \`post\`. When you are done, \`report\` up: a one-line headline, a short summary, and any issues (blocking ones first).`;
    const started = await scopes.start(scope, target.id, prompt, 'delegate', caller, task.replace(/\s+/g, ' ').slice(0, 80), { delegatedBy: from.id, ...(fresh ? { fresh: true } : {}) });
    if ('queued' in started) {
      // Drydock runs a few agents at a time: this one starts by itself when there is room (scopes.ts start)
      const post = this.post(mine, { author: `agent:${from.props.profile}`, authorName: fromName, kind: 'card', summary: `${fromName} gave ${target.props.name} a task on ${scopes.title(scope)}: ${task.slice(0, 200)}`, card: { package: null, kind: 'task', data: { agent: String(target.props.name), task: task.slice(0, 500), scope } } });
      return { session: null, post, queued: `Queued, not started yet (${started.queued}). Drydock starts it by itself when there is room: do not hand it out again.` };
    }
    const { session } = started;
    const post = this.post(mine, { author: `agent:${from.props.profile}`, authorName: fromName, kind: 'card', summary: `${fromName} gave ${target.props.name} a task on ${scopes.title(scope)}: ${task.slice(0, 200)}`, card: { package: null, kind: 'task', data: { agent: String(target.props.name), task: task.slice(0, 500), scope } }, follows: `sessions/${session}`, session });
    return { session, post };
  }

  /** A session's report: a headline, a summary (its last answer and what it did), or its transcript. */
  reportOf(sessionId: string, depth: 'headline' | 'summary' | 'full'): { status: string; headline: string | null; text: string } {
    const s = this.d.store.index.get('sessions', sessionId);
    if (!s) throw new HomeError(`no session ${sessionId}`, 'not-found');
    const status = String(s.props.status);
    const headline = (s.props.headline as string) ?? null;
    if (depth === 'headline') return { status, headline, text: headline ?? `${s.props.title} (${status})` };
    const entries = this.d.agents.transcript(sessionId, 0).entries;
    if (depth === 'full') return { status, headline, text: cut(entries.map((e) => `[${e.kind}] ${e.text ?? JSON.stringify(e.data ?? '')}`).join('\n'), 40_000) };
    const lastUser = entries.map((e) => e.kind).lastIndexOf('user');
    const answer = entries.slice(lastUser + 1).filter((e) => e.kind === 'text').map((e) => e.text).join('').trim();
    const tools = entries.filter((e) => e.kind === 'tool').map((e) => e.text);
    return { status, headline, text: `${cut(answer, 3000)}${tools.length ? `\n\nWhat it did: ${cut(tools.join('; '), 1000)}` : ''}` };
  }

  /** Keep an attached file in <library>/attachments/<day>/; returns its path. */
  attach(name: string, data: string): string {
    const day = new Date().toISOString().slice(0, 10);
    const dir = join(this.d.store.lib.root, 'attachments', day);
    mkdirSync(dir, { recursive: true });
    const safe = basename(name).replace(/[^\w.\- ]+/g, '_').slice(0, 120) || 'file';
    let path = join(dir, safe);
    for (let n = 2; existsSync(path); n++) path = join(dir, `${basename(safe, extname(safe))} ${n}${extname(safe)}`);
    writeFileSync(path, Buffer.from(data, 'base64'));
    return path;
  }
}
