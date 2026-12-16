// The Plan package: the PM plans work as phases of sized cards; the user
// approves the outline; the first phases start at once and later ones become
// ready as what they wait for is done (in parallel when nothing is between
// them); sizes are capped by Settings › Planning or a workspace's own; a card
// is split into parts; Board moves cards as their held changes go. Against the
// fake agent.
import { strict as assert } from 'node:assert';
import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import type { Entity, Post } from '@drydock/sdk';
import { Sandbox, until, type Proc } from './helpers.js';

const box = new Sandbox();
const TSX = createRequire(import.meta.url).resolve('tsx');
let d: Proc;
let ws: string;

const feed = async () => (await d.client.call('home.feed', { scope: `workspaces/${ws}`, limit: 300 })) as Post[];
const answered = (re: RegExp) => until(async () => (await feed()).find((p) => p.author.startsWith('agent:') && re.test(p.text ?? '')) ?? null, 30_000, `an answer matching ${re}`);
const idle = () => until(async () => ((await d.client.call('entities.list', { collection: 'sessions', limit: 500 })).every((s) => ['closed', 'failed', 'ready'].includes(String(s.props.status))) ? true : null), 30_000, 'agents idle');
const tool = async (t: string, args: object) => (await d.client.call('tools.call', { tool: `plan.${t}`, args })).result as any;
const phases = async () => ((await d.client.call('entities.query', { collection: 'phases', where: { workspace: ws } })) as Entity[]).sort((a, b) => Number(a.props.order) - Number(b.props.order));
const cardsOf = async (phase: string) => (await d.client.call('entities.query', { collection: 'cards', where: { phase } })) as Entity[];
const finish = async (cards: Entity[]) => {
  for (const c of cards) await d.client.call('entities.save', { collection: 'cards', id: c.id, props: { ...c.props, lane: 'done' } });
};
const status = async () => Object.fromEntries((await phases()).map((p) => [p.props.key, p.props.status]));

before(async () => {
  const bin = join(box.dir, 'bin');
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, 'claude'), `#!/bin/sh\ncase "$1" in --version) echo "2.1.314 (Claude Code)";; auth) echo '{"loggedIn":true,"authMethod":"claude.ai","apiProvider":"firstParty","subscriptionType":"max"}';; esac\n`, { mode: 0o755 });
  Object.assign(box.env, { DRYDOCK_WAKE_MS: '300', DRYDOCK_ACP_AGENT: JSON.stringify({ command: process.execPath, args: ['--import', TSX, join(import.meta.dirname, 'fixtures', 'fake-agent.ts')] }) });
  d = await box.start();
  await d.client.call('providers.scan');
  await d.client.call('providers.save', { name: 'openai', kind: 'openai', key: 'sk-test-0000000000' });
  for (const source of ['bundled:board', 'bundled:plan']) await d.client.call('packages.enable', { name: (await d.client.call('packages.install', { source })).name });
  ws = (await d.client.call('workspaces.create', { name: 'Garage', folder: { mode: 'new', path: join(box.dir, 'garage') } })).id;
  await answered(/Phase: Kickoff/);
  await idle();
});
after(async () => {
  await d?.kill();
  box.cleanup();
});

describe('sizing', () => {
  it('defaults: points per size, the largest card M, a phase at most 20 points, parallel phases', async () => {
    const s = await tool('settings', { workspace: ws });
    assert.deepEqual(s, { scale: { XS: 1, S: 2, M: 3, L: 5, XL: 8 }, maxCard: 'M', phaseCap: 20, parallel: true, askToStart: false, overridden: false });
  });

  it('a card above the largest size is refused, and the PM is told to split it', async () => {
    await d.client.call('workspaces.send', { id: ws, text: 'plan-too-big' });
    await answered(/Planned: Booking data model is XL: the largest card allowed is M; split it into smaller cards/);
    await idle();
  });

  it('a card must say what and why, where, and how to check it; a bug, how it shows itself', async () => {
    await d.client.call('workspaces.send', { id: ws, text: 'plan-thin' });
    const a = await answered(/Thin:[\s\S]*Thin:[\s\S]*Thin:/);
    assert.match(a.text!, /Thin: Booking page: say where the work is \(where\)/);
    assert.match(a.text!, /Thin: Booking page: say what to do and why \(what\)/);
    assert.match(a.text!, /Thin: Slots overlap is a bug: say how it shows itself \(repro\)/);
    await idle();
  });

  it('the defaults change in Settings; a workspace can keep its own', async () => {
    await tool('save_settings', { scale: { XS: 1, S: 2, M: 3, L: 5, XL: 8 }, maxCard: 'S', phaseCap: 20, parallel: true });
    await d.client.call('workspaces.send', { id: ws, text: 'plan-it' });
    await answered(/Planned: Booking data model is M: the largest card allowed is S/);
    await idle();
    const own = await tool('save_settings', { workspace: ws, scale: { XS: 1, S: 2, M: 3, L: 5, XL: 8 }, maxCard: 'M', phaseCap: 20, parallel: true });
    assert.equal(own.overridden, true);
    await assert.rejects(tool('save_settings', { scale: { XS: 1, S: 2, M: 3, L: 5, XL: 8 }, maxCard: 'XL', phaseCap: 4 }), /a phase must hold at least one XL card/);
  });
});

describe('a plan', () => {
  let plan: string;

  it('the PM proposes it; it shows on a card in the workspace’s thread; an agent cannot approve it', async () => {
    await d.client.call('workspaces.send', { id: ws, text: 'plan-it' });
    const c = await until(async () => (await feed()).find((p) => p.card?.package === 'plan' && p.card.kind === 'plan') ?? null, 30_000, 'the plan card');
    plan = (c.card!.data as { plan: string }).plan;
    assert.equal(c.authorName, 'Plan');
    assert.match(c.summary!, /Garage PM proposes a plan: Garage bookings \(4 phases, 15 points\)/);
    await idle();
    await d.client.call('workspaces.send', { id: ws, text: 'approve-own-plan' });
    await answered(/Approved my own plan: the user decides this, not an agent/);
    await idle();
  });

  it('approved, the phases that wait for nothing start: their cards go on the board, and the PM is told', async () => {
    await tool('approve', { plan });
    assert.deepEqual(await status(), { foundations: 'active', booking: 'planned', admin: 'planned', reminders: 'planned' });
    const foundations = (await phases())[0];
    const cards = await cardsOf(foundations.id);
    assert.deepEqual(cards.map((c) => [c.props.title, c.props.size, c.props.lane]).sort(), [['Booking data model', 'M', 'queued'], ['Stack and hosting', 'S', 'queued']]);
    assert.equal(cards[0].props.description, `Build ${String(cards[0].props.title).toLowerCase()}, so that the garage can take bookings online.\n\n**Where:** src/\n\n**Verify:** npm test`);
    assert.deepEqual(cards[0].props.criteria, [{ text: 'tests pass', done: false }, { text: 'it works', done: false }], 'its criteria, and the single "done" line plans had before');
    assert.equal(cards[0].props.progress, '0/2');
    await answered(/Plan: Foundations has started: 2 cards are queued on the board/);
    await idle();
  });

  it('done, a phase lets the next start by itself: the user approved the whole plan', async () => {
    await finish(await cardsOf((await phases())[0].id));
    await until(async () => ((await status()).booking === 'active' ? true : null), 10_000, 'booking started');
    assert.equal((await status()).foundations, 'done');
    assert.ok((await feed()).some((p) => p.text?.startsWith('Foundations is done: 2 cards, 5 points; it took 0 agent runs')));
    assert.ok(!(await d.client.call('workspaces.activity', { id: ws })).items.some((i) => /is ready: start it/.test(i.text)), 'nothing asks the user to start it');
    await idle();
  });

  it('asked to, a later phase waits as ready for the user to start it from its card', async () => {
    const s = await tool('settings', { workspace: ws });
    await tool('save_settings', { workspace: ws, scale: s.scale, maxCard: s.maxCard, phaseCap: s.phaseCap, parallel: s.parallel, askToStart: true });
    assert.equal((await tool('settings', { workspace: ws })).askToStart, true);
    await idle();
  });

  it('phases with nothing between them become ready together', async () => {
    await finish(await cardsOf((await phases())[1].id));
    await until(async () => ((await status()).admin === 'ready' ? true : null), 10_000, 'admin ready');
    assert.deepEqual(await status(), { foundations: 'done', booking: 'done', admin: 'ready', reminders: 'ready' });
    await idle();
  });

  it('the PM revises the phases not started; approved, they replace them', async () => {
    await d.client.call('workspaces.send', { id: ws, text: 'plan-revise' });
    const c = await until(async () => (await feed()).find((p) => p.card?.kind === 'plan' && p.summary?.includes('changes to the plan')) ?? null, 30_000, 'the revision card');
    await idle();
    await tool('approve', { plan: (c.card!.data as { plan: string }).plan });
    assert.deepEqual(await status(), { foundations: 'done', booking: 'done', reminders2: 'active' });
    await idle();
  });

  it('changes proposed before their phase started are out of date: approving them is refused, and nothing waits on the user for them', async () => {
    // as it was live: changes to the plan proposed for a phase that then started (and here, under another key) by another plan
    const again = (await d.client.call('entities.save', { collection: 'plans', props: { workspace: ws, title: 'Reminders, sooner', status: 'proposed', revision: true, points: 2, by: 'Garage PM', draft: [{ key: 'rem3', name: 'Reminders', goal: 'Customers get a reminder.', dependsOn: ['foundations'], cards: [{ title: 'Send the SMS', size: 'S' }] }] } })).id;
    await idle();
    assert.ok(!(await d.client.call('workspaces.activity', { id: ws })).items.some((i) => i.kind === 'plan'), 'out of date before anyone clicks it: nothing waits on the user');
    await assert.rejects(tool('approve', { plan: again }), /out of date: Reminders started after they were proposed/);
    assert.equal((await d.client.call('entities.get', { collection: 'plans', id: again }))!.props.status, 'superseded');
    assert.deepEqual(await status(), { foundations: 'done', booking: 'done', reminders2: 'active' }, 'nothing started twice');
    assert.ok(!(await d.client.call('workspaces.activity', { id: ws })).items.some((i) => i.kind === 'plan'));
  });

  it('a phase whose cards are in review is the reviewer’s work, not the user’s', async () => {
    const phase = (await phases()).find((p) => p.props.key === 'reminders2')!;
    for (const c of await cardsOf(phase.id)) await d.client.call('entities.save', { collection: 'cards', id: c.id, props: { ...c.props, lane: 'in_review' } });
    await until(async () => ((await status()).reminders2 === 'review' ? true : null), 10_000, 'the phase in review');
    const items = (await d.client.call('workspaces.activity', { id: ws })).items.filter((i) => i.text.startsWith('Reminders'));
    assert.deepEqual(items.map((i) => [i.text, i.waiting]), [['Reminders is under way: 0 of 1 card done, 1 being reviewed', 'agent']]);
    for (const c of await cardsOf(phase.id)) await d.client.call('entities.save', { collection: 'cards', id: c.id, props: { ...c.props, lane: 'queued' } });
    await until(async () => ((await status()).reminders2 === 'active' ? true : null), 10_000, 'the phase under way again');
  });

  it('the roadmap says each step, where it stands and what waits on the user, with what approving starts', async () => {
    const r = await tool('roadmap', { workspace: ws });
    assert.deepEqual(r.steps.map((s: any) => [s.name, s.status, s.done, s.total]), [['Foundations', 'done', 2, 2], ['Customer booking', 'done', 2, 2], ['Reminders', 'active', 0, 1]]);
    assert.deepEqual(r.waiting, []);
    const plan = (await d.client.call('entities.save', { collection: 'plans', props: { workspace: ws, title: 'Admin next', status: 'proposed', revision: true, points: 3, by: 'Garage PM', draft: [{ key: 'admin2', name: 'Admin', goal: 'Staff see bookings.', dependsOn: ['foundations'], cards: [{ title: 'Day view', size: 'S' }, { title: 'Week view', size: 'XS' }] }] } })).id;
    const w = (await tool('roadmap', { workspace: ws })).waiting;
    assert.deepEqual(w.map((x: any) => [x.kind, x.title, x.starts, x.tasks]), [['plan', 'Admin next', ['Admin'], 2]]);
    assert.ok((await d.client.call('workspaces.activity', { id: ws })).items.some((i) => i.text === 'Changes to the plan “Admin next” wait for your approval: approving starts “Admin” (2 tasks)'));
    await tool('send_back', { plan, comments: 'Not now' });
    await idle();
  });

  it('a card is broken into parts no bigger than allowed; it is done when they are', async () => {
    const phase = (await phases()).find((p) => p.props.key === 'reminders2')!;
    const [card] = await cardsOf(phase.id);
    await d.client.call('workspaces.send', { id: ws, text: `split:${card.id}` });
    await answered(/Split: \{"parts"/);
    await idle();
    const parts = (await d.client.call('entities.query', { collection: 'cards', where: { parent: card.id } })) as Entity[];
    assert.deepEqual(parts.map((p) => [p.props.title, p.props.size, p.props.phase]).sort(), [['Part one', 'S', phase.id], ['Part two', 'XS', phase.id]]);
    await finish(parts);
    await until(async () => ((await d.client.call('entities.get', { collection: 'cards', id: card.id }))!.props.lane === 'done' ? true : null), 10_000, 'the card done with its parts');
    await until(async () => ((await status()).reminders2 === 'done' ? true : null), 10_000, 'the phase done');
    await idle();
  });
});
