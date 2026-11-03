// Reading list's code: a filter on every save, and the finish tool, which runs
// this package's own hook points around what it does.

export default {
  hooks: {
    // a filter: read-only host, at most 200 ms; return nothing, { value } or { veto }
    'entity.save.before'(payload: any) {
      const { input } = payload;
      if (input.collection !== 'books') return;
      const title = String(input.props.title ?? '').trim();
      if (!title) return { veto: { code: 'no-title', message: 'a book needs a title' } };
      return { value: { ...payload, input: { ...input, props: { status: 'to-read', ...input.props, title } } } };
    },
  },

  tools: {
    async finish(args: any, ctx: any) {
      const book = await ctx.host.get('books', String(args?.id ?? ''));
      if (!book) throw new Error('there is no such book');
      const out = await ctx.host.hooks.filter('reading-list.book.finish.before', { book: book.id, rating: args.rating ?? null });
      if ('veto' in out) throw new Error(out.veto.message);
      const rating = out.value.rating;
      await ctx.host.save({ collection: 'books', id: book.id, props: { ...book.props, status: 'read', ...(rating ? { rating } : {}) }, ifHash: book.hash });
      await ctx.host.hooks.emit('reading-list.book.finish.after', { book: book.id, rating });
      return { id: book.id, status: 'read' };
    },
  },
};
