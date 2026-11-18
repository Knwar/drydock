// The deploy engine (docs/deploy-plan.md 6): a deployment of one commit to
// one environment, as a state machine kept in its record:
//   queued → preparing → building → pushing → releasing → verifying → live
//   or failed, cancelled, interrupted (the daemon stopped during it)
// One at a time per environment; the others wait. A build is of a clean
// checkout of the commit, never the folder, and a release is reused (promote,
// rollback) rather than built again. A release counts only once its health
// check passes; until then, and when it fails, the previous one stays live or
// is put back. Steps are the provider's (its tools: plan, build, push,
// release, status); the engine keeps the record, the log and the order.
import { savedProfile } from './profiles.js';
import { probe, variablesFor } from './envs.js';
import { confirmProtected, fail, isUser, now, scopeOf, workspaceOf } from './util.js';
import { buildImage } from './image.js';
import { forProvider } from './connections.js';

export const ACTIVE = ['queued', 'preparing', 'building', 'pushing', 'releasing', 'verifying'];
export const STEPS = ['preparing', 'building', 'pushing', 'releasing', 'verifying'] as const;
type Step = (typeof STEPS)[number];
export const STEP_LABEL: Record<Step, string> = { preparing: 'Check out', building: 'Build', pushing: 'Push', releasing: 'Release', verifying: 'Health check' };
/** per step, unless the environment says otherwise (seconds) */
const TIMEOUT_S: Record<Step, number> = { preparing: 120, building: 1200, pushing: 600, releasing: 600, verifying: 180 };
/** a deployment's log is kept in its record: its last lines, each cut to a length */
const LOG_LINES = 1500;
const LINE_CAP = 600;
/** releases kept per environment for rollback */
export const KEEP_RELEASES = 10;

const short = (sha: string) => String(sha ?? '').slice(0, 7);

/** git in the workspace's folder: its output lines, or a failure with what it said. */
export async function git(ctx: any, workspace: string, args: string[], opts: { allowFail?: boolean } = {}): Promise<string[]> {
  const r = await ctx.host.processes.run({ workspace, command: ['git', ...args] });
  const out = r.lines.filter((l: any) => l.stream === 'stdout').map((l: any) => l.text);
  if (r.code !== 0 && !opts.allowFail) fail(`git ${args[0]} failed: ${r.lines.map((l: any) => l.text).join(' ').slice(0, 400)}`);
  return out;
}

/** The environment of a workspace by its key (local, staging…), with its id. */
export async function envOf(ctx: any, workspace: string, key: unknown): Promise<any> {
  const id = `${workspace}-${String(key ?? '')}`;
  const e = await ctx.host.get('environments', id);
  if (!e) fail(`${String(key)} is not an environment of this workspace`);
  return { id: e.id, ...e.props };
}

export async function connectionOf(ctx: any, env: any): Promise<any> {
  if (!env.connection) return null;
  const c = await ctx.host.get('deploy_connections', env.connection);
  if (!c) fail(`${env.name}'s connection is gone: pick another in its settings`);
  return forProvider({ id: c.id, ...c.props });
}

/** What a provider is told about an environment. */
export const envForProvider = (env: any) => ({ id: env.id, key: env.key, name: env.name, settings: env.settings ?? {}, domain: env.domain ?? null, health: env.health ?? null, url: env.url ?? null, port: env.port ?? null, providerId: env.providerId ?? null });

async function saveEnv(ctx: any, env: any, patch: Record<string, unknown>) {
  const had = await ctx.host.get('environments', env.id);
  const props = { ...(had?.props ?? {}), ...patch };
  await ctx.host.save({ collection: 'environments', id: env.id, props });
  Object.assign(env, patch);
  return { id: env.id, ...props };
}

/** A hash of what decides how a commit builds: a release is reused only for the same profile. */
const profileHash = (p: any) => {
  const s = JSON.stringify([p.kind, p.install, p.build, p.start, p.port, p.output, p.app, p.runtime]);
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
  return (h >>> 0).toString(16).padStart(8, '0');
};

/** One deployment as it runs: its record, its log, its steps. */
class Run {
  props: any;
  private log: string[] = [];
  private timer: NodeJS.Timeout | null = null;
  private saving: Promise<unknown> = Promise.resolve();

  constructor(
    private ctx: any,
    readonly id: string,
    props: any,
  ) {
    this.props = props;
  }

  line(text: string, source = 'deploy') {
    this.log.push(`${now().slice(11, 19)} ${source.padEnd(8)} ${text}`.slice(0, LINE_CAP));
    if (this.log.length > LOG_LINES) this.log.splice(0, this.log.length - LOG_LINES);
    this.later();
  }

  private later() {
    this.timer ??= setTimeout(() => {
      this.timer = null;
      void this.save();
    }, 700);
  }

  async save(patch: Record<string, unknown> = {}) {
    Object.assign(this.props, patch);
    const log = this.log.join('\n');
    // one save at a time, in order
    this.saving = this.saving.then(() => this.ctx.host.save({ collection: 'deployments', id: this.id, props: { ...this.props, log } }).catch(() => {}));
    return this.saving;
  }

  async step<T>(name: Step, env: any, fn: () => Promise<T>): Promise<T> {
    const s = { name, label: STEP_LABEL[name], start: now(), end: null as string | null, result: 'running', from: this.log.length };
    this.props.steps = [...(this.props.steps ?? []).filter((x: any) => x.name !== name), s];
    await this.save({ status: name });
    this.ctx.progress(STEP_LABEL[name], { deployment: this.id, step: name });
    // the health check has its own window; the step allows a little more, so the window decides
    const limit = Number(env.timeouts?.[name] ?? TIMEOUT_S[name]) * 1000 + (name === 'verifying' ? 20_000 : 0);
    let timer: NodeJS.Timeout | undefined;
    try {
      const out = await Promise.race([fn(), new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error(`${STEP_LABEL[name]} took longer than ${Math.round(limit / 1000)} s`)), limit)))]);
      Object.assign(s, { end: now(), result: 'ok', to: this.log.length });
      return out;
    } catch (e) {
      Object.assign(s, { end: now(), result: this.ctx.signal?.aborted ? 'cancelled' : 'failed', to: this.log.length });
      throw e;
    } finally {
      clearTimeout(timer);
      await this.save();
    }
  }
}

/** The release a commit built into, when one was built already for this profile (and provider). */
async function cachedRelease(ctx: any, workspace: string, commit: string, hash: string, provider: string) {
  const found = await ctx.host.query('releases', { workspace, commit }, { limit: 50 });
  return found.find((r: any) => r.props.profileHash === hash && (!r.props.provider || r.props.provider === provider)) ?? null;
}

/** Cut-off deployments (the daemon stopped during them): marked interrupted, and the environment set from what the provider says now, never assumed. */
export async function recover(ctx: any, workspace: string) {
  const open = (await ctx.host.query('deployments', { workspace }, { limit: 500 })).filter((d: any) => ACTIVE.includes(d.props.status));
  for (const d of open) {
    if (d.props.call && (await ctx.host.running(d.props.call).catch(() => false))) continue;
    await ctx.host.save({ collection: 'deployments', id: d.id, props: { ...d.props, status: 'interrupted', error: `Drydock stopped during ${STEP_LABEL[d.props.status as Step] ?? d.props.status}`, endedAt: now() } });
    const e = await ctx.host.get('environments', d.props.environment);
    if (!e) continue;
    const env = { id: e.id, ...e.props };
    try {
      const st: any = await ctx.host.call(`${env.provider}.status`, { workspace, environment: envForProvider(env), connection: await connectionOf(ctx, env) });
      await saveEnv(ctx, env, { status: st.state === 'running' ? 'live' : st.state === 'missing' ? 'new' : st.state === 'failing' ? 'down' : 'stopped', ...(st.url ? { url: st.url } : {}) });
    } catch (err) {
      await saveEnv(ctx, env, { status: 'failed', lastError: `after a restart, ${env.provider} could not say what runs: ${(err as Error).message}` });
    }
  }
}

/** Deploy a commit (or put back a release) to a remote environment. The user's, never an agent's. */
export async function deploy(args: any, ctx: any, kind: 'deploy' | 'rollback' | 'promote') {
  const w = await workspaceOf(ctx, args?.workspace);
  const env = await envOf(ctx, w.id, args?.env);
  if (env.key === 'local') fail('Local runs the folder as it is: start it from its card');
  if (!isUser(ctx)) fail('only you deploy to a server: agents may propose a deploy (deploy.propose)');
  if (env.protected) confirmProtected(ctx, env.name, args?.confirm, kind === 'rollback' ? 'roll it back' : 'deploy');
  const profile = await savedProfile(ctx, w.id);
  if (!profile?.confirmed) fail('confirm how the project runs first (Deploy › Set up deploy)');
  const connection = await connectionOf(ctx, env);
  const { env: variables, missing } = await variablesFor(ctx, w.id, env.key, profile);
  const optional = new Set<string>(env.optional ?? []);
  const blocking = missing.filter((m) => !optional.has(m));
  if (blocking.length) fail(`set ${blocking.join(', ')} for ${env.name} (or mark ${blocking.length > 1 ? 'them' : 'it'} optional) to deploy`);

  // the release: a commit to build, or one built already (promote, rollback)
  let release: any = null;
  if (kind === 'promote') {
    const from = await envOf(ctx, w.id, args?.from);
    if (!from.liveRelease) fail(`${from.name} has nothing live to promote`);
    const r = await ctx.host.get('releases', from.liveRelease);
    if (!r) fail(`${from.name}'s release is gone`);
    release = { id: r.id, ...r.props };
  } else if (kind === 'rollback') {
    const target = args?.release ?? (env.history ?? []).filter((x: string) => x !== env.liveRelease)[0];
    if (!target) fail(`${env.name} has no earlier release to roll back to`);
    const r = await ctx.host.get('releases', String(target));
    if (!r) fail('that release is gone');
    release = { id: r.id, ...r.props };
  }

  const veto = await ctx.host.hooks.filter('deploy.before', { workspace: w.id, environment: env.key, kind, commit: release?.commit ?? args?.commit ?? null });
  if ('veto' in veto) fail(veto.veto.message);

  const startedAt = now();
  const id = `${env.id}-${startedAt.replace(/[-:.TZ]/g, '').slice(0, 14)}-${Math.random().toString(36).slice(2, 6)}`;
  const run = new Run(ctx, id, {
    workspace: w.id,
    scope: scopeOf(w.id),
    environment: env.id,
    envKey: env.key,
    envName: env.name,
    provider: env.provider,
    kind,
    status: 'queued',
    startedBy: args?.proposal ? 'you, from an agent’s proposal' : args?.auto ? 'auto, on landing' : 'you',
    startedAt,
    call: ctx.call ?? null,
    previous: env.liveRelease ?? null,
    steps: [],
  });
  await run.save();
  const before = { status: env.status, url: env.url };

  // one at a time per environment: wait for the ones before this one
  for (;;) {
    ctx.signal?.throwIfAborted();
    const others = (await ctx.host.query('deployments', { environment: env.id }, { limit: 200 })).filter((d: any) => d.id !== id && ACTIVE.includes(d.props.status) && d.props.startedAt <= startedAt);
    let waiting = false;
    for (const o of others) if (o.props.call && (await ctx.host.running(o.props.call))) waiting = true;
    if (!waiting) break;
    run.line('waiting for the deploy before this one to finish');
    await new Promise((r) => setTimeout(r, 1000));
  }

  const provider = env.provider;
  const base = { workspace: w.id, environment: envForProvider(env), connection, profile };
  const worktree = (sha: string) => `.drydock/deploy/builds/${short(sha)}-${id.slice(-4)}`;
  let made: string | null = null;
  try {
    await saveEnv(ctx, env, { status: 'deploying', deploying: id });
    const plan: any = await ctx.host.call(`${provider}.plan`, { ...base, release }, { timeoutMs: 60_000 });

    // Check out: the commit, from the target branch unless one is named; uncommitted work is not in it
    const commit = await run.step('preparing', env, async () => {
      if (release) {
        run.line(`${kind === 'rollback' ? 'rolling back to' : 'promoting'} ${short(release.commit)} ${release.message ?? ''}: built already, no rebuild`);
        return release.commit;
      }
      const target = String(w.props.target ?? 'main');
      const ref = String(args?.commit ?? target);
      const [sha] = await git(ctx, w.id, ['rev-parse', '--verify', `${ref}^{commit}`]);
      const [message] = await git(ctx, w.id, ['log', '-1', '--format=%s', sha]);
      const dirty = (await git(ctx, w.id, ['status', '--porcelain'], { allowFail: true })).filter((l) => !l.includes('.drydock/'));
      run.line(`commit ${short(sha)} ${message} (${ref})`);
      if (dirty.length) run.line(`${dirty.length} uncommitted file${dirty.length > 1 ? 's are' : ' is'} not included: a deploy is of a commit`);
      await run.save({ commit: sha, message });
      return sha;
    });
    await run.save({ commit, message: run.props.message ?? release?.message ?? null });

    // Build: a release per commit and profile, reused when there is one
    release ??= await run.step('building', env, async () => {
      const hash = profileHash(profile);
      const cached = await cachedRelease(ctx, w.id, commit, hash, provider);
      if (cached) {
        run.line(`release ${cached.id} was built from this commit already: reusing it`);
        return { id: cached.id, ...cached.props };
      }
      let built: any = { digest: null };
      if (plan.build !== 'none') {
        made = worktree(commit);
        await git(ctx, w.id, ['worktree', 'add', '--detach', '--force', made, commit]);
        run.line(`clean checkout of ${short(commit)} in ${made}`);
        built =
          plan.build === 'image'
            ? await buildImage(ctx, { workspace: w.id, dir: made, profile, platform: plan.platform ?? 'linux/amd64', tag: `${plan.image ?? `drydock/${w.id}`}:${short(commit)}`, line: (t: string) => run.line(t, 'build'), signal: ctx.signal })
            : await ctx.host.call(`${provider}.build`, { ...base, commit, dir: made }, { timeoutMs: Number(env.timeouts?.building ?? TIMEOUT_S.building) * 1000 });
        for (const l of built.log ?? []) run.line(l, 'build');
      } else run.line(`${provider} builds it itself`);
      const r = { workspace: w.id, scope: scopeOf(w.id), commit, message: run.props.message, profileHash: hash, provider, builtAt: now(), image: built.image ?? null, digest: built.digest ?? null, size: built.size ?? null, platform: plan.platform ?? null };
      const rid = `${w.id}-${short(commit)}-${hash}`;
      await ctx.host.save({ collection: 'releases', id: rid, props: r });
      return { id: rid, ...r };
    });
    await run.save({ release: release.id, commit: release.commit, message: release.message ?? run.props.message });

    // Push: to the provider's registry, when it has one
    if (plan.push) {
      await run.step('pushing', env, async () => {
        const out: any = await ctx.host.call(`${provider}.push`, { ...base, release }, { timeoutMs: Number(env.timeouts?.pushing ?? TIMEOUT_S.pushing) * 1000 });
        for (const l of out.log ?? []) run.line(l, 'push');
        if (out.ref) {
          // where it was pushed: a rollback or promote there needs no push again
          release.ref = out.ref;
          const r = await ctx.host.get('releases', release.id);
          if (r) await ctx.host.save({ collection: 'releases', id: r.id, props: { ...r.props, ref: out.ref } });
        }
      });
    }

    // Release: from here on it can't be cancelled, only rolled back
    await run.save({ releasing: true });
    const out: any = await run.step('releasing', env, async () => {
      const o: any = await ctx.host.call(`${provider}.release`, { ...base, release, variables }, { timeoutMs: Number(env.timeouts?.releasing ?? TIMEOUT_S.releasing) * 1000 });
      for (const l of o.log ?? []) run.line(l, 'release');
      return o;
    });
    // out: the previous release has to be put back if this one isn't healthy
    await run.save({ released: true });
    const url = out.url ?? env.url;
    if (url) await run.save({ url });

    // Health check: live only when it answers in time; else the previous release is put back
    await run.step('verifying', env, async () => {
      const path = env.health || profile.health || '/';
      const target = new URL(path, url).toString();
      const until = Date.now() + Number(env.timeouts?.verifying ?? TIMEOUT_S.verifying) * 1000;
      let tries = 0;
      let last: any = null;
      while (Date.now() < until) {
        ctx.signal?.throwIfAborted();
        last = await probe(target, 10_000);
        tries++;
        run.line(`GET ${path} → ${last.status ?? last.error} (${last.ms} ms)`, 'check');
        if (last.up) return;
        await new Promise((r) => setTimeout(r, Number(env.checkGapMs ?? 3000)));
      }
      throw Object.assign(new Error(`the health check did not pass after ${tries} tries: ${path} answered ${last?.status ?? last?.error}`), { verify: true });
    });

    const history = [release.id, ...(env.history ?? []).filter((x: string) => x !== release.id)].slice(0, KEEP_RELEASES);
    await saveEnv(ctx, env, { proposal: null, status: 'live', url, liveRelease: release.id, liveCommit: release.commit, liveMessage: release.message ?? null, liveAt: now(), liveBy: run.props.startedBy, history, deploying: null, lastError: null, providerId: out.providerId ?? env.providerId ?? null });
    const endedAt = now();
    await run.save({ status: 'live', endedAt, durationMs: Date.parse(endedAt) - Date.parse(startedAt) });
    run.line(`live: ${short(release.commit)} at ${url}`);
    await run.save();
    await ctx.host.hooks.emit('deploy.after', { workspace: w.id, environment: env.key, deployment: id, status: 'live', commit: release.commit });
    return { deployment: id, status: 'live', url, release: release.id };
  } catch (e) {
    const cancelled = Boolean(ctx.signal?.aborted);
    const error = cancelled ? 'cancelled' : (e as Error).message;
    run.line(cancelled ? 'cancelled' : `failed: ${error}`);
    // released but unhealthy: the previous release goes back
    let putBack: string | null = null;
    if (!cancelled && run.props.released && run.props.previous) {
      try {
        const prev = await ctx.host.get('releases', run.props.previous);
        if (prev) {
          run.line(`putting back ${short(prev.props.commit)}`);
          const o: any = await ctx.host.call(`${provider}.release`, { ...base, release: { id: prev.id, ...prev.props }, variables }, { timeoutMs: 600_000 });
          putBack = prev.props.commit;
          if (o.url) await saveEnv(ctx, env, { url: o.url });
        }
      } catch (err) {
        run.line(`could not put back the previous release: ${(err as Error).message}`);
      }
    }
    const endedAt = now();
    await run.save({ status: cancelled ? 'cancelled' : 'failed', error: putBack ? `${error}; ${short(putBack)} is put back` : error, endedAt, durationMs: Date.parse(endedAt) - Date.parse(startedAt), failedStep: (run.props.steps ?? []).find((s: any) => s.result === 'failed')?.name ?? null, lastLine: error });
    // what is live now: the previous release when it never left (cancelled, or failed before Release) or was put back; else nothing
    const previousStands = cancelled || !run.props.released || Boolean(putBack);
    const status = previousStands ? (before.status === 'deploying' ? 'live' : before.status ?? 'new') : 'failed';
    await saveEnv(ctx, env, { status: !cancelled && status === 'new' ? 'failed' : status, deploying: null, lastError: cancelled ? null : error, ...(previousStands && before.url ? { url: before.url } : {}) });
    if (!cancelled) await ctx.host.hooks.emit('deploy.after', { workspace: w.id, environment: env.key, deployment: id, status: 'failed', error });
    throw e;
  } finally {
    if (made) await git(ctx, w.id, ['worktree', 'remove', '--force', made], { allowFail: true }).catch(() => {});
  }
}
