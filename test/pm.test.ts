// A workspace's PM (W2, W3): made with each workspace as its lead; it opens
// Kickoff (a new folder) or Discovery (a folder with work in it) in the
// workspace's thread; the user talks to it there; it writes the Brief and asks
// for its approval, which ends the first phase; then it proposes the team,
// whom the user adds one by one, all at once, or turns down. Against the fake
// agent.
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

const feed = async (id: string) => (await d.client.call('home.feed', { scope: `workspaces/${id}`, limit: 200 })) as Post[];
const card = (id: string, kind: string) => until(async () => (await feed(id)).find((p) => p.card?.kind === kind) ?? null, 30_000, `a ${kind} card`);
const answered = (id: string, re: RegExp) => until(async () => (await feed(id)).find((p) => p.author.startsWith('agent:') && re.test(p.text ?? '')) ?? null, 30_000, `an answer matching ${re}`);
const idle = () => until(async () => ((await d.client.call('entities.list', { collection: 'sessions', limit: 500 })).every((s) => ['closed', 'failed', 'ready'].includes(String(s.props.status))) ? true : null), 30_000, 'agents idle');

before(async () => {
  const bin = join(box.dir, 'bin');
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, 'claude'), `#!/bin/sh\ncase "$1" in --version) echo "2.1.314 (Claude Code)";; auth) echo '{"loggedIn":true,"authMethod":"claude.ai","apiProvider":"firstParty","subscriptionType":"max"}';; esac\n`, { mode: 0o755 });
  Object.assign(box.env, { DRYDOCK_WAKE_MS: '300', DRYDOCK_ACP_AGENT: JSON.stringify({ command: process.execPath, args: ['--import', TSX, join(import.meta.dirname, 'fixtures', 'fake-agent.ts')] }) });
  d = await box.start();
  await d.client.call('providers.scan');
  await d.client.call('providers.save', { name: 'openai', kind: 'openai', key: 'sk-test-0000000000' });
});
after(async () => {
  await d?.kill();
  box.cleanup();
});

describe('Kickoff', () => {
  it('a new workspace gets its PM as its lead, who opens Kickoff in the workspace’s thread', async () => {
    const w = await d.client.call('workspaces.create', { name: 'Punjab Garage', description: 'Bookings for a garage', folder: { mode: 'new', path: join(box.dir, 'garage') } });
    ws = w.id;
    assert.equal(w.props.phase, 'kickoff');
    const state = await d.client.call('workspaces.state', { id: ws });
    assert.equal(state.pm?.name, 'Punjab Garage PM');
    const team = await d.client.call('scopes.get', { scope: `workspaces/${ws}` });
    assert.deepEqual(team.assignments.map((a) => [a.name, a.role, a.reportsTo]), [['Punjab Garage PM', 'lead', 'Drydock (Home)']]);
    const opening = await answered(ws, /Phase: Kickoff/);
    assert.equal(opening.authorName, 'Punjab Garage PM');
    assert.match(opening.text!, /cwd=.*garage/, 'it works in the workspace’s folder');
    assert.match(opening.text!, /Start the Kickoff/);
    await idle();
  });

  it('the user talks to the PM in the workspace; it writes the Brief', async () => {
    await d.client.call('workspaces.send', { id: ws, text: 'brief:Online_bookings_for_MOTs' });
    await answered(ws, /Brief: written/);
    assert.match((await d.client.call('workspaces.state', { id: ws })).brief, /## Goal\nOnline bookings for MOTs/);
    await idle();
  });

  it('only the PM writes the Brief through its tools', async () => {
    const other = (await d.client.call('profiles.save', { name: 'Outsider', soul: 'Not the PM.', autonomy: 'ask' })).id;
    await d.client.call('workspaces.send', { id: ws, to: 'Outsider', text: 'brief:Sneaky' });
    await answered(ws, /Brief: only a workspace’s PM does this/);
    await d.client.call('profiles.delete', { id: other });
    await idle();
  });

  it('the Brief’s approval ends Kickoff, and the PM is told to propose the team', async () => {
    await d.client.call('workspaces.send', { id: ws, text: 'submit-brief' });
    const c = await card(ws, 'brief');
    assert.equal(c.authorName, 'Punjab Garage PM');
    await idle();
    const state = await d.client.call('workspaces.approveBrief', { id: ws });
    assert.equal(state.phase, 'active');
    assert.ok((await feed(ws)).some((p) => p.kind === 'line' && p.text === 'Approved the Brief'));
    await answered(ws, /The user approved the Brief/);
    await idle();
  });
});

describe('the team', () => {
  let post: string;

  it('the PM proposes members on one card, each with whom it reports to (a worker to the senior before a reviewer)', async () => {
    await d.client.call('workspaces.send', { id: ws, text: 'propose-team' });
    const c = await card(ws, 'team');
    post = c.id;
    const members = (c.card!.data as { members: { name: string; role: string; reportsTo: string; status: string }[] }).members;
    assert.deepEqual(members.map((m) => [m.name, m.role, m.reportsTo, m.status]), [
      ['Cy', 'reviewer', 'Punjab Garage PM', 'proposed'],
      ['Ana', 'senior', 'Punjab Garage PM', 'proposed'],
      ['Ben', 'worker', 'Ana', 'proposed'],
      ['Dee', 'worker', 'Ana', 'proposed'],
    ]);
    await idle();
  });

  it('one member is added, one turned down, then Add all adds the rest', async () => {
    let out = await d.client.call('workspaces.decideMember', { post, index: 1, add: true });
    assert.equal(out.members[1].status, 'added');
    out = await d.client.call('workspaces.decideMember', { post, index: 3, add: false });
    assert.equal(out.members[3].status, 'declined');
    out = await d.client.call('workspaces.decideMember', { post, add: true });
    assert.deepEqual(out.members.map((m) => m.status), ['added', 'added', 'added', 'declined']);
    const team = await d.client.call('scopes.get', { scope: `workspaces/${ws}` });
    assert.deepEqual(team.assignments.map((a) => [a.name, a.role, a.reportsTo]).sort(), [
      ['Ana', 'senior', 'Punjab Garage PM'],
      ['Ben', 'worker', 'Ana'],
      ['Cy', 'reviewer', 'Punjab Garage PM'],
      ['Punjab Garage PM', 'lead', 'Drydock (Home)'],
    ]);
    assert.ok((await d.client.call('entities.list', { collection: 'agent_profiles', limit: 100 })).some((p) => p.props.name === 'Ana'), 'Ana is an agent now');
    assert.ok((await feed(ws)).some((p) => p.kind === 'line' && p.text === 'Added to the team: Ana (senior)'));
  });
});

describe('Discovery', () => {
  it('a folder with work in it is discovered first', async () => {
    const folder = join(box.dir, 'app');
    mkdirSync(folder);
    writeFileSync(join(folder, 'README.md'), '# App\n');
    const w = await d.client.call('workspaces.create', { name: 'App', folder: { mode: 'existing', path: folder } });
    assert.equal(w.props.phase, 'discovery');
    const opening = await answered(w.id, /Phase: Discovery/);
    assert.match(opening.text!, /Start Discovery now/);
    await idle();
  });

  it('a workspace can be made without a PM', async () => {
    const w = await d.client.call('workspaces.create', { name: 'Quiet', pm: false });
    assert.equal((await d.client.call('workspaces.state', { id: w.id })).pm, null);
  });
});

describe('verticals', () => {
  it('the PM proposes one; approved, it is the workspace’s; a card belongs to one', async () => {
    await d.client.call('packages.enable', { name: (await d.client.call('packages.install', { source: 'bundled:board' })).name });
    await d.client.call('workspaces.send', { id: ws, text: 'propose-vertical:Mobile_app' });
    const c = await card(ws, 'vertical');
    assert.deepEqual((c.card!.data as { name: string; status: string }).name, 'Mobile app');
    await idle();
    assert.deepEqual(await d.client.call('workspaces.decideVertical', { post: c.id, add: true }), { verticals: ['Mobile app'] });
    assert.ok((await feed(ws)).some((p) => p.kind === 'line' && p.text === 'Added the vertical Mobile app'));
    await d.client.call('workspaces.send', { id: ws, text: 'propose-vertical:mobile_APP' });
    await answered(ws, /Proposed a vertical: mobile APP is a vertical already/);
    await idle();

    assert.deepEqual(await d.client.call('workspaces.setVerticals', { id: ws, verticals: ['Web', 'Mobile app', 'web', ' API '] }), { verticals: ['Web', 'Mobile app', 'API'] });
    const app = await d.client.call('entities.save', { collection: 'cards', props: { title: 'Login screen', workspace: ws, lane: 'backlog', vertical: 'Mobile app' } });
    await d.client.call('entities.save', { collection: 'cards', props: { title: 'Landing page', workspace: ws, lane: 'backlog', vertical: 'Web' } });
    const mobile = await d.client.call('entities.query', { collection: 'cards', where: { workspace: ws, vertical: 'Mobile app' } });
    assert.deepEqual(mobile.map((x) => x.id), [app.id]);
  });
});
