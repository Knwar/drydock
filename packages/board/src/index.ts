// Board's logic: moving cards (with its own hooks around it), and keeping a
// workspace with unfinished work from being archived.

export default {
  hooks: {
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
