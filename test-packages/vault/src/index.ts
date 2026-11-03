export default {
  tools: {
    'vault.peek': async (args: any, ctx: any) => ({ length: (await ctx.host.secret(args.name)).length }),
  },
};
