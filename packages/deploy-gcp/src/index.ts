// Google Cloud Run, a provider of deploy's (docs/deploy-plan.md 5.6). The
// service account key is a write-only secret: Drydock mints short-lived
// tokens from it for Google's APIs, and the package never reads it. The
// registry login is such a token, given to docker through stdin; each
// variable goes into Secret Manager, and the service reads it from there.

const fail = (m: string): never => {
  throw new Error(m);
};
const short = (s: string) => String(s ?? '').slice(0, 7);
const slug = (s: string, n = 63) =>
  String(s)
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, n)
    .replace(/-+$/, '');
const HOSTS: Record<string, string> = { run: 'run.googleapis.com', ar: 'artifactregistry.googleapis.com', sm: 'secretmanager.googleapis.com', logging: 'logging.googleapis.com' };
const SCOPE = 'https://www.googleapis.com/auth/cloud-platform';

/** A Google API's URL: its own host, or the connection's api (tests) with the API's short name. */
const url = (c: any, api: string, path: string) => (c?.values?.api ? `${String(c.values.api).replace(/\/$/, '')}/${api}${path}` : `https://${HOSTS[api]}${path}`);
const where = (c: any) => {
  const project = String(c?.values?.project ?? '') || fail('the connection needs a project');
  const region = String(c?.values?.region ?? '') || fail('the connection needs a region');
  return { project, region };
};

/** A request to a Google API with a token minted from the connection's key, through Drydock. */
async function req(ctx: any, c: any, api: string, method: string, path: string, body?: unknown, opts: { ok404?: boolean } = {}) {
  if (!c?.secrets?.key) fail('the connection has no service account key');
  const r = await ctx.host.request({ method, url: url(c, api, path), headers: { 'content-type': 'application/json' }, ...(body !== undefined ? { body: typeof body === 'string' ? body : JSON.stringify(body) } : {}), auth: { kind: 'google', key: c.secrets.key, scopes: [SCOPE] }, timeoutMs: 60_000 });
  if (r.status === 404 && opts.ok404) return { status: 404, json: null };
  let json: any = null;
  try {
    json = r.body ? JSON.parse(r.body) : null;
  } catch {}
  if (r.status === 401) fail('Google refused the key: it may have been deleted or have expired');
  if (r.status === 403) fail(`the service account may not do this (${method} ${path.split('?')[0]}): give it the roles the form lists`);
  if (r.status >= 400) fail(`Google said ${r.status}: ${json?.error?.message ?? r.body.slice(0, 200)}`);
  return { status: r.status, json };
}

/** Wait for a long-running operation to be done. */
async function done(ctx: any, c: any, api: string, op: any, limitMs = 10 * 60_000, gap = 3000) {
  const until = Date.now() + limitMs;
  let cur = op;
  while (!cur?.done) {
    ctx.signal?.throwIfAborted();
    if (Date.now() > until) fail(`Google's operation ${cur?.name ?? ''} is not done after ${Math.round(limitMs / 60_000)} minutes`);
    await new Promise((r) => setTimeout(r, gap));
    cur = (await req(ctx, c, api, 'GET', `/v2/${cur.name}`.replace('/v2/projects', api === 'run' ? '/v2/projects' : '/v1/projects'))).json;
  }
  if (cur.error) fail(`Google's operation failed: ${cur.error.message}`);
  return cur;
}

const service = (a: any) => slug(`drydock-${a.environment.key}-${a.workspace}`, 49);
const registryOf = (c: any) => {
  const { project, region } = where(c);
  return `${region}-docker.pkg.dev/${project}/drydock`;
};
const secretId = (a: any, name: string) => `drydock-${a.workspace}-${a.environment.key}-${name}`.replace(/[^A-Za-z0-9_-]/g, '-').slice(0, 255);

export default {
  tools: {
    'deploy-gcp.describe': async () => ({
      label: 'Google Cloud',
      connection: true,
      remote: true,
      summary: 'Cloud Run, from images in Artifact Registry; variables in Secret Manager.',
      labelHint: 'my-project',
      heldBy: [
        { value: 'reference', label: 'From your password manager', note: 'Only a reference is saved; the key is read when a deploy uses it, and Drydock mints hour-long tokens from it.' },
        { value: 'stored', label: 'A service account key, stored here', note: 'Encrypted on this machine, never shown again. Set an expiry on it (below).' },
      ],
      fields: [
        { name: 'key', label: 'Service account key (JSON)', secret: true, multiline: true },
        { name: 'project', label: 'Project id', placeholder: 'my-project' },
        { name: 'region', label: 'Region', kind: 'select', options: ['europe-west2', 'europe-west1', 'us-central1', 'us-east1', 'asia-south1', 'asia-southeast1', 'australia-southeast1'].map((r) => ({ value: r, label: r })) },
      ],
      permissions: {
        title: 'Make a service account for Drydock',
        note: 'with only these roles, then a key for it that expires:',
        text: [
          'gcloud iam service-accounts create drydock --project PROJECT',
          'for role in run.admin artifactregistry.writer secretmanager.admin iam.serviceAccountUser logging.viewer; do',
          '  gcloud projects add-iam-policy-binding PROJECT --member serviceAccount:drydock@PROJECT.iam.gserviceaccount.com --role roles/$role',
          'done',
          '# the services read their variables: let the default compute account access secrets',
          'gcloud projects add-iam-policy-binding PROJECT --member serviceAccount:$(gcloud projects describe PROJECT --format "value(projectNumber)")-compute@developer.gserviceaccount.com --role roles/secretmanager.secretAccessor',
          '# keys that expire after 90 days (an organisation policy)',
          'gcloud resource-manager org-policies set-policy --project PROJECT <(printf "constraint: iam.serviceAccountKeyExpiryHours\\nlistPolicy:\\n  allowedValues: [2160h]\\n")',
          'gcloud iam service-accounts keys create key.json --iam-account drydock@PROJECT.iam.gserviceaccount.com',
        ].join('\n'),
        help: { url: 'https://console.cloud.google.com/iam-admin/serviceaccounts', label: 'Service accounts in the console' },
      },
    }),

    'deploy-gcp.check': async (a: any, ctx: any) => {
      const c = a.connection;
      try {
        const { project, region } = where(c);
        const allows: string[] = [];
        const problems: string[] = [];
        await req(ctx, c, 'run', 'GET', `/v2/projects/${project}/locations/${region}/services?pageSize=1`).then(() => allows.push('Cloud Run'), (e) => problems.push(`Cloud Run: ${e.message}`));
        await req(ctx, c, 'ar', 'GET', `/v1/projects/${project}/locations/${region}/repositories?pageSize=1`).then(() => allows.push('Artifact Registry'), (e) => problems.push(`Artifact Registry: ${e.message}`));
        await req(ctx, c, 'sm', 'GET', `/v1/projects/${project}/secrets?pageSize=1`).then(() => allows.push('Secret Manager'), (e) => problems.push(`Secret Manager: ${e.message}`));
        return { ok: problems.length === 0, account: `${project} · ${region}`, allows, problems };
      } catch (e) {
        return { ok: false, problems: [(e as Error).message] };
      }
    },

    'deploy-gcp.plan': async (a: any) => ({
      build: 'image',
      push: !String(a.release?.ref ?? '').startsWith(`${registryOf(a.connection)}/`),
      platform: 'linux/amd64',
      image: `drydock/${slug(a.workspace)}-${slug(a.environment.key)}`,
      steps: ['build the image here, for linux/amd64', `push it to Artifact Registry (${registryOf(a.connection)})`, `put the variables in Secret Manager`, `${a.environment.url ? 'update' : 'create'} the Cloud Run service ${service(a)}, open to the web`, 'wait until it is ready'],
      create: a.environment.url ? [] : [`the Cloud Run service ${service(a)}`, 'an Artifact Registry repository drydock, if there is none'],
      cost: 'pay for what it uses: about $0 when no one visits',
    }),

    'deploy-gcp.push': async (a: any, ctx: any) => {
      const c = a.connection;
      const { project, region } = where(c);
      const image = a.release.image ?? fail('the release has no image');
      const repo = `/v1/projects/${project}/locations/${region}/repositories`;
      if ((await req(ctx, c, 'ar', 'GET', `${repo}/drydock`, undefined, { ok404: true })).status === 404) {
        const op = (await req(ctx, c, 'ar', 'POST', `${repo}?repositoryId=drydock`, { format: 'DOCKER', description: 'Images Drydock deploys' })).json;
        await done(ctx, c, 'ar', op, 120_000, 1000);
      }
      const host = `${region}-docker.pkg.dev`;
      const target = `${registryOf(c)}/${slug(a.workspace)}-${slug(a.environment.key)}:${short(a.release.commit)}`;
      const dir = `.drydock/deploy/docker-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
      const run = (command: string[], extra: object = {}) => ctx.host.processes.run({ workspace: a.workspace, command, env: { DOCKER_CONFIG: dir }, ...extra });
      try {
        // the password is an hour-long token Drydock mints from the key, through stdin
        const login = await run(['docker', 'login', '-u', 'oauth2accesstoken', '--password-stdin', `https://${host}`], { stdin: `{{google-token:${c.secrets.key}}}` });
        if (login.code !== 0) fail(`docker login to ${host} failed: ${login.lines.map((l: any) => l.text).join(' ')}`);
        const t = await run(['docker', 'tag', image, target]);
        if (t.code !== 0) fail(`docker tag failed: ${t.lines.map((l: any) => l.text).join(' ')}`);
        const p = await run(['docker', 'push', target]);
        if (p.code !== 0) fail(`docker push failed: ${p.lines.slice(-2).map((l: any) => l.text).join(' ')}`);
        return { ref: target, log: p.lines.map((l: any) => l.text).slice(-2) };
      } finally {
        await ctx.host.processes.run({ workspace: a.workspace, command: ['rm', '-rf', dir] }).catch(() => {});
      }
    },

    'deploy-gcp.release': async (a: any, ctx: any) => {
      const c = a.connection;
      const env = a.environment;
      const { project, region } = where(c);
      const ref = String(a.release.ref ?? fail('the release was not pushed to Artifact Registry'));
      // each variable in Secret Manager: the service reads its latest version
      const envs = [];
      for (const [name, value] of Object.entries<string>(a.variables ?? {})) {
        const id = secretId(a, name);
        if ((await req(ctx, c, 'sm', 'GET', `/v1/projects/${project}/secrets/${id}`, undefined, { ok404: true })).status === 404) await req(ctx, c, 'sm', 'POST', `/v1/projects/${project}/secrets?secretId=${id}`, { replication: { automatic: {} }, labels: { drydock: 'true' } });
        const ref64 = String(value).replace(/^\{\{secret:(.+)\}\}$/, '{{secret:$1|base64}}');
        await req(ctx, c, 'sm', 'POST', `/v1/projects/${project}/secrets/${id}:addVersion`, `{"payload":{"data":"${ref64}"}}`);
        envs.push({ name, valueSource: { secretKeyRef: { secret: id, version: 'latest' } } });
      }
      const name = service(a);
      const base = `/v2/projects/${project}/locations/${region}/services`;
      const body = { template: { containers: [{ image: ref, ports: [{ containerPort: Number(a.profile?.port ?? 8080) }], env: envs, startupProbe: { httpGet: { path: env.health || a.profile?.health || '/' } } }] }, labels: { drydock: 'true' } };
      const exists = (await req(ctx, c, 'run', 'GET', `${base}/${name}`, undefined, { ok404: true })).status !== 404;
      const op = exists ? (await req(ctx, c, 'run', 'PATCH', `${base}/${name}`, body)).json : (await req(ctx, c, 'run', 'POST', `${base}?serviceId=${name}`, body)).json;
      await done(ctx, c, 'run', op, 10 * 60_000, Number(env.settings?.pollMs ?? 3000));
      // open to the web (a site, an API); a private service is a setting
      if (env.settings?.public !== false) await req(ctx, c, 'run', 'POST', `${base}/${name}:setIamPolicy`, { policy: { bindings: [{ role: 'roles/run.invoker', members: ['allUsers'] }] } });
      const svc = (await req(ctx, c, 'run', 'GET', `${base}/${name}`)).json;
      return { url: env.domain ? `https://${env.domain}/` : `${String(svc.uri).replace(/\/$/, '')}/`, providerId: name, log: [`Cloud Run service ${name} runs ${short(a.release.commit)}`] };
    },

    'deploy-gcp.status': async (a: any, ctx: any) => {
      const { project, region } = where(a.connection);
      const got = await req(ctx, a.connection, 'run', 'GET', `/v2/projects/${project}/locations/${region}/services/${service(a)}`, undefined, { ok404: true });
      if (got.status === 404) return { state: 'missing' };
      const state = got.json?.terminalCondition?.state;
      return { state: state === 'CONDITION_SUCCEEDED' ? 'running' : 'failing', url: got.json?.uri ? `${got.json.uri}/` : null };
    },

    'deploy-gcp.logs': async (a: any, ctx: any) => {
      const { project } = where(a.connection);
      const r = await ctx.host.request({
        method: 'POST',
        url: url(a.connection, 'logging', '/v2/entries:list'),
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ resourceNames: [`projects/${project}`], filter: `resource.type="cloud_run_revision" AND resource.labels.service_name="${service(a)}"`, orderBy: 'timestamp desc', pageSize: 500 }),
        auth: { kind: 'google', key: a.connection.secrets.key, scopes: [SCOPE] },
        timeoutMs: 60_000,
        redact: a.redact ?? [],
      });
      if (r.status >= 400) fail(`Cloud Logging said ${r.status}`);
      const entries = (JSON.parse(r.body).entries ?? []).reverse();
      const all = entries.map((e: any, n: number) => ({ n, at: e.timestamp, stream: e.severity === 'ERROR' ? 'stderr' : 'stdout', text: e.textPayload ?? e.jsonPayload?.message ?? JSON.stringify(e.jsonPayload ?? '') }));
      return { lines: all.filter((l: any) => l.n >= Number(a.from ?? 0)), next: all.length };
    },

    'deploy-gcp.control': async () => fail('Cloud Run starts instances when someone visits and stops them when no one does: to take it down, destroy it'),

    'deploy-gcp.destroy': async (a: any, ctx: any) => {
      const c = a.connection;
      const { project, region } = where(c);
      const name = service(a);
      const removed: string[] = [];
      const del = await req(ctx, c, 'run', 'DELETE', `/v2/projects/${project}/locations/${region}/services/${name}`, undefined, { ok404: true });
      if (del.status !== 404) {
        await done(ctx, c, 'run', del.json, 120_000, 1000).catch(() => {});
        removed.push(`the Cloud Run service ${name}`);
      }
      for (const v of a.profile?.variables ?? []) {
        const gone = await req(ctx, c, 'sm', 'DELETE', `/v1/projects/${project}/secrets/${secretId(a, v.name)}`, undefined, { ok404: true });
        if (gone.status !== 404) removed.push(`the secret ${secretId(a, v.name)}`);
      }
      return { removed };
    },
  },
};
