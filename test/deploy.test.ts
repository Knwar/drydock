// The deploy package through the daemon's socket, as its views and agents use
// it (docs/deploy-plan.md). Providers are faked: test-packages/deploy-fake.
import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { createClient, type Client } from '@drydock/sdk';
import { Sandbox, TOKEN, until, type Proc } from './helpers.js';

const box = new Sandbox();
let d: Proc;
let agent: Client;
let ws: string;
const folder = join(box.dir, 'meal-finder');

const call = (tool: string, args: object = {}, as: Client = d.client) => as.call('tools.call', { tool, args }).then((r: any) => r.result);
/** A GET to the daemon for a .localhost address, as a browser there sends it. */
const get = (url: string) =>
  new Promise<{ status: number; body: string }>((resolve, reject) => {
    const u = new URL(url);
    request({ host: '127.0.0.1', port: u.port, path: u.pathname, headers: { host: u.host } }, (r) => {
      let body = '';
      r.on('data', (c) => (body += c));
      r.on('end', () => resolve({ status: r.statusCode ?? 0, body }));
    })
      .on('error', reject)
      .end();
  });
// a small app: its health route, a page, and a line in its log with its key
const SERVER = `require('node:http').createServer((q, r) => r.end(q.url === '/api/health' ? 'ok' : 'meal finder home')).listen(process.env.PORT, '127.0.0.1', () => console.log('ready with key ' + process.env.MAPS_API_KEY));`;

before(async () => {
  d = await box.start();
  box.install('deploy', 'packages/deploy');
  box.install('deploy-local', 'packages/deploy-local');
  box.install('deploy-fake');
  await d.stop();
  d = await box.start();
  const w: any = await d.client.call('workspaces.create', { name: 'Meal Finder', folder: { mode: 'new', path: folder } });
  ws = w.id;
  writeFileSync(join(folder, 'package.json'), JSON.stringify({ name: 'meal-finder', scripts: { build: 'next build', start: 'next start', dev: 'next dev' }, dependencies: { next: '15.0.0' } }));
  writeFileSync(join(folder, '.env.example'), 'DATABASE_URL=\n');
  writeFileSync(join(folder, '.env'), 'DATABASE_URL=postgres://secret@db/app\n');
  mkdirSync(join(folder, 'app', 'map'), { recursive: true });
  writeFileSync(join(folder, 'app', 'map', 'page.tsx'), 'const key = process.env.MAPS_API_KEY;\n');
  const { token } = await d.client.call('connections.create', { name: 'an-agent' });
  agent = createClient(d.url, token);
});
after(async () => {
  await d?.kill();
  box.cleanup();
});

describe('deploy: run profiles (D2)', () => {
  it('detects how the project runs, from its files and its code', async () => {
    const { draft, saved } = await call('deploy.detect', { workspace: ws });
    assert.equal(saved, null);
    assert.equal(draft.framework, 'Next.js');
    assert.equal(draft.start, 'npx next start -p $PORT');
    assert.deepEqual(draft.variables.map((v: any) => [v.name, v.seen]), [['DATABASE_URL', '.env.example'], ['MAPS_API_KEY', 'seen in code: app/map/page.tsx']]);
  });

  it('never reads a file that holds keys', async () => {
    const asDeploy = createClient(d.url, TOKEN, { asPackage: 'deploy' });
    await assert.rejects(asDeploy.call('workspaces.readFile', { id: ws, path: '.env' }), /never read \.env/);
    assert.equal((await asDeploy.call('workspaces.readFile', { id: ws, path: '.env.example' })).text, 'DATABASE_URL=\n');
  });

  it('the user confirms it, and it can be written to drydock.deploy.yaml', async () => {
    const { draft } = await call('deploy.detect', { workspace: ws });
    const saved = await call('deploy.save_profile', { workspace: ws, profile: { ...draft, port: 3100 }, writeFile: true });
    assert.equal(saved.confirmed, true);
    assert.equal(saved.port, 3100);
    const file = readFileSync(join(folder, 'drydock.deploy.yaml'), 'utf8');
    assert.match(file, /port: 3100/);
    // the saved profile is what detection reads from now on
    assert.equal((await call('deploy.detect', { workspace: ws })).draft.sources.port, 'drydock.deploy.yaml');
    // in the workspace's folder, with its other records
    assert.ok(existsSync(join(folder, '.drydock', 'collections', 'run_profiles', `${ws}.json`)));
  });

  it('agents read profiles but never change them', async () => {
    assert.equal((await call('deploy.detect', { workspace: ws }, agent)).saved.port, 3100);
    await assert.rejects(call('deploy.save_profile', { workspace: ws, profile: { kind: 'node', start: 'x', port: 1, health: '/' } }, agent), /only you/);
    await assert.rejects(agent.call('entities.save', { collection: 'run_profiles', id: ws, props: { workspace: ws, kind: 'node', port: 1 } }), /changed by you/);
  });
});

describe('deploy: Local (D3)', () => {
  const profile = { kind: 'node', start: 'node server.js', dev: 'node server.js', port: 3000, health: '/api/health', variables: [{ name: 'MAPS_API_KEY', required: true, seen: 'added by you' }] };

  it('runs the project on this machine at its .localhost address, its key in the env and never in the log', async () => {
    writeFileSync(join(folder, 'server.js'), SERVER);
    await call('deploy.save_profile', { workspace: ws, profile });
    // the value goes in through deploy's own page (the user is there), write-only
    const view = createClient(d.url, TOKEN, { asPackage: 'deploy' });
    await view.call('secrets.put', { name: `deploy:${ws}:local:MAPS_API_KEY`, value: 'maps-key-1234567890' });
    await assert.rejects(d.client.call('secrets.get', { name: `deploy:${ws}:local:MAPS_API_KEY` }), /may not read/);
    await assert.rejects(call('deploy.logs', { workspace: ws, env: 'local' }, agent).then(() => agent.call('secrets.put', { name: `deploy:${ws}:local:X`, value: 'y' })), /secret space/);

    const env = await call('deploy.local', { workspace: ws, action: 'start' });
    assert.equal(env.status, 'live');
    assert.match(env.url, /^http:\/\/meal-finder\.localhost:\d+\/$/);
    const page = await get(env.url);
    assert.equal(page.body, 'meal finder home');
    const out = await call('deploy.logs', { workspace: ws, env: 'local' });
    assert.ok(out.lines.some((l: any) => l.text === 'ready with key ••••'), JSON.stringify(out.lines));
    assert.ok(!JSON.stringify(out).includes('maps-key-1234567890'));
    const [listed] = await call('deploy.environments', { workspace: ws });
    assert.equal(listed.key, 'local');
    assert.equal(listed.status, 'live');
  });

  it('stops, and agents may start and stop it too', async () => {
    assert.equal((await call('deploy.local', { workspace: ws, action: 'stop' })).status, 'stopped');
    assert.equal((await get(`http://meal-finder.localhost:${new URL(d.url).port}/`)).status, 404);
    assert.equal((await call('deploy.local', { workspace: ws, action: 'start' }, agent)).status, 'live');
    assert.equal((await call('deploy.local', { workspace: ws, action: 'stop' }, agent)).status, 'stopped');
  });

  it('a crash is Failed, with the line that says why', async () => {
    await call('deploy.save_profile', { workspace: ws, profile: { ...profile, dev: `node -e "console.error('boom: no database at DATABASE_URL'); process.exit(1)"` } });
    const env = await call('deploy.local', { workspace: ws, action: 'start' });
    assert.equal(env.status, 'failed');
    assert.match(env.lastError, /boom: no database/);
  });
});

describe('deploy: the engine and the centre, with a fake provider (D4)', () => {
  const CANARY = 'canary-secret-7f3e10a1b9c2';
  const g = (...a: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd: folder, stdio: 'pipe' }).toString().trim();
  const view = () => createClient(d.url, TOKEN, { asPackage: 'deploy' });
  let first: string;

  before(async () => {
    await call('deploy.save_profile', { workspace: ws, profile: { kind: 'node', start: 'node server.js', dev: 'node server.js', port: 3000, health: '/health', variables: [{ name: 'SECRET_TOKEN', required: true, seen: 'added by you' }] } });
    g('add', 'package.json', 'server.js', '.env.example', 'app');
    g('commit', '-m', 'Pilot data collection form');
    first = g('rev-parse', 'HEAD');
    writeFileSync(join(folder, 'scratch.txt'), 'not committed');
  });

  it('adds environments: Production is protected', async () => {
    const staging = await call('deploy.add_environment', { workspace: ws, name: 'Staging', provider: 'deploy-fake' });
    assert.equal(staging.key, 'staging');
    assert.equal(staging.protected, false);
    assert.equal((await call('deploy.add_environment', { workspace: ws, name: 'Production', provider: 'deploy-fake' })).protected, true);
    await assert.rejects(call('deploy.add_environment', { workspace: ws, name: 'QA', provider: 'deploy-fake' }, agent), /only you/);
    assert.deepEqual((await call('deploy.providers')).map((p: any) => p.package).sort(), ['deploy-fake', 'deploy-local']);
  });

  it('the review: the commit, what is uncommitted, the provider’s plan, and the variable still to set', async () => {
    const plan = await call('deploy.plan', { workspace: ws, env: 'staging' });
    assert.equal(plan.commit, first);
    assert.equal(plan.message, 'Pilot data collection form');
    assert.ok(plan.uncommitted >= 1);
    assert.equal(plan.plan.cost, 'free (it is pretend)');
    assert.deepEqual(plan.blocked, ['SECRET_TOKEN']);
    await assert.rejects(call('deploy.run', { workspace: ws, env: 'staging' }), /set SECRET_TOKEN for Staging/);
    for (const env of ['staging', 'production']) await view().call('secrets.put', { name: `deploy:${ws}:${env}:SECRET_TOKEN`, value: CANARY });
    assert.deepEqual((await call('deploy.plan', { workspace: ws, env: 'staging' })).blocked, []);
  });

  it('deploys a commit from a clean checkout, health first, then live', async () => {
    await assert.rejects(call('deploy.run', { workspace: ws, env: 'staging' }, agent), /only you deploy/);
    const r = await call('deploy.run', { workspace: ws, env: 'staging' });
    assert.equal(r.status, 'live');
    const dep = await call('deploy.deployment', { id: r.deployment });
    assert.deepEqual(dep.steps.map((s: any) => [s.name, s.result]), [['preparing', 'ok'], ['building', 'ok'], ['pushing', 'ok'], ['releasing', 'ok'], ['verifying', 'ok']]);
    assert.match(dep.log, /uncommitted files? (are|is) not included/);
    assert.match(dep.log, /files: .*server\.js/);
    assert.doesNotMatch(dep.log, /scratch\.txt/, 'only the commit is built');
    assert.equal(dep.startedBy, 'you');
    const env = (await call('deploy.environments', { workspace: ws })).find((e: any) => e.key === 'staging');
    assert.equal(env.status, 'live');
    assert.equal(env.liveCommit, first);
    assert.equal((await fetch(new URL('/', env.url))).status, 200);
    // the worktree went away after the build
    assert.deepEqual(readdirSync(join(folder, '.drydock', 'deploy', 'builds')), []);
    const out = await call('deploy.logs', { workspace: ws, env: 'staging' });
    assert.ok(out.lines.some((l: any) => /with ••••/.test(l.text)), JSON.stringify(out.lines));
  });

  it('a protected environment needs its name typed; promoting reuses the release, no rebuild', async () => {
    await assert.rejects(call('deploy.run', { workspace: ws, env: 'production', from: 'staging' }), /type its name/);
    const r = await call('deploy.run', { workspace: ws, env: 'production', from: 'staging', confirm: 'production' });
    assert.equal(r.status, 'live');
    const dep = await call('deploy.deployment', { id: r.deployment });
    assert.equal(dep.kind, 'promote');
    assert.ok(!dep.steps.some((s: any) => s.name === 'building'), 'no build');
    const staging = (await call('deploy.environments', { workspace: ws })).find((e: any) => e.key === 'staging');
    assert.equal(r.release, staging.liveRelease);
  });

  it('a failure at release leaves the previous release live', async () => {
    const before = (await call('deploy.environments', { workspace: ws })).find((e: any) => e.key === 'staging');
    writeFileSync(join(folder, 'server.js'), SERVER + '\n// v2');
    g('commit', '-am', 'Store pilot answers');
    await call('deploy.update_environment', { workspace: ws, env: 'staging', settings: { failAt: 'release' } });
    await assert.rejects(call('deploy.run', { workspace: ws, env: 'staging' }), /told to fail at release/);
    const env = (await call('deploy.environments', { workspace: ws })).find((e: any) => e.key === 'staging');
    assert.equal(env.status, 'live');
    assert.equal(env.liveCommit, first);
    assert.equal(env.url, before.url);
    const [last] = await call('deploy.deployments', { workspace: ws, env: 'staging' });
    assert.equal(last.status, 'failed');
    assert.equal(last.failedStep, 'releasing');
  });

  it('a release that fails its health check is replaced by the previous one', async () => {
    await call('deploy.update_environment', { workspace: ws, env: 'staging', settings: { failAt: 'verify' }, timeouts: { verifying: 2 } });
    await assert.rejects(call('deploy.run', { workspace: ws, env: 'staging' }), /health check did not pass/);
    const [last] = await call('deploy.deployments', { workspace: ws, env: 'staging' });
    assert.match(last.error, /is put back/);
    const env = (await call('deploy.environments', { workspace: ws })).find((e: any) => e.key === 'staging');
    assert.equal(env.status, 'live');
    assert.equal(env.liveCommit, first);
    assert.equal((await fetch(new URL('/health', env.url))).status, 200, 'the old release answers');
  });

  it('cancels during the build: nothing changes', async () => {
    await call('deploy.update_environment', { workspace: ws, env: 'staging', settings: { hang: 'build' }, timeouts: {} });
    // a commit not built yet: a build to cancel
    writeFileSync(join(folder, 'server.js'), SERVER + '\n// v3');
    g('commit', '-am', 'Map of restaurants near you');
    const pending = d.client.call('tools.call', { tool: 'deploy.run', args: { workspace: ws, env: 'staging' }, call: 'deploy-cancel-1' });
    const dep: any = await until(async () => (await call('deploy.deployments', { workspace: ws, env: 'staging' })).find((x: any) => x.status === 'building'), 20_000, 'the build');
    await call('deploy.cancel', { deployment: dep.id });
    await assert.rejects(pending, /cancelled/);
    const done = await call('deploy.deployment', { id: dep.id });
    assert.equal(done.status, 'cancelled');
    const env = (await call('deploy.environments', { workspace: ws })).find((e: any) => e.key === 'staging');
    assert.equal(env.status, 'live');
    assert.equal(env.liveCommit, first);
  });

  it('rolls back to an earlier release, checked like a deploy', async () => {
    await call('deploy.update_environment', { workspace: ws, env: 'staging', settings: {} });
    const second = await call('deploy.run', { workspace: ws, env: 'staging' });
    assert.equal(second.status, 'live');
    const r = await call('deploy.rollback', { workspace: ws, env: 'staging' });
    assert.equal(r.status, 'live');
    const env = (await call('deploy.environments', { workspace: ws })).find((e: any) => e.key === 'staging');
    assert.equal(env.liveCommit, first);
    assert.equal((await call('deploy.deployment', { id: r.deployment })).kind, 'rollback');
  });

  it('the centre sees every environment and the last deployments', async () => {
    const o = await call('deploy.overview');
    assert.deepEqual(o.environments.map((e: any) => e.key).sort(), ['local', 'production', 'staging']);
    assert.equal(o.deployments[0].kind, 'rollback');
    assert.equal(o.deployments[0].workspaceName, 'Meal Finder');
  });

  it('a restart during a deploy: it is marked interrupted, and what is live comes from the provider', async () => {
    await call('deploy.update_environment', { workspace: ws, env: 'staging', settings: { hang: 'build' } });
    writeFileSync(join(folder, 'server.js'), SERVER + '\n// v4');
    g('commit', '-am', 'Opening hours');
    d.client.call('tools.call', { tool: 'deploy.run', args: { workspace: ws, env: 'staging' } }).catch(() => {});
    const dep: any = await until(async () => (await call('deploy.deployments', { workspace: ws, env: 'staging' })).find((x: any) => x.status === 'building'), 20_000, 'the build');
    await d.stop();
    d = await box.start();
    const { token } = await d.client.call('connections.create', { name: 'an-agent' });
    agent = createClient(d.url, token);
    const env = (await call('deploy.environments', { workspace: ws })).find((e: any) => e.key === 'staging');
    const after = await call('deploy.deployment', { id: dep.id });
    assert.equal(after.status, 'interrupted');
    assert.match(after.error, /Drydock stopped during Build/);
    // the fake's servers stopped with the daemon: it says nothing runs, and the page says so
    assert.notEqual(env.status, 'live');
  });

  it('no answer holds the canary, the provider was never given it, and another workspace can’t reach these environments', async () => {
    // a deploy after the restart: the fake has been given its variables since
    await call('deploy.update_environment', { workspace: ws, env: 'staging', settings: {} });
    assert.equal((await call('deploy.run', { workspace: ws, env: 'staging' })).status, 'live');
    const answers = await Promise.all([call('deploy.overview'), call('deploy.environments', { workspace: ws }), call('deploy.environment', { workspace: ws, env: 'staging' }), call('deploy.deployments', { workspace: ws }), call('deploy.logs', { workspace: ws, env: 'staging' }).catch(() => null), d.client.call('entities.list', { collection: 'environments', limit: 100 }), d.client.call('secrets.list')]);
    assert.ok(!JSON.stringify(answers).includes(CANARY));
    assert.ok(!JSON.stringify(await call('deploy-fake.inputs')).includes(CANARY), 'the provider got {{secret:…}}, never the value');
    assert.match(JSON.stringify(await call('deploy-fake.inputs')), /\{\{secret:deploy:/);
    const other = ((await d.client.call('workspaces.create', { name: 'Other', folder: { mode: 'new', path: join(box.dir, 'other') } })) as any).id;
    await assert.rejects(call('deploy.run', { workspace: other, env: 'staging' }), /not an environment of this workspace/);
    await assert.rejects(call('deploy.destroy', { workspace: ws, env: 'staging' }), /type its name/);
  });

  it('the canary secret is nowhere: not in records, logs, the index or the daemon’s log', () => {
    const files = readdirSync(box.dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile() && e.name !== 'secrets.sqlite');
    for (const f of files) {
      const path = join(f.parentPath, f.name);
      assert.ok(!readFileSync(path, 'latin1').includes(CANARY), `${path} holds it`);
    }
    assert.ok(!d.logs.join('\n').includes(CANARY));
  });
});
