// Provider keys and secrets, through the API as the shell and agents use it.
import { strict as assert } from 'node:assert';
import { chmodSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { createClient } from '@drydock/sdk';
import { Sandbox, type Proc } from './helpers.js';

const box = new Sandbox();
let d: Proc;
const KEY = 'sk-ant-api03-integration-test-9876';

/** Every file under a folder, as text. */
const everything = (dir: string): string =>
  readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => readFileSync(join(e.parentPath, e.name), 'latin1'))
    .join('\n');

before(async () => {
  d = await box.start();
  box.install('vault');
  await d.stop();
  d = await box.start();
});
after(async () => {
  await d?.kill();
  box.cleanup();
});

describe('providers and secrets over the API', () => {
  it('a provider key goes in and never comes back out', async () => {
    const saved = await d.client.call('providers.save', { name: 'anthropic', kind: 'anthropic', key: KEY });
    assert.equal(saved.keyHint, '9876');
    const { profiles, policy } = await d.client.call('providers.list');
    assert.deepEqual(profiles.map((p) => p.name), ['anthropic']);
    assert.deepEqual(policy, { providers: ['anthropic'], needed: 1, automated: true, requireTwo: false }, 'one provider is enough unless two are required');
    assert.ok(!JSON.stringify(profiles).includes(KEY));
    await assert.rejects(d.client.call('secrets.get', { name: 'provider:anthropic' }), /may not read the secret/, 'not even the owner reads a value back');
    await assert.rejects(d.client.call('secrets.set', { name: 'provider:anthropic', value: 'x' }), /providers.save/);
  });

  it('requiring two: then a second, separate provider turns on automated runs', async () => {
    assert.deepEqual(await d.client.call('providers.setPolicy', { requireTwo: true }), { providers: ['anthropic'], needed: 2, automated: false, requireTwo: true });
    await d.client.call('providers.save', { name: 'openrouter', kind: 'openrouter', key: 'sk-or-v1-0000000000' });
    assert.equal((await d.client.call('providers.list')).policy.automated, true);
    await d.client.call('providers.delete', { name: 'openrouter' });
    assert.equal((await d.client.call('providers.list')).policy.automated, false);
    assert.deepEqual((await d.client.call('providers.setPolicy', { requireTwo: false })).automated, true);
    assert.equal((await d.client.call('providers.list')).policy.requireTwo, false);
  });

  it('a signed-in agent CLI is picked up as a provider, with no key', async () => {
    const bin = join(box.dir, 'bin');
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, 'codex'), '#!/bin/sh\ncase "$1" in --version) echo "codex-cli 0.58.0";; login) echo "Logged in using ChatGPT";; esac\n', { mode: 0o755 });
    chmodSync(join(bin, 'codex'), 0o755);
    const { clis } = await d.client.call('providers.scan');
    assert.equal(clis.find((c) => c.id === 'codex')!.detail, 'ChatGPT subscription');
    const listed = await d.client.call('providers.list');
    assert.ok(listed.scannedAt);
    assert.deepEqual(listed.policy, { providers: ['anthropic', 'openai'], needed: 1, automated: true, requireTwo: false }, 'the Anthropic key and the ChatGPT subscription');
  });

  it('a package reads only the secret its capabilities name', async () => {
    await d.client.call('secrets.set', { name: 'deploy-token', value: 'tok-12345' });
    await d.client.call('secrets.set', { name: 'other', value: 'nope' });
    assert.deepEqual((await d.client.call('secrets.list')).map((s) => s.name), ['deploy-token', 'other', 'provider:anthropic']);
    assert.deepEqual((await d.client.call('tools.call', { tool: 'vault.peek', args: { name: 'deploy-token' } })).result, { length: 9 });
    await assert.rejects(d.client.call('tools.call', { tool: 'vault.peek', args: { name: 'other' } }), /may not read the secret other/);
    await assert.rejects(d.client.call('tools.call', { tool: 'vault.peek', args: { name: 'provider:anthropic' } }), /may not read the secret/);
    assert.deepEqual(((await d.client.call('packages.list')).find((p) => p.name === 'vault')!.capabilities as { secrets: string[] }).secrets, ['deploy-token'], 'shown to the user before enabling');
  });

  it('an MCP agent cannot read secrets or manage providers', async () => {
    const agent = createClient(d.url, (await d.client.call('connections.create', { name: 'agent' })).token);
    await assert.rejects(agent.call('secrets.get', { name: 'deploy-token' }), /may not read the secret/);
    await assert.rejects(agent.call('providers.list'), /owner only/);
    await assert.rejects(agent.call('secrets.list'), /owner only/);
  });

  it('no key or secret is in the library, the audit log or the daemon log; the store is encrypted', () => {
    const lib = everything(box.library);
    const logs = d.logs.join('\n');
    for (const v of [KEY, 'tok-12345']) {
      assert.ok(!lib.includes(v), `${v} in the library`);
      assert.ok(!logs.includes(v), `${v} in the daemon log`);
      assert.ok(!readFileSync(join(box.home, 'secrets.sqlite'), 'latin1').includes(v), `${v} in clear in the store`);
    }
    assert.ok(lib.includes('"method":"secrets.set"'), 'the audit log records that a secret was set');
    assert.equal(statSync(join(box.home, 'secrets.sqlite')).mode & 0o777, 0o600);
  });
});
