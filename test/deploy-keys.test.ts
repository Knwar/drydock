// Keys out of every model's reach (docs/deploy-plan.md 11, phase D4b), through
// the daemon's socket: requests that carry keys Drydock fills in, password
// manager references, passkeys for protected actions.
import { strict as assert } from 'node:assert';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { createClient, type Client } from '@drydock/sdk';
import { Sandbox, TOKEN, type Proc } from './helpers.js';

const box = new Sandbox();
(box.env as NodeJS.ProcessEnv).PATH = `${join(import.meta.dirname, 'fixtures', 'managers')}:${process.env.PATH}`;
let d: Proc;
let view: Client;
let agent: Client;
let ws: string;
let api: Server;
let apiPort: number;
let seen: { authorization?: string; body?: string } = {};

const call = (tool: string, args: object = {}, as: Client = d.client, extra: object = {}) => as.call('tools.call', { tool, args, ...extra }).then((r: any) => r.result);

before(async () => {
  d = await box.start();
  box.install('deploy', 'packages/deploy');
  box.install('deploy-fake');
  await d.stop();
  d = await box.start();
  view = createClient(d.url, TOKEN, { asPackage: 'deploy' });
  agent = createClient(d.url, (await d.client.call('connections.create', { name: 'an-agent' })).token);
  ws = ((await d.client.call('workspaces.create', { name: 'Keys', folder: { mode: 'new', path: join(box.dir, 'keys') } })) as any).id;
  // a pretend provider API: it says back what it was sent
  api = createServer((q, r) => {
    let body = '';
    q.on('data', (c) => (body += c));
    q.on('end', () => {
      seen = { authorization: q.headers.authorization, body };
      r.setHeader('content-type', 'application/json');
      r.end(JSON.stringify({ youSent: q.headers.authorization, body }));
    });
  });
  await new Promise<void>((r) => api.listen(0, '127.0.0.1', () => r()));
  apiPort = (api.address() as { port: number }).port;
});
after(async () => {
  api?.close();
  await d?.kill();
  box.cleanup();
});

describe('requests with keys, through Drydock (L2)', () => {
  it('fills the key in, for the listed domain only, and shows it as •••• in the answer', async () => {
    await view.call('secrets.put', { name: 'deploy:conn:fake-x:token', value: 'conn-secret-value-abc' });
    const r = await call('deploy-fake.ask_api', { url: `http://127.0.0.1:${apiPort}/v2/apps`, secret: 'deploy:conn:fake-x:token' });
    assert.equal(seen.authorization, 'Bearer conn-secret-value-abc', 'the API got the key');
    assert.equal(r.status, 200);
    assert.ok(!JSON.stringify(r).includes('conn-secret-value-abc'), 'the package never sees it');
    assert.match(r.body, /Bearer ••••/);
    // not a domain it lists; never in a URL
    await assert.rejects(call('deploy-fake.ask_api', { url: `http://localhost:${apiPort}/`, secret: 'deploy:conn:fake-x:token' }), /not one of the domains/);
    await assert.rejects(d.client.call('net.request', { url: `http://127.0.0.1:${apiPort}/` }), /only packages/);
  });

  it('nobody reads a key back, and agents can’t set one', async () => {
    await assert.rejects(d.client.call('secrets.get', { name: 'deploy:conn:fake-x:token' }), /may not read/);
    await assert.rejects(agent.call('secrets.put', { name: 'deploy:conn:fake-x:token', value: 'x' }), /secret space/);
    await assert.rejects(createClient(d.url, TOKEN, { asPackage: 'deploy-fake' }).call('secrets.put', { name: 'deploy:conn:fake-x:token', value: 'x' }), /secret space/);
  });
});

describe('password manager references (11.6)', () => {
  const length = async (secret: string) => {
    const r = await call('deploy-fake.echo_env', { workspace: ws, secret });
    assert.equal(r.lines[1], 'value: ••••');
    return Number(r.lines[0]);
  };

  it('Bitwarden: locked until the user unlocks it, read when used, shown as ••••', async () => {
    await assert.rejects(view.call('secrets.put', { name: `deploy:${ws}:local:A`, value: 'ref:nonsense' }), /a reference is/);
    await view.call('secrets.put', { name: `deploy:${ws}:local:A`, value: 'ref:bw://item-1/password' });
    await assert.rejects(call('deploy-fake.echo_env', { workspace: ws, secret: `deploy:${ws}:local:A` }), /Bitwarden is locked/);
    await assert.rejects(view.call('passwords.unlock', { password: 'wrong' }), /did not unlock/);
    await assert.rejects(agent.call('passwords.unlock', { password: 'correct horse battery' }), /only you/);
    await view.call('passwords.unlock', { password: 'correct horse battery' });
    assert.equal((await view.call('passwords.status')).bitwarden.unlocked, true);
    assert.equal(await length(`deploy:${ws}:local:A`), 'bw-secret-value-123'.length);
    await view.call('secrets.put', { name: `deploy:${ws}:local:B`, value: 'ref:bw://item-1/token' });
    assert.equal(await length(`deploy:${ws}:local:B`), 'bw-field-value-456'.length);
    await view.call('passwords.lock');
    await assert.rejects(call('deploy-fake.echo_env', { workspace: ws, secret: `deploy:${ws}:local:A` }), /Bitwarden is locked/);
  });

  it('Bitwarden Secrets Manager and 1Password', async () => {
    await view.call('secrets.put', { name: `deploy:${ws}:local:C`, value: 'ref:bws://5f2c8a1e-0000-4000-8000-000000000001' });
    await assert.rejects(call('deploy-fake.echo_env', { workspace: ws, secret: `deploy:${ws}:local:C` }), /not connected/);
    await view.call('passwords.connect', { manager: 'bws', token: '0.pretend-machine-token' });
    assert.equal(await length(`deploy:${ws}:local:C`), 'bws-secret-value-789'.length);
    await view.call('secrets.put', { name: `deploy:${ws}:local:D`, value: 'ref:op://Deploy/Maps/key' });
    assert.equal(await length(`deploy:${ws}:local:D`), 'op-secret-value-000'.length);
    assert.deepEqual(await view.call('passwords.check', { reference: 'op://Deploy/Maps/nope' }), { found: false, problem: "isn't an item" });
  });
});

/** A small CBOR writer, enough for a pretend authenticator. */
function cbor(v: any): Buffer {
  const head = (major: number, n: number) => (n < 24 ? Buffer.from([(major << 5) | n]) : n < 256 ? Buffer.from([(major << 5) | 24, n]) : Buffer.from([(major << 5) | 25, n >> 8, n & 255]));
  if (Buffer.isBuffer(v)) return Buffer.concat([head(2, v.length), v]);
  if (typeof v === 'string') return Buffer.concat([head(3, Buffer.byteLength(v)), Buffer.from(v)]);
  if (typeof v === 'number') return v >= 0 ? head(0, v) : head(1, -1 - v);
  if (v instanceof Map) return Buffer.concat([head(5, v.size), ...[...v].flatMap(([k, x]) => [cbor(k), cbor(x)])]);
  throw new Error('not written here');
}

describe('passkeys for protected actions (L4)', () => {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const jwk = publicKey.export({ format: 'jwk' }) as { x: string; y: string };
  const credId = Buffer.from('pretend-credential-1');
  let origin: string;
  let counter = 0;
  const sha = (b: Buffer | string) => createHash('sha256').update(b).digest();
  const b64 = (b: Buffer) => b.toString('base64url');

  const prove = async () => {
    const o: any = await view.call('presence.verifyBegin', { origin });
    const clientData = Buffer.from(JSON.stringify({ type: 'webauthn.get', challenge: o.challenge, origin }));
    const ad = Buffer.concat([sha(o.rpId), Buffer.from([0x05]), Buffer.from([0, 0, 0, ++counter])]);
    const sig = sign('sha256', Buffer.concat([ad, sha(clientData)]), privateKey);
    return (await view.call('presence.verifyFinish', { id: b64(credId), clientDataJSON: b64(clientData), authenticatorData: b64(ad), signature: b64(sig) })).token;
  };

  before(async () => {
    origin = `http://localhost:${new URL(d.url).port}`;
    await call('deploy.add_environment', { workspace: ws, name: 'Production', provider: 'deploy-fake' });
  });

  it('until one is set up, the name typed does', async () => {
    await assert.rejects(call('deploy.update_environment', { workspace: ws, env: 'production', protected: false }), /type its name/);
    await call('deploy.update_environment', { workspace: ws, env: 'production', protected: false, confirm: 'Production' });
    await call('deploy.update_environment', { workspace: ws, env: 'production', protected: true });
  });

  it('adds a passkey (only from Drydock’s own app, never a bare IP)', async () => {
    await assert.rejects(view.call('presence.registerBegin', { origin: 'http://evil.example' }), /Drydock’s own app/);
    await assert.rejects(view.call('presence.registerBegin', { origin: `http://127.0.0.1:${new URL(d.url).port}` }), /open Drydock at http:\/\/localhost/);
    const o: any = await view.call('presence.registerBegin', { origin });
    const cose = new Map<number, any>([[1, 2], [3, -7], [-1, 1], [-2, Buffer.from(jwk.x, 'base64url')], [-3, Buffer.from(jwk.y, 'base64url')]]);
    const ad = Buffer.concat([sha('localhost'), Buffer.from([0x45]), Buffer.alloc(4), Buffer.alloc(16), Buffer.from([0, credId.length]), credId, cbor(cose)]);
    const att = cbor(new Map<string, any>([['fmt', 'none'], ['attStmt', new Map()], ['authData', ad]]));
    const clientData = Buffer.from(JSON.stringify({ type: 'webauthn.create', challenge: o.challenge, origin }));
    assert.deepEqual(await view.call('presence.registerFinish', { clientDataJSON: b64(clientData), attestationObject: b64(att), name: 'Pretend Touch ID' }), { id: b64(credId) });
    assert.deepEqual((await view.call('presence.list')).map((p: any) => p.name), ['Pretend Touch ID']);
  });

  it('then a protected action needs it: the token alone, or the name typed, is not enough', async () => {
    await assert.rejects(call('deploy.update_environment', { workspace: ws, env: 'production', protected: false, confirm: 'Production' }), /passkey/);
    const token = await prove();
    await call('deploy.update_environment', { workspace: ws, env: 'production', protected: false }, view, { presence: token });
    // once only
    await call('deploy.update_environment', { workspace: ws, env: 'production', protected: true });
    await assert.rejects(call('deploy.update_environment', { workspace: ws, env: 'production', protected: false }, view, { presence: token }), /passkey/);
  });

  it('a forged answer is refused', async () => {
    const o: any = await view.call('presence.verifyBegin', { origin });
    const clientData = Buffer.from(JSON.stringify({ type: 'webauthn.get', challenge: o.challenge, origin }));
    const ad = Buffer.concat([sha('localhost'), Buffer.from([0x05]), Buffer.from([0, 0, 0, ++counter])]);
    const other = generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey;
    await assert.rejects(view.call('presence.verifyFinish', { id: b64(credId), clientDataJSON: b64(clientData), authenticatorData: b64(ad), signature: b64(sign('sha256', Buffer.concat([ad, sha(clientData)]), other)) }), /does not check out/);
  });
});
