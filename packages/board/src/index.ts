// Board's logic: moving cards (with its own hooks around it), keeping when a
// card entered its lane, keeping a workspace with unfinished work from being
// archived, and moving a card as its
// held changes go: submitted for review → in review, sent back → in progress,
// approved → done.
//
// A card has a description and acceptance criteria: a checklist the agent
// working on it ticks (board.check) as each is met, with the evidence (what it
// ran and what that showed), and the reviewer or the user can untick. A card
// with unchecked criteria is not done: agents cannot move it there; the user
// can, saying so (force). A bug card names its reproduction (board.repro): a
// command Drydock runs to prove it fails before the fix and passes after.

// a change set's status → the lane its card belongs in
const LANE_OF: Record<string, string> = { checking: 'in_review', in_review: 'in_review', ready: 'in_review', changes_requested: 'in_progress', applied: 'done', rejected: 'in_progress', reverted: 'in_progress' };
// how long a card may sit in a lane before the board flags it stuck (hours; ui/board.html shows the same)
const STUCK_H: Record<string, number> = { queued: 72, in_progress: 24, in_review: 24 };
const LANE_NAME: Record<string, string> = { queued: 'queued', in_progress: 'in progress', in_review: 'in review' };
const days = (ms: number) => (ms < 48 * 3600_000 ? `${Math.round(ms / 3600_000)} h` : `${Math.round(ms / 86_400_000)} days`);

interface Criterion {
  text: string;
  done: boolean;
  by?: string;
  at?: string;
  /** how it was checked: what was run, and what it showed */
  evidence?: string;
}

/** A card's criteria as a clean list: text items (a plain string is one not yet met). */
export function criteriaOf(v: unknown): Criterion[] {
  if (!Array.isArray(v)) return [];
  return v
    .map((c: any) => (typeof c === 'string' ? { text: c, done: false } : { text: String(c?.text ?? ''), done: c?.done === true, ...(c?.done && c?.by ? { by: String(c.by) } : {}), ...(c?.done && c?.at ? { at: String(c.at) } : {}), ...(c?.done && c?.evidence ? { evidence: String(c.evidence) } : {}) }))
    .map((c) => ({ ...c, text: c.text.trim() }))
    .filter((c) => c.text);
}

const open = (c: Criterion[]) => c.filter((x) => !x.done).length;
const progress = (c: Criterion[]) => (c.length ? `${c.length - open(c)}/${c.length}` : undefined);
const notDone = (c: Criterion[]) => `${open(c)} of ${c.length} acceptance criteria ${open(c) === 1 ? 'is' : 'are'} not met yet`;

/** Who ticked: an agent's name, or You. */
const who = (caller: any) => (caller?.kind === 'agent' ? String(caller.name ?? 'an agent') : caller?.kind === 'user' || caller?.kind === 'local' ? 'You' : String(caller?.kind ?? 'Drydock'));

/** Its worker starts on a card: in progress, from the queue, or back from review when its change is no longer there. */
async function started(card: any, scope: string, ctx: any) {
  let to: string | null = null;
  if (card.props.lane === 'backlog' || card.props.lane === 'queued') to = 'in_progress';
  else if (card.props.lane === 'in_review') {
    const sets = await ctx.host.query('changesets', { scope }, { limit: 50 });
    if (!sets.some((c: any) => ['checking', 'in_review', 'ready'].includes(String(c.props.status)))) to = 'in_progress';
  }
  if (to) await moveCard(ctx, card, to, 'drydock');
}

const LANES_ = ['backlog', 'queued', 'in_progress', 'in_review', 'done'];
// what agents write for a lane, as the board means it
const LANE_WORDS: Record<string, string> = { review: 'in_review', reviewing: 'in_review', progress: 'in_progress', doing: 'in_progress', wip: 'in_progress', started: 'in_progress', queue: 'queued', todo: 'queued', to_do: 'queued', next: 'queued', ready: 'queued', complete: 'done', completed: 'done', finished: 'done', landed: 'done' };

/** A lane as an agent or the user names it ("In review", "in-review", "review") → its id, or null. */
export function laneOf(v: unknown): string | null {
  const w = String(v ?? '').trim().toLowerCase().replace(/[\s-]+/g, '_');
  return LANES_.includes(w) ? w : (LANE_WORDS[w] ?? null);
}

/** A workspace by its id, or by its name or folder as people write it (any case, "knwar-com" for "Knwar.com"). */
async function workspaceOf(ctx: any, asked: string): Promise<any> {
  const byId = await ctx.host.get('workspaces', asked).catch(() => null);
  if (byId) return byId;
  const slug = (v: unknown) => String(v ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  const want = slug(asked);
  const all = await ctx.host.query('workspaces', {}, { limit: 500 });
  return all.find((w: any) => slug(w.props.name) === want) ?? all.find((w: any) => slug(String(w.props.folder ?? '').split('/').pop()) === want) ?? null;
}

/**
 * Every move of a card goes here: the board's own (its worker started, its change moved on, tidy) and board.move.
 * board.card.move.before may send it elsewhere or veto it; after it, board.card.move.after. A move that follows
 * landed work (by: 'drydock', to done) is not vetoed: landed work is done.
 */
async function moveCard(ctx: any, card: any, to: string, by: 'drydock' | 'agent' | 'user', extra: Record<string, unknown> = {}): Promise<string> {
  const from = card.props.lane;
  const out = await ctx.host.hooks.filter('board.card.move.before', { card: card.id, workspace: card.props.workspace, from, to, by });
  if ('veto' in out && !(by === 'drydock' && to === 'done')) {
    if (by === 'drydock') return from; // a package keeps it where it is
    throw new Error(out.veto.message);
  }
  const where = 'value' in out ? (laneOf(out.value.to) ?? to) : to;
  if (where === from) return from;
  await ctx.host.save({ collection: 'cards', id: card.id, props: { ...card.props, lane: where, ...extra }, ifHash: card.hash });
  await ctx.host.hooks.emit('board.card.move.after', { card: card.id, workspace: card.props.workspace, from, to: where, by });
  return where;
}

export default {
  hooks: {
    // a card's criteria are kept clean, with its progress beside them; agents tick through board.check, and cannot finish a card that is not met
    async 'entity.save.before'(payload: any) {
      const input = payload.input;
      if (input.collection !== 'cards') return;
      const props = { ...input.props };
      const criteria = criteriaOf(props.criteria);
      const before = criteriaOf(payload.previous?.props.criteria);
      if (payload.caller?.kind === 'agent') {
        const ticked = criteria.some((c) => before.some((b) => b.text === c.text && b.done !== c.done)) || criteria.some((c) => c.done && !before.some((b) => b.text === c.text));
        if (ticked) return { veto: { code: 'use-board-check', message: 'tick or untick acceptance criteria with board.check' } };
        if (props.lane === 'done' && payload.previous?.props.lane !== 'done' && open(criteria)) return { veto: { code: 'criteria-not-met', message: `${notDone(criteria)}: tick each with board.check as it is met` } };
        // a card an agent blocks says why, in plain words: the user sees it on the board and in what waits
        if (props.blocked === true && payload.previous?.props.blocked !== true && !String(props.blockedWhy ?? '').trim()) return { veto: { code: 'blocked-why', message: 'say why it is blocked (blockedWhy): what it waits for, in plain words for the user' } };
      }
      if (props.blocked !== true) delete props.blockedWhy;
      // when it entered its lane: the board shows how long it has been there, and flags it stuck
      if (props.lane !== payload.previous?.props.lane) props.laneSince = new Date().toISOString();
      else if (payload.previous?.props.laneSince) props.laneSince = payload.previous.props.laneSince;
      if (criteria.length) props.criteria = criteria;
      else delete props.criteria;
      const p = progress(criteria);
      if (p) props.progress = p;
      else delete props.progress;
      return { value: { ...payload, input: { ...input, props } } };
    },

    async 'entity.save.after'(event: any, ctx: any) {
      const saved = event.payload.entity;
      // its worker starts on a card: the card is in progress (from the queue, or back from review when its change is no longer there)
      if (saved.collection === 'sessions' && String(saved.props.scope ?? '').startsWith('cards/') && saved.props.role === 'worker' && event.payload.previous?.props.status !== saved.props.status && ['starting', 'running'].includes(String(saved.props.status))) {
        const card = await ctx.host.get('cards', String(saved.props.scope).slice('cards/'.length)).catch(() => null);
        if (card) await started(card, String(saved.props.scope), ctx);
        return;
      }
      if (saved.collection !== 'changesets' || !String(saved.props.scope ?? '').startsWith('cards/')) return;
      if (!LANE_OF[String(saved.props.status)] || event.payload.previous?.props.status === saved.props.status) return;
      // where the change is now, not as this event saw it: a delivery retried after a later one must not put back an old lane
      const cs = (await ctx.host.get('changesets', saved.id).catch(() => null)) ?? saved;
      const to = LANE_OF[String(cs.props.status)];
      if (!to) return;
      const card = await ctx.host.get('cards', String(cs.props.scope).slice('cards/'.length));
      if (!card || card.props.lane === to) return;
      await moveCard(ctx, card, to, 'drydock');
    },

    // cards the board flags stuck (over their lane's time) wait on the user: one line for them all, opening the board
    async 'workspace.status'(payload: any, ctx: any) {
      const ws = String(payload.workspace);
      const now = Date.now();
      const since = (c: any) => Date.parse(c.props.laneSince ?? '') || c.updatedAt;
      const stuck = (await ctx.host.query('cards', { workspace: ws }, { limit: 1000 }))
        .filter((c: any) => c.props.lane in STUCK_H && now - since(c) > STUCK_H[c.props.lane] * 3600_000)
        .sort((a: any, b: any) => since(a) - since(b));
      // a blocked card waits on whatever it says it waits for: one line each, with why
      const blocked = (await ctx.host.query('cards', { workspace: ws }, { limit: 1000 })).filter((c: any) => c.props.blocked === true && c.props.lane !== 'done');
      const lines = blocked.map((c: any) => ({ text: `“${c.props.title}” is blocked: ${String(c.props.blockedWhy ?? 'it needs your decision').replace(/\.$/, '')}`, waiting: 'you', kind: 'stuck', subject: c.id, href: `workspaces/${ws}/board.board`, since: new Date(since(c)).toISOString(), source: 'board' }));
      if (!stuck.length) return lines.length ? { value: { ...payload, items: [...payload.items, ...lines] } } : undefined;
      const first = stuck[0];
      const text = stuck.length === 1
        ? `“${first.props.title}” is stuck on the Board: ${LANE_NAME[first.props.lane]} for ${days(now - since(first))}`
        : `${stuck.length} cards are stuck on the Board: “${first.props.title}” (${LANE_NAME[first.props.lane]} for ${days(now - since(first))})${stuck.length > 2 ? `, “${stuck[1].props.title}” and ${stuck.length - 2} more` : ` and “${stuck[1].props.title}”`}`;
      const item = { text, waiting: 'you', kind: 'stuck', subject: ws, href: `workspaces/${ws}/board.board`, since: new Date(since(first)).toISOString(), source: 'board' };
      return { value: { ...payload, items: [...payload.items, item, ...lines] } };
    },

    async 'workspace.archive.before'(payload: any, ctx: any) {
      const open = (await ctx.host.query('cards', { workspace: payload.workspace.id }, { limit: 1000 })).filter((c: any) => c.props.lane !== 'done');
      if (open.length) return { veto: { code: 'unfinished-cards', message: `${open.length} card${open.length > 1 ? 's are' : ' is'} not done yet` } };
    },

    // an agent working on a card is told what it is and what "done" means
    async 'agent.run.before'(payload: any, ctx: any) {
      const session = await ctx.host.get('sessions', payload.session.id);
      const scope = String(session?.props.scope ?? '');
      if (!scope.startsWith('cards/')) return;
      const card = await ctx.host.get('cards', scope.slice('cards/'.length));
      if (!card) return;
      const criteria = criteriaOf(card.props.criteria);
      const role = String(session?.props.role ?? '');
      const reviewing = role === 'reviewer' || role === 'senior';
      const lines = [`The card: ${card.props.title} (${card.props.kind === 'bug' ? 'a bug, ' : ''}lane: ${card.props.lane}${card.props.size ? `, size ${card.props.size}` : ''})`];
      if (card.props.description) lines.push(`Description:\n${card.props.description}`);
      // where it sits: its phase's goal, what that phase waits for, what else is in it
      const phase = card.props.phase ? await ctx.host.get('phases', String(card.props.phase)).catch(() => null) : null;
      if (phase) {
        lines.push(`It is part of the phase "${phase.props.name}": ${phase.props.goal ?? ''}`.trim());
        const others = (await ctx.host.query('cards', { phase: phase.id }, { limit: 200 })).filter((c: any) => c.id !== card.id);
        if (others.length) lines.push('The other cards in it:', ...others.slice(0, 30).map((c: any) => `- ${c.props.title} (${c.props.lane === 'done' ? 'done' : c.props.lane})`));
      }
      // how a change is checked here
      const checks = (await ctx.host.get('workspaces', String(card.props.workspace)).catch(() => null))?.props.git?.checks;
      if (checks?.checks?.length) lines.push(`Drydock runs these checks on every version you submit, and a failure comes back to you: ${checks.checks.map((c: any) => `${c.name} (\`${c.command}\`)`).join(', ')}. Run them yourself once, before you submit; while you work, only the tests for what you changed.`);
      else lines.push('This workspace runs no checks on submitted work: nothing verifies it but you and the reviewer. Run the tests that cover what you changed, and say what you ran.');
      if (criteria.length) {
        lines.push(`Acceptance criteria (${progress(criteria)} met):`, ...criteria.map((c, i) => `${i + 1}. [${c.done ? 'x' : ' '}] ${c.text}${c.done && c.evidence ? `\n   evidence (${c.by ?? 'unknown'}): ${c.evidence}` : ''}`));
        lines.push(reviewing ? 'Each tick comes with its evidence. Send the change back for a tick whose evidence does not show it (a claim with no command or output, or output that does not match), and untick it with board.check (done: false).' : 'As you meet each one, tick it with board.check (its number) and the evidence: the command you ran and what it showed, or the file and line that shows it. A tick without evidence is refused. Untick one that turns out not to hold. The card is not done until every one is ticked.');
      }
      if (card.props.kind === 'bug') {
        const r = card.props.repro;
        lines.push(r?.command
          ? `The bug's reproduction: \`${r.command}\`${r.files?.length ? ` (with ${r.files.join(', ')} from your branch)` : ''}. Drydock runs it on the target branch, where it must fail, and on yours, where it must pass, before the change goes on.`
          : 'This is a bug. First reproduce it: write a test that fails because of it, and record it with board.repro (command, and the test files). Then find the cause, fix it, and see the test pass. Drydock runs the test on the target branch, where it must fail, and on your branch, where it must pass: a change without a reproduction is not accepted.');
      }
      return { value: { ...payload, context: [...payload.context, { source: 'board', text: lines.join('\n') }] } };
    },
  },

  tools: {
    /** The board as its tab shows it, for a client with no Board page (a phone). Reads only. */
    async list(args: any, ctx: any) {
      // an agent's own project unless it names another (by id, name or folder)
      const asked = String(args?.workspace ?? '') || String(ctx.caller?.workspace ?? '');
      const ws = asked ? await workspaceOf(ctx, asked) : null;
      if (!ws) throw new Error(asked ? `there is no workspace "${asked}": give its id or its name` : 'say which workspace, by its id or its name');
      const [cards, sessions, sets, phases, profiles] = await Promise.all([
        ctx.host.query('cards', { workspace: ws.id }, { limit: 1000 }),
        ctx.host.query('sessions', {}, { limit: 1000 }),
        ctx.host.query('changesets', { workspace: `workspaces/${ws.id}` }, { limit: 1000 }),
        ctx.host.query('phases', { workspace: ws.id }, { limit: 200 }),
        ctx.host.query('agent_profiles', {}, { limit: 500 }),
      ]);
      const now = Date.now();
      const since = (c: any) => Date.parse(c.props.laneSince ?? '') || c.updatedAt;
      const phaseOf = new Map<string, any>(phases.map((p: any) => [p.id, p]));
      const nameOf = new Map<string, string>(profiles.map((p: any) => [p.id, String(p.props.name)]));
      // as the Board tab: the active phases' cards (and every done one), unless all are asked for
      const shown = phases.filter((p: any) => p.props.status === 'active' || p.props.status === 'review').map((p: any) => p.id);
      const visible = (c: any) => args?.all === true || !shown.length || !c.props.phase || shown.includes(c.props.phase) || c.props.lane === 'done';
      // a card's change, and its run: the live one, else the last
      const changes = new Map<string, any>(sets.filter((s: any) => String(s.props.scope).startsWith('cards/')).map((s: any) => [String(s.props.scope).slice(6), s]));
      const LIVE = ['starting', 'running', 'waiting'];
      const runs = new Map<string, any>();
      for (const s of sessions.filter((s: any) => String(s.props.scope ?? '').startsWith('cards/')).sort((a: any, b: any) => a.updatedAt - b.updatedAt)) {
        const id = String(s.props.scope).slice(6);
        const had = runs.get(id);
        if (!had || !LIVE.includes(had.props.status) || LIVE.includes(s.props.status)) runs.set(id, s);
      }
      const text = (v: unknown) => (typeof v === 'string' && v.trim() ? v : null);
      const card = (c: any) => {
        const crit = criteriaOf(c.props.criteria);
        const at = since(c);
        const run = runs.get(c.id);
        const set = changes.get(c.id);
        const phase = c.props.phase ? phaseOf.get(String(c.props.phase)) : null;
        return {
          id: c.id,
          title: String(c.props.title),
          kind: c.props.kind ?? 'feature',
          size: c.props.size ?? null,
          vertical: c.props.vertical ?? null,
          phase: phase ? { id: phase.id, name: String(phase.props.name ?? ''), status: String(phase.props.status ?? '') } : null,
          description: text(c.props.description),
          what: text(c.props.what),
          where: text(c.props.where),
          verify: text(c.props.verify),
          done: text(c.props.done),
          criteria: crit,
          progress: progress(crit) ?? null,
          blocked: c.props.blocked === true,
          ...(c.props.blocked === true && c.props.blockedWhy ? { blockedWhy: String(c.props.blockedWhy) } : {}),
          parent: c.props.parent ?? null,
          repro: c.props.repro?.command ? String(c.props.repro.command) : null,
          laneSince: new Date(at).toISOString(),
          inLane: days(now - at),
          stuck: c.props.lane in STUCK_H && now - at > STUCK_H[c.props.lane] * 3600_000,
          agent: run ? { session: run.id, name: nameOf.get(String(run.props.profile)) ?? String(run.props.label ?? '').split(' · ')[0], status: String(run.props.status), live: LIVE.includes(run.props.status) } : null,
          change: set ? { id: set.id, status: String(set.props.status) } : null,
        };
      };
      const LANES: [string, string][] = [['backlog', 'Backlog'], ['queued', 'Queued'], ['in_progress', 'In progress'], ['in_review', 'In review'], ['done', 'Done']];
      const keep = Math.max(0, Math.min(200, Number.isInteger(args?.done) ? args.done : 20));
      const lanes = LANES.map(([id, name]) => {
        const all = cards.filter((c: any) => c.props.lane === id && visible(c));
        const sorted = id === 'done' ? all.sort((a: any, b: any) => since(b) - since(a)).slice(0, keep) : all.sort((a: any, b: any) => (a.props.order ?? 0) - (b.props.order ?? 0));
        return { id, name, total: all.length, cards: sorted.map(card) };
      });
      return { workspace: ws.id, name: String(ws.props.name), phases: phases.sort((a: any, b: any) => (a.props.order ?? 0) - (b.props.order ?? 0)).map((p: any) => ({ id: p.id, name: String(p.props.name ?? ''), status: String(p.props.status ?? '') })), lanes };
    },

    async move(args: any, ctx: any) {
      // the card by id (or card), else the one the agent works on; the lane by to (or lane), as people write it
      const fromScope = String(ctx.caller?.scope ?? '').startsWith('cards/') ? String(ctx.caller.scope).slice('cards/'.length) : '';
      const card = await ctx.host.get('cards', String(args?.id ?? args?.card ?? fromScope));
      if (!card) throw new Error('there is no such card');
      const to = laneOf(args?.to ?? args?.lane);
      if (!to) throw new Error(`there is no lane "${args?.to ?? args?.lane ?? ''}": the lanes are ${LANES_.join(', ')}`);
      if (to === card.props.lane) return { id: card.id, lane: to };
      // only the user finishes a card whose criteria are not all met, and says so
      const criteria = criteriaOf(card.props.criteria);
      // (Board's own page calls as the package: that is the user at the board)
      const agent = ctx.caller?.kind === 'agent';
      if (to === 'done' && open(criteria) && !(args.force === true && !agent)) throw new Error(`${notDone(criteria)}${agent ? ': tick each with board.check as it is met' : '; move it anyway with force'}`);
      const order = typeof args.order === 'number' ? args.order : Date.now();
      return { id: card.id, lane: await moveCard(ctx, card, to, agent ? 'agent' : 'user', { order }) };
    },

    /** Put cards in the lane their work says (their latest change; an agent at work on a queued one). */
    async tidy(args: any, ctx: any) {
      const ws = String(args?.workspace ?? '') || (ctx.caller?.kind === 'agent' ? String(ctx.caller.workspace ?? '') : '');
      const cards = await ctx.host.query('cards', ws ? { workspace: ws } : {}, { limit: 1000 });
      const moved: { card: string; title: string; from: string; to: string }[] = [];
      for (const card of cards) {
        const scope = `cards/${card.id}`;
        const latest = (await ctx.host.query('changesets', { scope }, { limit: 50 })).sort((a: any, b: any) => b.updatedAt - a.updatedAt)[0];
        let to = latest ? LANE_OF[String(latest.props.status)] : undefined;
        if (!to && ['backlog', 'queued'].includes(card.props.lane) && (await ctx.host.query('sessions', { scope }, { limit: 50 })).some((x: any) => x.props.role === 'worker')) to = 'in_progress';
        // a card finished by hand stays done; a landed change always means done
        if (!to || to === card.props.lane || (card.props.lane === 'done' && to !== 'done')) continue;
        const now = await moveCard(ctx, card, to, 'drydock');
        if (now !== card.props.lane) moved.push({ card: card.id, title: String(card.props.title), from: String(card.props.lane), to: now });
      }
      return { moved };
    },

    /** Tick or untick an acceptance criterion: the agents working on the card, or the user. */
    async check(args: any, ctx: any) {
      const caller = ctx.caller;
      const fromScope = String(caller?.scope ?? '').startsWith('cards/') ? String(caller.scope).slice('cards/'.length) : undefined;
      const id = String(args?.card ?? fromScope ?? '');
      const card = await ctx.host.get('cards', id);
      if (!card) throw new Error(args?.card ? 'there is no such card' : 'name the card: you are not working on one');
      if (caller?.kind === 'agent' && fromScope !== card.id) throw new Error('only the agents working on this card tick its criteria');
      const criteria = criteriaOf(card.props.criteria);
      // one criterion (item, done, evidence), or several at once (items)
      const asked: any[] = Array.isArray(args?.items) && args.items.length ? args.items : [args];
      const ticked: { item: number; done: boolean }[] = [];
      for (const a of asked) {
        const n = Number(a?.item);
        if (a?.item === undefined) throw new Error('item: the number of the criterion (from 1), or items: several at once');
        if (!Number.isInteger(n) || n < 1 || n > criteria.length) throw new Error(criteria.length ? `item must be 1 to ${criteria.length}` : 'this card has no acceptance criteria');
        const done = a?.done !== false;
        // an agent says how it checked: the command it ran and what that showed, or what it read and where
        const evidence = String(a?.evidence ?? '').trim();
        if (done && caller?.kind === 'agent' && evidence.length < 12) throw new Error(`say how you checked ${asked.length > 1 ? `item ${n}` : 'it'} (evidence): the command you ran and what it showed, or the file and line that shows it`);
        criteria[n - 1] = done ? { text: criteria[n - 1].text, done: true, by: who(caller), at: new Date().toISOString(), ...(evidence ? { evidence: evidence.slice(0, 2000) } : {}) } : { text: criteria[n - 1].text, done: false };
        ticked.push({ item: n, done });
      }
      await ctx.host.save({ collection: 'cards', id: card.id, props: { ...card.props, criteria }, ifHash: card.hash });
      const left = { progress: progress(criteria), open: open(criteria) };
      return ticked.length === 1 ? { card: card.id, ...ticked[0], ...left } : { card: card.id, ticked, ...left };
    },

    /** A bug card's reproduction: the command that fails before the fix and passes after, and the test files it runs (from the fix's branch). */
    async repro(args: any, ctx: any) {
      const caller = ctx.caller;
      const fromScope = String(caller?.scope ?? '').startsWith('cards/') ? String(caller.scope).slice('cards/'.length) : undefined;
      const card = await ctx.host.get('cards', String(args?.card ?? fromScope ?? ''));
      if (!card) throw new Error(args?.card ? 'there is no such card' : 'name the card: you are not working on one');
      if (caller?.kind === 'agent' && fromScope !== card.id) throw new Error('only the agents working on this card set its reproduction');
      const command = String(args?.command ?? '').trim();
      if (!command) throw new Error('command: the test command that shows the bug (it must fail before your fix, and pass after)');
      const files = (Array.isArray(args?.files) ? args.files : []).map(String).map((f: string) => f.trim()).filter(Boolean);
      if (files.some((f: string) => f.startsWith('/') || f.split('/').includes('..'))) throw new Error('files are paths in the project, from its top folder');
      await ctx.host.save({ collection: 'cards', id: card.id, props: { ...card.props, kind: 'bug', repro: { command, files, by: who(caller), at: new Date().toISOString() } }, ifHash: card.hash });
      return { card: card.id, repro: { command, files } };
    },
  },
};
