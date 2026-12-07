import { strict as assert } from 'node:assert';
import { createServer, type Server } from 'node:http';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import Database from 'better-sqlite3';
import { policyOf, Providers } from './providers.js';
import { Secrets } from './secrets.js';

const KEY = { DRYDOCK_SECRETS_KEY: 'ab'.repeat(32) };
const homes: string[] = [];
const home = () => {
  const h = mkdtempSync(join(tmpdir(), 'drydock-secrets-'));
  homes.push(h);
  return h;
};
after(() => homes.forEach((h) => rmSync(h, { recursive: true, force: true })));

describe('the secrets store', () => {
  it('keeps values encrypted at rest, in a file only the user can read', () => {
    const h = home();
    const s = new Secrets(h, KEY);
    s.set('deploy-token', 'sk-very-secret-value');
    assert.equal(s.get('deploy-token'), 'sk-very-secret-value');
    assert.equal(s.get('nope'), null);
    s.close();
    const file = join(h, 'secrets.sqlite');
    assert.equal(statSync(file).mode & 0o777, 0o600);
    assert.ok(!readFileSync(file).includes('very-secret'), 'the value is not on disk in clear');
    assert.deepEqual(new Secrets(h, KEY).list().map((x) => x.name), ['deploy-token'], 'survives a restart');
  });

  it('a value moved to another name, or read with another key, does not decrypt', () => {
    const h = home();
    const s = new Secrets(h, KEY);
    s.set('a', 'one');
    s.set('b', 'two');
    s.close();
    const db = new Database(join(h, 'secrets.sqlite'));
    db.exec("UPDATE secrets SET iv = (SELECT iv FROM secrets WHERE name = 'a'), tag = (SELECT tag FROM secrets WHERE name = 'a'), data = (SELECT data FROM secrets WHERE name = 'a') WHERE name = 'b'");
    db.close();
    assert.throws(() => new Secrets(h, KEY).get('b'), /cannot be decrypted/);
    assert.throws(() => new Secrets(h, { DRYDOCK_SECRETS_KEY: 'cd'.repeat(32) }).get('a'), /cannot be decrypted/);
    assert.throws(() => new Secrets(h, { DRYDOCK_SECRETS_KEY: 'short' }).get('a'), /64 hex digits/);
  });
});

describe('provider profiles', () => {
  it('keep the key in the secrets store, never in the profile file', () => {
    const h = home();
    const secrets = new Secrets(h, KEY);
    const p = new Providers(h, secrets);
    const saved = p.save({ name: 'anthropic', kind: 'anthropic', baseUrl: null, key: 'sk-ant-abcdefgh1234' });
    assert.equal(saved.keyHint, '1234');
    assert.ok(!readFileSync(join(h, 'providers.json'), 'utf8').includes('abcdefgh'));
    assert.equal(statSync(join(h, 'providers.json')).mode & 0o777, 0o600);
    assert.equal(secrets.get('provider:anthropic'), 'sk-ant-abcdefgh1234');
    assert.equal(p.save({ name: 'anthropic', kind: 'anthropic', baseUrl: null }).keyHint, '1234', 'saving without a key keeps it');
    assert.throws(() => p.save({ name: 'openai', kind: 'openai', baseUrl: null }), /needs an API key/);
    assert.throws(() => p.save({ name: 'local', kind: 'compatible', baseUrl: null }), /needs its URL/);
    assert.throws(() => p.save({ name: 'x', kind: 'openai', baseUrl: 'http://x', key: 'k'.repeat(10) }), /fixed URL/);
    assert.equal(p.save({ name: 'ollama', kind: 'compatible', baseUrl: 'http://127.0.0.1:11434/v1' }).keyHint, null, 'a local model needs no key');
    assert.ok(p.delete('anthropic'));
    assert.equal(secrets.get('provider:anthropic'), null, 'removing a provider removes its key');
  });

  it('the two-provider rule counts vendors, not profiles: one OpenRouter key is one provider', () => {
    const at = (kind: any, baseUrl: string | null = null) => ({ name: kind, kind, baseUrl, keyHint: null, createdAt: '' });
    // when two are required (requireTwo); otherwise one is enough, and none is not
    assert.equal(policyOf([at('openrouter')], [], true).automated, false);
    assert.equal(policyOf([at('compatible', 'http://127.0.0.1:11434/v1'), at('compatible', 'http://127.0.0.1:1234/v1')], [], true).automated, false, 'two ports on one host');
    assert.deepEqual(policyOf([at('anthropic'), at('openrouter')], [], true), { providers: ['anthropic', 'openrouter'], needed: 2, automated: true, requireTwo: true });
    assert.deepEqual(policyOf([at('openrouter')]), { providers: ['openrouter'], needed: 1, automated: true, requireTwo: false });
    assert.equal(policyOf([]).automated, false, 'no provider at all');
  });

  it('check asks the provider with the stored key, and says when it is refused', async () => {
    const seen: (string | undefined)[] = [];
    const server: Server = createServer((req, res) => {
      seen.push(req.headers.authorization);
      if (req.headers.authorization !== 'Bearer good-key-1234') return void res.writeHead(401).end();
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ data: [{ id: 'm1' }, { id: 'm2' }] }));
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/v1`;
    try {
      const p = new Providers(home(), new Secrets(home(), KEY));
      p.save({ name: 'gw', kind: 'compatible', baseUrl: url, key: 'good-key-1234' });
      assert.deepEqual(await p.check('gw'), { ok: true, message: 'the key works: 2 models', models: 2 });
      p.save({ name: 'gw', kind: 'compatible', baseUrl: url, key: 'bad-key-0000' });
      const bad = await p.check('gw');
      assert.equal(bad.ok, false);
      assert.match(bad.message, /refused the key \(HTTP 401\)/);
      assert.doesNotMatch(bad.message, /bad-key/);
      assert.deepEqual(seen, ['Bearer good-key-1234', 'Bearer bad-key-0000']);
    } finally {
      server.close();
    }
  });
});

describe('the secrets key from a file (a Docker secret)', () => {
  it('reads 64 hex digits from DRYDOCK_SECRETS_KEY_FILE, and refuses anything else', async () => {
    const { keychainKey } = await import('./secrets.js');
    const { mkdtempSync, writeFileSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const dir = mkdtempSync(join(tmpdir(), 'drydock-key-'));
    writeFileSync(join(dir, 'key'), `${'ab'.repeat(32)}\n`);
    assert.equal(keychainKey({ DRYDOCK_SECRETS_KEY_FILE: join(dir, 'key') }, false)!.toString('hex'), 'ab'.repeat(32));
    writeFileSync(join(dir, 'bad'), 'not a key');
    assert.throws(() => keychainKey({ DRYDOCK_SECRETS_KEY_FILE: join(dir, 'bad') }, false), /64 hex digits/);
  });
});

describe('agents never get the keys’ variables', () => {
  it('keeps only what tools need, then the launch’s own', async () => {
    const { agentEnv } = await import('./agents.js');
    const env = {
      PATH: '/bin',
      HOME: '/u',
      LC_ALL: 'C',
      JAVA_HOME: '/jdk',
      FLUTTER_ROOT: '/flutter',
      SSH_AUTH_SOCK: '/tmp/agent',
      BW_SESSION: 's',
      BWS_ACCESS_TOKEN: 't',
      OP_SESSION_my: 'x',
      OP_SERVICE_ACCOUNT_TOKEN: 'o',
      DRYDOCK_SECRETS_KEY: 'k',
      DRYDOCK_TOKEN: 'd',
      AWS_ACCESS_KEY_ID: 'a',
      AWS_SECRET_ACCESS_KEY: 'b',
      GITHUB_TOKEN: 'g',
      DATABASE_URL: 'postgres://u:p@h/db',
      ANTHROPIC_API_KEY: 'from-shell',
    };
    assert.deepEqual(agentEnv(env), { PATH: '/bin', HOME: '/u', LC_ALL: 'C', JAVA_HOME: '/jdk', FLUTTER_ROOT: '/flutter' });
    assert.deepEqual(agentEnv(env, { ANTHROPIC_API_KEY: 'profile', HOME: null }), { PATH: '/bin', LC_ALL: 'C', JAVA_HOME: '/jdk', FLUTTER_ROOT: '/flutter', ANTHROPIC_API_KEY: 'profile' });
  });
});
