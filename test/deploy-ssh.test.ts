// The SSH provider (docs/deploy-plan.md 5.3, phase D5) against a pretend
// server: test/fixtures/server's ssh, ssh-keyscan and docker, run as the
// daemon would run the real ones. The host key is pinned and a changed one
// stops it; the release's variables reach the server only in its env file.
import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { chmodSync, cpSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { createClient, type Client } from '@drydock/sdk';
import { Sandbox, TOKEN, type Proc } from './helpers.js';

const box = new Sandbox();
const bin = join(box.dir, 'server-bin');
const serverHome = join(box.dir, 'server-home');
const folder = join(box.dir, 'shop');
(box.env as NodeJS.ProcessEnv).PATH = `${bin}:${process.env.PATH}`;
let d: Proc;
let view: Client;
let agent: Client;
let ws: string;
let conn: string;
let port: number;
let hostKey: string;
const userKey = '-----BEGIN OPENSSH PRIVATE KEY-----\npretend-private-key-for-tests-0123456789\n-----END OPENSSH PRIVATE KEY-----';
const SECRET = 'ssh-env-secret-value-42';

const call = (tool: string, args: object = {}, as: Client = d.client) => as.call('tools.call', { tool, args }).then((r: any) => r.result);
const g = (...a: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd: folder, stdio: 'pipe' }).toString().trim();
const freePort = () => new Promise<number>((r) => { const s = createServer().listen(0, '127.0.0.1', () => { const p = (s.address() as any).port; s.close(() => r(p)); }); });
const server = (key: string) => writeFileSync(join(bin, 'server.json'), JSON.stringify({ key, authorized: userKey, agentSock: '/nowhere', home: serverHome }));

before(async () => {
  mkdirSync(bin, { recursive: true });
  mkdirSync(serverHome, { recursive: true });
  for (const f of ['ssh', 'ssh-keyscan', 'docker']) {
    cpSync(join(import.meta.dirname, 'fixtures', 'server', f), join(bin, f));
    chmodSync(join(bin, f), 0o755);
  }
  // a real host key, so ssh-keygen can say its fingerprint
  execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', join(box.dir, 'hostkey')]);
  hostKey = readFileSync(join(box.dir, 'hostkey.pub'), 'utf8').trim();
  server(hostKey);
  d = await box.start();
  box.install('deploy', 'packages/deploy');
  box.install('deploy-ssh', 'packages/deploy-ssh');
  await d.stop();
  d = await box.start();
  view = createClient(d.url, TOKEN, { asPackage: 'deploy' });
  agent = createClient(d.url, (await d.client.call('connections.create', { name: 'an-agent' })).token);
  ws = ((await d.client.call('workspaces.create', { name: 'Punjab Garage', folder: { mode: 'new', path: folder } })) as any).id;
  writeFileSync(join(folder, 'package.json'), JSON.stringify({ name: 'garage', scripts: { start: 'node server.js' } }));
  writeFileSync(join(folder, 'server.js'), 'require("node:http").createServer((q, r) => r.end("ok")).listen(process.env.PORT)');
  g('add', '.');
  g('commit', '-m', 'Booking page');
  await call('deploy.save_profile', { workspace: ws, profile: { kind: 'node', start: 'node server.js', port: 3000, health: '/health', variables: [{ name: 'SECRET_TOKEN', required: true, seen: 'added by you' }] } });
  port = await freePort();
});
after(async () => {
  try {
    execFileSync(join(bin, 'docker'), ['rm', '-f', ...JSON.parse(readFileSync(join(serverHome, '.fake-docker', 'state.json'), 'utf8')).containers ? Object.keys(JSON.parse(readFileSync(join(serverHome, '.fake-docker', 'state.json'), 'utf8')).containers) : []], { env: { ...process.env, HOME: serverHome } });
  } catch {}
  await d?.kill();
  box.cleanup();
});

describe('deploy: SSH servers (D5)', () => {
  it('attaching a server: its host key is shown to accept, then pinned', async () => {
    const c = await call('deploy.add_connection', { provider: 'deploy-ssh', label: 'deploy@127.0.0.1', values: { host: '127.0.0.1', port: '22', user: 'deploy' }, heldBy: 'stored' });
    conn = c.id;
    await view.call('secrets.put', { name: `${c.secretPrefix}key`, value: userKey });
    const first = await call('deploy.check_connection', { id: conn });
    assert.equal(first.ok, false);
    assert.match(first.problems[0], /accept 127\.0\.0\.1's host key \(SHA256:/);
    assert.match(first.details.hostKey.fingerprint, /ED25519/);
    await call('deploy.update_connection', { id: conn, values: { knownHost: first.details.hostKey.line } });
    const ok = await call('deploy.check_connection', { id: conn });
    assert.deepEqual([ok.ok, ok.problems], [true, []], JSON.stringify(ok));
    assert.equal(ok.account, 'deploy@127.0.0.1');
    assert.equal(ok.details.docker, '27.3.1');
    assert.equal(ok.details.caddy, false);
  });

  it('agents never reach the server, even to check it', async () => {
    const r = await call('deploy.check_connection', { id: conn }, agent);
    assert.equal(r.ok, false);
    assert.match(r.problems.join(' '), /only from something you started/);
  });

  it('deploys: built here, sent over, run with its variables in an env file only the deploy user reads', async () => {
    await call('deploy.add_environment', { workspace: ws, name: 'Staging', provider: 'deploy-ssh', connection: conn, settings: { port } });
    await view.call('secrets.put', { name: `deploy:${ws}:staging:SECRET_TOKEN`, value: SECRET });
    const plan = await call('deploy.plan', { workspace: ws, env: 'staging' });
    assert.match(plan.plan.steps.join(' '), /a brief gap \(install Caddy for none\)/);
    const r = await call('deploy.run', { workspace: ws, env: 'staging' });
    assert.equal(r.status, 'live', JSON.stringify(r));
    assert.equal(r.url, `http://127.0.0.1:${port}/`);
    assert.match(await (await fetch(r.url)).text(), /^release /);
    const dep = await call('deploy.deployment', { id: r.deployment });
    assert.deepEqual(dep.steps.map((s: any) => s.name), ['preparing', 'building', 'pushing', 'releasing', 'verifying']);
    assert.match(dep.log, /no Dockerfile: built with one for node/);
    assert.match(dep.log, /Loaded image/);
    // the env file on the server: the value, readable by its owner only
    const envFile = join(serverHome, '.drydock-deploy', `${ws}-staging`, 'env');
    assert.match(readFileSync(envFile, 'utf8'), new RegExp(`SECRET_TOKEN=${SECRET}`));
    assert.equal(statSync(envFile).mode & 0o777, 0o600);
    assert.ok(!dep.log.includes(SECRET));
    // the app's own log prints it; Drydock shows it as ••••
    const logs = await call('deploy.logs', { workspace: ws, env: 'staging' });
    assert.ok(logs.lines.some((l: any) => l.text === 'listening; token ••••'), JSON.stringify(logs.lines));
  });

  it('a second release, then a rollback to the first', async () => {
    writeFileSync(join(folder, 'server.js'), 'require("node:http").createServer((q, r) => r.end("v2")).listen(process.env.PORT)');
    g('commit', '-am', 'Opening hours');
    const second = await call('deploy.run', { workspace: ws, env: 'staging' });
    assert.equal(second.status, 'live');
    const st = await call('deploy-ssh.status', { workspace: ws, environment: { id: `${ws}-staging` }, connection: (await call('deploy.connections')).find((c: any) => c.id === conn) && { ...(await call('deploy.connections')).find((c: any) => c.id === conn), secrets: { key: `deploy:conn:${conn}:key` } } });
    assert.equal(st.state, 'running');
    assert.equal(st.release, second.release);
    const back = await call('deploy.rollback', { workspace: ws, env: 'staging' });
    assert.equal(back.status, 'live');
    assert.notEqual(back.release, second.release);
  });

  it('a changed host key stops every deploy, never accepted on its own', async () => {
    execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', join(box.dir, 'otherkey')]);
    server(readFileSync(join(box.dir, 'otherkey.pub'), 'utf8').trim());
    const r = await call('deploy.check_connection', { id: conn });
    assert.equal(r.ok, false);
    assert.match(r.problems[0], /not the one pinned/);
    await assert.rejects(call('deploy.run', { workspace: ws, env: 'staging' }), /not the one pinned/);
    server(hostKey);
  });
});
