// The deploy package through the daemon's socket, as its views and agents use
// it (docs/deploy-plan.md). Providers are faked: test-packages/deploy-fake.
import { strict as assert } from 'node:assert';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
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

before(async () => {
  d = await box.start();
  box.install('deploy', 'packages/deploy');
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
