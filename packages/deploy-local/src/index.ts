// Local, a provider of deploy's: runs a workspace's project from its folder,
// kept running across calls, on a free loopback port shown as the workspace's
// preview (http://<workspace>.localhost:<daemon port>/, websockets included).
import { createServer } from 'node:net';
import { join } from 'node:path';

const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const s = createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const port = (s.address() as { port: number }).port;
      s.close(() => resolve(port));
    });
  });

/** The process running a workspace's project here: the newest of this package's for it. */
const latest = async (ctx: any, workspace: string) => {
  const mine = (await ctx.host.processes.list()).filter((p: any) => p.workspace === workspace && p.keep);
  return mine.sort((a: any, b: any) => b.startedAt.localeCompare(a.startedAt))[0] ?? null;
};

const fail = (m: string): never => {
  throw new Error(m);
};

export default {
  tools: {
    'deploy-local.describe': async () => ({ label: 'This machine', connection: false, remote: false, summary: 'Runs the project from its folder, as it is, with hot reload.' }),

    'deploy-local.start': async (args: any, ctx: any) => {
      const workspace = String(args?.workspace ?? '') || fail('workspace is required');
      // a static site with no dev server of its own: served by this package's small server
      const command = args?.static ? null : String(args?.command ?? '') || fail('command is required');
      const running = await latest(ctx, workspace);
      if (running?.running) await ctx.host.processes.stop(running.id);
      const port = Number(args?.port) || (await freePort());
      const env: Record<string, string> = { ...(args?.env ?? {}), PORT: String(port), HOST: '127.0.0.1' };
      const argv = command ? ['/bin/sh', '-c', command] : [process.execPath, join(import.meta.dirname, 'static.cjs'), String(args.static)];
      const { id } = await ctx.host.processes.start({ workspace, command: argv, cwd: args?.cwd ?? '.', env, keep: true });
      const { url } = await ctx.host.previews.set(workspace, port);
      return { process: id, port, url };
    },

    'deploy-local.stop': async (args: any, ctx: any) => {
      const p = await latest(ctx, String(args?.workspace ?? ''));
      const stopped = p?.running ? await ctx.host.processes.stop(p.id) : false;
      await ctx.host.previews.remove(String(args?.workspace ?? ''));
      return { stopped };
    },

    'deploy-local.status': async (args: any, ctx: any) => {
      const p = await latest(ctx, String(args?.workspace ?? ''));
      if (!p) return { state: 'stopped', process: null };
      if (p.running) return { state: 'running', process: p.id, startedAt: p.startedAt };
      // how it ended: stopped on purpose, or it crashed (its last lines say why)
      const out = await ctx.host.processes.read(p.id, 0);
      const stoppedOnPurpose = p.exit?.signal === 'SIGTERM' || p.exit?.signal === 'SIGKILL';
      const lastLines = out.lines.slice(-5).map((l: any) => l.text);
      return { state: stoppedOnPurpose ? 'stopped' : 'failed', process: p.id, exit: p.exit, lastLines, startedAt: p.startedAt };
    },

    'deploy-local.logs': async (args: any, ctx: any) => {
      const p = await latest(ctx, String(args?.workspace ?? ''));
      if (!p) return { lines: [], next: 0, running: false };
      const r = await ctx.host.processes.read(p.id, Number(args?.from ?? 0));
      return { lines: r.lines, next: r.next, running: r.running };
    },
  },
};
