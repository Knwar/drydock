// Remote access (docs/remote-plan.md): hostnames a tunnel reaches Drydock at,
// where only a paired device's token counts; pairing by a one-time code; the
// fixed list of methods a device may call; and live updates that resume from
// a cursor. Requests are made as a tunnel would pass them on: to loopback,
// with the remote hostname in Host.
import { strict as assert } from 'node:assert';
import { request } from 'node:http';
import { after, before, describe, it } from 'node:test';
import { METHODS } from '@drydock/sdk';
import WebSocket from 'ws';
import { Sandbox, TOKEN, until, type Proc } from './helpers.js';

const HOST = 'mac.tailnet.ts.net';
const box = new Sandbox();
let d: Proc;

interface Res { status: number; body: any; headers: Record<string, string | string[] | undefined> }

/** One HTTP request to the daemon, with whatever headers a tunnel (or an attacker) would send. */
function http(path: string, o: { method?: string; host?: string; headers?: Record<string, string>; body?: unknown } = {}): Promise<Res> {
  const u = new URL(d.url);
  const body = o.body === undefined ? undefined : JSON.stringify(o.body);
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port: u.port, path, method: o.method ?? (body ? 'POST' : 'GET'), headers: { host: o.host ?? `127.0.0.1:${u.port}`, ...(body ? { 'content-type': 'application/json' } : {}), ...o.headers } }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let parsed: unknown = text;
        try {
          parsed = JSON.parse(text);
        } catch {}
        resolve({ status: res.statusCode ?? 0, body: parsed, headers: res.headers });
      });
    });
    req.on('error', reject);
    req.end(body);
  });
}

/** A JSON-RPC call; the result, or the error. */
async function rpc(method: string, params: unknown, o: { host?: string; token?: string; headers?: Record<string, string> } = {}): Promise<{ result?: any; error?: { code: number; message: string }; status: number }> {
  const r = await http('/rpc', { host: o.host, body: { jsonrpc: '2.0', id: 1, method, params }, headers: { ...(o.token ? { authorization: `Bearer ${o.token}` } : {}), ...o.headers } });
  return { ...(typeof r.body === 'object' ? r.body : { error: { code: 0, message: String(r.body) } }), status: r.status };
}
const remote = (method: string, params: unknown, token?: string, headers?: Record<string, string>) => rpc(method, params, { host: HOST, token, headers });

/** A WebSocket as a tunnel passes it on. */
function socket(token: string, host = HOST): Promise<WebSocket> {
  const u = new URL(d.url);
  const ws = new WebSocket(`ws://127.0.0.1:${u.port}/ws`, { headers: { host, authorization: `Bearer ${token}` } });
  return new Promise((resolve, reject) => {
    ws.once('open', () => resolve(ws));
    ws.once('unexpected-response', (_req, res) => reject(new Error(`refused: ${res.statusCode}`)));
    ws.once('error', reject);
  });
}

async function pair(name = 'Pixel'): Promise<{ device: string; token: string }> {
  const { code } = await d.client.call('devices.pairBegin');
  const r = await remote('devices.pair', { code, name });
  assert.ok(r.result, JSON.stringify(r.error));
  return r.result;
}

before(async () => {
  Object.assign(box.env, { DRYDOCK_EVENTS_KEPT: '30' });
  d = await box.start();
});
after(async () => {
  await d?.kill();
  box.cleanup();
});

describe('remote hostnames', () => {
  it('none by default: a tunnel’s name is an unknown host', async () => {
    assert.deepEqual((await d.client.call('remote.hosts')).hosts, []);
    const r = await http('/ping', { host: HOST });
    assert.equal(r.status, 403);
    assert.equal(r.body.error, 'unknown host');
  });

  it('only a plain lowercase hostname is taken', async () => {
    for (const bad of ['https://mac.tailnet.ts.net', 'mac.tailnet.ts.net:0', 'mac.tailnet.ts.net:65536', 'mac.tailnet.ts.net:08240', 'mac.tailnet.ts.net:', '100.64.0.1:8240', 'app.localhost:8240', '*.tailnet.ts.net', 'Mac.Tailnet.ts.net', '100.64.0.1', 'localhost', 'app.localhost', 'mac', 'mac.tailnet.ts.net/', 'a..b.com']) {
      await assert.rejects(d.client.call('remote.addHost', { host: bad }), /hostname/, bad);
    }
    assert.deepEqual((await d.client.call('remote.addHost', { host: HOST })).hosts, [HOST]);
    assert.deepEqual((await d.client.call('remote.hosts')).hosts, [HOST]);
  });

  it('a remote hostname answers the ping, nothing else without a device', async () => {
    const ping = await http('/ping', { host: HOST });
    assert.equal(ping.status, 200);
    assert.equal(ping.body.app, 'drydock');
    assert.equal(Object.keys(ping.body).sort().join(','), 'app,hostApi');
    // no session handshake, no web app, no package files under it
    for (const path of ['/session', '/', '/app', '/app/', '/app/index.html', '/pkg/board/ui/common.js']) {
      const r = await http(path, { host: HOST, headers: { origin: `https://${HOST}`, 'sec-fetch-site': 'same-origin' } });
      assert.equal(r.status, 404, path);
      assert.equal(r.headers['set-cookie'], undefined, path);
    }
    // a pairing link opened in a browser says what it is, and nothing more
    const link = await http('/pair', { host: HOST });
    assert.equal(link.status, 200);
    assert.match(String(link.body), /Drydock pairing link/);
  });

  it('under a remote hostname the local token and a session cookie are nobody', async () => {
    assert.equal((await remote('home.summary', {}, TOKEN)).error?.message, 'a token is required');
    // the session cookie as the loopback handshake would hand it out
    const session = await http('/session', { headers: { origin: new URL(d.url).origin } });
    const cookie = String(session.headers['set-cookie']).split(';')[0];
    assert.match(cookie, /^drydock_session=/);
    assert.ok((await rpc('home.summary', {}, { headers: { cookie } })).result, 'the cookie works on loopback');
    assert.equal((await remote('home.summary', {}, undefined, { cookie })).error?.message, 'a token is required');
    assert.equal((await remote('daemon.status', {})).error?.code, -32001);
    // nor on the WebSocket
    await assert.rejects(socket(TOKEN), /refused: 401/);
  });

  it('it is https only: a tunnel that says it came over http is refused', async () => {
    const r = await http('/ping', { host: HOST, headers: { 'x-forwarded-proto': 'http' } });
    assert.equal(r.status, 403);
    assert.equal(r.body.error, 'remote access is over https only');
    assert.equal((await http('/ping', { host: HOST, headers: { 'x-forwarded-proto': 'https' } })).status, 200);
  });

  it('loopback is as it was; a proxy passing a request on under a loopback name is refused', async () => {
    assert.ok((await rpc('daemon.status', {}, { token: TOKEN })).result);
    for (const h of ['x-forwarded-for', 'forwarded', 'x-forwarded-host']) {
      const r = await rpc('daemon.status', {}, { token: TOKEN, headers: { [h]: h === 'forwarded' ? 'for=1.2.3.4' : '1.2.3.4' } });
      assert.equal(r.status, 403, h);
    }
    assert.equal((await http('/session', { headers: { origin: new URL(d.url).origin, 'x-forwarded-for': '1.2.3.4' } })).headers['set-cookie'], undefined);
  });
});

describe('pairing', () => {
  it('a one-time code, with a link for each remote hostname', async () => {
    const p = await d.client.call('devices.pairBegin');
    assert.match(p.code, /^[0-9A-Z]{5}(-[0-9A-Z]{5}){3}$/);
    assert.deepEqual(p.links, [`https://${HOST}/pair#${p.code}`]);
    assert.ok(Date.parse(p.expiresAt) - Date.now() > 4 * 60_000);
    // a device may not start pairing (nor may anyone without a token)
    assert.equal((await remote('devices.pairBegin', {})).error?.code, -32001);
  });

  it('a hostname with its tunnel’s port: matched by name, and the links carry the port (443 is https’s own)', async () => {
    const PORTED = 'studio.tailnet.ts.net:8240';
    assert.deepEqual((await d.client.call('remote.addHost', { host: PORTED })).hosts, [HOST, PORTED]);
    assert.deepEqual((await d.client.call('remote.addHost', { host: 'other.tailnet.ts.net:443' })).hosts, [HOST, PORTED, 'other.tailnet.ts.net']);
    const p = await d.client.call('devices.pairBegin');
    assert.deepEqual(p.links, [`https://${HOST}/pair#${p.code}`, `https://${PORTED}/pair#${p.code}`, `https://other.tailnet.ts.net/pair#${p.code}`]);
    // the tunnel passes the Host on with its port, or without it
    for (const host of [PORTED, 'studio.tailnet.ts.net']) assert.equal((await http('/ping', { host })).body.app, 'drydock', host);
    // a device's page there may call in (its origin has the port)
    assert.match((await rpc('devices.pair', { code: 'x', name: 'x' }, { host: PORTED, headers: { origin: `https://${PORTED}` } })).error!.message, /not right/);
    await d.client.call('remote.removeHost', { host: PORTED });
    assert.deepEqual((await d.client.call('remote.removeHost', { host: 'other.tailnet.ts.net' })).hosts, [HOST]);
    assert.equal((await http('/ping', { host: PORTED })).body.error, 'unknown host');
  });

  it('a wrong code is refused; the right one works once; a used one is refused', async () => {
    const { code } = await d.client.call('devices.pairBegin');
    assert.match((await remote('devices.pair', { code: 'AAAAA-AAAAA-AAAAA-AAAAA', name: 'Pixel' })).error!.message, /not right/);
    // typed loosely: lowercase, without dashes
    const ok = await remote('devices.pair', { code: code.toLowerCase().replace(/-/g, ''), name: 'Pixel' });
    assert.match(ok.result.token, /^dev_/);
    assert.match((await remote('devices.pair', { code, name: 'Again' })).error!.message, /not right, or was used already/);
  });

  it('a few wrong codes in a row end the code and lock pairing until it is started again', async () => {
    const { code } = await d.client.call('devices.pairBegin');
    for (let i = 0; i < 5; i++) await remote('devices.pair', { code: `ZZZZZ-ZZZZZ-ZZZZZ-ZZZZ${i}`, name: 'Guess' });
    assert.match((await remote('devices.pair', { code, name: 'Pixel' })).error!.message, /locked/);
    // starting again on the computer lifts it
    const again = await d.client.call('devices.pairBegin');
    assert.ok((await remote('devices.pair', { code: again.code, name: 'Pixel' })).result);
  });

  it('an expired code is refused', async () => {
    await d.stop();
    const env = box.env as Record<string, string>;
    env.DRYDOCK_PAIR_MS = '200';
    d = await box.start();
    delete env.DRYDOCK_PAIR_MS;
    const { code } = await d.client.call('devices.pairBegin');
    await new Promise((r) => setTimeout(r, 300));
    assert.match((await remote('devices.pair', { code, name: 'Pixel' })).error!.message, /expired/);
  });
});

/** What a device may call: kept here by hand, so a method added later is refused until it is named here and in the daemon both. */
const ALLOWED = ['home.summary', 'home.item', 'events.since', 'home.feed', 'agents.waiting', 'changes.get', 'changes.diff', 'workspaces.state', 'workspaces.activity', 'home.send', 'workspaces.send', 'home.answer', 'agents.permit', 'agents.prompt', 'agents.cancel', 'agents.close', 'changes.approve', 'changes.reject', 'changes.comment', 'workspaces.decideMember', 'workspaces.decideVertical', 'workspaces.approveBrief', 'profiles.decide', 'workspaces.decideChecks', 'workspaces.decideAccess', 'workspaces.device', 'workspaces.processes', 'home.working', 'workspaces.tasks', 'appearance.get', 'workspaces.devices', 'workspaces.runOnDevice', 'workspaces.stopDevice', 'tools.call'];

describe('a paired device', () => {
  let dev: { device: string; token: string };
  before(async () => {
    dev = await pair('Pixel 9');
  });

  it('reads Home through the tunnel, and from loopback too', async () => {
    const r = await remote('home.summary', {}, dev.token, { 'x-forwarded-for': '100.101.102.103, 127.0.0.1' });
    assert.ok(r.result, JSON.stringify(r.error));
    assert.equal(r.result.headline.desk, 'Nothing is waiting on you');
    assert.ok((await rpc('home.summary', {}, { token: dev.token })).result);
    const me = (await d.client.call('devices.list')).find((x) => x.id === dev.device);
    assert.equal(me?.name, 'Pixel 9');
    assert.ok(me?.lastSeen);
    assert.ok(me?.lastAddress === '100.101.102.103' || me?.lastAddress === 'this computer');
  });

  it('every method not on its list is refused, whatever the params', async () => {
    for (const method of Object.keys(METHODS)) {
      if (ALLOWED.includes(method)) continue;
      const r = await rpc(method, {}, { token: dev.token });
      assert.equal(r.error?.code, -32002, `${method}: ${JSON.stringify(r)}`);
      assert.match(r.error!.message, /a paired device may not call/, method);
    }
  });

  it('each method on its list is reachable', async () => {
    for (const method of ALLOWED) {
      const r = await rpc(method, {}, { token: dev.token });
      assert.ok(!r.error || !/a paired device may not call|for the owner only|a token is required/.test(r.error.message), `${method}: ${r.error?.message}`);
    }
    assert.ok((await rpc('agents.waiting', {}, { token: dev.token })).result);
  });

  it('tools: only the plan and spec decisions and reading the board, with no passkey, standing approval or parent call', async () => {
    assert.match((await remote('tools.call', { tool: 'deploy.release', args: {} }, dev.token)).error!.message, /a device may call plan.approve, plan.send_back, plan.start_phase, plan.roadmap, techspec.approve, techspec.send_back, board.list only/);
    assert.match((await remote('tools.call', { tool: 'board.move', args: {} }, dev.token)).error!.message, /only/);
    assert.match((await remote('tools.call', { tool: 'plan.approve', args: {}, presence: 'x' }, dev.token)).error!.message, /carries no passkey/);
    assert.match((await remote('tools.call', { tool: 'plan.approve', args: {}, standing: true }, dev.token)).error!.message, /carries no passkey/);
    // allowed through to the tool (the plan package is not installed here)
    assert.match((await remote('tools.call', { tool: 'plan.approve', args: { plan: 'x' } }, dev.token)).error!.message, /no started package has a tool plan.approve/);
  });

  it('no attachments from a device, and it cannot act as a package', async () => {
    assert.match((await remote('home.send', { text: 'hi', attachments: ['/etc/hosts'] }, dev.token)).error!.message, /attach files on your computer/);
    const r = await remote('home.summary', {}, dev.token, { 'x-drydock-package': 'board' });
    assert.equal(r.status, 403);
  });

  it('unpairing it closes its socket and stops its token', async () => {
    const other = await pair('Tablet');
    const ws = await socket(other.token);
    const closed = new Promise<number>((r) => ws.once('close', (code) => r(code)));
    ws.send(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'subscribe', params: {} }));
    assert.deepEqual(await d.client.call('devices.revoke', { id: other.device }), { revoked: true });
    assert.equal(await closed, 4001);
    assert.equal((await remote('home.summary', {}, other.token)).error?.message, 'a token is required');
    await assert.rejects(socket(other.token), /refused: 401/);
    assert.ok(!(await d.client.call('devices.list')).some((x) => x.id === other.device));
    // the first one still works; renaming it is the owner's
    await d.client.call('devices.rename', { id: dev.device, name: 'My phone' });
    assert.equal((await d.client.call('devices.list')).find((x) => x.id === dev.device)?.name, 'My phone');
  });

  it('tokens are kept hashed', async () => {
    const { readFileSync } = await import('node:fs');
    const file = readFileSync(`${box.home}/devices.json`, 'utf8');
    assert.ok(!file.includes(dev.token));
    assert.match(file, /"hash": "[0-9a-f]{64}"/);
  });
});

describe('live updates resume from a cursor', () => {
  it('each message carries a cursor; events.since replays what came after it', async () => {
    const dev = await pair('Phone');
    const ws = await socket(dev.token);
    const got: any[] = [];
    ws.on('message', (m) => got.push(JSON.parse(String(m))));
    ws.send(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'subscribe', params: {} }));
    const sub = await until(() => got.find((m) => m.id === 1) ?? null);
    const start = sub.result.cursor as string;
    assert.match(start, /^[0-9a-f]+-\d+$/);
    // a note (a device does not hear of notes) and a workspace (it does)
    await d.client.call('entities.save', { collection: 'notes', id: 'Secret plans', props: {}, body: 'x' });
    const w = await d.client.call('workspaces.create', { name: 'Garage', git: false, pm: false });
    const heard = await until(() => got.find((m) => m.method === 'entity.changed' && m.params.id === w.id) ?? null);
    assert.match(heard.params.cursor, /^[0-9a-f]+-\d+$/);
    assert.ok(!got.some((m) => m.params?.collection === 'notes'), 'no note reaches a device');
    ws.close();
    const since = await remote('events.since', { cursor: start }, dev.token);
    assert.equal(since.result.reset, false);
    assert.ok(since.result.events.some((e: any) => e.method === 'entity.changed' && e.params.id === w.id));
    assert.ok(!since.result.events.some((e: any) => e.params.collection === 'notes'));
    // the owner hears of notes too
    assert.ok((await d.client.call('events.since', { cursor: start })).events.some((e) => e.params.collection === 'notes'));
    // nothing after the newest
    assert.deepEqual((await remote('events.since', { cursor: since.result.cursor }, dev.token)).result.events, []);
  });

  it('a cursor older than what is kept, from elsewhere, or from before a restart says reset', async () => {
    const { cursor } = await d.client.call('events.since', { cursor: 'x' });
    assert.equal((await d.client.call('events.since', { cursor: 'nonsense' })).reset, true);
    for (let i = 0; i < 40; i++) await d.client.call('entities.save', { collection: 'notes', id: `N${i}`, props: {}, body: String(i) });
    assert.equal((await d.client.call('events.since', { cursor })).reset, true, 'older than the 30 kept');
    const now = (await d.client.call('events.since', { cursor: 'x' })).cursor;
    await d.stop();
    d = await box.start();
    const after = await d.client.call('events.since', { cursor: now });
    assert.equal(after.reset, true);
    assert.notEqual(after.cursor.split('-')[0], now.split('-')[0]);
  });
});
