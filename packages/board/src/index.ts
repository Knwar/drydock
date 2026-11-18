// Board's logic: moving cards (with its own hooks around it), keeping when a
// card entered its lane, keeping a workspace with unfinished work from being
// archived, and moving a card as its
// held changes go: submitted for review → in review, sent back → in progress,
// approved → done.
//
// A card has a description and acceptance criteria: a checklist the agent
// working on it ticks (board.check) as each is met, and the reviewer or the
// user can untick. A card with unchecked criteria is not done: agents cannot
// move it there; the user can, saying so (force).

// a change set's status → the lane its card belongs in
const LANE_OF: Record<string, string> = { in_review: 'in_review', ready: 'in_review', changes_requested: 'in_progress', applied: 'done', rejected: 'in_progress', reverted: 'in_progress' };

interface Criterion {
  text: string;
  done: boolean;
  by?: string;
  at?: string;
}

/** A card's criteria as a clean list: text items (a plain string is one not yet met). */
export function criteriaOf(v: unknown): Criterion[] {
  if (!Array.isArray(v)) return [];
  return v
    .map((c: any) => (typeof c === 'string' ? { text: c, done: false } : { text: String(c?.text ?? ''), done: c?.done === true, ...(c?.done && c?.by ? { by: String(c.by) } : {}), ...(c?.done && c?.at ? { at: String(c.at) } : {}) }))
    .map((c) => ({ ...c, text: c.text.trim() }))
    .filter((c) => c.text);
}

const open = (c: Criterion[]) => c.filter((x) => !x.done).length;
const progress = (c: Criterion[]) => (c.length ? `${c.length - open(c)}/${c.length}` : undefined);
const notDone = (c: Criterion[]) => `${open(c)} of ${c.length} acceptance criteria ${open(c) === 1 ? 'is' : 'are'} not met yet`;

/** Who ticked: an agent's name, or You. */
const who = (caller: any) => (caller?.kind === 'agent' ? String(caller.name ?? 'an agent') : caller?.kind === 'user' || caller?.kind === 'local' ? 'You' : String(caller?.kind ?? 'Drydock'));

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
      }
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
      const cs = event.payload.entity;
      if (cs.collection !== 'changesets' || !String(cs.props.scope ?? '').startsWith('cards/')) return;
      const to = LANE_OF[String(cs.props.status)];
      if (!to || event.payload.previous?.props.status === cs.props.status) return;
      const card = await ctx.host.get('cards', String(cs.props.scope).slice('cards/'.length));
      if (!card || card.props.lane === to) return;
      await ctx.host.save({ collection: 'cards', id: card.id, props: { ...card.props, lane: to }, ifHash: card.hash });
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
      const lines = [`The card: ${card.props.title} (lane: ${card.props.lane}${card.props.size ? `, size ${card.props.size}` : ''})`];
      if (card.props.description) lines.push(`Description:\n${card.props.description}`);
      if (criteria.length) {
        lines.push(`Acceptance criteria (${progress(criteria)} met):`, ...criteria.map((c, i) => `${i + 1}. [${c.done ? 'x' : ' '}] ${c.text}`));
        lines.push('As you meet each one, tick it with board.check (its number). Untick one that turns out not to hold. The card is not done until every one is ticked.');
      }
      return { value: { ...payload, context: [...payload.context, { source: 'board', text: lines.join('\n') }] } };
    },
  },

  tools: {
    async move(args: any, ctx: any) {
      const card = await ctx.host.get('cards', String(args?.id ?? ''));
      if (!card) throw new Error('there is no such card');
      const from = card.props.lane;
      const out = await ctx.host.hooks.filter('board.card.move.before', { card: card.id, workspace: card.props.workspace, from, to: args.to });
      if ('veto' in out) throw new Error(out.veto.message);
      const to = out.value.to;
      if (to === from) return { id: card.id, lane: to };
      // only the user finishes a card whose criteria are not all met, and says so
      const criteria = criteriaOf(card.props.criteria);
      // (Board's own page calls as the package: that is the user at the board)
      const agent = ctx.caller?.kind === 'agent';
      if (to === 'done' && open(criteria) && !(args.force === true && !agent)) throw new Error(`${notDone(criteria)}${agent ? ': tick each with board.check as it is met' : '; move it anyway with force'}`);
      const order = typeof args.order === 'number' ? args.order : Date.now();
      await ctx.host.save({ collection: 'cards', id: card.id, props: { ...card.props, lane: to, order }, ifHash: card.hash });
      await ctx.host.hooks.emit('board.card.move.after', { card: card.id, workspace: card.props.workspace, from, to });
      return { id: card.id, lane: to };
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
      const n = Number(args?.item);
      if (!Number.isInteger(n) || n < 1 || n > criteria.length) throw new Error(criteria.length ? `item must be 1 to ${criteria.length}` : 'this card has no acceptance criteria');
      const done = args?.done !== false;
      criteria[n - 1] = done ? { text: criteria[n - 1].text, done: true, by: who(caller), at: new Date().toISOString() } : { text: criteria[n - 1].text, done: false };
      await ctx.host.save({ collection: 'cards', id: card.id, props: { ...card.props, criteria }, ifHash: card.hash });
      return { card: card.id, item: n, done, progress: progress(criteria), open: open(criteria) };
    },
  },
};
