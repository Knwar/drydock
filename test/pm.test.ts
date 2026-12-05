// A workspace's PM (W2, W3): made with each workspace as its lead; it opens
// Kickoff (a new folder) or Discovery (a folder with work in it) in the
// workspace's thread; the user talks to it there; it writes the Brief and asks
// for its approval, which ends the first phase; then it proposes the team,
// whom the user adds one by one, all at once, or turns down. Against the fake
// agent.
import { strict as assert } from 'node:assert';
import { createRequire } from 'node:module';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import type { Entity, Post } from '@drydock/sdk';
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
    assert.deepEqual(state.starter, { brief: false, team: false, spec: null, card: null }, 'the starter list, with Tech spec and Board off');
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
    assert.deepEqual(state.starter, { brief: true, team: false, spec: null, card: null });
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
    // each with a level from its role: a reviewer or a senior high, a worker moderate
    assert.deepEqual((members as { level?: string }[]).map((m) => m.level), ['high', 'high', 'moderate', 'moderate']);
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
    const agents = await d.client.call('entities.list', { collection: 'agent_profiles', limit: 100 });
    assert.deepEqual(['Ana', 'Ben', 'Punjab Garage PM'].map((n) => agents.find((p) => p.props.name === n)?.props.level), ['high', 'moderate', 'moderate'], 'Ana is an agent now, at its level');
    assert.ok((await feed(ws)).some((p) => p.kind === 'line' && p.text === 'Added to the team: Ana (senior)'));
    assert.equal((await d.client.call('workspaces.state', { id: ws })).starter, null, 'with Board off, the starter list retires once every step is done');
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

  it('asking the user never needs their permission', async () => {
    await d.client.call('workspaces.send', { id: ws, text: 'use-tool: mcp__drydock__ask_user' });
    await answered(ws, /Tool: allow/);
    await idle();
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

describe('agents shared across workspaces', () => {
  let bakery: string;
  let architect: string;
  const profiles = async () => (await d.client.call('entities.list', { collection: 'agent_profiles', limit: 500 })) as Entity[];

  it('a member is named for its role, without the workspace’s name', async () => {
    bakery = (await d.client.call('workspaces.create', { name: 'Bakery', folder: { mode: 'new', path: join(box.dir, 'bakery') } })).id;
    await idle();
    await d.client.call('workspaces.send', { id: bakery, text: 'propose-member:Bakery_architect:senior' });
    const c = await card(bakery, 'team');
    assert.deepEqual((c.card!.data as { members: { name: string }[] }).members.map((m) => m.name), ['Architect']);
    await idle();
    architect = (await d.client.call('workspaces.decideMember', { post: c.id, add: true })).members[0].agent!;
    assert.deepEqual([(await profiles()).find((p) => p.id === architect)?.props.name, (await profiles()).find((p) => p.id === architect)?.props.level], ['Architect', 'high']);
  });

  it('the agent of a role is reused by another workspace, not made again', async () => {
    const before = (await profiles()).length;
    await d.client.call('workspaces.send', { id: ws, text: 'propose-member:Punjab_Garage_Architect:senior' });
    const c = await until(async () => (await feed(ws)).find((p) => p.card?.kind === 'team' && (p.card.data as { members: { name: string }[] }).members[0].name === 'Architect') ?? null, 30_000, 'the architect card');
    await idle();
    assert.equal((await d.client.call('workspaces.decideMember', { post: c.id, add: true })).members[0].agent, architect);
    // the fake PM proposes the same names (Cy, Ana, Ben, Dee) again: those it has are reused, Dee (turned down before) is made
    await d.client.call('workspaces.send', { id: bakery, text: 'propose-team' });
    const t = await until(async () => (await feed(bakery)).find((p) => p.card?.kind === 'team' && (p.card.data as { members: unknown[] }).members.length === 4) ?? null, 30_000, 'the bakery team card');
    await idle();
    await d.client.call('workspaces.decideMember', { post: t.id, add: true });
    const all = await profiles();
    assert.equal(all.length, before + 1, 'only Dee is new');
    assert.ok(!all.some((p) => /\d$/.test(String(p.props.name))), 'no "Ana 2"');
    const ana = all.find((p) => p.props.name === 'Ana')!.id;
    for (const w of [ws, bakery]) {
      const team = await d.client.call('scopes.get', { scope: `workspaces/${w}` });
      assert.ok(team.assignments.some((a) => a.name === 'Architect' && a.role === 'senior'));
      assert.ok(team.assignments.some((a) => a.profile === ana));
    }
    const page = await d.client.call('profiles.get', { id: architect });
    assert.deepEqual(page.workspaces.map((w) => w.name).sort(), ['Bakery', 'Punjab Garage']);
  });

  it('removing one workspace keeps the agents it shares; its PM goes', async () => {
    const pm = (await d.client.call('workspaces.state', { id: bakery })).pm!.id;
    await d.client.call('workspaces.archive', { id: bakery });
    await d.client.call('workspaces.remove', { id: bakery });
    const all = await profiles();
    assert.ok(all.some((p) => p.id === architect), 'the shared architect stays');
    assert.ok(!all.some((p) => p.id === pm), 'the Bakery PM goes');
    assert.ok((await d.client.call('scopes.get', { scope: `workspaces/${ws}` })).assignments.some((a) => a.profile === architect));
    assert.deepEqual((await d.client.call('profiles.get', { id: architect })).workspaces.map((w) => w.name), ['Punjab Garage']);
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

describe('agents of one role made one (each workspace had its own before)', () => {
  let alpha: string;
  let beta: string;
  let alphaDev: string;
  let betaDev: string;
  let alphaRev: string;
  let gamma: string;
  let session: string;
  const note = async (id: string) => (await d.client.call('entities.get', { collection: 'notes', id }))?.body ?? null;
  const write = (id: string, body: string) => d.client.call('entities.save', { collection: 'notes', id, props: {}, body });
  const profiles = async () => (await d.client.call('entities.list', { collection: 'agent_profiles', limit: 500 })) as Entity[];
  const merges = (id: string) => {
    const dir = join(box.library, '.drydock', 'agents', id, 'merges');
    return existsSync(dir) ? readdirSync(dir).length : 0;
  };

  it('on start, agents of one role on different workspaces become one, named for the role', async () => {
    alpha = (await d.client.call('workspaces.create', { name: 'Alpha', pm: false })).id;
    beta = (await d.client.call('workspaces.create', { name: 'Beta', pm: false })).id;
    alphaDev = (await d.client.call('profiles.save', { name: 'Alpha developer', soul: 'Builds Alpha.' })).id;
    betaDev = (await d.client.call('profiles.save', { name: 'Beta Developer', soul: 'Builds Beta, a Vue app.' })).id;
    alphaRev = (await d.client.call('profiles.save', { name: 'Alpha Reviewer', soul: 'Reviews Alpha.' })).id;
    gamma = (await d.client.call('profiles.save', { name: 'Gamma tester', soul: 'Made by hand, on no team.' })).id;
    await d.client.call('scopes.assign', { scope: `workspaces/${alpha}`, profile: alphaDev, role: 'worker' });
    await d.client.call('scopes.assign', { scope: `workspaces/${beta}`, profile: betaDev, role: 'senior' });
    await d.client.call('scopes.assign', { scope: `workspaces/${alpha}`, profile: alphaRev, role: 'reviewer' });
    await write('Agents/Alpha developer/Learnings', '# Learnings\n\n- When tests fail, read the error first.\n- Keep commits small. #pinned\n');
    await write('Agents/Beta Developer/Learnings', '# Learnings\n\n- When tests fail, read the error first.\n- Run the linter before submitting.\n');
    await write('Agents/Alpha developer/Memory', '# Memory\n\n- Alpha is a Rails app.\n');
    await write('Agents/Beta Developer/Memory', '# Memory\n\n- Beta is a Vue app.\n');
    session = (await d.client.call('agents.run', { prompt: 'remember: Deploys happen on Fridays', profile: betaDev })).session;
    await until(async () => ((await d.client.call('entities.query', { collection: 'agent_proposals', where: { profile: betaDev } })).length ? true : null), 30_000, 'the proposal');
    await d.client.call('agents.close', { session });
    await idle();

    await d.stop();
    d = await box.start();

    const all = await profiles();
    assert.equal(all.find((p) => p.id === alphaDev)?.props.name, 'Developer', 'the oldest is kept, named for the role');
    assert.ok(!all.some((p) => p.id === betaDev), 'the other goes');
    assert.equal(all.find((p) => p.id === alphaRev)?.props.name, 'Reviewer', 'one of a role alone is named for it too');
    assert.equal(all.find((p) => p.id === gamma)?.props.name, 'Gamma tester', 'one the user made, on no team, is not touched');
    for (const w of [alpha, beta]) assert.ok((await d.client.call('scopes.get', { scope: `workspaces/${w}` })).assignments.some((a) => a.profile === alphaDev && a.name === 'Developer'));
    assert.equal(await note('Agents/Alpha developer/Learnings'), '# Learnings\n\n- When tests fail, read the error first.\n- Keep commits small. #pinned\n- Run the linter before submitting.\n', 'learnings combined, duplicates dropped');
    const page = await d.client.call('profiles.get', { id: alphaDev });
    assert.equal(page.soul, 'Builds Alpha.');
    assert.deepEqual(page.memory, [], 'what each knew of its workspace is no longer shared');
    assert.deepEqual(page.workspaces.map((w) => [w.name, w.roles, w.memory.map((m) => m.text)]).sort(), [['Alpha', ['worker'], ['Alpha is a Rails app.']], ['Beta', ['senior'], ['Beta is a Vue app.']]]);
    assert.match((await note('Agents/Beta Developer/SOUL'))!, /a Vue app/, 'the other’s notes stay in the vault');
    assert.equal(merges(alphaDev), 1, 'what each was is kept');
    // its sessions and what it proposed are the shared agent's
    assert.equal((await d.client.call('entities.get', { collection: 'sessions', id: session }))!.props.profile, alphaDev);
    const [pr] = await d.client.call('entities.query', { collection: 'agent_proposals', where: { profile: alphaDev, status: 'proposed' } });
    await d.client.call('profiles.decide', { proposal: pr.id, approve: true });
    assert.deepEqual((await d.client.call('profiles.get', { id: alphaDev })).memory.map((m) => m.text), ['Deploys happen on Fridays']);
  });

  it('runs again on the next start, and finds nothing to do', async () => {
    const before = (await profiles()).map((p) => `${p.id} ${p.props.name}`).sort();
    const learnings = await note('Agents/Alpha developer/Learnings');
    await d.stop();
    d = await box.start();
    assert.deepEqual((await profiles()).map((p) => `${p.id} ${p.props.name}`).sort(), before);
    assert.equal(await note('Agents/Alpha developer/Learnings'), learnings);
    assert.equal(merges(alphaDev), 1);
    assert.deepEqual((await d.client.call('profiles.get', { id: alphaDev })).workspaces.map((w) => w.memory.length), [1, 1]);
  });
});

describe('agents get a level (before 4 Dec 2026 they had none)', () => {
  const profiles = async () => (await d.client.call('entities.list', { collection: 'agent_profiles', limit: 500 })) as Entity[];
  const named = async (name: string) => (await profiles()).find((p) => p.props.name === name)!;
  // a record's file: in the library, or (a workspace's) under its folder's .drydock/
  const fileOf = (e: Entity) => {
    if (!e.path.startsWith('@')) return join(box.library, e.path);
    const dir = join(box.dir, 'garage', '.drydock');
    return join(dir, readdirSync(dir, { recursive: true }).map(String).find((f) => f.endsWith(`${e.id}.json`))!);
  };
  const edit = (e: Entity, fn: (props: Record<string, any>) => void) => {
    const file = fileOf(e);
    const props = JSON.parse(readFileSync(file, 'utf8'));
    fn(props);
    writeFileSync(file, JSON.stringify(props, null, 2) + '\n');
  };

  it('on start: by role; one the PM made runs by level, one the user set keeps its engine and model', async () => {
    await idle();
    const [ben, ana, pm] = [await named('Ben'), await named('Ana'), await named('Punjab Garage PM')];
    const hand = await d.client.call('profiles.save', { name: 'Hand picked', soul: 'Set up by the user.', engine: 'claude:cli', model: 'fast' });
    const post = (await feed(ws)).find((p) => p.card?.kind === 'team' && (p.card.data as { members: { name: string }[] }).members.some((m) => m.name === 'Ben'))!;
    const postEntity = (await d.client.call('entities.get', { collection: 'posts', id: post.id }))!;
    await d.stop();
    // as an agent was before levels: the PM proposed Ben's engine and model; the user changed Ana's after
    edit(postEntity, (p) => Object.assign(p.card.data.members.find((m: { name: string }) => m.name === 'Ben'), { engine: 'claude:cli', model: 'fast' }));
    edit(ben, (p) => (delete p.level, Object.assign(p, { engine: 'claude:cli', model: 'fast' })));
    edit(ana, (p) => (delete p.level, Object.assign(p, { engine: 'claude:cli', model: 'fast' })));
    for (const e of [pm, hand]) edit(e, (p) => delete p.level);
    d = await box.start();
    const after = await profiles();
    const of = (id: string) => after.find((p) => p.id === id)!.props;
    assert.deepEqual([of(ben.id).level, of(ben.id).engine, of(ben.id).model], ['moderate', undefined, undefined], 'the PM’s choice gives way to its level');
    assert.deepEqual([of(ana.id).level, of(ana.id).engine, of(ana.id).model], ['high', 'claude:cli', 'fast'], 'the user’s choice is its override');
    assert.deepEqual([of(hand.id).level, of(hand.id).engine, of(hand.id).model], ['moderate', 'claude:cli', 'fast']);
    assert.equal(of(pm.id).level, 'moderate');
  });

  it('runs again on the next start, and finds nothing to do', async () => {
    const ben = await named('Ben');
    // the user names Ben's engine and model again: they are theirs now
    await d.client.call('profiles.save', { id: ben.id, name: 'Ben', soul: 'Writes the forms and their tests.', engine: 'claude:cli', model: 'fast' });
    const before = (await profiles()).map((p) => JSON.stringify([p.id, p.props])).sort();
    await d.stop();
    d = await box.start();
    assert.deepEqual((await profiles()).map((p) => JSON.stringify([p.id, p.props])).sort(), before);
  });
});
