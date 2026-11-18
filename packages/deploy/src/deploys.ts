// Remote environments and their deployments: adding them, reviewing what a
// deploy would do, deploying, promoting, rolling back, cancelling, and the
// Deployment centre's view of all of it (docs/deploy-plan.md 6, 9).
import { ACTIVE, connectionOf, deploy, envForProvider, envOf, git, recover } from './engine.js';
import { variablesFor } from './envs.js';
import { uptime } from './watch.js';
import { savedProfile } from './profiles.js';
import { confirmProtected, fail, isUser, now, scopeOf, str, userOnly, workspaceOf } from './util.js';

/** An environment's key from its name: "Staging" → staging. */
const keyOf = (name: string) =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 24) || fail('give the environment a name');

/** The installed providers (packages in deploy.providers), each as it describes itself. */
export async function providers(ctx: any) {
  const out = [];
  for (const c of await ctx.host.contributions('deploy.providers')) {
    try {
      out.push({ package: c.package, id: c.id, label: c.label ?? c.package, icon: c.icon ?? null, view: c.view ?? null, ...((await ctx.host.call(`${c.package}.describe`, {})) as object) });
    } catch (e) {
      out.push({ package: c.package, id: c.id, label: c.label ?? c.package, error: (e as Error).message });
    }
  }
  return out;
}

const confirmName = (ctx: any, env: any, args: any, what: string, always = false) => confirmProtected(ctx, env.name, args?.confirm, what, always);

export const tools = {
  'deploy.providers': async (_args: any, ctx: any) => providers(ctx),

  /** A remote environment: a name, a provider (and its connection), its settings. The user's. */
  'deploy.add_environment': async (args: any, ctx: any) => {
    userOnly(ctx, 'add environments');
    const w = await workspaceOf(ctx, args?.workspace);
    const name = str(args?.name, 'name');
    const key = keyOf(name);
    if (key === 'local') fail('Local is there already');
    const id = `${w.id}-${key}`;
    if (await ctx.host.get('environments', id)) fail(`${name} is there already`);
    const provider = str(args?.provider, 'provider');
    const p = (await providers(ctx)).find((x: any) => x.package === provider);
    if (!p) fail(`${provider} is not an installed provider`);
    if (p.connection) {
      const c = await ctx.host.get('deploy_connections', str(args?.connection, 'connection'));
      if (!c || c.props.provider !== provider) fail('pick a connection of that provider (Settings › Deployment providers)');
      const allowed = c.props.workspaces;
      if (Array.isArray(allowed) && allowed.length && !allowed.includes(w.id)) fail(`${c.props.label} is not for this workspace`);
    }
    const props = {
      workspace: w.id,
      scope: scopeOf(w.id),
      name,
      key,
      provider,
      ...(p.connection ? { connection: args.connection } : {}),
      settings: args?.settings ?? {},
      ...(args?.domain ? { domain: String(args.domain) } : {}),
      ...(args?.health ? { health: String(args.health) } : {}),
      protected: args?.protected ?? /^prod/i.test(name),
      autoDeploy: false,
      status: 'new',
      optional: [],
      createdAt: now(),
    };
    await ctx.host.save({ collection: 'environments', id, props });
    return { id, ...props };
  },

  'deploy.update_environment': async (args: any, ctx: any) => {
    userOnly(ctx, 'change environments');
    const w = await workspaceOf(ctx, args?.workspace);
    const env = await envOf(ctx, w.id, args?.env);
    const patch: Record<string, unknown> = {};
    for (const k of ['settings', 'domain', 'health', 'optional', 'timeouts', 'checkEvery', 'slowMs']) if (args?.[k] !== undefined) patch[k] = args[k];
    if (args?.protected !== undefined) {
      if (env.protected && !args.protected) confirmName(ctx, env, args, 'stop protecting it');
      patch.protected = Boolean(args.protected);
    }
    // auto-deploy on Production only when the user types its name; it stands as their approval until they turn it off
    if (args?.autoDeploy !== undefined) {
      if (args.autoDeploy && env.protected) confirmName(ctx, env, args, 'deploy it on landing');
      patch.autoDeploy = Boolean(args.autoDeploy);
      const match = { workspace: w.id, env: env.key, auto: true };
      if (args.autoDeploy && !env.autoDeploy) await ctx.host.standing.grant('deploy.run', match, `Deploy what lands on ${w.props.target ?? 'main'} to ${w.props.name} · ${env.name}`);
      if (!args.autoDeploy && env.autoDeploy) await ctx.host.standing.revoke('deploy.run', match);
    }
    const { id, ...props } = env;
    await ctx.host.save({ collection: 'environments', id, props: { ...props, ...patch } });
    return { id, ...props, ...patch };
  },

  /** Forget an environment that runs nothing (destroy it first when it does). */
  'deploy.remove_environment': async (args: any, ctx: any) => {
    userOnly(ctx, 'remove environments');
    const w = await workspaceOf(ctx, args?.workspace);
    const env = await envOf(ctx, w.id, args?.env);
    if (env.key === 'local') fail('Local stays while the profile does');
    if (['live', 'degraded', 'down', 'deploying', 'starting'].includes(env.status)) fail(`${env.name} still runs: destroy it first`);
    await ctx.host.delete('environments', env.id);
    return { removed: true };
  },

  /** What a deploy would do, without doing it: the review step. */
  'deploy.plan': async (args: any, ctx: any) => {
    const w = await workspaceOf(ctx, args?.workspace);
    const env = await envOf(ctx, w.id, args?.env);
    const profile = await savedProfile(ctx, w.id);
    if (!profile?.confirmed) fail('confirm how the project runs first');
    const connection = await connectionOf(ctx, env);
    const target = String(w.props.target ?? 'main');
    let release: any = null;
    let commit: string;
    let message: string;
    if (args?.from) {
      const from = await envOf(ctx, w.id, args.from);
      const r = from.liveRelease ? await ctx.host.get('releases', from.liveRelease) : null;
      if (!r) fail(`${from.name} has nothing live to promote`);
      release = { id: r.id, ...r.props };
      commit = release.commit;
      message = release.message;
    } else {
      [commit] = await git(ctx, w.id, ['rev-parse', '--verify', `${String(args?.commit ?? target)}^{commit}`]);
      [message] = await git(ctx, w.id, ['log', '-1', '--format=%s', commit]);
    }
    const uncommitted = (await git(ctx, w.id, ['status', '--porcelain'], { allowFail: true })).filter((l) => !l.includes('.drydock/'));
    const since = env.liveCommit && env.liveCommit !== commit ? await git(ctx, w.id, ['log', '--format=%h %s', '-n', '30', `${env.liveCommit}..${commit}`], { allowFail: true }) : [];
    const plan: any = await ctx.host.call(`${env.provider}.plan`, { workspace: w.id, environment: envForProvider(env), connection, profile, release }, { timeoutMs: 60_000 });
    const prefix = `deploy:${w.id}:${env.key}:`;
    const set = new Set((await ctx.host.secrets.names(prefix)).map((x: any) => x.name.slice(prefix.length)));
    const optional = new Set(env.optional ?? []);
    const variables = (profile.variables ?? []).map((v: any) => ({ name: v.name, state: set.has(v.name) ? 'set' : v.required && !optional.has(v.name) ? 'missing' : 'optional' }));
    return {
      environment: { id: env.id, key: env.key, name: env.name, protected: Boolean(env.protected), provider: env.provider, url: env.url ?? null },
      commit,
      message,
      target,
      promote: release ? { from: args.from, release: release.id } : null,
      uncommitted: uncommitted.length,
      live: env.liveCommit ? { commit: env.liveCommit, message: env.liveMessage ?? null } : null,
      since,
      plan,
      variables,
      blocked: variables.filter((v: any) => v.state === 'missing').map((v: any) => v.name),
    };
  },

  /** The target branch's last commits, to pick what to deploy. */
  'deploy.commits': async (args: any, ctx: any) => {
    const w = await workspaceOf(ctx, args?.workspace);
    const target = String(w.props.target ?? 'main');
    const lines = await git(ctx, w.id, ['log', '--format=%H%x09%s%x09%an%x09%cI', '-n', '20', target], { allowFail: true });
    return { target, commits: lines.map((l) => l.split('\t')).map(([sha, message, author, at]) => ({ sha, message, author, at })) };
  },

  'deploy.run': async (args: any, ctx: any) => deploy(args, ctx, args?.from ? 'promote' : 'deploy'),
  'deploy.rollback': async (args: any, ctx: any) => deploy(args, ctx, 'rollback'),

  /** An agent proposes a deploy: the user sees it (the chat, Needs you, the centre) and decides. Agents never deploy to a server. */
  'deploy.propose': async (args: any, ctx: any) => {
    const w = await workspaceOf(ctx, args?.workspace ?? ctx.caller?.workspace);
    const env = await envOf(ctx, w.id, args?.env);
    if (env.key === 'local') fail('Local needs no proposal: start it with deploy.local');
    const why = str(args?.why, 'why');
    const by = ctx.caller?.kind === 'agent' ? String(ctx.caller.name ?? 'An agent') : 'You';
    const proposal = { by, why: why.slice(0, 1000), commit: args?.commit ? String(args.commit) : null, at: now() };
    const { id, ...props } = env;
    await ctx.host.save({ collection: 'environments', id, props: { ...props, proposal } });
    await ctx.host.post({ scope: `workspaces/${w.id}`, text: `${by} proposes deploying${proposal.commit ? ` ${proposal.commit.slice(0, 7)}` : ` the latest on ${w.props.target ?? 'main'}`} to ${env.name}: ${proposal.why}\n\nReview it in Deployments: it waits for you.`, summary: `Deploy to ${env.name}?` }).catch(() => {});
    return { proposed: true, environment: env.key };
  },

  'deploy.dismiss_proposal': async (args: any, ctx: any) => {
    userOnly(ctx, 'dismiss a proposal');
    const w = await workspaceOf(ctx, args?.workspace);
    const { id, ...props } = await envOf(ctx, w.id, args?.env);
    await ctx.host.save({ collection: 'environments', id, props: { ...props, proposal: null } });
    return { dismissed: true };
  },

  /** For agents: a workspace's environments in a few words each (status, address, what runs, an open incident, a proposal). */
  'deploy.status': async (args: any, ctx: any) => {
    const w = await workspaceOf(ctx, args?.workspace ?? ctx.caller?.workspace);
    const envs = (await ctx.host.query('environments', { workspace: w.id }, { limit: 100 })).map((e: any) => ({ id: e.id, ...e.props }));
    return envs.map((e: any) => ({ env: e.key, name: e.name, provider: e.provider, status: e.status, url: e.url ?? null, live: e.liveCommit ? { commit: e.liveCommit.slice(0, 7), message: e.liveMessage ?? null, at: e.liveAt ?? null } : null, incidentSince: e.incidentSince ?? null, lastError: e.lastError ? String(e.lastError).split('\n')[0] : null, proposal: e.proposal ?? null, autoDeploy: Boolean(e.autoDeploy) }));
  },

  /** Cancel a deploy before its release goes out; after that, roll back instead. */
  'deploy.cancel': async (args: any, ctx: any) => {
    const d = await ctx.host.get('deployments', str(args?.deployment, 'deployment'));
    if (!d) fail('there is no such deployment');
    if (!isUser(ctx)) fail('only you cancel a deploy');
    if (!ACTIVE.includes(d.props.status)) fail('it is over already');
    if (d.props.releasing) fail('it is being released: roll back instead');
    return { cancelled: d.props.call ? await ctx.host.cancel(d.props.call) : false };
  },

  /** Restart, stop or start what runs in an environment. */
  'deploy.control': async (args: any, ctx: any) => {
    userOnly(ctx, 'restart, stop or start a server');
    const w = await workspaceOf(ctx, args?.workspace);
    const env = await envOf(ctx, w.id, args?.env);
    const action = String(args?.action ?? '');
    if (!['restart', 'stop', 'start'].includes(action)) fail('action is restart, stop or start');
    if (env.protected && action !== 'restart') confirmName(ctx, env, args, `${action} it`);
    const out: any = await ctx.host.call(`${env.provider}.control`, { workspace: w.id, environment: envForProvider(env), connection: await connectionOf(ctx, env), action }, { timeoutMs: 300_000 });
    const { id, ...props } = env;
    const status = action === 'stop' ? 'stopped' : 'live';
    await ctx.host.save({ collection: 'environments', id, props: { ...props, status, ...(action === 'stop' ? { stoppedAt: now() } : {}) } });
    return { ...out, status };
  },

  /** Remove what the provider made for an environment (never the connection). Its name typed, always. */
  'deploy.destroy': async (args: any, ctx: any) => {
    userOnly(ctx, 'destroy an environment');
    const w = await workspaceOf(ctx, args?.workspace);
    const env = await envOf(ctx, w.id, args?.env);
    confirmName(ctx, env, args, 'destroy it', true);
    const out: any = await ctx.host.call(`${env.provider}.destroy`, { workspace: w.id, environment: envForProvider(env), connection: await connectionOf(ctx, env), profile: await savedProfile(ctx, w.id) }, { timeoutMs: 600_000 });
    const { id, ...props } = env;
    await ctx.host.save({ collection: 'environments', id, props: { ...props, status: 'new', url: null, liveRelease: null, liveCommit: null, liveMessage: null, history: [], destroyedAt: now() } });
    return out;
  },

  /** Deployments, newest first: of a workspace, an environment, or all. */
  'deploy.deployments': async (args: any, ctx: any) => {
    const where: Record<string, unknown> = {};
    if (args?.workspace) where.workspace = String(args.workspace);
    if (args?.env && args?.workspace) where.environment = `${args.workspace}-${args.env}`;
    const all = Object.keys(where).length ? await ctx.host.query('deployments', where, { limit: 1000 }) : await ctx.host.list('deployments', { limit: 1000 });
    return all
      .map((d: any) => ({ id: d.id, ...d.props, log: undefined }))
      .sort((a: any, b: any) => String(b.startedAt).localeCompare(String(a.startedAt)))
      .slice(0, Number(args?.limit ?? 50));
  },

  /** One deployment, with its log (secrets shown as ••••). */
  'deploy.deployment': async (args: any, ctx: any) => {
    const d = await ctx.host.get('deployments', str(args?.id, 'id'));
    if (!d) fail('there is no such deployment');
    return { id: d.id, ...d.props, log: d.props.log ?? '' };
  },

  /** Everything the Deployment centre shows: every environment of every workspace, and what happened lately. */
  'deploy.overview': async (_args: any, ctx: any) => {
    const workspaces = (await ctx.host.list('workspaces', { limit: 1000 })).filter((w: any) => w.props.status !== 'archived');
    const names = new Map(workspaces.map((w: any) => [w.id, String(w.props.name)]));
    for (const w of workspaces) if (typeof w.props.folder === 'string') await recover(ctx, w.id).catch(() => {});
    const envs = (await ctx.host.list('environments', { limit: 1000 })).map((e: any) => ({ id: e.id, workspaceName: names.get(e.props.workspace) ?? e.props.workspace, ...e.props, tail: undefined })).filter((e: any) => names.has(e.workspace));
    const deployments = (await ctx.host.list('deployments', { limit: 1000 }))
      .map((d: any) => ({ id: d.id, workspaceName: names.get(d.props.workspace) ?? d.props.workspace, ...d.props, log: undefined }))
      .sort((a: any, b: any) => String(b.startedAt).localeCompare(String(a.startedAt)));
    // each environment's uptime and response time, for the table
    for (const e of envs) {
      const u = await uptime(ctx, e);
      Object.assign(e, { uptime7: u.d7.uptime, uptime30: u.d30.uptime, checks30: u.d30.checks, p95: u.p95, uptimeDays: u.days.slice(-30).map((x: any) => x.uptime) });
    }
    const profiles = await ctx.host.list('run_profiles', { limit: 1000 });
    return { environments: envs, deployments: deployments.slice(0, 50), profiles: profiles.map((p: any) => ({ workspace: p.id, workspaceName: names.get(p.id), confirmed: Boolean(p.props.confirmed) })) };
  },

  /** An environment: its record, its releases, its recent deployments. */
  'deploy.environment': async (args: any, ctx: any) => {
    const w = await workspaceOf(ctx, args?.workspace);
    await recover(ctx, w.id).catch(() => {});
    const env = await envOf(ctx, w.id, args?.env);
    const releases = [];
    for (const r of env.history ?? []) {
      const e = await ctx.host.get('releases', r);
      if (e) releases.push({ id: e.id, ...e.props });
    }
    const deployments = (await ctx.host.query('deployments', { environment: env.id }, { limit: 500 })).map((d: any) => ({ id: d.id, ...d.props, log: undefined })).sort((a: any, b: any) => String(b.startedAt).localeCompare(String(a.startedAt)));
    const profile = await savedProfile(ctx, w.id);
    const { missing } = profile ? await variablesFor(ctx, w.id, env.key, profile) : { missing: [] };
    return { workspace: { id: w.id, name: w.props.name }, environment: env, releases, deployments: deployments.slice(0, 30), missing };
  },
};
