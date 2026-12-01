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

describe('questions on a card', () => {
  it('the PM asks with buttons; the question waits on the user; the answer reaches the PM as the user’s message', async () => {
    await d.client.call('workspaces.send', { id: ws, text: 'ask-user' });
    const c = await card(ws, 'question');
    const data = c.card!.data as { status: string; questions: { question: string; options: string[]; multiple: boolean }[] };
    assert.equal(c.authorName, 'Punjab Garage PM');
    assert.equal(data.status, 'open');
    assert.deepEqual(data.questions.map((q) => [q.question, q.options, q.multiple]), [['Which database?', ['Postgres', 'SQLite'], false], ['Who signs off?', ['Me', 'The client'], true]]);
    await idle();
    // it waits on the user, opening the card; the PM's "asked you something" is not said twice
    const waits = (await d.client.call('workspaces.activity', { id: ws })).items.filter((i) => i.waiting === 'you');
    assert.ok(waits.some((i) => i.text === 'Punjab Garage PM asks you: Which database? (and 1 more)' && i.href === `workspaces/${ws}/chat/${c.id}`));
    assert.ok(!waits.some((i) => /asked you something/.test(i.text)));
    // only the answers it offers, one where one is asked for, and something answered
    await assert.rejects(d.client.call('home.answer', { post: c.id, answers: [{ picked: ['MySQL'] }, {}] }), /“MySQL” is not one of the answers/);
    await assert.rejects(d.client.call('home.answer', { post: c.id, answers: [{ picked: ['Postgres', 'SQLite'] }, {}] }), /pick one answer/);
    await assert.rejects(d.client.call('home.answer', { post: c.id, answers: [{}, {}] }), /answer at least one/);
    const out = await d.client.call('home.answer', { post: c.id, answers: [{ picked: ['Postgres'], text: 'Hosted for us' }, { picked: ['Me', 'The client'] }] });
    const posts = await feed(ws);
    assert.equal(posts.find((p) => p.id === out.post)?.text, 'My answers:\n1. Which database?\n   Postgres. Hosted for us\n2. Who signs off?\n   Me, The client');
    await answered(ws, /The user says:\nMy answers:\n1\. Which database\?\n {3}Postgres\. Hosted for us/);
    const after = (await feed(ws)).find((p) => p.id === c.id)!.card!.data as { status: string; reply: string };
    assert.deepEqual([after.status, after.reply], ['answered', out.post]);
    await assert.rejects(d.client.call('home.answer', { post: c.id, answers: [{ picked: ['SQLite'] }, {}] }), /answered already/);
    await idle();
    assert.ok(!(await d.client.call('workspaces.activity', { id: ws })).items.some((i) => i.href === `workspaces/${ws}/chat/${c.id}`));
  });

  it('a question answered in words instead no longer waits', async () => {
    await d.client.call('workspaces.send', { id: ws, text: 'ask-user' });
    const c = await until(async () => {
      const qs = (await feed(ws)).filter((p) => p.card?.kind === 'question');
      return qs.length === 2 ? qs[1] : null;
    }, 30_000, 'a second question');
    await idle();
    assert.ok((await d.client.call('workspaces.activity', { id: ws })).items.some((i) => i.href === `workspaces/${ws}/chat/${c.id}`));
    await d.client.call('workspaces.send', { id: ws, text: 'Postgres, and I sign off' });
    assert.ok(!(await d.client.call('workspaces.activity', { id: ws })).items.some((i) => i.href === `workspaces/${ws}/chat/${c.id}`));
    await idle();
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

describe('a vertical’s own team', () => {
  it('the PM proposes one with a team lead; added, the lead reports to the PM and the vertical’s cards sit under the team', async () => {
    await d.client.call('workspaces.send', { id: ws, text: 'vertical-team:Mobile_app' });
    const c = await until(async () => (await feed(ws)).find((p) => p.card?.kind === 'team' && (p.card.data as { vertical?: string }).vertical === 'Mobile app') ?? null, 30_000, 'the vertical team card');
    const data = c.card!.data as { team: string; members: { name: string; role: string; reportsTo: string }[] };
    assert.equal(data.team, 'Mobile app team');
    assert.deepEqual(data.members.map((m) => [m.name, m.role, m.reportsTo]), [['Wes', 'worker', 'Mo'], ['Mo', 'lead', 'Punjab Garage PM']]);
    await idle();
    await d.client.call('workspaces.decideMember', { post: c.id, add: true });
    const team = (await d.client.call('workspaces.state', { id: ws })).teams[0];
    assert.deepEqual([team.name, team.vertical], ['Mobile app team', 'Mobile app']);
    const t = await d.client.call('scopes.get', { scope: `teams/${team.id}` });
    assert.deepEqual(t.assignments.map((a) => [a.name, a.role, a.reportsTo]).sort(), [['Mo', 'lead', 'Punjab Garage PM (Punjab Garage)'], ['Wes', 'worker', 'Mo']]);
    assert.ok((await feed(ws)).some((p) => p.kind === 'line' && p.text === 'Added to the Mobile app team: Mo (team lead), Wes (worker)'));
    const app = await d.client.call('entities.save', { collection: 'cards', props: { title: 'Push notifications', workspace: ws, lane: 'backlog', vertical: 'Mobile app' } });
    assert.deepEqual((await d.client.call('scopes.get', { scope: `cards/${app.id}` })).chain.map((x) => x.scope), [`teams/${team.id}`, `workspaces/${ws}`, 'home']);
    const web = await d.client.call('entities.save', { collection: 'cards', props: { title: 'Footer', workspace: ws, lane: 'backlog', vertical: 'Web' } });
    assert.deepEqual((await d.client.call('scopes.get', { scope: `cards/${web.id}` })).chain.map((x) => x.scope), [`workspaces/${ws}`, 'home'], 'a vertical without a team of its own sits under the PM');
  });

  it('a team lead belongs to a vertical’s team, not the workspace’s', async () => {
    await d.client.call('workspaces.send', { id: ws, text: 'lead-member' });
    await answered(ws, /Proposed a lead: you are the workspace’s lead; a team lead belongs to a vertical’s team/);
    await idle();
  });
});

describe('workspaces the main agent proposes', () => {
  it('a PM proposes verticals, never workspaces', async () => {
    await d.client.call('workspaces.send', { id: ws, text: 'propose-workspace:Parts_shop' });
    await answered(ws, /Proposed a workspace: only the main agent proposes workspaces/);
    await idle();
  });

  it('the main agent puts one on a card; nothing is made until the user starts it, and its PM gets the context', async () => {
    const before = (await d.client.call('entities.list', { collection: 'workspaces', limit: 100 })).length;
    await d.client.call('home.send', { text: 'propose-workspace:Parts_shop' });
    const c = await until(async () => ((await d.client.call('home.feed', { scope: 'home' })) as Post[]).find((p) => p.card?.kind === 'new-workspace') ?? null, 30_000, 'the proposal card');
    assert.deepEqual((c.card!.data as { name: string; status: string }).status, 'proposed');
    assert.equal((await d.client.call('entities.list', { collection: 'workspaces', limit: 100 })).length, before, 'nothing made yet');
    await idle();
    const w = await d.client.call('workspaces.startProposed', { post: c.id, name: 'Parts shop', folder: { mode: 'new', path: join(box.dir, 'parts') } });
    assert.equal(w.props.startedFrom, 'The user wants to sell car parts online, UK only, from January.');
    const card = ((await d.client.call('home.feed', { scope: 'home' })) as Post[]).find((p) => p.id === c.id)!;
    assert.deepEqual((card.card!.data as { status: string; workspace: string }).status, 'started');
    const opening = await answered(w.id, /Phase: Kickoff/);
    assert.match(opening.text!, /What the user already settled[^]*sell car parts online/);
    assert.match(opening.text!, /write a first Brief from what they already settled/);
    await assert.rejects(d.client.call('workspaces.startProposed', { post: c.id, name: 'Again', folder: { mode: 'new', path: join(box.dir, 'again') } }), /started already/);
    await idle();
  });

  it('the user can turn one down', async () => {
    await d.client.call('home.send', { text: 'propose-workspace:Another_idea' });
    const c = await until(async () => ((await d.client.call('home.feed', { scope: 'home' })) as Post[]).find((p) => p.card?.kind === 'new-workspace' && (p.card.data as { name: string }).name === 'Another idea') ?? null, 30_000, 'the second proposal');
    await idle();
    await d.client.call('workspaces.declineProposed', { post: c.id });
    const after = ((await d.client.call('home.feed', { scope: 'home' })) as Post[]).find((p) => p.id === c.id)!;
    assert.equal((after.card!.data as { status: string }).status, 'declined');
  });
});
