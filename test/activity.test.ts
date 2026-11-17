// A workspace's live panel (workspaces.activity): what waits on the user, who
// is at work and on what. A run cut off mid-turn, by Drydock stopping (asked
// to, or killed), is failed, said in its thread, and can be run again once.
// Against the fake agent.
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

const feed = async () => (await d.client.call('home.feed', { scope: `workspaces/${ws}`, limit: 200 })) as Post[];
const idle = () => until(async () => ((await d.client.call('entities.list', { collection: 'sessions', limit: 500 })).every((s) => ['closed', 'failed', 'ready'].includes(String(s.props.status))) ? true : null), 30_000, 'agents idle');

before(async () => {
  const bin = join(box.dir, 'bin');
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, 'claude'), `#!/bin/sh\ncase "$1" in --version) echo "2.1.314 (Claude Code)";; auth) echo '{"loggedIn":true,"authMethod":"claude.ai","apiProvider":"firstParty","subscriptionType":"max"}';; esac\n`, { mode: 0o755 });
  Object.assign(box.env, { DRYDOCK_WAKE_MS: '300', DRYDOCK_ACP_AGENT: JSON.stringify({ command: process.execPath, args: ['--import', TSX, join(import.meta.dirname, 'fixtures', 'fake-agent.ts')] }) });
  d = await box.start();
  await d.client.call('providers.scan');
});
after(async () => {
  await d?.kill();
  box.cleanup();
});

describe('the live panel', () => {
  it('in Kickoff, the user is waited on to answer the PM', async () => {
    ws = (await d.client.call('workspaces.create', { name: 'Garage', folder: { mode: 'new', path: join(box.dir, 'garage') } })).id;
    await idle();
    const a = await d.client.call('workspaces.activity', { id: ws });
    assert.deepEqual(a.working, []);
    assert.deepEqual(a.items.map((i) => [i.waiting, i.source, i.stalled]), [['you', 'core', false]]);
    assert.match(a.items[0].text, /^Kickoff: answer Garage PM in Chat/);
    assert.equal(a.recent[0].agent, 'Garage PM', 'the opening run just ended');
  });

  it('a run at work is listed with what it is doing', async () => {
    await d.client.call('workspaces.send', { id: ws, text: 'slow' });
    const run = await until(async () => (await d.client.call('workspaces.activity', { id: ws })).working[0] ?? null, 15_000, 'a run at work');
    assert.equal(run.agent, 'Garage PM');
    assert.equal(run.where, 'Chat');
    assert.ok(run.started);
    assert.ok(run.doing, 'its last step');
  });
});

describe('a run cut off', () => {
  let first: string;

  it('Drydock stopping mid-turn fails it, says so in its thread, and offers to run it again', async () => {
    first = (await d.client.call('workspaces.activity', { id: ws })).working[0].session;
    await d.stop();
    d = await box.start();
    const s = await d.client.call('entities.get', { collection: 'sessions', id: first });
    assert.equal(s?.props.status, 'failed');
    assert.equal(s?.props.interrupted, true);
    assert.equal(s?.props.error, 'Drydock stopped while it was working');
    const stopped = (await feed()).find((p) => p.card?.kind === 'stopped');
    assert.ok(stopped, 'a stopped card in the workspace’s thread');
    assert.equal((stopped.card!.data as { session: string }).session, first);
    const a = await d.client.call('workspaces.activity', { id: ws });
    assert.equal(a.recent.find((r) => r.session === first)?.retry, true);
  });

  it('it is run again once, with the same prompt; a kill is caught when Drydock starts again', async () => {
    const again = (await d.client.call('agents.retry', { session: first })).session;
    await until(async () => ((await d.client.call('workspaces.activity', { id: ws })).working.some((r) => r.session === again) ? true : null), 15_000, 'the run again at work');
    await assert.rejects(d.client.call('agents.retry', { session: first }), /run again already/);
    const t = await d.client.call('agents.transcript', { session: again, after: 0 });
    assert.match(String(t.entries.find((e) => e.kind === 'user')?.text), /The user says:\nslow/);
    await d.kill();
    d = await box.start();
    const s = await d.client.call('entities.get', { collection: 'sessions', id: again });
    assert.deepEqual([s?.props.status, s?.props.interrupted], ['failed', true]);
    assert.equal((await feed()).filter((p) => p.card?.kind === 'stopped').length, 2, 'said at start');
    await idle();
  });
});
