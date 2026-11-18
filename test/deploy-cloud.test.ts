// The cloud providers (docs/deploy-plan.md 5.4-5.6, phases D8-D10) against
// pretend APIs on this machine: what they send, where their keys go, and that
// none of it reaches the package or its logs. Their manifests get 127.0.0.1
// added to their domains here, and each connection names the pretend API.
// Real accounts are checked by hand (the user's list).
import { strict as assert } from 'node:assert';
import { generateKeyPairSync } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { createClient, type Client } from '@drydock/sdk';
import { Sandbox, TOKEN, type Proc } from './helpers.js';

const box = new Sandbox();
const bin = join(box.dir, 'bin-fakes');
(box.env as NodeJS.ProcessEnv).PATH = `${bin}:${process.env.PATH}`;
let d: Proc;
let view: Client;
let ws: string;
const folder = join(box.dir, 'meal-finder');
const SECRET = 'cloud-app-secret-value-77';
const call = (tool: string, args: object = {}) => d.client.call('tools.call', { tool, args }).then((r: any) => r.result);
const g = (...a: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd: folder, stdio: 'pipe' }).toString().trim();
const body = (q: IncomingMessage) => new Promise<string>((r) => { let b = ''; q.on('data', (c) => (b += c)); q.on('end', () => r(b)); });
/** Serve on a free port: `handle` answers [status, JSON or text]. */
async function serve(handle: (q: IncomingMessage, b: string) => Promise<[number, unknown]> | [number, unknown]): Promise<{ server: Server; url: string }> {
  const server = createServer(async (q, r) => {
    const [status, out] = await handle(q, await body(q));
    r.statusCode = status;
    r.setHeader('content-type', typeof out === 'string' ? 'text/plain' : 'application/json');
    r.end(typeof out === 'string' ? out : JSON.stringify(out));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  return { server, url: `http://127.0.0.1:${(server.address() as any).port}` };
}
/** The app as the cloud runs it: answers its health path. */
let app: { server: Server; url: string };
const servers: Server[] = [];
/** Let a provider package send its keys to this machine (the pretend APIs), as a real one would to its cloud. */
function allowLoopback(pkg: string) {
  const file = join(box.library, 'packages', pkg, 'package.yaml');
  writeFileSync(file, readFileSync(file, 'utf8').replace(/domains: \[/, 'domains: ["127.0.0.1", '));
}

before(async () => {
  mkdirSync(bin, { recursive: true });
  cpSync(join(import.meta.dirname, 'fixtures', 'server', 'docker'), join(bin, 'docker'));
  chmodSync(join(bin, 'docker'), 0o755);
  d = await box.start();
  box.install('deploy', 'packages/deploy');
  for (const p of ['deploy-digitalocean', 'deploy-gcp', 'deploy-aws'].filter((x) => existsSync(join(import.meta.dirname, '..', 'packages', x)))) {
    box.install(p, `packages/${p}`);
    allowLoopback(p);
  }
  await d.stop();
  d = await box.start();
  view = createClient(d.url, TOKEN, { asPackage: 'deploy' });
  ws = ((await d.client.call('workspaces.create', { name: 'Meal Finder', folder: { mode: 'new', path: folder } })) as any).id;
  writeFileSync(join(folder, 'package.json'), JSON.stringify({ name: 'meal-finder', scripts: { start: 'node server.js' } }));
  writeFileSync(join(folder, 'server.js'), '// the app');
  g('add', '.');
  g('commit', '-m', 'Pilot data collection form');
  await call('deploy.save_profile', { workspace: ws, profile: { kind: 'node', start: 'node server.js', port: 3000, health: '/api/health', variables: [{ name: 'MAPS_API_KEY', required: true, seen: 'added by you' }] } });
  app = await serve((q) => [q.url === '/api/health' || q.url === '/' ? 200 : 404, q.url === '/api/health' ? 'ok' : 'meal finder']);
  servers.push(app.server);
});
after(async () => {
  for (const s of servers) s.close();
  await d?.kill();
  box.cleanup();
});

/** Attach a connection with its keys, as the providers page does. */
async function connect(provider: string, label: string, values: Record<string, string>, secrets: Record<string, string>) {
  const c = await call('deploy.add_connection', { provider, label, values, heldBy: 'stored' });
  for (const [k, v] of Object.entries(secrets)) await view.call('secrets.put', { name: `${c.secretPrefix}${k}`, value: v });
  return c.id as string;
}

/** Nothing on disk but the encrypted store holds `value`: records, logs, the docker configs. */
function nowhere(value: string) {
  // (the pretend docker's own record of logins is the test's, not Drydock's)
  for (const f of readdirSync(box.dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile() && e.name !== 'secrets.sqlite' && !e.parentPath.includes('.fake-docker'))) {
    const path = join(f.parentPath, f.name);
    assert.ok(!readFileSync(path, 'latin1').includes(value), `${path} holds it`);
  }
  assert.ok(!d.logs.join('\n').includes(value));
}

describe('DigitalOcean App Platform (D8)', () => {
  const TOKEN_DO = 'dop_v1_pretend-token-0123456789abcdef';
  const seen: { spec?: any; registryCreated?: boolean; deleted?: boolean; restarted?: boolean } = {};
  let api: string;
  let polls = 0;

  before(async () => {
    const s = await serve((q, b) => {
      if (q.headers.authorization !== `Bearer ${TOKEN_DO}` && !q.url!.startsWith('/logs-download')) return [401, { id: 'unauthorized', message: 'Unable to authenticate you' }];
      const u = q.url!;
      if (u === '/v2/account') return [200, { account: { email: 'me@example.com', uuid: 'u-123', status: 'active' } }];
      if (u.startsWith('/v2/apps?')) return [200, { apps: [] }];
      if (u === '/v2/registry' && q.method === 'GET') return seen.registryCreated ? [200, { registry: { name: 'drydock-u-123' } }] : [404, { id: 'not_found', message: 'no registry' }];
      if (u === '/v2/registry' && q.method === 'POST') return ((seen.registryCreated = true), [201, { registry: { name: JSON.parse(b).name } }]);
      if (u.startsWith('/v2/registry/docker-credentials')) return [200, { auths: { 'registry.digitalocean.com': { auth: Buffer.from('short-lived:registry-login-55').toString('base64') } } }];
      if (u === '/v2/apps' && q.method === 'POST') return ((seen.spec = JSON.parse(b).spec), [200, { app: { id: 'app-1', spec: seen.spec } }]);
      if (u === '/v2/apps/app-1' && q.method === 'PUT') return ((seen.spec = JSON.parse(b).spec), [200, { app: { id: 'app-1' } }]);
      if (u === '/v2/apps/app-1' && q.method === 'GET') return [200, { app: { id: 'app-1', live_url: `${app.url}/`, ...(++polls % 2 ? { in_progress_deployment: { phase: 'DEPLOYING' } } : { active_deployment: { phase: 'ACTIVE' } }) } }];
      if (u.startsWith('/v2/apps/app-1/logs')) return [200, { historic_urls: [`${api}/logs-download`] }];
      if (u === '/logs-download') return [200, `web 2026-11-18T10:00:00Z listening with key ${SECRET}\nweb 2026-11-18T10:00:01Z GET /api/health 200\n`];
      if (u === '/v2/apps/app-1/restart') return ((seen.restarted = true), [200, {}]);
      if (u === '/v2/apps/app-1' && q.method === 'DELETE') return ((seen.deleted = true), [204, '']);
      return [404, { message: `pretend DigitalOcean has no ${q.method} ${u}` }];
    });
    servers.push(s.server);
    api = s.url;
  });

  it('checks the token: the account, apps and the registry', async () => {
    const conn = await connect('deploy-digitalocean', 'Personal team', { api, region: 'lon' }, { token: TOKEN_DO });
    const c = await call('deploy.check_connection', { id: conn });
    assert.deepEqual([c.ok, c.account, c.allows], [true, 'me@example.com', ['apps', 'registry']], JSON.stringify(c));
    const bad = await connect('deploy-digitalocean', 'Wrong', { api }, { token: 'dop_v1_wrong' });
    assert.match((await call('deploy.check_connection', { id: bad })).problems[0], /refused the token/);
    await call('deploy.add_environment', { workspace: ws, name: 'Staging', provider: 'deploy-digitalocean', connection: conn, settings: { size: 'apps-s-1vcpu-1gb', pollMs: 50 } });
    await view.call('secrets.put', { name: `deploy:${ws}:staging:MAPS_API_KEY`, value: SECRET });
  });

  it('the plan says what it will make and what it costs', async () => {
    const p = await call('deploy.plan', { workspace: ws, env: 'staging' });
    assert.equal(p.plan.cost, 'about $12 a month (1 GB, shared CPU)');
    assert.match(p.plan.create.join(' '), /Container Registry/);
  });

  it('deploys: the image pushed with a short-lived login, the variables as encrypted SECRET values, live once ACTIVE and healthy', async () => {
    const r = await call('deploy.run', { workspace: ws, env: 'staging' });
    assert.equal(r.status, 'live', JSON.stringify(r));
    assert.equal(r.url, `${app.url}/`);
    assert.ok(seen.registryCreated);
    assert.deepEqual(seen.spec.services[0].envs, [{ key: 'MAPS_API_KEY', value: SECRET, type: 'SECRET', scope: 'RUN_TIME' }]);
    assert.equal(seen.spec.services[0].image.registry, 'drydock-u-123');
    assert.equal(seen.spec.services[0].instance_size_slug, 'apps-s-1vcpu-1gb');
    assert.equal(seen.spec.region, 'lon');
    // the push used DigitalOcean's short-lived login, never the account's token
    const pushes = readFileSync(join(box.env.HOME, '.fake-docker', 'pushes.log'), 'utf8');
    assert.match(pushes, /registry\.digitalocean\.com\/drydock-u-123\/.+ short-lived:registry-login-55/);
    assert.ok(!pushes.includes(TOKEN_DO));
    assert.equal(readdirSync(join(folder, '.drydock', 'deploy')).filter((x) => x.startsWith('docker-')).length, 0, 'the docker config is gone');
  });

  it('logs come back with the app’s variables as ••••', async () => {
    const logs = await call('deploy.logs', { workspace: ws, env: 'staging' });
    assert.deepEqual(logs.lines.map((l: any) => l.text), ['listening with key ••••', 'GET /api/health 200']);
  });

  it('restarts, and destroys the app', async () => {
    await call('deploy.control', { workspace: ws, env: 'staging', action: 'restart' });
    assert.ok(seen.restarted);
    await assert.rejects(call('deploy.control', { workspace: ws, env: 'staging', action: 'stop' }), /don’t stop/);
    await call('deploy.destroy', { workspace: ws, env: 'staging', confirm: 'Staging' });
    assert.ok(seen.deleted);
    nowhere(TOKEN_DO);
    nowhere(SECRET);
    nowhere('registry-login-55');
    // the registry login was in a throwaway config: the user's own docker config is untouched
    assert.ok(!existsSync(join(box.env.HOME, '.docker', 'config.json')));
  });
});

describe('Google Cloud Run (D9)', () => {
  const seen: { secrets: Record<string, string>; service?: any; public?: boolean; deleted: string[]; tokens: number } = { secrets: {}, deleted: [], tokens: 0 };
  let api: string;
  let key: string;
  let created = false;
  let repo = false;

  before(async () => {
    const s = await serve((q, b) => {
      const u = q.url!;
      if (u === '/token') return ((seen.tokens += 1), [200, { access_token: 'ya29.pretend-minted-token', expires_in: 3600 }]);
      if (q.headers.authorization !== 'Bearer ya29.pretend-minted-token') return [401, { error: { message: 'Request had invalid authentication credentials.' } }];
      const base = '/run/v2/projects/proj/locations/europe-west2';
      if (u.endsWith('?pageSize=1')) return [200, {}];
      if (u === '/ar/v1/projects/proj/locations/europe-west2/repositories/drydock') return repo ? [200, { name: 'drydock' }] : [404, { error: { message: 'not found' } }];
      if (u.startsWith('/ar/v1/projects/proj/locations/europe-west2/repositories?repositoryId=drydock')) return ((repo = true), [200, { name: 'projects/proj/locations/europe-west2/operations/ar1', done: true }]);
      const sm = /^\/sm\/v1\/projects\/proj\/secrets\/([^:?]+)(:addVersion)?$/.exec(u);
      if (sm && q.method === 'GET') return sm[1] in seen.secrets ? [200, { name: sm[1] }] : [404, { error: { message: 'not found' } }];
      if (u.startsWith('/sm/v1/projects/proj/secrets?secretId=')) return ((seen.secrets[u.split('=')[1]] = ''), [200, {}]);
      if (sm && sm[2]) return ((seen.secrets[sm[1]] = Buffer.from(JSON.parse(b).payload.data, 'base64').toString()), [200, { name: `${sm[1]}/versions/1` }]);
      if (sm && q.method === 'DELETE') return ((seen.deleted.push(sm[1]), delete seen.secrets[sm[1]]), [200, {}]);
      if (u === `${base}/services/drydock-staging-${ws}` && q.method === 'GET') return created ? [200, { uri: app.url, terminalCondition: { state: 'CONDITION_SUCCEEDED' } }] : [404, { error: { message: 'not found' } }];
      if (u === `${base}/services?serviceId=drydock-staging-${ws}`) return ((created = true), (seen.service = JSON.parse(b)), [200, { name: 'projects/proj/locations/europe-west2/operations/run1', done: false }]);
      if (u === '/run/v2/projects/proj/locations/europe-west2/operations/run1') return [200, { name: 'projects/proj/locations/europe-west2/operations/run1', done: true }];
      if (u === `${base}/services/drydock-staging-${ws}:setIamPolicy`) return ((seen.public = JSON.parse(b).policy.bindings[0].members[0] === 'allUsers'), [200, {}]);
      if (u === '/logging/v2/entries:list') return [200, { entries: [{ timestamp: '2026-11-18T10:00:01Z', textPayload: 'GET /api/health 200' }, { timestamp: '2026-11-18T10:00:00Z', textPayload: `started with ${SECRET}` }] }];
      if (u === `${base}/services/drydock-staging-${ws}` && q.method === 'DELETE') return ((seen.deleted.push('service'), (created = false)), [200, { name: 'op', done: true }]);
      return [404, { error: { message: `pretend Google has no ${q.method} ${u}` } }];
    });
    servers.push(s.server);
    api = s.url;
    const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    key = JSON.stringify({ type: 'service_account', client_email: 'drydock@proj.iam.gserviceaccount.com', private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }), token_uri: `${api}/token` });
  });

  it('checks the key: Cloud Run, Artifact Registry and Secret Manager', async () => {
    // the DigitalOcean section's Staging is destroyed: this one takes its place (its variable stays set)
    await call('deploy.remove_environment', { workspace: ws, env: 'staging' }).catch(() => {});
    const conn = await connect('deploy-gcp', 'proj', { api, project: 'proj', region: 'europe-west2' }, { key });
    const c = await call('deploy.check_connection', { id: conn });
    assert.deepEqual([c.ok, c.allows], [true, ['Cloud Run', 'Artifact Registry', 'Secret Manager']], JSON.stringify(c));
    assert.equal(seen.tokens, 1, 'one token, minted here and kept');
    await call('deploy.add_environment', { workspace: ws, name: 'Staging', provider: 'deploy-gcp', connection: conn, settings: { pollMs: 50 } });
  });

  it('deploys: pushed with a minted token, the variable in Secret Manager, the service open to the web', async () => {
    const r = await call('deploy.run', { workspace: ws, env: 'staging' });
    assert.equal(r.status, 'live', JSON.stringify(r));
    assert.ok(repo, 'the repository was made');
    const id = `drydock-${ws}-staging-MAPS_API_KEY`;
    assert.equal(seen.secrets[id], SECRET, 'Secret Manager got the value');
    assert.deepEqual(seen.service.template.containers[0].env, [{ name: 'MAPS_API_KEY', valueSource: { secretKeyRef: { secret: id, version: 'latest' } } }]);
    assert.match(seen.service.template.containers[0].image, /^europe-west2-docker\.pkg\.dev\/proj\/drydock\//);
    assert.ok(seen.public);
    const pushes = readFileSync(join(box.env.HOME, '.fake-docker', 'pushes.log'), 'utf8');
    assert.match(pushes, /europe-west2-docker\.pkg\.dev\/proj\/drydock\/.+ oauth2accesstoken:ya29\.pretend-minted-token/);
  });

  it('logs from Cloud Logging, the variable as ••••; destroy takes the service and its secrets', async () => {
    const logs = await call('deploy.logs', { workspace: ws, env: 'staging' });
    assert.deepEqual(logs.lines.map((l: any) => l.text), ['started with ••••', 'GET /api/health 200']);
    await assert.rejects(call('deploy.control', { workspace: ws, env: 'staging', action: 'restart' }), /Cloud Run starts instances/);
    await call('deploy.destroy', { workspace: ws, env: 'staging', confirm: 'Staging' });
    assert.deepEqual(seen.deleted.sort(), [`drydock-${ws}-staging-MAPS_API_KEY`, 'service'].sort());
    nowhere(SECRET);
    nowhere('pretend-minted-token');
    nowhere(JSON.parse(key).private_key.split('\n')[1]);
  });
});

describe('AWS App Runner (D10)', () => {
  const KEY_ID = 'AKIAPRETEND000000001';
  const KEY_SECRET = 'pretend/secret+access+key/0123456789abcdef';
  const AWKWARD = 'a "quoted" value with a \\ backslash';
  const seen: { secrets: Record<string, string>; service?: any; ops: string[]; deleted: string[] } = { secrets: {}, ops: [], deleted: [] };
  let api: string;
  let polls = 0;
  let root = false;

  before(async () => {
    const s = await serve((q, b) => {
      const a = String(q.headers.authorization ?? '');
      if (!a.startsWith(`AWS4-HMAC-SHA256 Credential=${KEY_ID}/`) || a.includes(KEY_SECRET)) return [403, { __type: 'UnrecognizedClientException', message: 'The security token included in the request is invalid.' }];
      const [, svc] = q.url!.split('/');
      const op = String(q.headers['x-amz-target'] ?? '').split('.').pop();
      const input = b && svc !== 'sts' ? JSON.parse(b) : {};
      seen.ops.push(`${svc}.${op ?? 'GetCallerIdentity'}`);
      if (svc === 'sts') return [200, `<GetCallerIdentityResponse><GetCallerIdentityResult><Arn>${root ? 'arn:aws:iam::123456789012:root' : 'arn:aws:iam::123456789012:user/drydock'}</Arn><Account>123456789012</Account></GetCallerIdentityResult></GetCallerIdentityResponse>`];
      if (op === 'ListServices' || op === 'DescribeRepositories' && input.maxResults) return [200, { ServiceSummaryList: [], repositories: [] }];
      if (op === 'CreateRepository') return [200, { repository: { repositoryUri: `123456789012.dkr.ecr.eu-west-2.amazonaws.com/${input.repositoryName}` } }];
      if (op === 'GetAuthorizationToken') return [200, { authorizationData: [{ authorizationToken: Buffer.from('AWS:ecr-short-lived-password').toString('base64'), proxyEndpoint: 'https://123456789012.dkr.ecr.eu-west-2.amazonaws.com' }] }];
      if (op === 'DescribeSecret') return input.SecretId in seen.secrets ? [200, { ARN: `arn:secret:${input.SecretId}` }] : [400, { __type: 'com.amazonaws.secretsmanager#ResourceNotFoundException', Message: 'not found' }];
      if (op === 'CreateSecret') return ((seen.secrets[input.Name] = input.SecretString), [200, { ARN: `arn:secret:${input.Name}` }]);
      if (op === 'PutSecretValue') return ((seen.secrets[input.SecretId] = input.SecretString), [200, {}]);
      if (op === 'CreateService') return ((seen.service = input), [200, { Service: { ServiceArn: 'arn:aws:apprunner:eu-west-2:123456789012:service/x/svc123', ServiceUrl: 'pretend.awsapprunner.com', Status: 'OPERATION_IN_PROGRESS' } }]);
      if (op === 'DescribeService') return [200, { Service: { ServiceArn: input.ServiceArn, ServiceUrl: app.url.replace('http://', ''), Status: ++polls > 1 ? 'RUNNING' : 'OPERATION_IN_PROGRESS' } }];
      if (op === 'FilterLogEvents') return [200, { events: [{ timestamp: Date.parse('2026-11-18T10:00:00Z'), message: `listening with ${AWKWARD}\n` }] }];
      if (op === 'PauseService') return [200, {}];
      if (op === 'DeleteService') return ((seen.deleted.push('service')), [200, {}]);
      if (op === 'DeleteSecret') return ((seen.deleted.push(input.SecretId), delete seen.secrets[input.SecretId]), [200, {}]);
      return [400, { __type: 'UnknownOperationException', message: `pretend AWS has no ${svc} ${op}` }];
    });
    servers.push(s.server);
    api = s.url;
  });

  it('refuses root keys, and checks a user’s', async () => {
    await call('deploy.remove_environment', { workspace: ws, env: 'staging' }).catch(() => {});
    const conn = await connect('deploy-aws', 'Company account', { api, region: 'eu-west-2', accessRole: 'arn:aws:iam::123456789012:role/drydock-apprunner-access' }, { accessKeyId: KEY_ID, secretAccessKey: KEY_SECRET });
    root = true;
    assert.match((await call('deploy.check_connection', { id: conn })).problems[0], /root keys/);
    root = false;
    const c = await call('deploy.check_connection', { id: conn });
    assert.deepEqual([c.ok, c.account, c.allows], [true, 'arn:aws:iam::123456789012:user/drydock', ['App Runner', 'ECR']], JSON.stringify(c));
    await call('deploy.add_environment', { workspace: ws, name: 'Staging', provider: 'deploy-aws', connection: conn, settings: { pollMs: 50 } });
    await view.call('secrets.put', { name: `deploy:${ws}:staging:MAPS_API_KEY`, value: AWKWARD });
  });

  it('deploys: signed requests, ECR’s own login for the push, the variable in Secrets Manager exactly as set', async () => {
    const r = await call('deploy.run', { workspace: ws, env: 'staging' });
    assert.equal(r.status, 'live', JSON.stringify(r));
    const id = `drydock/${ws}/staging/MAPS_API_KEY`;
    assert.equal(seen.secrets[id], AWKWARD, 'quotes and backslashes arrive as they were');
    assert.deepEqual(seen.service.SourceConfiguration.ImageRepository.ImageConfiguration.RuntimeEnvironmentSecrets, { MAPS_API_KEY: `arn:secret:${id}` });
    assert.equal(seen.service.SourceConfiguration.AuthenticationConfiguration.AccessRoleArn, 'arn:aws:iam::123456789012:role/drydock-apprunner-access');
    const pushes = readFileSync(join(box.env.HOME, '.fake-docker', 'pushes.log'), 'utf8');
    assert.match(pushes, /123456789012\.dkr\.ecr\.eu-west-2\.amazonaws\.com\/drydock\/.+ AWS:ecr-short-lived-password/);
  });

  it('logs with the variable as ••••, pause, destroy', async () => {
    const logs = await call('deploy.logs', { workspace: ws, env: 'staging' });
    assert.deepEqual(logs.lines.map((l: any) => l.text), ['listening with ••••']);
    await call('deploy.control', { workspace: ws, env: 'staging', action: 'stop' });
    assert.ok(seen.ops.includes('apprunner.PauseService'));
    await call('deploy.destroy', { workspace: ws, env: 'staging', confirm: 'Staging' });
    assert.deepEqual(seen.deleted.sort(), [`drydock/${ws}/staging/MAPS_API_KEY`, 'service'].sort());
    nowhere(KEY_SECRET);
    nowhere(AWKWARD);
    nowhere('ecr-short-lived-password');
  });
});
