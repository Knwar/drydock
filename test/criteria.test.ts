// Acceptance criteria on Board's cards: a description and a checklist; the
// agent working on a card is told them and ticks each with board.check as it
// is met (only agents on that card; never by saving the card); a card with
// criteria not met is not done unless the user says so; cards from before
// (requirements with a "Done when" line) become a description and a criterion.
// Against the fake agent.
import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import type { Entity, Post } from '@drydock/sdk';
import { Sandbox, until, type Proc } from './helpers.js';

const box = new Sandbox();
const TSX = createRequire(import.meta.url).resolve('tsx');
let d: Proc;
let ws: string;
const ids: Record<string, string> = {};

const feed = async (scope: string) => (await d.client.call('home.feed', { scope, limit: 200 })) as Post[];
const answered = (scope: string, re: RegExp) => until(async () => (await feed(scope)).find((p) => p.author.startsWith('agent:') && re.test(p.text ?? '')) ?? null, 30_000, `an answer matching ${re}`);
const idle = () => until(async () => ((await d.client.call('entities.list', { collection: 'sessions', limit: 500 })).every((s) => ['closed', 'failed', 'ready'].includes(String(s.props.status))) ? true : null), 30_000, 'agents idle');
const get = async (id: string) => (await d.client.call('entities.get', { collection: 'cards', id })) as Entity;
const newCard = async (title: string, criteria: unknown[]) => (await d.client.call('entities.save', { collection: 'cards', props: { title, workspace: ws, lane: 'in_progress', description: `Why ${title}.`, criteria } })).id;

before(async () => {
  const bin = join(box.dir, 'bin');
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, 'claude'), `#!/bin/sh\ncase "$1" in --version) echo "2.1.314 (Claude Code)";; auth) echo '{"loggedIn":true,"authMethod":"claude.ai","apiProvider":"firstParty","subscriptionType":"max"}';; esac\n`, { mode: 0o755 });
  Object.assign(box.env, { DRYDOCK_WAKE_MS: '300', DRYDOCK_ACP_AGENT: JSON.stringify({ command: process.execPath, args: ['--import', TSX, join(import.meta.dirname, 'fixtures', 'fake-agent.ts')] }) });
  d = await box.start();
  await d.client.call('providers.scan');
  await d.client.call('providers.save', { name: 'openai', kind: 'openai', key: 'sk-test-0000000000' });
  await d.client.call('packages.enable', { name: (await d.client.call('packages.install', { source: 'bundled:board' })).name });
  ws = (await d.client.call('workspaces.create', { name: 'Garage', folder: { mode: 'new', path: join(box.dir, 'garage') }, pm: false })).id;
  for (const name of ['Dev', 'Other']) ids[name] = (await d.client.call('profiles.save', { name, soul: `${name} of the team.`, autonomy: 'ask' })).id;
});
after(async () => {
  await d?.kill();
  box.cleanup();
});

describe('acceptance criteria', () => {
  let card: string;

  it('are kept as a clean checklist, with the progress beside them', async () => {
    card = await newCard('Booking form', ['Shows the free slots', { text: ' Sends a confirmation email ', done: false }, { text: '', done: true }]);
    const c = await get(card);
    assert.deepEqual(c.props.criteria, [{ text: 'Shows the free slots', done: false }, { text: 'Sends a confirmation email', done: false }]);
    assert.equal(c.props.progress, '0/2');
  });

  it('the agent on the card is told them, and ticks them with board.check', async () => {
    await d.client.call('scopes.assign', { scope: `cards/${card}`, profile: ids.Dev, role: 'worker' });
    await d.client.call('scopes.say', { scope: `cards/${card}`, to: ids.Dev, text: 'card-brief check-bare:1 check:2' });
    const a = await answered(`cards/${card}`, /Checked:/);
    assert.match(a.text!, /Checked bare: .*say how you checked it \(evidence\)/);
    assert.match(a.text!, /This workspace runs no checks on submitted work/);
    assert.match(a.text!, /Brief: <context source="board">\nThe card: Booking form[\s\S]*Description:\nWhy Booking form\.[\s\S]*Acceptance criteria \(0\/2 met\):\n1\. \[ \] Shows the free slots\n2\. \[ \] Sends a confirmation email/);
    assert.match(a.text!, /Checked: \{"card":"[^"]+","item":2,"done":true,"progress":"1\/2","open":1\}/);
    const c = await get(card);
    assert.deepEqual([(c.props.criteria as any[])[1].done, (c.props.criteria as any[])[1].by, (c.props.criteria as any[])[1].evidence, c.props.progress], [true, 'Dev', 'ran npm test: booking.test.ts, 12 passing', '1/2']);
    await idle();
  });

  it('an agent cannot tick by saving the card, nor finish a card not met', async () => {
    await d.client.call('scopes.say', { scope: `cards/${card}`, to: ids.Dev, text: 'tick-by-save finish-card' });
    const a = await answered(`cards/${card}`, /Finished:/);
    assert.match(a.text!, /Saved: .*tick or untick acceptance criteria with board\.check/);
    assert.match(a.text!, /Finished: .*1 of 2 acceptance criteria is not met yet: tick each with board\.check as it is met \/ .*1 of 2 acceptance criteria is not met yet/);
    assert.equal((await get(card)).props.lane, 'in_progress');
    await idle();
  });

  it('only the agents on the card tick it', async () => {
    const other = await newCard('Other card', ['Something']);
    await d.client.call('scopes.assign', { scope: `cards/${other}`, profile: ids.Other, role: 'worker' });
    // Other works on its own card; it names this one
    await assert.rejects(d.client.call('tools.call', { tool: 'board.check', args: { card, item: 5 } }), /item must be 1 to 2/);
    await d.client.call('scopes.say', { scope: `cards/${other}`, to: ids.Other, text: `check:1@${card} check:1` });
    const a = await answered(`cards/${other}`, /Checked:/);
    assert.match(a.text!, /Checked: .*only the agents working on this card tick its criteria\n+Checked: \{"card":"[^"]+","item":1,"done":true,"progress":"1\/1"/);
    assert.equal((await get(card)).props.progress, '1/2', 'this card is as it was');
    await idle();
  });

  it('the user finishes a card not met only by saying so; met, it moves as usual', async () => {
    await assert.rejects(d.client.call('tools.call', { tool: 'board.move', args: { id: card, to: 'done' } }), /1 of 2 acceptance criteria is not met yet; move it anyway with force/);
    await d.client.call('tools.call', { tool: 'board.check', args: { card, item: 1 } });
    assert.equal((await get(card)).props.progress, '2/2');
    await d.client.call('tools.call', { tool: 'board.check', args: { card, item: 2, done: false } });
    const [first, second] = (await get(card)).props.criteria as any[];
    assert.deepEqual([first.done, first.by, typeof first.at], [true, 'You', 'string']);
    assert.deepEqual(second, { text: 'Sends a confirmation email', done: false }, 'unticked, it loses who ticked it');
    assert.deepEqual(await d.client.call('tools.call', { tool: 'board.move', args: { id: card, to: 'done', force: true } }).then((r) => r.result), { id: card, lane: 'done' });
  });

  it('a card keeps when it entered its lane: set on a move, kept through other changes', async () => {
    const before = (await get(card)).props.laneSince as string;
    assert.ok(Date.parse(before), 'set when it moved to done');
    const c = await get(card);
    await d.client.call('entities.save', { collection: 'cards', id: card, props: { ...c.props, title: 'Booking form, renamed', laneSince: undefined }, ifHash: c.hash });
    assert.equal((await get(card)).props.laneSince, before, 'kept when only its title changes');
    await d.client.call('tools.call', { tool: 'board.move', args: { id: card, to: 'in_review' } });
    assert.ok(Date.parse((await get(card)).props.laneSince as string) >= Date.parse(before), 'set again on the next move');
  });

  it('a lane is read as people write it, several criteria tick in one call, a workspace is found by its name', async () => {
    const move = (args: object) => d.client.call('tools.call', { tool: 'board.move', args }).then((r) => r.result);
    assert.deepEqual(await move({ card, lane: 'In Progress' }), { id: card, lane: 'in_progress' });
    assert.deepEqual(await move({ id: card, to: 'review' }), { id: card, lane: 'in_review' });
    await assert.rejects(move({ id: card, to: 'Somewhere' }), /there is no lane "Somewhere": the lanes are backlog, queued, in_progress, in_review, done/);
    const r = await d.client.call('tools.call', { tool: 'board.check', args: { card, items: [{ item: 1, done: false }, { item: 2 }] } }).then((x) => x.result);
    assert.deepEqual(r, { card, ticked: [{ item: 1, done: false }, { item: 2, done: true }], progress: '1/2', open: 1 });
    const listed = await d.client.call('tools.call', { tool: 'board.list', args: { workspace: 'garage' } }).then((x) => x.result as any);
    assert.equal(listed.name, 'Garage');
  });

  it('cards the board flags stuck wait on the user, in one line that opens the board', async () => {
    const stuck = (t: string) => (i: { text: string }) => i.text.includes(t);
    const items = async () => (await d.client.call('workspaces.activity', { id: ws })).items;
    assert.ok(!(await items()).some(stuck('stuck on the Board')), 'nothing is stuck yet');
    // a card that entered in progress three days ago (over its 24 h), and one queued a day ago (under its 72 h): written as the files say, past the hooks
    const old = await newCard('Slot rules', []);
    const fresh = await newCard('Reminders', []);
    const backdate = (id: string, lane: string, ms: number) => {
      const file = execFileSync('find', [box.dir, '-name', `${id}.*`, '-path', '*cards*'], { encoding: 'utf8' }).trim().split('\n')[0];
      writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), lane, laneSince: new Date(Date.now() - ms).toISOString() }, null, 2));
    };
    backdate(old, 'in_progress', 3 * 86_400_000);
    backdate(fresh, 'queued', 86_400_000);
    const item = await until(async () => (await items()).find(stuck('stuck on the Board')) ?? null, 10_000, 'the stuck card waits on you');
    assert.deepEqual([item.text, item.waiting, item.href, item.source], ['“Slot rules” is stuck on the Board: in progress for 3 days', 'you', `workspaces/${ws}/board.board`, 'board']);
  });
});
