// The cloud providers (docs/deploy-plan.md 5.4-5.6, phases D8-D10) against
// pretend APIs on this machine: what they send, where their keys go, and that
// none of it reaches the package or its logs. Their manifests get 127.0.0.1
// added to their domains here, and each connection names the pretend API.
// Real accounts are checked by hand (the user's list).
import { strict as assert } from 'node:assert';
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
  });
});
