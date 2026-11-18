// Environments: where a workspace's project runs. Local is there once the
// profile is confirmed; remote ones are added by the user (D4). Status is
// what the provider says now, kept in the record for the pages.
import { connectionOf, envForProvider, recover } from './engine.js';
import { savedProfile } from './profiles.js';
import { fail, now, scopeOf, workspaceOf } from './util.js';

export const localId = (workspace: string) => `${workspace}-local`;
/** A secret's name: deploy:<workspace>:<environment key>:<VARIABLE>. */
export const varSecret = (workspace: string, key: string, name: string) => `deploy:${workspace}:${key}:${name}`;

/** The variables an environment is given: {{secret:…}} for each of the profile's that is set there. */
export async function variablesFor(ctx: any, workspace: string, key: string, profile: any): Promise<{ env: Record<string, string>; missing: string[] }> {
  const set = new Set((await ctx.host.secrets.names(`deploy:${workspace}:${key}:`)).map((x: any) => x.name));
  const env: Record<string, string> = {};
  const missing: string[] = [];
  for (const v of profile.variables ?? []) {
    const name = varSecret(workspace, key, v.name);
    if (set.has(name)) env[v.name] = `{{secret:${name}}}`;
    else if (v.required) missing.push(v.name);
  }
  return { env, missing };
}

async function saveEnv(ctx: any, workspace: string, id: string, props: Record<string, unknown>) {
  const had = await ctx.host.get('environments', id);
  return (await ctx.host.save({ collection: 'environments', id, props: { ...(had?.props ?? {}), ...props, workspace, scope: scopeOf(workspace) } })).props;
}

/** The Local environment's record, made the first time it is needed. */
async function local(ctx: any, workspace: string) {
  return (await ctx.host.get('environments', localId(workspace)))?.props ?? saveEnv(ctx, workspace, localId(workspace), { name: 'Local', key: 'local', provider: 'deploy-local', status: 'stopped', protected: false });
}

/** How the profile runs here: a shell line, or a static folder served by Local. */
function localRun(profile: any): { command?: string; static?: string } {
  if (profile.dev) return { command: profile.dev };
  if (profile.kind === 'static') return { static: profile.output || '.' };
  if (profile.kind === 'compose') return { command: 'docker compose up --build' };
  if (profile.kind === 'container') return { command: `docker build -t drydock-local . && docker run --rm -p 127.0.0.1:$PORT:${profile.port} drydock-local` };
  if (!profile.start) fail('the profile says nothing to run here');
  return { command: profile.start };
}

/** One health probe: up when it answers 2xx or 3xx in time. */
export async function probe(url: string, timeoutMs = 10_000): Promise<{ up: boolean; status: number | null; ms: number; error?: string }> {
  const t0 = Date.now();
  try {
    const r = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(timeoutMs) });
    return { up: r.status >= 200 && r.status < 400, status: r.status, ms: Date.now() - t0 };
  } catch (e) {
    return { up: false, status: null, ms: Date.now() - t0, error: (e as Error).cause ? String((e as any).cause?.code ?? (e as Error).message) : (e as Error).message };
  }
}

/** The local environment's state, from the provider: a crash is Failed, with its last lines. */
async function refreshLocal(ctx: any, workspace: string, env: any) {
  const st: any = await ctx.host.call('deploy-local.status', { workspace });
  if (st.state === 'running') return env.status === 'stopped' || env.status === 'failed' ? saveEnv(ctx, workspace, localId(workspace), { status: 'starting' }) : env;
  if (st.state === 'failed' && env.status !== 'failed') return saveEnv(ctx, workspace, localId(workspace), { status: 'failed', lastError: (st.lastLines ?? []).join('\n') || `it exited with code ${st.exit?.code}` });
  if (st.state === 'stopped' && !['stopped', 'failed'].includes(env.status)) return saveEnv(ctx, workspace, localId(workspace), { status: 'stopped' });
  return env;
}

export const tools = {
  /** A workspace's environments, each with its status now. */
  'deploy.environments': async (args: any, ctx: any) => {
    const w = await workspaceOf(ctx, args?.workspace);
    const profile = await savedProfile(ctx, w.id);
    // Local is there when its provider is installed and the profile confirmed
    const hasLocal = (await ctx.host.contributions('deploy.providers')).some((c: any) => c.package === 'deploy-local');
    if (profile?.confirmed && hasLocal) await local(ctx, w.id);
    await recover(ctx, w.id).catch(() => {});
    const all = (await ctx.host.query('environments', { workspace: w.id }, { limit: 100 })).filter((e: any) => hasLocal || e.props.provider !== 'deploy-local');
    const out = [];
    for (const e of all) out.push(e.props.provider === 'deploy-local' ? await refreshLocal(ctx, w.id, { id: e.id, ...e.props }).then((p: any) => ({ id: e.id, ...p })) : { id: e.id, ...e.props });
    // Local first, then the rest in the order they were added
    return out.sort((a: any, b: any) => (a.key === 'local' ? -1 : b.key === 'local' ? 1 : 0));
  },

  /** Start, stop or restart the project on this machine. Agents may too: nothing leaves the machine. */
  'deploy.local': async (args: any, ctx: any) => {
    const w = await workspaceOf(ctx, args?.workspace);
    const action = String(args?.action ?? 'start');
    if (!['start', 'stop', 'restart'].includes(action)) fail('action is start, stop or restart');
    await local(ctx, w.id);
    if (action === 'stop') {
      await ctx.host.call('deploy-local.stop', { workspace: w.id });
      return saveEnv(ctx, w.id, localId(w.id), { status: 'stopped', stoppedAt: now() });
    }
    const profile = await savedProfile(ctx, w.id);
    if (!profile?.confirmed) fail('confirm how the project runs first (Deploy › Set up deploy)');
    const { env, missing } = await variablesFor(ctx, w.id, 'local', profile);
    const run = localRun(profile);
    ctx.progress('starting', run);
    const started: any = await ctx.host.call('deploy-local.start', { workspace: w.id, ...run, env });
    await saveEnv(ctx, w.id, localId(w.id), { status: 'starting', url: started.url, port: started.port, process: started.process, startedAt: now(), lastError: null, missing });
    // up when its health path answers; a crash is Failed, with what it said
    const health = `http://127.0.0.1:${started.port}${profile.health || '/'}`;
    const until = Date.now() + Number(args?.waitMs ?? 90_000);
    while (Date.now() < until) {
      ctx.signal?.throwIfAborted();
      const st: any = await ctx.host.call('deploy-local.status', { workspace: w.id });
      if (st.state !== 'running') return saveEnv(ctx, w.id, localId(w.id), { status: 'failed', lastError: (st.lastLines ?? []).join('\n') || `it exited with code ${st.exit?.code}` });
      const p = await probe(health, 5000);
      if (p.up) return saveEnv(ctx, w.id, localId(w.id), { status: 'live', liveAt: now(), lastCheck: { at: now(), status: p.status, ms: p.ms, up: true } });
      await new Promise((r) => setTimeout(r, 1000));
    }
    return saveEnv(ctx, w.id, localId(w.id), { status: 'starting', lastError: `no answer at ${profile.health || '/'} yet` });
  },

  /** An environment's output: Local's from its process (secrets shown as ••••). */
  'deploy.logs': async (args: any, ctx: any) => {
    const w = await workspaceOf(ctx, args?.workspace);
    const key = String(args?.env ?? 'local');
    if (key === 'local') return ctx.host.call('deploy-local.logs', { workspace: w.id, from: Number(args?.from ?? 0) });
    const e = await ctx.host.get('environments', `${w.id}-${key}`);
    if (!e) fail(`no environment ${key}`);
    const env = { id: e.id, ...e.props };
    // every variable of the environment shows as •••• in what the app wrote
    const redact = (await ctx.host.secrets.names(`deploy:${w.id}:${key}:`)).map((x: any) => x.name);
    try {
      const out: any = await ctx.host.call(`${env.provider}.logs`, { workspace: w.id, environment: envForProvider(env), connection: await connectionOf(ctx, env), from: args?.from ?? 0, since: args?.since ?? null, redact }, { timeoutMs: 60_000 });
      // the last 1000 lines are kept, for when the server can't be reached (at most every 30 s)
      if (out.lines?.length && Date.now() - Date.parse(env.tailAt ?? '1970-01-01') > 30_000) {
        const tail = [...(env.tail ?? []), ...out.lines.map((l: any) => ({ at: l.at, stream: l.stream, text: l.text }))].slice(-1000);
        await ctx.host.save({ collection: 'environments', id: env.id, props: { ...e.props, tail, tailAt: new Date().toISOString() } });
      }
      return out;
    } catch (err) {
      const tail = (env.tail ?? []).map((l: any, n: number) => ({ n, ...l }));
      return { lines: tail.filter((l: any) => l.n >= Number(args?.from ?? 0)), next: tail.length, stored: true, problem: (err as Error).message };
    }
  },
};
