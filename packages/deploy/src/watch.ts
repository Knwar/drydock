// Watching (docs/deploy-plan.md 7): a GET of every live environment's health
// path, every minute for a server and every 30 s for Local (settings change
// it). Two failures in a row open an incident; two passes close it. Uptime is
// the share of checks that passed, counting only time Drydock was running
// (the rest is "not watched", never up or down). Checks are kept per
// environment per day, 90 days.
import { probe } from './envs.js';
import { now, scopeOf } from './util.js';

const WATCHED = ['live', 'degraded', 'down', 'starting'];
const KEEP_DAYS = 90;
/** a point: [seconds since midnight UTC, response ms or null when it failed, HTTP status or 0] */
type Point = [number, number | null, number];

const day = (d = new Date()) => d.toISOString().slice(0, 10);
const every = (env: any) => Number(env.checkEvery ?? (env.key === 'local' ? 30 : 60));
const pct = (sorted: number[], p: number) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * p))] : null);

/** The URL a check asks. */
function target(env: any, profile: any): string | null {
  const path = env.health || profile?.health || '/';
  if (env.key === 'local') return env.port ? `http://127.0.0.1:${env.port}${path}` : null;
  return env.url ? new URL(path, env.url).toString() : null;
}

async function record(ctx: any, env: any, at: Date, p: Awaited<ReturnType<typeof probe>>) {
  const id = `${env.id}-${day(at)}`;
  const had = await ctx.host.get('checks', id);
  const secs = Math.round((at.getTime() - Date.parse(`${day(at)}T00:00:00Z`)) / 1000);
  const points: Point[] = [...(had?.props.points ?? []), [secs, p.up ? p.ms : null, p.status ?? 0]];
  await ctx.host.save({ collection: 'checks', id, props: { workspace: env.workspace, scope: scopeOf(env.workspace), environment: env.id, date: day(at), points } });
}

async function saveEnv(ctx: any, env: any, patch: Record<string, unknown>) {
  const had = await ctx.host.get('environments', env.id);
  await ctx.host.save({ collection: 'environments', id: env.id, props: { ...(had?.props ?? {}), ...patch } });
  Object.assign(env, patch);
}

/** One environment's check, and what follows from it: its status, an incident opened or closed. */
async function checkOne(ctx: any, env: any, profile: any) {
  const url = target(env, profile);
  if (!url) return;
  const at = new Date();
  const p = await probe(url, Number(env.checkTimeoutMs ?? 10_000));
  await record(ctx, env, at, p);
  const fails = p.up ? 0 : Number(env.failStreak ?? 0) + 1;
  const passes = p.up ? Number(env.passStreak ?? 0) + 1 : 0;
  const patch: Record<string, unknown> = { lastCheck: { at: at.toISOString(), up: p.up, status: p.status, ms: p.ms, ...(p.error ? { error: p.error } : {}) }, failStreak: fails, passStreak: passes };
  const what = p.status ? String(p.status) : (p.error ?? 'no answer');
  if (!p.up && fails >= 2 && !env.incident) {
    // two in a row: down, an incident, the chat told and the PM woken to look
    const since = new Date(Date.parse(env.lastCheck?.at ?? at.toISOString())).toISOString();
    const incident = `${env.id}-${since.replace(/[-:.TZ]/g, '').slice(0, 14)}`;
    await ctx.host.save({ collection: 'incidents', id: incident, props: { workspace: env.workspace, scope: scopeOf(env.workspace), environment: env.id, envName: env.name, opened: since, firstError: what, checksFailed: fails } });
    Object.assign(patch, { status: 'down', incident, incidentSince: since, lastError: `${target(env, profile)} answered ${what}` });
    await ctx.host.hooks.emit('deploy.incident.opened', { workspace: env.workspace, environment: env.key, incident, error: what });
    if (env.key !== 'local') {
      await ctx.host
        .post({
          scope: `workspaces/${env.workspace}`,
          text: `${env.name} is down: ${what} since ${since.slice(11, 16)} UTC.`,
          summary: `${env.name} is down`,
          wake: `${env.name} is down (${what}, two checks in a row, since ${since}). Look at its logs (deploy.logs, env ${env.key}) and its last deploy (deploy.deployments), and say what you find. If a rollback would help, propose it in the chat for the user to do: never deploy or roll back yourself.`,
        })
        .catch(() => {});
    }
  } else if (env.incident) {
    if (!p.up) {
      const inc = await ctx.host.get('incidents', env.incident);
      if (inc) await ctx.host.save({ collection: 'incidents', id: inc.id, props: { ...inc.props, checksFailed: Number(inc.props.checksFailed ?? 0) + 1 } });
    } else if (passes >= 2) {
      // two passes: closed, with how long it was down
      const inc = await ctx.host.get('incidents', env.incident);
      const downtimeMs = at.getTime() - Date.parse(env.incidentSince);
      if (inc) await ctx.host.save({ collection: 'incidents', id: inc.id, props: { ...inc.props, closed: at.toISOString(), downtimeMs } });
      Object.assign(patch, { status: 'live', incident: null, incidentSince: null, lastError: null });
      await ctx.host.hooks.emit('deploy.incident.closed', { workspace: env.workspace, environment: env.key, incident: env.incident, downtimeMs });
      if (env.key !== 'local') await ctx.host.post({ scope: `workspaces/${env.workspace}`, text: `${env.name} is back up, after ${Math.max(1, Math.round(downtimeMs / 60_000))} min down.`, summary: `${env.name} is back up` }).catch(() => {});
    }
  } else if (env.status === 'starting' && p.up) patch.status = 'live';
  else if (['live', 'degraded'].includes(env.status)) {
    // slow, or a check failing: degraded
    const slow = Number(env.slowMs ?? 2000);
    patch.status = !p.up || (p.ms ?? 0) > slow ? 'degraded' : 'live';
  }
  await saveEnv(ctx, env, patch);
}

/** Run the checks that are due (all of them with `force`). Called by the daemon on a schedule. */
export async function watch(ctx: any, force = false) {
  const t = Date.now();
  const envs = (await ctx.host.list('environments', { limit: 1000 })).map((e: any) => ({ id: e.id, ...e.props }));
  const due = envs.filter((e: any) => WATCHED.includes(e.status) && !e.deploying && (force || !e.lastCheck || t - Date.parse(e.lastCheck.at) >= every(e) * 1000 - 2000));
  const profiles = new Map<string, any>();
  for (const e of due) if (!profiles.has(e.workspace)) profiles.set(e.workspace, (await ctx.host.get('run_profiles', e.workspace))?.props ?? null);
  // a few at a time
  for (let i = 0; i < due.length; i += 8) await Promise.all(due.slice(i, i + 8).map((e: any) => checkOne(ctx, e, profiles.get(e.workspace)).catch(() => {})));
  // auto-deploy: what landed on the target branch goes to the environments that ask for it
  for (const e of envs.filter((x: any) => x.autoDeploy && !x.deploying && x.key !== 'local')) {
    try {
      const ws = await ctx.host.get('workspaces', e.workspace);
      if (!ws || typeof ws.props.folder !== 'string') continue;
      const r = await ctx.host.processes.run({ workspace: e.workspace, command: ['git', 'rev-parse', '--verify', `${ws.props.target ?? 'main'}^{commit}`] });
      const head = r.lines.find((l: any) => l.stream === 'stdout')?.text;
      if (r.code !== 0 || !head || head === e.liveCommit || head === e.lastAutoCommit) continue;
      await saveEnv(ctx, e, { lastAutoCommit: head });
      // as the user's standing approval (they turned auto-deploy on): the deploy runs on after this check ends
      void ctx.host.call('deploy.run', { workspace: e.workspace, env: e.key, auto: true, commit: head }, { standing: true }).catch((err: Error) => ctx.log('auto-deploy failed', { environment: e.id, error: err.message }));
    } catch (err) {
      // the next round tries again
      ctx.log('auto-deploy could not start', { environment: e.id, error: (err as Error).message });
    }
  }
  // a day's checks older than 90 days go
  if (new Date().getUTCHours() === 3 && new Date().getUTCMinutes() < 2) {
    const cutoff = day(new Date(t - KEEP_DAYS * 86_400_000));
    for (const c of await ctx.host.list('checks', { limit: 1000 })) if (c.props.date < cutoff) await ctx.host.delete('checks', c.id);
  }
  return { checked: due.length };
}

/** An environment's uptime and response times, from its checks: days, 24 h, 7 d, 30 d, hourly p50/p95 for 24 h, the last 20. */
export async function uptime(ctx: any, env: any) {
  const t = Date.now();
  const days: { date: string; uptime: number | null; checks: number }[] = [];
  const pts: { at: number; ms: number | null; status: number }[] = [];
  const byDay = new Map<string, Point[]>((await ctx.host.query('checks', { environment: env.id }, { limit: 200 })).map((c: any) => [c.props.date, c.props.points ?? []]));
  for (let i = 89; i >= 0; i--) {
    const d = day(new Date(t - i * 86_400_000));
    const list: Point[] = byDay.get(d) ?? [];
    const up = list.filter((x) => x[1] !== null).length;
    days.push({ date: d, uptime: list.length ? Math.round((up / list.length) * 10000) / 100 : null, checks: list.length });
    if (i < 31) for (const [s, ms, status] of list) pts.push({ at: Date.parse(`${d}T00:00:00Z`) + s * 1000, ms, status });
  }
  const share = (since: number) => {
    const xs = pts.filter((p) => p.at >= since);
    return xs.length ? { uptime: Math.round((xs.filter((p) => p.ms !== null).length / xs.length) * 10000) / 100, checks: xs.length } : { uptime: null, checks: 0 };
  };
  const hours: { hour: string; p50: number | null; p95: number | null; checks: number }[] = [];
  for (let h = 23; h >= 0; h--) {
    const from = t - (h + 1) * 3_600_000;
    const xs = pts.filter((p) => p.at >= from && p.at < from + 3_600_000);
    const ms = xs.map((p) => p.ms).filter((x): x is number => x !== null).sort((a, b) => a - b);
    hours.push({ hour: new Date(from).toISOString().slice(0, 13), p50: pct(ms, 0.5), p95: pct(ms, 0.95), checks: xs.length });
  }
  const last24 = pts.filter((p) => p.at >= t - 86_400_000).map((p) => p.ms).filter((x): x is number => x !== null).sort((a, b) => a - b);
  // gaps longer than three intervals: Drydock wasn't running (not watched)
  const gaps: { from: string; to: string }[] = [];
  const recent = pts.filter((p) => p.at >= t - 7 * 86_400_000).sort((a, b) => a.at - b.at);
  for (let i = 1; i < recent.length; i++) if (recent[i].at - recent[i - 1].at > every(env) * 3000) gaps.push({ from: new Date(recent[i - 1].at).toISOString(), to: new Date(recent[i].at).toISOString() });
  return {
    days,
    h24: share(t - 86_400_000),
    d7: share(t - 7 * 86_400_000),
    d30: share(t - 30 * 86_400_000),
    p50: pct(last24, 0.5),
    p95: pct(last24, 0.95),
    hours,
    gaps,
    last: pts.slice(-20).reverse().map((p) => ({ at: new Date(p.at).toISOString(), up: p.ms !== null, ms: p.ms, status: p.status })),
  };
}

export const tools = {
  'deploy.watch': async (args: any, ctx: any) => watch(ctx, Boolean(args?.force)),
  'deploy.uptime': async (args: any, ctx: any) => {
    const e = await ctx.host.get('environments', `${args?.workspace}-${args?.env}`);
    if (!e) throw new Error('there is no such environment');
    const env = { id: e.id, ...e.props };
    const incidents = (await ctx.host.query('incidents', { environment: env.id }, { limit: 200 })).map((i: any) => ({ id: i.id, ...i.props })).sort((a: any, b: any) => String(b.opened).localeCompare(String(a.opened)));
    return { ...(await uptime(ctx, env)), incidents, every: every(env), checkedAt: now() };
  },
};
