// Packages that run commands (capability processes), long tool calls with
// progress and cancel, and previews at <workspace>.localhost: through the
// daemon's socket, as a package and the shell use them.
import { strict as assert } from 'node:assert';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { connect, createServer } from 'node:net';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { WebSocket } from 'ws';
import { Sandbox, TOKEN, until, type Proc } from './helpers.js';

const box = new Sandbox();
let d: Proc;
let ws: string;
const userHome = box.env.HOME;
const got: { method: string; params: any }[] = [];
let sock: WebSocket;

const call = (tool: string, args: object, id?: string) => d.client.call('tools.call', { tool, args, ...(id ? { call: id } : {}) }).then((r: any) => r.result);
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const freePort = () =>
  new Promise<number>((resolve) => {
    const s = createServer().listen(0, '127.0.0.1', () => {
      const port = (s.address() as { port: number }).port;
      s.close(() => resolve(port));
    });
  });
/** A GET to the daemon with a Host header, as a browser on a preview address sends it. */
const get = (host: string, path = '/') =>
  new Promise<{ status: number; body: string }>((resolve, reject) => {
    const u = new URL(d.url);
    request({ host: '127.0.0.1', port: u.port, path, headers: { host: `${host}:${u.port}` } }, (r) => {
      let body = '';
      r.on('data', (c) => (body += c));
      r.on('end', () => resolve({ status: r.statusCode ?? 0, body }));
    })
      .on('error', reject)
      .end();
  });

before(async () => {
  d = await box.start();
  box.install('runner');
  await d.stop();
  d = await box.start();
  mkdirSync(join(userHome, '.drydock'), { recursive: true });
  writeFileSync(join(userHome, '.drydock', 'token'), 'not-a-real-token');
  writeFileSync(join(userHome, 'keep.txt'), 'still here');
  const w: any = await d.client.call('workspaces.create', { name: 'Meal Finder', folder: { mode: 'new', path: join(box.dir, 'meal-finder') } });
  ws = w.id;
  sock = new WebSocket(`${d.url.replace('http', 'ws')}/ws`, { headers: { authorization: `Bearer ${TOKEN}` } });
  sock.on('message', (m) => got.push(JSON.parse(m.toString())));
  await new Promise((r) => sock.once('open', r));
  sock.send(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'subscribe', params: {} }));
  await until(() => got.some((m: any) => m.id === 1));
});
after(async () => {
  sock?.close();
  await d?.kill();
  box.cleanup();
});

describe('package processes', () => {
  it('runs a command in the workspace, with its lines as the call’s progress', async () => {
    const r = await call('runner.echo', { workspace: ws, n: 3 }, 'echo-1');
    assert.deepEqual(r, { code: 0, lines: ['line 0', 'line 1', 'line 2'] });
    await until(() => got.filter((m) => m.method === 'tool.progress' && m.params.call === 'echo-1').length === 3, 5000, 'progress');
    assert.deepEqual(got.filter((m) => m.method === 'tool.progress' && m.params.call === 'echo-1').map((m) => m.params.message), ['line 0', 'line 1', 'line 2']);
  });

  it('never runs what the command guard refuses', async () => {
    await assert.rejects(call('runner.start', { workspace: ws, command: ['rm', '-rf', userHome] }), /command guard refuses it/);
    assert.ok(existsSync(join(userHome, 'keep.txt')));
  });

  it('runs what the guard would ask about only in a call the user made, and never reads where keys live', async () => {
    // the user's call is the ask
    const { id } = await call('runner.start', { workspace: ws, command: ['git', 'reset', '--hard'] });
    assert.ok((await call('runner.wait', { id })).exit);
    await assert.rejects(call('runner.start', { workspace: ws, command: ['git', 'reset', '--hard'], noCall: true }), /it needs you/);
    await assert.rejects(call('runner.start', { workspace: ws, command: ['cat', join(userHome, '.drydock', 'token')] }), /packages never run it/);
  });

  it('stays in the workspace’s folder, and only packages with the capability run commands', async () => {
    await assert.rejects(call('runner.start', { workspace: ws, command: ['ls'], cwd: '..' }), /outside the workspace/);
    await assert.rejects(d.client.call('processes.start', { workspace: ws, command: ['ls'] }), /processes capability/);
  });

  it('stops a call’s processes when the call ends, unless kept', async () => {
    const { id } = await call('runner.start', { workspace: ws, command: [process.execPath, '-e', 'setInterval(() => {}, 1000)'] });
    const r = await call('runner.wait', { id });
    assert.equal(r.exit.signal, 'SIGTERM');
  });

  it('cancels a long call: its signal aborts and its process stops', async () => {
    const pending = call('runner.sleep', { workspace: ws }, 'sleep-1');
    const started = await until(() => got.find((m) => m.method === 'tool.progress' && m.params.call === 'sleep-1' && m.params.data?.pid), 10_000, 'started');
    const pid = started.params.data.pid;
    assert.ok(alive(pid));
    assert.deepEqual(await d.client.call('tools.cancel', { call: 'sleep-1' }), { cancelled: true });
    await assert.rejects(pending, /cancelled/);
    await until(() => !alive(pid), 8000, 'the process to stop');
    assert.deepEqual(await d.client.call('tools.cancel', { call: 'sleep-1' }), { cancelled: false }, 'it is over');
  });
});

describe('previews', () => {
  it('shows an app at <workspace>.localhost, with websockets, and nothing once removed', async () => {
    const port = await freePort();
    const r = await call('runner.serve', { workspace: ws, port });
    assert.equal(r.host, 'meal-finder.localhost');
    assert.equal(r.url, `http://meal-finder.localhost:${new URL(d.url).port}/`);

    const page = await get('meal-finder.localhost', '/menu');
    assert.equal(page.status, 200);
    assert.equal(page.body, `hello from the app at meal-finder.localhost:${new URL(d.url).port} /menu`);

    // a WebSocket handshake goes through, then bytes both ways
    const echoed = await new Promise<string>((resolve, reject) => {
      const s = connect(Number(new URL(d.url).port), '127.0.0.1', () => s.write(`GET /hmr HTTP/1.1\r\nHost: meal-finder.localhost\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n`));
      let buf = '';
      s.on('data', (c) => {
        buf += c.toString();
        if (buf.includes('101') && !buf.includes('ping')) s.write('ping');
        if (buf.endsWith('ping')) {
          s.end();
          resolve(buf);
        }
      });
      s.on('error', reject);
    });
    assert.match(echoed, /^HTTP\/1\.1 101/);

    assert.equal((await get('elsewhere.localhost')).status, 404);
    assert.deepEqual(await call('runner.unpreview', { workspace: ws }), { removed: true });
    assert.equal((await get('meal-finder.localhost')).status, 404);
    assert.deepEqual(await call('runner.stop', { id: r.id }), { stopped: true });
  });
});
