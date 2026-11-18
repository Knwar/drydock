import { join } from 'node:path';

const node = process.execPath;
const until = async (fn: () => Promise<boolean>) => {
  for (let i = 0; i < 200; i++) {
    if (await fn()) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error('timed out');
};

export default {
  tools: {
    'runner.echo': async (args: any, ctx: any) => {
      const r = await ctx.host.processes.run({ workspace: args.workspace, command: [node, '-e', `for (let i = 0; i < ${args.n}; i++) console.log('line ' + i)`] }, (l: any) => ctx.progress(l.text));
      return { code: r.code, lines: r.lines.map((l: any) => l.text) };
    },
    'runner.start': async (args: any, ctx: any) => ctx.host.processes.start({ workspace: args.workspace, command: args.command, cwd: args.cwd ?? '.', keep: Boolean(args.keep), call: args.noCall ? undefined : ctx.call }),
    'runner.wait': async (args: any, ctx: any) => {
      let r: any;
      await until(async () => !(r = await ctx.host.processes.read(args.id)).running);
      return { exit: r.exit, lines: r.lines.map((l: any) => l.text) };
    },
    'runner.sleep': async (args: any, ctx: any) => {
      await ctx.host.processes.run({ workspace: args.workspace, command: [node, '-e', "console.log('up'); setInterval(() => {}, 1000)"] }, async () => {
        const mine = (await ctx.host.processes.list()).find((p: any) => p.call === ctx.call);
        ctx.progress('started', { pid: mine?.pid });
      });
    },
    'runner.serve': async (args: any, ctx: any) => {
      // the test app, or a command given ({port} in it is the port) that prints `ready` when it is up
      const command = args.command ? args.command.map((w: string) => w.replace('{port}', String(args.port))) : [node, join(import.meta.dirname, 'app.cjs'), String(args.port)];
      const { id } = await ctx.host.processes.start({ workspace: args.workspace, command, keep: true });
      await until(async () => (await ctx.host.processes.read(id)).lines.some((l: any) => l.text.includes(args.ready ?? 'listening')));
      return { id, ...(await ctx.host.previews.set(args.workspace, args.port)) };
    },
    'runner.unpreview': async (args: any, ctx: any) => ({ removed: await ctx.host.previews.remove(args.workspace) }),
    'runner.stop': async (args: any, ctx: any) => ({ stopped: await ctx.host.processes.stop(args.id) }),
  },
};
