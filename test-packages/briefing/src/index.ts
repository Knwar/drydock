export default {
  hooks: {
    'agent.run.before': async (payload: any) => {
      if (payload.prompt.includes('forbidden')) return { veto: { code: 'no', message: 'not that' } };
      return { value: { ...payload, context: [...payload.context, { source: 'briefing', text: 'B'.repeat(5000) }] } };
    },
    'agent.run.after': async (event: any, ctx: any) => {
      await ctx.host.save({ collection: 'runs', props: { session: event.payload.session, ok: event.payload.ok } });
    },
  },
};
