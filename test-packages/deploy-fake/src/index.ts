import { createServer } from 'node:net';

const freePort = () =>
  new Promise<number>((resolve) => {
    const s = createServer().listen(0, '127.0.0.1', () => {
      const port = (s.address() as { port: number }).port;
      s.close(() => resolve(port));
    });
  });
const SERVER = `const id = process.argv[1]; require('node:http').createServer((q, r) => { if (q.url === '/health' && (process.env.UNHEALTHY || require('node:fs').existsSync('down'))) { r.statusCode = 503; return r.end('warming up'); } r.end('release ' + id); }).listen(process.env.PORT, '127.0.0.1', () => console.log('serving ' + id + ' with ' + (process.env.SECRET_TOKEN || 'no token')));`;
const failAt = (a: any, step: string) => {
  if (a.environment?.settings?.failAt === step) throw new Error(`the fake was told to fail at ${step}`);
};
/** The fake's servers for an environment, newest first: each one a release. */
const servers = async (ctx: any, a: any) =>
  (await ctx.host.processes.list()).filter((p: any) => p.workspace === a.workspace && p.command.includes(`env=${a.environment.id}`)).sort((x: any, y: any) => y.startedAt.localeCompare(x.startedAt));
const current = new Map<string, { release: string; port: number; process: string }>();
/** everything the fake was called with, for tests to search: a provider must never be given a key's value */
const inputs: unknown[] = [];

const tools: Record<string, (a: any, ctx: any) => Promise<unknown>> = {
    'deploy-fake.describe': async () => ({ label: 'Fake server', connection: false, remote: true, summary: 'Pretend releases, on this machine.' }),
    'deploy-fake.check': async () => ({ ok: true, account: 'fake', problems: [] }),
    'deploy-fake.plan': async (a: any) => ({ build: 'provider', push: true, steps: ['build here', 'push', 'start a server'], create: a.environment.url ? [] : ['a pretend server'], cost: 'free (it is pretend)' }),
    'deploy-fake.build': async (a: any, ctx: any) => {
      const ls = await ctx.host.processes.run({ workspace: a.workspace, cwd: a.dir, command: ['ls', '-a'] });
      const files = ls.lines.map((l: any) => l.text).filter((f: string) => f !== '.' && f !== '..');
      if (a.environment.settings?.hang === 'build') await new Promise((_, reject) => ctx.signal.addEventListener('abort', () => reject(new Error('cancelled'))));
      failAt(a, 'build');
      return { digest: `sha256:fake-${a.commit.slice(0, 12)}`, size: 1234, log: [`files: ${files.join(' ')}`] };
    },
    'deploy-fake.push': async (a: any) => {
      failAt(a, 'push');
      return { ref: `fake.registry/${a.workspace}:${a.release.commit.slice(0, 7)}`, log: ['pushed (pretend)'] };
    },
    'deploy-fake.release': async (a: any, ctx: any) => {
      failAt(a, 'release');
      const mine = (await servers(ctx, a)).find((p: any) => p.running && p.command.includes(`release=${a.release.id}`));
      const unhealthy = a.environment.settings?.failAt === 'verify' && !mine;
      let port: number;
      let process: string;
      if (mine) {
        port = Number(mine.command.find((w: string) => w.startsWith('port=')).slice(5));
        process = mine.id;
      } else {
        port = await freePort();
        ({ id: process } = await ctx.host.processes.start({ workspace: a.workspace, command: ['node', '-e', SERVER, a.release.id, `env=${a.environment.id}`, `release=${a.release.id}`, `port=${port}`], env: { PORT: String(port), ...(unhealthy ? { UNHEALTHY: '1' } : {}), ...(a.variables?.SECRET_TOKEN ? { SECRET_TOKEN: a.variables.SECRET_TOKEN } : {}) }, keep: true }));
        // up before it is called live
        for (let i = 0; i < 100; i++) {
          if ((await ctx.host.processes.read(process, 0)).lines.some((l: any) => l.text.startsWith('serving'))) break;
          await new Promise((r) => setTimeout(r, 50));
        }
      }
      current.set(a.environment.id, { release: a.release.id, port, process });
      return { url: `http://127.0.0.1:${port}/`, providerId: `fake-${port}`, log: [`serving ${a.release.id} on ${port}`] };
    },
    'deploy-fake.status': async (a: any, ctx: any) => {
      const c = current.get(a.environment.id);
      const all = await servers(ctx, a);
      const p = c ? all.find((x: any) => x.id === c.process) : all.find((x: any) => x.running);
      if (!p) return { state: 'missing' };
      return { state: p.running ? 'running' : 'stopped', release: c?.release ?? null };
    },
    'deploy-fake.logs': async (a: any, ctx: any) => {
      failAt(a, 'logs');
      const c = current.get(a.environment.id);
      if (!c) return { lines: [], next: 0 };
      const r = await ctx.host.processes.read(c.process, Number(a.from ?? 0));
      return { lines: r.lines, next: r.next };
    },
    'deploy-fake.control': async (a: any, ctx: any) => {
      for (const p of await servers(ctx, a)) if (p.running && a.action !== 'start') await ctx.host.processes.stop(p.id);
      return { ok: true };
    },
    'deploy-fake.ask_api': async (a: any, ctx: any) => ctx.host.request({ method: 'POST', url: a.url, headers: { authorization: `Bearer {{secret:${a.secret}}}`, 'content-type': 'application/json' }, body: JSON.stringify({ token: `{{secret:${a.secret}}}` }) }),
    'deploy-fake.echo_env': async (a: any, ctx: any) => {
      const r = await ctx.host.processes.run({ workspace: a.workspace, command: ['/bin/sh', '-c', 'printf "%s" "$X" | wc -c; echo "value: $X"'], env: { X: `{{secret:${a.secret}}}` } });
      return { code: r.code, lines: r.lines.map((l: any) => l.text.trim()) };
    },
    'deploy-fake.destroy': async (a: any, ctx: any) => {
      for (const p of await servers(ctx, a)) if (p.running) await ctx.host.processes.stop(p.id);
      current.delete(a.environment.id);
      return { removed: ['a pretend server'] };
    },
};

export default {
  tools: {
    ...Object.fromEntries(Object.entries(tools).map(([name, fn]) => [name, (a: any, ctx: any) => (inputs.push(a), fn(a, ctx))])),
    'deploy-fake.inputs': async () => inputs,
  },
};
