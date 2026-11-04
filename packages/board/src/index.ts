// Board's logic: moving cards (with its own hooks around it), keeping a
// workspace with unfinished work from being archived, and moving a card as its
// held changes go: submitted for review → in review, sent back → in progress,
// approved → done.

// a change set's status → the lane its card belongs in
const LANE_OF: Record<string, string> = { in_review: 'in_review', ready: 'in_review', changes_requested: 'in_progress', applied: 'done', rejected: 'in_progress', reverted: 'in_progress' };

export default {
  hooks: {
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
      const order = typeof args.order === 'number' ? args.order : Date.now();
      await ctx.host.save({ collection: 'cards', id: card.id, props: { ...card.props, lane: to, order }, ifHash: card.hash });
      await ctx.host.hooks.emit('board.card.move.after', { card: card.id, workspace: card.props.workspace, from, to });
      return { id: card.id, lane: to };
    },
  },
};
