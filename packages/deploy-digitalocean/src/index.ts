// DigitalOcean App Platform, a provider of deploy's (docs/deploy-plan.md 5.4).
// The token is a write-only secret: every request goes through Drydock, which
// adds it only for api.digitalocean.com. The registry login is a short-lived
// one DigitalOcean issues, kept by Drydock and written to a throwaway docker
// config; variables go into the app's spec as encrypted SECRET values.

const fail = (m: string): never => {
  throw new Error(m);
};
const short = (s: string) => String(s ?? '').slice(0, 7);
const slug = (s: string, n = 32) =>
  String(s)
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, n)
    .replace(/-+$/, '');
const REGISTRY = 'registry.digitalocean.com';
/** monthly prices of App Platform sizes (USD), for the plan's cost line */
const SIZES: Record<string, [string, number]> = {
  'apps-s-1vcpu-0.5gb': ['512 MB, shared CPU', 5],
  'apps-s-1vcpu-1gb': ['1 GB, shared CPU', 12],
  'apps-s-1vcpu-2gb': ['2 GB, shared CPU', 25],
  'apps-s-2vcpu-4gb': ['4 GB, 2 shared CPUs', 50],
  'apps-d-1vcpu-2gb': ['2 GB, dedicated CPU', 39],
};

/** The API's base: DigitalOcean's, unless the connection names another (tests). */
const api = (c: any) => String(c?.values?.api ?? 'https://api.digitalocean.com').replace(/\/$/, '');

/** A request to the API with the connection's token, through Drydock. Its JSON, or a failure in words. */
async function req(ctx: any, c: any, method: string, path: string, body?: unknown, opts: { capture?: Record<string, string>; ok404?: boolean } = {}) {
  if (!c?.secrets?.token) fail('the connection has no token');
  const r = await ctx.host.request({ method, url: `${api(c)}${path}`, headers: { authorization: `Bearer {{secret:${c.secrets.token}}}`, 'content-type': 'application/json' }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}), ...(opts.capture ? { capture: opts.capture } : {}), timeoutMs: 60_000 });
  if (r.status === 404 && opts.ok404) return { status: 404, json: null, captured: undefined };
  let json: any = null;
  try {
    json = r.body ? JSON.parse(r.body) : null;
  } catch {}
  if (r.status === 401) fail('DigitalOcean refused the token: it may have expired or been revoked');
  if (r.status === 403) fail(`the token may not do this (${method} ${path.split('?')[0]}): give it the scopes the form lists`);
  if (r.status >= 400) fail(`DigitalOcean said ${r.status}: ${json?.message ?? r.body.slice(0, 200)}`);
  return { status: r.status, json, captured: r.captured };
}

/** The app's name for an environment: lower case, at most 32 characters. */
const appName = (a: any) => slug(`${a.environment.key}-${a.workspace}`, 32);

/** Tag and push a release's image with a registry login written to a throwaway docker config (secrets through stdin only). */
async function pushImage(ctx: any, workspace: string, image: string, target: string, config: string) {
  const dir = `.drydock/deploy/docker-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const run = (command: string[], extra: object = {}) => ctx.host.processes.run({ workspace, command, env: { DOCKER_CONFIG: dir }, ...extra });
  try {
    const w = await run(['/bin/sh', '-c', 'umask 077 && mkdir -p "$DOCKER_CONFIG" && cat > "$DOCKER_CONFIG/config.json"'], { stdin: config });
    if (w.code !== 0) fail('could not write the registry login');
    const t = await run(['docker', 'tag', image, target]);
    if (t.code !== 0) fail(`docker tag failed: ${t.lines.map((l: any) => l.text).join(' ')}`);
    const p = await run(['docker', 'push', target]);
    if (p.code !== 0) fail(`docker push failed: ${p.lines.slice(-2).map((l: any) => l.text).join(' ')}`);
    return p.lines.map((l: any) => l.text).slice(-2);
  } finally {
    await ctx.host.processes.run({ workspace, command: ['rm', '-rf', dir] }).catch(() => {});
  }
}

/** The account's registry: the one there is, or one made now (named after the account). */
async function registry(ctx: any, c: any) {
  const got = await req(ctx, c, 'GET', '/v2/registry', undefined, { ok404: true });
  if (got.json?.registry?.name) return got.json.registry.name as string;
  const account = (await req(ctx, c, 'GET', '/v2/account')).json?.account;
  const name = slug(`drydock-${String(account?.uuid ?? account?.email ?? 'account').split('@')[0]}`, 63);
  await req(ctx, c, 'POST', '/v2/registry', { name, subscription_tier_slug: 'starter', region: c.values?.region ?? 'nyc3' });
  return name;
}

export default {
  tools: {
    'deploy-digitalocean.describe': async () => ({
      label: 'DigitalOcean',
      connection: true,
      remote: true,
      summary: 'App Platform, from images in your Container Registry.',
      labelHint: 'Personal team',
      heldBy: [
        { value: 'reference', label: 'From your password manager', note: 'Only a reference (bws://…, bw://…, op://…) is saved; the token is read when a deploy uses it.' },
        { value: 'stored', label: 'A token, stored here', note: 'Encrypted on this machine, never shown again. Give it an expiry: 90 days.' },
      ],
      fields: [
        { name: 'token', label: 'Personal access token', secret: true },
        { name: 'region', label: 'Region', kind: 'select', options: ['nyc', 'sfo', 'ams', 'lon', 'fra', 'sgp', 'blr', 'syd', 'tor'].map((r) => ({ value: r, label: r })) },
      ],
      permissions: {
        title: 'Make a token with only these scopes',
        note: '(custom scopes, with an expiry; a full-access token works but is more than it needs):',
        text: 'app: create, read, update, delete\nregistry: create, read, update, delete',
        help: { url: 'https://cloud.digitalocean.com/account/api/tokens', label: 'Where to make the token' },
      },
    }),

    'deploy-digitalocean.check': async (a: any, ctx: any) => {
      const c = a.connection;
      try {
        const account = (await req(ctx, c, 'GET', '/v2/account')).json?.account ?? {};
        const allows: string[] = [];
        const problems: string[] = [];
        await req(ctx, c, 'GET', '/v2/apps?per_page=1').then(() => allows.push('apps'), (e) => problems.push(`apps: ${e.message}`));
        await req(ctx, c, 'GET', '/v2/registry', undefined, { ok404: true }).then(() => allows.push('registry'), (e) => problems.push(`registry: ${e.message}`));
        if (account.status && account.status !== 'active') problems.push(`the account is ${account.status}`);
        return { ok: problems.length === 0, account: account.email ?? account.uuid ?? 'DigitalOcean', allows, problems, details: { team: account.team?.name ?? null } };
      } catch (e) {
        return { ok: false, problems: [(e as Error).message] };
      }
    },

    'deploy-digitalocean.plan': async (a: any) => {
      const size = String(a.environment.settings?.size ?? 'apps-s-1vcpu-0.5gb');
      const [label, price] = SIZES[size] ?? [size, null];
      return {
        build: 'image',
        // pushed already (a rollback, a promote): no push again
        push: !String(a.release?.ref ?? '').startsWith(`${REGISTRY}/`),
        platform: 'linux/amd64',
        image: `drydock/${slug(a.workspace)}-${slug(a.environment.key)}`,
        steps: ['build the image here, for linux/amd64', `push it to your Container Registry (${REGISTRY})`, `${a.environment.url ? 'update' : 'create'} the App Platform app ${appName(a)} (${label}), its variables as encrypted SECRET values`, 'wait until App Platform says it is ACTIVE'],
        create: a.environment.url ? [] : [`the app ${appName(a)}`, 'a Container Registry, if the account has none (starter: free)'],
        cost: price == null ? `the price of ${size}` : `about $${price} a month (${label})`,
      };
    },

    'deploy-digitalocean.push': async (a: any, ctx: any) => {
      const c = a.connection;
      const image = a.release.image ?? fail('the release has no image');
      const reg = await registry(ctx, c);
      // a login DigitalOcean issues for half an hour, kept by Drydock: the package never sees it
      const creds = await req(ctx, c, 'GET', '/v2/registry/docker-credentials?read_write=true&expiry_seconds=1800', undefined, { capture: { auth: `/auths/${REGISTRY.replace(/~/g, '~0').replace(/\//g, '~1')}/auth` } });
      const target = `${REGISTRY}/${reg}/${slug(a.workspace)}-${slug(a.environment.key)}:${short(a.release.commit)}`;
      const log = await pushImage(ctx, a.workspace, image, target, JSON.stringify({ auths: { [REGISTRY]: { auth: `{{secret:${creds.captured.auth}}}` } } }));
      return { ref: target, log };
    },

    'deploy-digitalocean.release': async (a: any, ctx: any) => {
      const c = a.connection;
      const env = a.environment;
      const ref = String(a.release.ref ?? fail('the release was not pushed to the registry'));
      const [, reg, rest] = /^[^/]+\/([^/]+)\/(.+)$/.exec(ref) ?? fail(`not a registry reference: ${ref}`);
      const [repository, tag] = rest.split(':');
      const spec = {
        name: appName(a),
        region: env.settings?.region ?? c.values?.region ?? 'nyc',
        services: [
          {
            name: 'web',
            image: { registry_type: 'DOCR', registry: reg, repository, tag },
            instance_size_slug: env.settings?.size ?? 'apps-s-1vcpu-0.5gb',
            instance_count: Number(env.settings?.instances ?? 1),
            http_port: Number(a.profile?.port ?? 3000),
            health_check: { http_path: env.health || a.profile?.health || '/' },
            routes: [{ path: '/' }],
            // inside the JSON body: the value escaped as a JSON string
            envs: Object.entries<string>(a.variables ?? {}).map(([key, value]) => ({ key, value: String(value).replace(/^\{\{secret:(.+)\}\}$/, '{{secret:$1|json}}'), type: 'SECRET', scope: 'RUN_TIME' })),
          },
        ],
        ...(env.domain ? { domains: [{ domain: env.domain, type: 'PRIMARY' }] } : {}),
      };
      let id = env.providerId as string | null;
      if (id && (await req(ctx, c, 'GET', `/v2/apps/${id}`, undefined, { ok404: true })).status === 404) id = null;
      const app = id ? (await req(ctx, c, 'PUT', `/v2/apps/${id}`, { spec })).json.app : (await req(ctx, c, 'POST', '/v2/apps', { spec })).json.app;
      id = app.id;
      // the deployment it started, until it is ACTIVE (or says why not)
      const until = Date.now() + 15 * 60_000;
      let phase = '';
      let live = app.live_url ?? null;
      while (Date.now() < until) {
        ctx.signal?.throwIfAborted();
        const got = (await req(ctx, c, 'GET', `/v2/apps/${id}`)).json.app;
        phase = got.in_progress_deployment?.phase ?? got.active_deployment?.phase ?? phase;
        live = got.live_url ?? live;
        if (!got.in_progress_deployment && got.active_deployment?.phase === 'ACTIVE') break;
        if (['ERROR', 'CANCELED'].includes(got.in_progress_deployment?.phase ?? '')) fail(`App Platform's deployment ended ${got.in_progress_deployment.phase}: ${got.in_progress_deployment.cause ?? 'see its build and deploy logs'}`);
        await new Promise((r) => setTimeout(r, Number(env.settings?.pollMs ?? 5000)));
      }
      if (phase !== 'ACTIVE') fail(`App Platform's deployment is still ${phase || 'starting'} after 15 minutes`);
      return { url: env.domain ? `https://${env.domain}/` : live, providerId: id, log: [`app ${spec.name} (${id}) is ACTIVE`] };
    },

    'deploy-digitalocean.status': async (a: any, ctx: any) => {
      const id = a.environment.providerId;
      if (!id) return { state: 'missing' };
      const got = await req(ctx, a.connection, 'GET', `/v2/apps/${id}`, undefined, { ok404: true });
      if (got.status === 404) return { state: 'missing' };
      const app = got.json.app;
      return { state: app.active_deployment?.phase === 'ACTIVE' ? 'running' : 'failing', url: app.live_url ?? null };
    },

    'deploy-digitalocean.logs': async (a: any, ctx: any) => {
      const id = a.environment.providerId;
      if (!id) return { lines: [], next: 0 };
      const links = (await req(ctx, a.connection, 'GET', `/v2/apps/${id}/logs?type=RUN&follow=false&pod_connection_timeout=10s`)).json;
      const url = links?.historic_urls?.[0] ?? links?.live_url;
      if (!url) return { lines: [], next: 0 };
      // a short-lived download link of DigitalOcean's: no token needed, the app's variables hidden
      const r = await ctx.host.request({ method: 'GET', url, headers: {}, timeoutMs: 60_000, redact: a.redact ?? [] });
      const all = r.body
        .split('\n')
        .filter(Boolean)
        .slice(-1000)
        .map((text: string, n: number) => {
          const m = /^\S+\s+(\d{4}-\d\d-\d\dT[\d:.]+Z)\s(.*)$/.exec(text);
          return { n, at: m ? m[1] : new Date().toISOString(), stream: 'stdout', text: m ? m[2] : text };
        });
      return { lines: all.filter((l: any) => l.n >= Number(a.from ?? 0)), next: all.length };
    },

    'deploy-digitalocean.control': async (a: any, ctx: any) => {
      if (a.action !== 'restart') fail('App Platform apps don’t stop: destroy it, or roll it back');
      const id = a.environment.providerId ?? fail('nothing is deployed there');
      await req(ctx, a.connection, 'POST', `/v2/apps/${id}/restart`, {});
      return { ok: true };
    },

    'deploy-digitalocean.destroy': async (a: any, ctx: any) => {
      const id = a.environment.providerId;
      if (id) await req(ctx, a.connection, 'DELETE', `/v2/apps/${id}`, undefined, { ok404: true });
      return { removed: id ? [`the app ${appName(a)}`] : [] };
    },
  },
};
