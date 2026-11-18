// The deploy package through the daemon's socket, as its views and agents use
// it (docs/deploy-plan.md). Providers are faked: test-packages/deploy-fake.
import { strict as assert } from 'node:assert';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { createClient, type Client } from '@drydock/sdk';
import { Sandbox, TOKEN, type Proc } from './helpers.js';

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
