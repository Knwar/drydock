// Projects' tools. Each one runs the package's own hooks, so other packages
// can change or stop what happens (before) and react to it (after).

const today = () => new Date().toISOString().slice(0, 10);

export default {
  tools: {
    async create(args: any, ctx: any) {
      const draft = { status: 'active', started: today(), ...(args?.props ?? {}) };
      const out = await ctx.host.hooks.filter('projects.project.create.before', { project: draft });
      if ('veto' in out) throw new Error(out.veto.message);
      const saved = await ctx.host.save({ collection: 'projects', props: out.value.project });
      await ctx.host.hooks.emit('projects.project.create.after', { project: { id: saved.id, ...saved.props } });
      return { id: saved.id };
    },

    async archive(args: any, ctx: any) {
      const current = await ctx.host.get('projects', String(args?.id ?? ''));
      if (!current) throw new Error('there is no such project');
      const project = { id: current.id, ...current.props };
      const out = await ctx.host.hooks.filter('projects.project.archive.before', { project });
      if ('veto' in out) throw new Error(out.veto.message);
      await ctx.host.save({ collection: 'projects', id: current.id, props: { ...current.props, status: 'archived' } });
      await ctx.host.hooks.emit('projects.project.archive.after', { project: { ...project, status: 'archived' } });
      return { id: current.id };
    },
  },
};
