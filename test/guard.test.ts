// The command guard and auto mode, through the fake agent asking to run
// commands in a workspace's chat: packages answer first (shellguard refuses
// any rm -rf), the guard refuses what is never right and brings what is risky
// to the user with its reason, and auto mode runs the rest without asking.
import { strict as assert } from 'node:assert';
import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import type { Post } from '@drydock/sdk';
import { Sandbox, until, type Proc } from './helpers.js';

const box = new Sandbox();
const TSX = createRequire(import.meta.url).resolve('tsx');
let d: Proc;
let ws: string;

const feed = async () => (await d.client.call('home.feed', { scope: `workspaces/${ws}`, limit: 300 })) as Post[];
const idle = () => until(async () => ((await d.client.call('entities.list', { collection: 'sessions', limit: 500 })).every((s) => ['closed', 'failed', 'ready'].includes(String(s.props.status))) ? true : null), 30_000, 'agents idle');
/** Ask the PM to run a command; what the fake agent says came back (allow, reject), or the card that asks the user. */
async function run(command: string): Promise<{ said: string } | { card: Post }> {
  const before = (await feed()).length;
  await d.client.call('workspaces.send', { id: ws, text: `run-command: ${command}` });
  return until(async () => {
    const posts = (await feed()).slice(before);
    const card = posts.find((p) => p.card?.kind === 'approval');
    if (card) return { card };
    const said = posts.find((p) => /Command: (allow|reject|cancelled)/.test(p.text ?? ''));
    return said ? { said: /Command: (\w+)/.exec(said.text!)![1] } : null;
  }, 20_000, `an answer to ${command}`);
}
const transcriptOf = async () => {
  const s = (await d.client.call('entities.list', { collection: 'sessions', limit: 500 })).filter((x) => x.props.scope === `workspaces/${ws}`).sort((a, b) => b.updatedAt - a.updatedAt)[0];
  return (await d.client.call('agents.transcript', { session: s.id, after: 0 })).entries.filter((e) => e.kind === 'permission').map((e) => e.text ?? '');
};
async function reject(card: Post) {
  const session = card.follows!.slice('sessions/'.length);
  await d.client.call('agents.permit', { session, request: (card.card!.data as { request: string }).request, optionId: 'reject' });
  await idle();
}

before(async () => {
  const bin = join(box.dir, 'bin');
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, 'claude'), `#!/bin/sh\ncase "$1" in --version) echo "2.1.314 (Claude Code)";; auth) echo '{"loggedIn":true,"authMethod":"claude.ai","apiProvider":"firstParty","subscriptionType":"max"}';; esac\n`, { mode: 0o755 });
  // keys' variables the daemon has, which its agents must not get
  Object.assign(box.env, { SSH_AUTH_SOCK: join(box.dir, 'agent.sock'), BW_SESSION: 'pretend-bw-session', OP_SESSION_me: 'x', AWS_SECRET_ACCESS_KEY: 'pretend-aws-secret' });
  Object.assign(box.env, { DRYDOCK_KEEP_MS: '600000', DRYDOCK_ACP_AGENT: JSON.stringify({ command: process.execPath, args: ['--import', TSX, join(import.meta.dirname, 'fixtures', 'fake-agent.ts')] }) });
  d = await box.start();
  box.install('shellguard');
  await d.stop();
  d = await box.start();
  await d.client.call('providers.scan');
  ws = (await d.client.call('workspaces.create', { name: 'Yard', folder: { mode: 'new', path: join(box.dir, 'yard') } })).id;
  await idle();
});
after(async () => {
  await d?.kill();
  box.cleanup();
});

describe('the command guard', () => {
  it('a package refuses first: shellguard refuses rm -rf, whatever else would allow it', async () => {
    assert.deepEqual(await run('rm -rf build'), { said: 'reject' });
    assert.ok((await transcriptOf()).some((t) => /refused \(refused by shellguard: no rm -rf/.test(t)));
    await idle();
  });

  it('refuses what is never right for an agent, and says why in the run', async () => {
    assert.deepEqual(await run('mkfs.ext4 /dev/sda1'), { said: 'reject' });
    assert.ok((await transcriptOf()).some((t) => /refused \(the command guard: it would erase a disk\)/.test(t)));
    await idle();
  });

  it('brings what is risky to the user with its reason on the card', async () => {
    const out = await run('git push --force origin main');
    assert.ok('card' in out, 'asked');
    assert.match(String((out.card.card!.data as { guard?: string }).guard), /force-pushes/);
    assert.match(out.card.summary ?? '', /command guard: it force-pushes/);
    await reject(out.card);
  });
});

describe('auto mode', () => {
  it('off: what the agent’s autonomy does not cover comes to the user', async () => {
    const out = await run('npm install left-pad');
    assert.ok('card' in out);
    await reject(out.card);
  });

  it('on: it runs without asking, the chat says so, and the run records why', async () => {
    const saved = await d.client.call('workspaces.setAuto', { id: ws, on: true });
    assert.equal(saved.props.auto, true);
    assert.ok((await feed()).some((p) => /Auto mode is on/.test(p.text ?? '')));
    assert.deepEqual(await run('npm install left-pad'), { said: 'allow' });
    assert.ok((await transcriptOf()).some((t) => /npm install left-pad: allowed \(auto mode\)/.test(t)));
    await idle();
  });

  it('on: the risky still asks, and the refused is still refused', async () => {
    const push = await run('git push --force origin main');
    assert.ok('card' in push, 'a force-push still comes to the user');
    await reject(push.card);
    assert.deepEqual(await run('dd if=/dev/zero of=/dev/disk2'), { said: 'reject' });
    await idle();
  });

  it('a workspace’s allowlist lets a named command through; nothing lets a refusal through', async () => {
    await d.client.call('workspaces.setGuardAllow', { id: ws, allow: ['git push origin main', 'dd if=/dev/zero of=/dev/disk2'] });
    assert.deepEqual(await run('git push origin main'), { said: 'allow' });
    await idle();
    assert.deepEqual(await run('dd if=/dev/zero of=/dev/disk2'), { said: 'reject' });
    await idle();
  });

  it('off again: it asks again', async () => {
    await d.client.call('workspaces.setAuto', { id: ws, on: false });
    const out = await run('npm install left-pad');
    assert.ok('card' in out);
    await reject(out.card);
  });
});

describe('keys out of an agent’s reach (docs/deploy-plan.md 11.2)', () => {
  /** What the fake agent said back to a message, by a line it starts with. */
  async function says(text: string, prefix: string): Promise<string> {
    const before = (await feed()).length;
    await d.client.call('workspaces.send', { id: ws, text });
    const post = await until(async () => (await feed()).slice(before).find((p) => (p.text ?? '').includes(prefix)), 20_000, prefix);
    await idle();
    return /: (\w+)/.exec(post.text!.slice(post.text!.indexOf(prefix)))![1];
  }

  it('its environment has no ssh-agent and no password manager session', async () => {
    assert.equal(await says('say-env: SSH_AUTH_SOCK', 'Env SSH_AUTH_SOCK'), 'unset');
    assert.equal(await says('say-env: BW_SESSION', 'Env BW_SESSION'), 'unset');
    assert.equal(await says('say-env: OP_SESSION_me', 'Env OP_SESSION_me'), 'unset');
    assert.equal(await says('say-env: AWS_SECRET_ACCESS_KEY', 'Env AWS_SECRET_ACCESS_KEY'), 'unset');
    assert.equal(await says('say-env: PATH', 'Env PATH'), 'set');
  });

  it('the keychain is refused outright, and reading Drydock’s token asks you first', async () => {
    const keychain = await run('security find-generic-password -s Drydock -a secrets-key -w');
    assert.deepEqual(keychain, { said: 'reject' });
    const token = await run('cat ~/.drydock/token');
    assert.ok('card' in token, 'it asks');
    await reject((token as { card: Post }).card);
  });
});
