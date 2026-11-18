// Watching (docs/deploy-plan.md 7, phase D6): checks on the daemon's
// schedule, an incident after two failures in a row and closed after two
// passes, its downtime, the chat told, Needs you, and uptime from the checks.
import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { createClient } from '@drydock/sdk';
import { Sandbox, TOKEN, until, type Proc } from './helpers.js';

const box = new Sandbox();
Object.assign(box.env, { DRYDOCK_SCHEDULE_TICK_MS: '300' });
let d: Proc;
let ws: string;
const folder = join(box.dir, 'watched');
const call = (tool: string, args: object = {}) => d.client.call('tools.call', { tool, args }).then((r: any) => r.result);
const staging = async () => (await call('deploy.environments', { workspace: ws })).find((e: any) => e.key === 'staging');
const feed = async () => (await d.client.call('home.feed', { scope: `workspaces/${ws}`, limit: 200 })) as any[];

before(async () => {
  d = await box.start();
  box.install('deploy', 'packages/deploy');
  box.install('deploy-fake');
  await d.stop();
  d = await box.start();
  ws = ((await d.client.call('workspaces.create', { name: 'Watched', folder: { mode: 'new', path: folder } })) as any).id;
  writeFileSync(join(folder, 'server.js'), '// pretend');
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'add', '.'], { cwd: folder });
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-m', 'First'], { cwd: folder });
  await call('deploy.save_profile', { workspace: ws, profile: { kind: 'node', start: 'node server.js', port: 3000, health: '/health', variables: [] } });
  await call('deploy.add_environment', { workspace: ws, name: 'Staging', provider: 'deploy-fake' });
  assert.equal((await call('deploy.run', { workspace: ws, env: 'staging' })).status, 'live');
});
after(async () => {
  await d?.kill();
  box.cleanup();
});

describe('deploy: watching (D6)', () => {
  it('the daemon checks a live environment on its own', async () => {
    const env = await until(async () => (await staging()).lastCheck, 15_000, 'a scheduled check');
    assert.equal(env.up, true);
    assert.equal(env.status, 200);
  });

  it('two failed checks in a row: down, an incident, the chat told, Needs you', async () => {
    writeFileSync(join(folder, 'down'), '');
    await call('deploy.watch', { force: true });
    assert.equal((await staging()).status, 'degraded', 'one failure is not an incident');
    await call('deploy.watch', { force: true });
    const env = await staging();
    assert.equal(env.status, 'down');
    assert.ok(env.incident);
    assert.match(env.lastError, /answered 503/);
    await until(async () => (await feed()).find((p) => /Staging is down: 503/.test(p.text ?? '')), 10_000, 'the chat line');
    const activity: any = await d.client.call('workspaces.activity', { id: ws });
    assert.ok(activity.items.some((i: any) => /Staging is down/.test(i.text) && i.waiting === 'you' && i.href === `p/deploy/env/${ws}/staging`), JSON.stringify(activity.items));
  });

  it('two passes close it, with its downtime; uptime counts the checks', async () => {
    const { incident, incidentSince } = await staging();
    rmSync(join(folder, 'down'));
    await call('deploy.watch', { force: true });
    assert.equal((await staging()).status, 'down', 'one pass is not enough');
    await call('deploy.watch', { force: true });
    const env = await staging();
    assert.equal(env.status, 'live');
    assert.equal(env.incident, null);
    const u = await call('deploy.uptime', { workspace: ws, env: 'staging' });
    const closed = u.incidents.find((i: any) => i.id === incident);
    assert.ok(closed.closed);
    assert.ok(closed.downtimeMs >= Date.now() - Date.parse(incidentSince) - 60_000 && closed.downtimeMs > 0);
    assert.equal(u.d7.checks, 5);
    assert.equal(u.d7.uptime, 60, 'three of five checks passed: the first, and the two after');
    assert.equal(u.days.length, 90);
    assert.equal(u.days[89].checks, 5);
    assert.ok(u.p95 != null);
    await until(async () => (await feed()).find((p) => /Staging is back up/.test(p.text ?? '')), 10_000, 'the back-up line');
    // and the centre has the numbers
    const o = await call('deploy.overview');
    const row = o.environments.find((e: any) => e.key === 'staging');
    assert.equal(row.uptime7, 60);
    assert.equal(row.uptimeDays.length, 30);
  });
});

describe('deploy: logs (D7)', () => {
  it('keeps the last lines, and shows them when the server can’t be reached', async () => {
    const live = await call('deploy.logs', { workspace: ws, env: 'staging' });
    assert.ok(live.lines.length > 0);
    assert.equal(live.stored, undefined);
    await call('deploy.update_environment', { workspace: ws, env: 'staging', settings: { failAt: 'logs' } });
    const kept = await call('deploy.logs', { workspace: ws, env: 'staging' });
    assert.equal(kept.stored, true);
    assert.match(kept.problem, /fail at logs/);
    assert.deepEqual(kept.lines.map((l: any) => l.text), live.lines.map((l: any) => l.text));
    await call('deploy.update_environment', { workspace: ws, env: 'staging', settings: {} });
  });
});

describe('deploy: triggers and agents (D11)', () => {
  let agent: any;
  before(async () => {
    const { token } = await d.client.call('connections.create', { name: 'an-agent' });
    agent = createClient(d.url, token);
  });
  const agentCall = (tool: string, args: object) => agent.call('tools.call', { tool, args }).then((r: any) => r.result);

  it('an agent proposes a deploy; the user sees it and decides', async () => {
    await assert.rejects(agentCall('deploy.run', { workspace: ws, env: 'staging' }), /only you deploy/);
    assert.deepEqual(await agentCall('deploy.propose', { workspace: ws, env: 'staging', why: 'the map page is done and checked' }), { proposed: true, environment: 'staging' });
    const st = await agentCall('deploy.status', { workspace: ws });
    assert.equal(st.find((e: any) => e.env === 'staging').proposal.why, 'the map page is done and checked');
    await until(async () => (await feed()).find((p) => /proposes deploying the latest on main to Staging: the map page is done/.test(p.text ?? '')), 10_000, 'the proposal in the chat');
    const activity: any = await d.client.call('workspaces.activity', { id: ws });
    assert.ok(activity.items.some((i: any) => /proposes deploying to Staging/.test(i.text) && i.waiting === 'you'));
    await assert.rejects(agentCall('deploy.dismiss_proposal', { workspace: ws, env: 'staging' }), /only you/);
    const r = await d.client.call('tools.call', { tool: 'deploy.run', args: { workspace: ws, env: 'staging', proposal: true } }).then((x: any) => x.result);
    assert.equal(r.status, 'live');
    assert.equal((await staging()).proposal, null, 'deployed: the proposal is done');
    assert.equal((await call('deploy.deployment', { id: r.deployment })).startedBy, 'you, from an agent’s proposal');
  });

  it('auto-deploy: turned on by the user, it deploys what lands on the target branch, as their standing approval', async () => {
    await call('deploy.update_environment', { workspace: ws, env: 'staging', autoDeploy: true });
    const standing: any[] = await d.client.call('standing.list');
    assert.deepEqual(standing.map((s) => [s.pkg, s.tool, s.match]), [['deploy', 'deploy.run', { workspace: ws, env: 'staging', auto: true }]]);
    // nobody else can act under it: an agent, or another package
    await assert.rejects(agent.call('tools.call', { tool: 'deploy.run', args: { workspace: ws, env: 'staging', auto: true }, standing: true }), /no standing approval/);
    await assert.rejects(createClient(d.url, TOKEN, { asPackage: 'deploy-fake' }).call('tools.call', { tool: 'deploy.run', args: { workspace: ws, env: 'staging', auto: true }, standing: true }), /may not call deploy\.run|no standing approval/);
    writeFileSync(join(folder, 'server.js'), '// v2');
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-am', 'Opening hours'], { cwd: folder });
    const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: folder }).toString().trim();
    await call('deploy.watch', { force: true });
    const env = await until(async () => {
      const e = await staging();
      return e.liveCommit === head && e.status === 'live' ? e : null;
    }, 30_000, 'the auto-deploy');
    assert.equal(env.liveBy, 'auto, on landing');
    await call('deploy.update_environment', { workspace: ws, env: 'staging', autoDeploy: false });
    assert.deepEqual(await d.client.call('standing.list'), []);
  });
});
