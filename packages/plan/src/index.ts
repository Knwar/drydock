// Plan's logic. A plan is a list of phases, each with a goal, what it depends
// on and its cards (sized as T-shirts). The PM proposes one; the user approves
// it from its card; the phases that wait for nothing start at once (their cards
// were on the plan the user approved); a later phase becomes ready when what it
// waits for is done, and the user starts it from its card, so its cards are
// confirmed when it starts. Phases with nothing between them run in parallel.
// A phase is done when its cards are; a card split into parts, when they are.

const SIZES = ['XS', 'S', 'M', 'L', 'XL'] as const;
type Size = (typeof SIZES)[number];
const DEFAULTS = { scale: { XS: 1, S: 2, M: 3, L: 5, XL: 8 } as Record<Size, number>, maxCard: 'M' as Size, phaseCap: 20, parallel: true, askToStart: false };
type Settings = typeof DEFAULTS & { overridden: boolean };

interface DraftCard {
  title: string;
  what?: string;
  /** where the work is: files, folders, part of the app, the spec section */
  where?: string;
  /** how to check it is done: the tests or commands, or what to look at */
  verify?: string;
  outOfScope?: string;
  kind?: string;
  /** a bug: how it shows itself */
  repro?: string;
  /** acceptance criteria; `done` is the single line plans had before */
  criteria?: string[];
  done?: string;
  size: Size;
  vertical?: string;
  agent?: string;
}
interface DraftPhase {
  key: string;
  name: string;
  goal: string;
  dependsOn?: string[];
  vertical?: string;
  cards: DraftCard[];
}

const fail = (msg: string): never => {
  throw new Error(msg);
};
const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
const now = () => new Date().toISOString();

async function settingsOf(ctx: any, workspace: string | null): Promise<Settings> {
  const base = (await ctx.host.get('plan_settings', 'defaults'))?.props ?? {};
  const own = workspace ? (await ctx.host.get('plan_settings', workspace))?.props : null;
  const pick = (k: string) => (own && own[k] !== undefined ? own[k] : base[k] !== undefined ? base[k] : (DEFAULTS as any)[k]);
  return { scale: { ...DEFAULTS.scale, ...(base.scale ?? {}), ...(own?.scale ?? {}) }, maxCard: pick('maxCard'), phaseCap: pick('phaseCap'), parallel: pick('parallel'), askToStart: pick('askToStart'), overridden: Boolean(own) };
}

/** Checks a list of phases: sizes, the largest card, the cap, keys and what they depend on (no loops). */
function check(raw: unknown, s: Settings, known: Set<string>): { phases: DraftPhase[]; points: number } {
  if (!Array.isArray(raw) || !raw.length) fail('a plan needs phases: [{ key, name, goal, dependsOn, cards }]');
  const max = s.scale[s.maxCard];
  const keys = new Set<string>();
  const phases: DraftPhase[] = (raw as any[]).map((p, i) => {
    const key = str(p?.key) || `p${i + 1}`;
    if (keys.has(key) || known.has(key)) fail(`two phases have the key ${key}`);
    keys.add(key);
    const name = str(p?.name) || fail(`phase ${key} needs a name`);
    const goal = str(p?.goal) || fail(`${name} needs a goal: what is true when it is done`);
    if (!Array.isArray(p?.cards) || !p.cards.length) fail(`${name} has no cards`);
    const cards: DraftCard[] = p.cards.map((c: any) => {
      const title = str(c?.title) || fail(`a card in ${name} has no title`);
      const size = String(c?.size ?? '').toUpperCase() as Size;
      if (!SIZES.includes(size)) fail(`${title}: size must be one of ${SIZES.join(', ')}`);
      if (s.scale[size] > max) fail(`${title} is ${size}: the largest card allowed is ${s.maxCard}; split it into smaller cards`);
      const criteria = criteriaOf(c);
      return { title, size, ...briefOf(c, title, criteria), criteria, ...(str(c.vertical) ? { vertical: str(c.vertical) } : {}), ...(str(c.agent) ? { agent: str(c.agent) } : {}) };
    });
    const points = cards.reduce((n, c) => n + s.scale[c.size], 0);
    if (points > s.phaseCap) fail(`${name} holds ${points} points: a phase may hold at most ${s.phaseCap}; split it into two phases`);
    return { key, name, goal, dependsOn: Array.isArray(p.dependsOn) ? p.dependsOn.map(String) : [], ...(str(p.vertical) ? { vertical: str(p.vertical) } : {}), cards };
  });
  for (const p of phases) for (const d of p.dependsOn ?? []) if (!keys.has(d) && !known.has(d)) fail(`${p.name} depends on ${d}, which is not a phase`);
  // no loops: walk each phase's dependencies
  const by = new Map(phases.map((p) => [p.key, p]));
  const seen = new Map<string, 'walking' | 'done'>();
  const walk = (k: string) => {
    if (seen.get(k) === 'done' || !by.has(k)) return;
    if (seen.get(k) === 'walking') fail(`phases depend on each other in a loop (${k})`);
    seen.set(k, 'walking');
    for (const d of by.get(k)!.dependsOn ?? []) walk(d);
    seen.set(k, 'done');
  };
  for (const p of phases) walk(p.key);
  return { phases, points: phases.reduce((n, p) => n + p.cards.reduce((m, c) => m + s.scale[c.size], 0), 0) };
}

const pmOnly = (ctx: any): string => {
  const c = ctx.caller;
  if (c?.kind !== 'agent' || !c.pm || !c.workspace) fail('only the workspace’s PM plans its work');
  return c.workspace;
};
const userOnly = (ctx: any) => {
  if (ctx.caller?.kind === 'agent') fail('the user decides this, not an agent');
};

const phasesOf = (ctx: any, workspace: string) => ctx.host.query('phases', { workspace }, { limit: 1000 });

async function post(ctx: any, scope: string, summary: string, card: { kind: string; data: unknown } | null, text?: string, wake?: string) {
  return ctx.host.post({ scope, summary, ...(card ? { card } : { text: text ?? summary }), ...(wake ? { wake } : {}) });
}

/** A planned card's acceptance criteria: its list, and the single `done` line plans had before. */
function criteriaOf(c: any): string[] {
  const list = Array.isArray(c?.criteria) ? c.criteria.map(str) : [];
  return [...list, str(c?.done)].filter(Boolean);
}

const KINDS = ['feature', 'bug', 'chore', 'spike'];

/**
 * What a card must say: it is most of what the agent who picks it up is told.
 * What to do and why, where the work is, how to check it is done, and checkable
 * criteria; a bug says how it shows itself. Refused when one is missing.
 */
function briefOf(c: any, title: string, criteria: string[]) {
  const what = str(c?.what);
  const where = str(c?.where);
  const verify = str(c?.verify);
  if (what.split(/\s+/).filter(Boolean).length < 8) fail(`${title}: say what to do and why (what), in a sentence or more: it is most of what the agent who picks it up is told`);
  if (!where) fail(`${title}: say where the work is (where): the files, folders or part of the app, or the spec section`);
  if (!verify) fail(`${title}: say how to check it is done (verify): the tests or commands to run, or what to look at`);
  if (!criteria.length) fail(`${title}: give its acceptance criteria, each a checkable statement`);
  const kind = KINDS.includes(String(c?.kind)) ? String(c.kind) : undefined;
  if (kind === 'bug' && !str(c?.repro)) fail(`${title} is a bug: say how it shows itself (repro): the steps, or the command that fails`);
  return { what, where, verify, ...(str(c?.outOfScope) ? { outOfScope: str(c.outOfScope) } : {}), ...(kind ? { kind } : {}), ...(kind === 'bug' ? { repro: str(c.repro) } : {}) };
}

/** A card's description, from its brief: what, then where, how to verify, what is out of scope, how a bug shows itself. */
const describe = (c: any) =>
  [c.what, c.where && `**Where:** ${c.where}`, c.verify && `**Verify:** ${c.verify}`, c.outOfScope && `**Out of scope:** ${c.outOfScope}`, c.repro && `**How it shows:** ${c.repro}`, c.agent && `Suggested: ${c.agent}`].filter(Boolean).join('\n\n');

/** Put a phase's cards on the board and make it active; the PM is told to hand them out. */
async function start(ctx: any, phase: any) {
  const draft: DraftCard[] = phase.props.draft ?? [];
  const made: string[] = [];
  for (const c of draft) {
    const description = describe(c);
    const criteria = criteriaOf(c).map((text) => ({ text, done: false }));
    const card = await ctx.host.save({ collection: 'cards', props: { title: c.title, workspace: phase.props.workspace, lane: 'queued', phase: phase.id, size: c.size, order: Date.now() + made.length, ...(c.vertical ?? phase.props.vertical ? { vertical: c.vertical ?? phase.props.vertical } : {}), ...(description ? { description } : {}), ...(criteria.length ? { criteria } : {}), ...(c.kind ? { kind: c.kind } : {}) } });
    made.push(card.id);
  }
  await ctx.host.save({ collection: 'phases', id: phase.id, props: { ...phase.props, status: 'active', started: now() }, ifHash: phase.hash });
  await overtake(ctx, phase.props.workspace);
  await post(ctx, `workspaces/${phase.props.workspace}`, `Started ${phase.props.name}: ${made.length} card${made.length === 1 ? '' : 's'} on the board (${phase.props.points} points)`, null, undefined, `${phase.props.name} has started: ${made.length} cards are queued on the board (${made.map((id) => `cards/${id}`).join(', ')}). Hand each to an agent by what it is good at, with \`delegate\` on its card.`);
}

/** A proposed revision that would replace a phase which has started since is out of date: it can no longer be approved as it is. */
function staleIn(plan: any, phases: any[]): string[] {
  // by key, or by name: two proposals of the same change rarely keep the key
  const started = phases.filter((p: any) => !['planned', 'ready'].includes(p.props.status) && p.props.plan !== plan.id);
  const name = (v: unknown) => String(v ?? '').trim().toLowerCase();
  return started.filter((p: any) => (plan.props.draft ?? []).some((d: any) => d.key === p.props.key || name(d.name) === name(p.props.name))).map((p: any) => String(p.props.name));
}

async function overtake(ctx: any, workspace: string) {
  const phases = await phasesOf(ctx, workspace);
  for (const plan of await ctx.host.query('plans', { workspace, status: 'proposed' }, { limit: 20 })) {
    if (!plan.props.revision) continue;
    const stale = staleIn(plan, phases);
    if (!stale.length) continue;
    await ctx.host.save({ collection: 'plans', id: plan.id, props: { ...plan.props, status: 'superseded', overtaken: stale } });
    await post(ctx, `workspaces/${workspace}`, `The proposed changes to the plan, “${plan.props.title}”, are out of date: ${stale.join(', ')} started since. Nothing waits for you on them.`, null);
  }
}

/**
 * Phases whose dependencies are done start: the user approved the whole plan, so a later phase starts by itself when
 * the one before is done. With "ask before each phase" set, a later one waits as ready for the user to start it.
 */
async function advance(ctx: any, workspace: string, approved: boolean) {
  const s = await settingsOf(ctx, workspace);
  const startNow = approved || !s.askToStart;
  const all = await phasesOf(ctx, workspace);
  const done = new Set(all.filter((p: any) => p.props.status === 'done').map((p: any) => p.props.key));
  const busy = all.some((p: any) => ['ready', 'active', 'review'].includes(p.props.status));
  const waiting = all.filter((p: any) => p.props.status === 'planned' && (p.props.dependsOn ?? []).every((d: string) => done.has(d))).sort((a: any, b: any) => a.props.order - b.props.order);
  // in parallel unless the settings say one at a time
  const next = s.parallel ? waiting : busy ? [] : waiting.slice(0, 1);
  for (const p of next) {
    if (startNow) await start(ctx, p);
    else {
      const ready = await ctx.host.save({ collection: 'phases', id: p.id, props: { ...p.props, status: 'ready' }, ifHash: p.hash });
      await post(ctx, `workspaces/${workspace}`, `${p.props.name} can start: ${(p.props.draft ?? []).length} cards, ${p.props.points} points`, { kind: 'phase', data: { phase: ready.id } }, undefined, `${p.props.name} is ready to start. Look at its cards against what the earlier phases taught; if they should change, propose it with plan.revise. The user starts it from its card.`);
    }
  }
}

/** A phase's progress follows its cards: all in review or done → review; all done → done, and what waited for it moves on. */
async function progress(ctx: any, phaseId: string) {
  const phase = await ctx.host.get('phases', phaseId);
  if (!phase || !['active', 'review'].includes(phase.props.status)) return;
  const cards = await ctx.host.query('cards', { phase: phaseId }, { limit: 1000 });
  if (!cards.length) return;
  const lanes = cards.map((c: any) => c.props.lane);
  const status = lanes.every((l: string) => l === 'done') ? 'done' : lanes.every((l: string) => l === 'done' || l === 'in_review') ? 'review' : 'active';
  if (status === phase.props.status) return;
  await ctx.host.save({ collection: 'phases', id: phase.id, props: { ...phase.props, status, ...(status === 'done' ? { finished: now() } : {}) }, ifHash: phase.hash });
  if (status !== 'done') return;
  // what it took, beside what it was sized at: the PM sizes better next time
  let runs = 0;
  let turns = 0;
  for (const c of cards) {
    const sessions = await ctx.host.query('sessions', { scope: `cards/${c.id}` }, { limit: 200 });
    runs += sessions.length;
    turns += sessions.reduce((n: number, x: any) => n + Number(x.props.turns ?? 0), 0);
  }
  await post(ctx, `workspaces/${phase.props.workspace}`, `${phase.props.name} is done: ${cards.length} cards, ${phase.props.points} points; it took ${runs} agent run${runs === 1 ? '' : 's'} (${turns} prompts)`, null, undefined, `${phase.props.name} is done (${phase.props.points} points; ${runs} agent runs, ${turns} prompts). Compare that with how you sized it, and keep a lesson with \`learn\` if the sizes were off.`);
  await advance(ctx, phase.props.workspace, false);
}

export default {
  hooks: {
    async 'workspace.status'(payload: any, ctx: any) {
      const ws = String(payload.workspace);
      const tab = `workspaces/${ws}/plan.plan`;
      const items: any[] = [];
      const phases = await phasesOf(ctx, ws);
      const finished = new Set(phases.filter((p: any) => p.props.status === 'done').map((p: any) => p.props.key));
      for (const p of await ctx.host.query('plans', { workspace: ws, status: 'proposed' }, { limit: 20 })) {
        // changes overtaken by a step that started since wait on nobody (approving them is refused)
        if (p.props.revision && staleIn(p, phases).length) continue;
        // what it holds back: the steps approving starts at once, and their tasks
        const first = ((p.props.draft ?? []) as DraftPhase[]).filter((d) => (d.dependsOn ?? []).every((k) => finished.has(k)));
        const n = first.reduce((k, d) => k + d.cards.length, 0);
        const starts = first.length ? `: approving starts ${first.map((d) => `“${d.name}”`).join(', ')} (${n} task${n === 1 ? '' : 's'})` : '';
        items.push({ text: `${p.props.revision ? 'Changes to the plan' : 'The plan'} “${p.props.title}” ${p.props.revision ? 'wait' : 'waits'} for your approval${starts}`, waiting: 'you', kind: 'plan', subject: p.id, href: tab, since: new Date(p.updatedAt).toISOString(), source: 'plan' });
      }
      for (const p of phases) {
        const at = { href: tab, since: new Date(p.updatedAt).toISOString(), source: 'plan' };
        if (p.props.status === 'ready') items.push({ text: `${p.props.name} is ready: start it from its card on the plan`, waiting: 'you', kind: 'phase', subject: p.id, ...at });
        else if (p.props.status === 'active' || p.props.status === 'review') {
          const cards = await ctx.host.query('cards', { phase: p.id }, { limit: 500 });
          const done = cards.filter((c: any) => c.props.lane === 'done').length;
          // progress only: its cards' own agents have the work (and the Board says when one stalls), so it never counts as the PM's stall
          // a phase in review is its reviewer's work; a change that waits for the user is listed on its own (the workspace's status)
          const reading = cards.filter((c: any) => c.props.lane === 'in_review').length;
          items.push({ text: `${p.props.name} is under way: ${done} of ${cards.length} card${cards.length === 1 ? '' : 's'} done${reading ? `, ${reading} being reviewed` : ''}`, waiting: 'agent', agent: 'The team', ...at });
        }
      }
      if (!items.length) return;
      return { value: { ...payload, items: [...payload.items, ...items] } };
    },

    async 'entity.save.after'(event: any, ctx: any) {
      const card = event.payload.entity;
      if (card.collection !== 'cards' || event.payload.previous?.props.lane === card.props.lane) return;
      // a card split into parts is done when they are
      if (card.props.parent && card.props.lane === 'done') {
        const parts = await ctx.host.query('cards', { parent: card.props.parent }, { limit: 200 });
        const parent = await ctx.host.get('cards', card.props.parent);
        if (parent && parent.props.lane !== 'done' && parts.every((p: any) => p.props.lane === 'done')) await ctx.host.save({ collection: 'cards', id: parent.id, props: { ...parent.props, lane: 'done' }, ifHash: parent.hash });
      }
      if (card.props.phase) await progress(ctx, String(card.props.phase));
    },
  },

  tools: {
    async roadmap(args: any, ctx: any) {
      const ws = str(args?.workspace) || String(ctx.caller?.workspace ?? '');
      if (!ws) fail('say which workspace');
      const all = (await phasesOf(ctx, ws)).sort((a: any, b: any) => a.props.order - b.props.order);
      const byKey = new Map(all.map((p: any) => [p.props.key, p.props.name]));
      const steps = [];
      for (const p of all) {
        const cards = ['active', 'review', 'done'].includes(p.props.status) ? await ctx.host.query('cards', { phase: p.id }, { limit: 500 }) : [];
        const total = cards.length || (p.props.draft ?? []).length;
        steps.push({ id: p.id, name: p.props.name, goal: p.props.goal ?? null, status: p.props.status === 'review' ? 'active' : p.props.status, done: cards.filter((c: any) => c.props.lane === 'done').length, total, after: (p.props.dependsOn ?? []).map((k: string) => byKey.get(k) ?? k) });
      }
      const waiting: any[] = [];
      for (const plan of (await ctx.host.query('plans', { workspace: ws, status: 'proposed' }, { limit: 20 })).sort((a: any, b: any) => a.updatedAt - b.updatedAt)) {
        if (plan.props.revision && staleIn(plan, all).length) continue;
        const draft: DraftPhase[] = plan.props.draft ?? [];
        const done = new Set(all.filter((p: any) => p.props.status === 'done').map((p: any) => p.props.key));
        // what approving starts at once: its phases that wait for nothing not done
        const first = draft.filter((d) => (d.dependsOn ?? []).every((k) => done.has(k)));
        waiting.push({ kind: 'plan', id: plan.id, title: plan.props.title, revision: Boolean(plan.props.revision), steps: draft.length, starts: first.map((d) => d.name), tasks: first.reduce((n, d) => n + d.cards.length, 0), dropping: plan.props.dropping ?? [] });
      }
      for (const p of all.filter((x: any) => x.props.status === 'ready')) waiting.push({ kind: 'phase', id: p.id, title: p.props.name, tasks: (p.props.draft ?? []).length });
      return { steps, waiting, askToStart: (await settingsOf(ctx, ws)).askToStart };
    },

    async settings(args: any, ctx: any) {
      // an agent's own workspace unless it names another by id
      const asked = str(args?.workspace);
      const known = asked ? await ctx.host.get('workspaces', asked) : null;
      return settingsOf(ctx, known ? asked : (ctx.caller?.workspace ?? null));
    },

    async save_settings(args: any, ctx: any) {
      userOnly(ctx);
      const id = str(args?.workspace) || 'defaults';
      if (args?.clear && id !== 'defaults') {
        await ctx.host.delete('plan_settings', id);
        return settingsOf(ctx, id);
      }
      const scale: Record<string, number> = {};
      for (const k of SIZES) {
        const v = Number(args?.scale?.[k] ?? DEFAULTS.scale[k]);
        if (!Number.isFinite(v) || v <= 0 || v > 100) fail(`${k} must be between 1 and 100 points`);
        scale[k] = v;
      }
      for (let i = 1; i < SIZES.length; i++) if (scale[SIZES[i]] < scale[SIZES[i - 1]]) fail('each size must be worth at least as much as the one before');
      const maxCard = String(args?.maxCard ?? DEFAULTS.maxCard).toUpperCase();
      if (!SIZES.includes(maxCard as Size)) fail(`the largest card must be one of ${SIZES.join(', ')}`);
      const phaseCap = Number(args?.phaseCap ?? DEFAULTS.phaseCap);
      if (!Number.isFinite(phaseCap) || phaseCap < scale[maxCard as Size]) fail(`a phase must hold at least one ${maxCard} card (${scale[maxCard as Size]} points)`);
      await ctx.host.save({ collection: 'plan_settings', id, props: { scale, maxCard, phaseCap, parallel: args?.parallel !== false, askToStart: args?.askToStart === true } });
      return settingsOf(ctx, id === 'defaults' ? null : id);
    },

    async propose(args: any, ctx: any) {
      const workspace = pmOnly(ctx);
      const s = await settingsOf(ctx, workspace);
      const { phases, points } = check(args?.phases, s, new Set());
      const title = str(args?.title) || 'Plan';
      const plan = await ctx.host.save({ collection: 'plans', props: { workspace, title, status: 'proposed', points, by: ctx.caller.name ?? 'PM', draft: phases } });
      await post(ctx, `workspaces/${workspace}`, `${ctx.caller.name ?? 'The PM'} proposes a plan: ${title} (${phases.length} phases, ${points} points)`, { kind: 'plan', data: { plan: plan.id } });
      return { plan: plan.id, phases: phases.length, points };
    },

    async revise(args: any, ctx: any) {
      const workspace = pmOnly(ctx);
      const s = await settingsOf(ctx, workspace);
      const existing = await phasesOf(ctx, workspace);
      const kept = existing.filter((p: any) => !['planned', 'ready'].includes(p.props.status));
      if (!existing.length) fail('there is no approved plan to revise; propose one with plan.propose');
      const { phases, points } = check(args?.phases, s, new Set(kept.map((p: any) => p.props.key)));
      const title = str(args?.title) || 'Changes to the plan';
      const plan = await ctx.host.save({ collection: 'plans', props: { workspace, title, status: 'proposed', revision: true, points, by: ctx.caller.name ?? 'PM', draft: phases, why: str(args?.why), dropping: existing.filter((p: any) => ['planned', 'ready'].includes(p.props.status) && !phases.some((n) => n.key === p.props.key)).map((p: any) => p.props.name) } });
      await post(ctx, `workspaces/${workspace}`, `${ctx.caller.name ?? 'The PM'} proposes changes to the plan: ${title}`, { kind: 'plan', data: { plan: plan.id } });
      return { plan: plan.id };
    },

    async approve(args: any, ctx: any) {
      userOnly(ctx);
      const plan = await ctx.host.get('plans', str(args?.plan));
      if (!plan) fail('there is no such plan');
      if (plan.props.status !== 'proposed') fail(`that plan is ${plan.props.status.replace('_', ' ')} already`);
      const workspace = plan.props.workspace;
      const s = await settingsOf(ctx, workspace);
      const existing = await phasesOf(ctx, workspace);
      // a revision written before one of its phases started would start it again: refuse it, and say so
      const stale = plan.props.revision ? staleIn(plan, existing) : [];
      if (stale.length) {
        await ctx.host.save({ collection: 'plans', id: plan.id, props: { ...plan.props, status: 'superseded', overtaken: stale }, ifHash: plan.hash });
        fail(`these changes are out of date: ${stale.join(', ')} started after they were proposed. Ask the PM for new changes if they still matter`);
      }
      // a revision replaces the phases not started yet; a new plan sits beside what is there
      if (plan.props.revision) for (const p of existing.filter((x: any) => ['planned', 'ready'].includes(x.props.status))) await ctx.host.delete('phases', p.id);
      let order = existing.reduce((n: number, p: any) => Math.max(n, p.props.order ?? 0), 0);
      for (const p of plan.props.draft as DraftPhase[]) {
        await ctx.host.save({ collection: 'phases', props: { workspace, plan: plan.id, key: p.key, name: p.name, goal: p.goal, order: ++order, dependsOn: p.dependsOn ?? [], ...(p.vertical ? { vertical: p.vertical } : {}), status: 'planned', points: p.cards.reduce((n, c) => n + s.scale[c.size], 0), draft: p.cards } });
      }
      for (const old of await ctx.host.query('plans', { workspace, status: 'approved' }, { limit: 100 })) if (plan.props.revision) await ctx.host.save({ collection: 'plans', id: old.id, props: { ...old.props, status: 'superseded' } });
      await ctx.host.save({ collection: 'plans', id: plan.id, props: { ...plan.props, status: 'approved', approved: now() }, ifHash: plan.hash });
      // the user saw these cards on the plan: the phases that wait for nothing start now
      await advance(ctx, workspace, true);
      return { approved: plan.id };
    },

    async send_back(args: any, ctx: any) {
      userOnly(ctx);
      const plan = await ctx.host.get('plans', str(args?.plan));
      if (!plan || plan.props.status !== 'proposed') fail('there is no proposed plan like that');
      const comments = str(args?.comments) || fail('say what should change');
      await ctx.host.save({ collection: 'plans', id: plan.id, props: { ...plan.props, status: 'sent_back', comments }, ifHash: plan.hash });
      await post(ctx, `workspaces/${plan.props.workspace}`, `Sent the plan back: ${comments}`, null, undefined, `The user sent the plan "${plan.props.title}" back: ${comments}. Change it and propose it again.`);
      return { sentBack: plan.id };
    },

    async start_phase(args: any, ctx: any) {
      userOnly(ctx);
      const phase = await ctx.host.get('phases', str(args?.phase));
      if (!phase) fail('there is no such phase');
      if (phase.props.status !== 'ready') fail(`${phase.props.name} is ${phase.props.status}, not ready to start`);
      await start(ctx, phase);
      return { started: phase.id };
    },

    async split_card(args: any, ctx: any) {
      const c = ctx.caller;
      const card = await ctx.host.get('cards', str(args?.card));
      if (!card) fail('there is no such card');
      const workspace = card.props.workspace;
      const team = card.props.vertical ? (await ctx.host.query('teams', { workspace, vertical: card.props.vertical }, { limit: 1 }))[0] : null;
      const over = c?.kind === 'agent' && c.workspace === workspace && (c.pm || (['lead', 'senior'].includes(c.role) && (c.scope === `cards/${card.id}` || (team && c.scope === `teams/${team.id}`))));
      if (c?.kind === 'agent' && !over) fail('only the PM, or a team lead or senior over this card, breaks it down');
      const s = await settingsOf(ctx, workspace);
      if (!Array.isArray(args?.into) || args.into.length < 2) fail('break it into two or more cards');
      const parts = (args.into as any[]).map((p) => {
        const title = str(p?.title) || fail('each part needs a title');
        const size = String(p?.size ?? '').toUpperCase() as Size;
        if (!SIZES.includes(size)) fail(`${title}: size must be one of ${SIZES.join(', ')}`);
        if (s.scale[size] > s.scale[s.maxCard]) fail(`${title} is ${size}: the largest card allowed is ${s.maxCard}`);
        const criteria = criteriaOf(p);
        return { title, size, ...briefOf(p, title, criteria), criteria };
      });
      const made: string[] = [];
      for (const p of parts) {
        const x = await ctx.host.save({ collection: 'cards', props: { title: p.title, workspace, lane: 'queued', parent: card.id, size: p.size, order: Date.now() + made.length, ...(card.props.phase ? { phase: card.props.phase } : {}), ...(card.props.vertical ? { vertical: card.props.vertical } : {}), description: describe(p), ...(p.criteria.length ? { criteria: p.criteria.map((text: string) => ({ text, done: false })) } : {}), ...(p.kind ? { kind: p.kind } : {}) } });
        made.push(x.id);
      }
      return { parts: made };
    },
  },
};
