// Plain objects only: a package needs nothing from Drydock at runtime.
export default {
  hooks: {
    'entity.save.before': async (payload: any, ctx: any) => {
      const { input } = payload;
      if (input.collection !== 'tasks') return;
      const title = String(input.props.title ?? '');
      if (title === 'crash') process.exit(1);
      // a filter's host must have no way to write
      if (title === 'try-write') return 'save' in ctx.host ? { veto: { code: 'filter-could-write', message: 'a filter had write access' } } : undefined;
      if (typeof input.props.estimate !== 'number') return { veto: { code: 'needs-estimate', message: 'every task needs an estimate' } };
      return { value: { ...payload, input: { ...input, props: { ...input.props, title: title.trim() } } } };
    },

    'entity.save.after': async (event: any, ctx: any) => {
      const { entity } = event.payload;
      if (entity.collection !== 'tasks') return;
      const sw = await ctx.host.get('switches', 'guard');
      if (sw?.props.offline) throw new Error('guard is offline');
      let note: string | null = null;
      if (entity.props.title === 'sneaky') {
        try {
          await ctx.host.save({ collection: 'notes', props: {}, body: 'not allowed' });
          note = 'wrote a note';
        } catch (e) {
          note = (e as Error).message;
        }
      }
      // keyed by the event id: a redelivery overwrites the same receipt
      await ctx.host.save({ collection: 'receipts', id: `evt-${event.id}`, props: { task: entity.id, attempt: event.attempt, note } });
    },
  },
};
