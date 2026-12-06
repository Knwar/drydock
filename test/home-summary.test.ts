// Home in one call (home.summary) and the detail behind each thing on it
// (home.item), read and answered by a paired device as a phone would: what
// waits on the user (a question, a permission, a change, a plan, a spec), who
// is at work, and the calls that answer each. Against the fake agent.
import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { createClient, type Client, type HomeSummary, type Post, type WaitItem } from '@drydock/sdk';
import { Sandbox, until, type Proc } from './helpers.js';

const box = new Sandbox();
const TSX = createRequire(import.meta.url).resolve('tsx');
const repo = join(box.dir, 'shop');
let d: Proc;
let phone: Client;
let ws: string;
let shop: string;

const idle = () => until(async () => ((await d.client.call('entities.list', { collection: 'sessions', limit: 500 })).every((s) => ['closed', 'failed', 'ready'].includes(String(s.props.status))) ? true : null), 30_000, 'agents idle');
const summary = () => phone.call('home.summary') as Promise<HomeSummary>;
const lineOf = async (id: string) => (await summary()).lines.find((l) => l.id === id)!;
/** Wait for an item of a kind on a line (or outside any). */
const waitFor = (where: string | null, kind: WaitItem['kind'], match: (i: WaitItem) => boolean = () => true) =>
  until(async () => {
    const s = await summary();
    const items = where ? (s.lines.find((l) => l.id === where)?.waiting ?? []) : s.outside;
    return items.find((i) => i.kind === kind && match(i)) ?? null;
  }, 30_000, `a ${kind} waiting`);
const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' }).trim();

before(async () => {
  mkdirSync(repo, { recursive: true });
  git('init', '-q', '-b', 'main');
  writeFileSync(join(repo, 'README.md'), 'Shop\n');
  git('add', '-A');
  git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'start');
  const bin = join(box.dir, 'bin');
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, 'claude'), `#!/bin/sh\ncase "$1" in --version) echo "2.1.314 (Claude Code)";; auth) echo '{"loggedIn":true,"authMethod":"claude.ai","apiProvider":"firstParty","subscriptionType":"max"}';; esac\n`, { mode: 0o755 });
  Object.assign(box.env, { DRYDOCK_WAKE_MS: '300', DRYDOCK_KEEP_MS: '600000', DRYDOCK_ACP_AGENT: JSON.stringify({ command: process.execPath, args: ['--import', TSX, join(import.meta.dirname, 'fixtures', 'fake-agent.ts')] }) });
  d = await box.start();
  await d.client.call('providers.scan');
  await d.client.call('providers.save', { name: 'openai', kind: 'openai', key: 'sk-test-0000000000' });
  for (const source of ['bundled:board', 'bundled:plan', 'bundled:techspec']) await d.client.call('packages.enable', { name: (await d.client.call('packages.install', { source })).name });
  // the phone, paired as it would be (from loopback here: a device's token works there too)
  const { code } = await d.client.call('devices.pairBegin');
  const { token } = (await createClient(d.url, '').call('devices.pair', { code, name: 'Phone' })) as { token: string };
  phone = createClient(d.url, token);
  ws = (await d.client.call('workspaces.create', { name: 'Garage', folder: { mode: 'new', path: join(box.dir, 'garage') } })).id;
  await idle();
});
after(async () => {
  await d?.kill();
  box.cleanup();
});

describe('home.summary', () => {
  it('a project in Kickoff is a stopped line: the PM waits for your answer, in Home’s words', async () => {
    const s = await summary();
    assert.match(s.cursor, /^[0-9a-f]+-\d+$/);
    assert.equal(s.main, 'Drydock');
    const l = s.lines.find((x) => x.id === ws)!;
    assert.equal(l.name, 'Garage');
    assert.equal(l.workspace, ws);
    assert.equal(l.state, 'stopped');
    assert.equal(l.status, 'Nobody working');
    assert.equal(l.phase, 'kickoff');
    assert.equal(l.pm, 'Garage PM');
    assert.deepEqual(l.starter?.map((x) => [x.label, x.current]), [['The Brief is approved', true], ['The team is added', false], ['The first tech spec is approved', false], ['The first card is done', false]]);
    assert.equal(l.gate, 'Answer Garage PM');
    assert.deepEqual(l.waiting.map((i) => [i.kind, i.id, i.gate, i.detail]), [['chat', ws, 'Answer Garage PM', false]]);
    assert.match(l.waiting[0].title, /^Kickoff: answer Garage PM in Chat/);
    assert.ok(l.waiting[0].since && l.waiting[0].waited);
    assert.ok(l.messages.length >= 1, 'the PM’s opening words');
    assert.deepEqual(l.next, [{ text: 'Garage PM proposes the team', live: false }]);
    assert.equal(s.headline.desk, '1 decision at your desk, stopping 1 project');
    assert.equal(s.headline.work, 'No agent is working');
    assert.deepEqual(s.counts, { decisions: 1, stopped: 1, working: 0, running: 0, doneToday: 0 });
  });

  it('a kind with no detail behind it, or one that does not exist, is refused clearly', async () => {
    await assert.rejects(phone.call('home.item', { kind: 'chat', id: ws }), /home.item explains permission, question, change, plan, spec, agent; chat is not one of them \(decide it on your computer, or answer in Chat\)/);
    await assert.rejects(phone.call('home.item', { kind: 'bogus', id: 'x' }), /bogus is not one of them$/);
  });
});

describe('home.item, answered from the phone', () => {
  it('a question: the questions, and home.answer', async () => {
    await phone.call('workspaces.send', { id: ws, text: 'ask-user' });
    const item = await waitFor(ws, 'question');
    assert.equal(item.gate, 'Answer 2 questions');
    assert.equal(item.who, 'Garage PM');
    const q = await phone.call('home.item', { kind: 'question', id: item.id });
    assert.equal(q.kind, 'question');
    if (q.kind !== 'question') return;
    assert.deepEqual(q.questions.map((x) => x.question), ['Which database?', 'Who signs off?']);
    assert.deepEqual(q.actions, [{ label: 'Answer', method: 'home.answer', params: { post: item.id }, fill: ['answers'] }]);
    await phone.call('home.answer', { post: item.id, answers: [{ picked: ['Postgres'], text: '' }, { picked: ['Me'], text: '' }] });
    const after = await phone.call('home.item', { kind: 'question', id: item.id });
    assert.equal(after.kind === 'question' && after.status, 'answered');
    await idle();
  });

  it('a permission: the command in full, why the guard asks, and the options for agents.permit', async () => {
    await phone.call('workspaces.send', { id: ws, text: 'run-command: rm -rf ./build' });
    const item = await waitFor(ws, 'permission');
    assert.equal(item.gate, 'Allow a step');
    const p = await phone.call('home.item', { kind: 'permission', id: item.id });
    assert.equal(p.kind, 'permission');
    if (p.kind !== 'permission') return;
    assert.equal(p.session, item.id);
    assert.equal(p.command, 'rm -rf ./build');
    assert.equal(p.agent, 'Garage PM');
    assert.equal(p.project, 'Garage');
    assert.deepEqual(p.options.map((o) => o.optionId), ['allow', 'reject']);
    const refuse = p.actions.find((a) => a.label === 'Reject')!;
    assert.deepEqual(refuse, { label: 'Reject', method: 'agents.permit', params: { session: p.session, request: p.request, optionId: 'reject' }, fill: [] });
    await phone.call('agents.permit', refuse.params as { session: string; request: string; optionId: string });
    await until(async () => ((await phone.call('agents.waiting')).length === 0 ? true : null), 15_000, 'nothing waiting');
    await idle();
  });

  it('a run at work: what it is doing, and stopping it', async () => {
    await phone.call('workspaces.send', { id: ws, text: 'slow' });
    const run = await until(async () => (await summary()).running[0] ?? null, 15_000, 'a run at work');
    assert.equal(run.agent, 'Garage PM');
    assert.equal(run.workspace, ws);
    const l = await lineOf(ws);
    assert.equal(l.working[0]?.session, run.session);
    const a = await phone.call('home.item', { kind: 'agent', id: run.session });
    assert.equal(a.kind, 'agent');
    if (a.kind !== 'agent') return;
    assert.equal(a.where, 'Garage');
    assert.deepEqual(a.actions.map((x) => x.method), ['agents.cancel', 'agents.close']);
    await phone.call('agents.cancel', { session: run.session });
    // (the session passes through ready and may take one more turn before it rests)
    await until(async () => ((await summary()).running.length === 0 ? true : null), 30_000, 'nothing at work');
  });

  it('a plan: its phases and cards, approved with plan.approve', async () => {
    const plan = await d.client.call('entities.save', { collection: 'plans', props: { workspace: ws, title: 'Bookings', status: 'proposed', points: 5, by: 'Garage PM', why: 'Start with the data.', draft: [{ key: 'data', name: 'Data', goal: 'Store bookings', dependsOn: [], cards: [{ title: 'Booking table', size: 'S' }, { title: 'Slots', size: 'M' }] }, { key: 'ui', name: 'Screens', goal: 'Book online', dependsOn: ['data'], cards: [{ title: 'Form', size: 'M' }] }] } });
    const item = await waitFor(ws, 'plan');
    assert.equal(item.id, plan.id);
    assert.equal(item.gate, 'Approve the plan');
    const p = await phone.call('home.item', { kind: 'plan', id: plan.id });
    assert.equal(p.kind, 'plan');
    if (p.kind !== 'plan') return;
    assert.deepEqual(p.phases.map((x) => [x.name, x.after, x.cards.map((c) => `${c.title} ${c.size}`)]), [['Data', [], ['Booking table S', 'Slots M']], ['Screens', ['Data'], ['Form M']]]);
    assert.deepEqual(p.actions.map((a) => [a.label, a.method, (a.params as { tool: string }).tool, a.fill]), [['Approve', 'tools.call', 'plan.approve', []], ['Send back', 'tools.call', 'plan.send_back', ['args.comments']]]);
    await phone.call('tools.call', p.actions[0].params as { tool: string; args: object });
    assert.equal((await d.client.call('entities.get', { collection: 'plans', id: plan.id }))?.props.status, 'approved');
    await idle();
  });

  it('a spec: what it decides and leaves open, approved with techspec.approve', async () => {
    const spec = await d.client.call('entities.save', { collection: 'specs', props: { workspace: ws, title: 'Booking store', size: 'note', status: 'awaiting_user', by: 'Garage PM', summary: 'Bookings in Postgres.', text: '## Approach\nPostgres.\n\n## Open questions\nWho may cancel?\n\n## Risks\nNone.', findings: [{ id: 'F1', severity: 'nit', what: 'Shorter.', status: 'open' }] } });
    const item = await waitFor(ws, 'spec', (i) => i.id === spec.id);
    assert.equal(item.gate, 'Approve the spec');
    const p = await phone.call('home.item', { kind: 'spec', id: spec.id });
    assert.equal(p.kind, 'spec');
    if (p.kind !== 'spec') return;
    assert.equal(p.summary, 'Bookings in Postgres.');
    assert.equal(p.questions, 'Who may cancel?');
    assert.deepEqual(p.findings.map((f) => f.id), ['F1']);
    assert.deepEqual(p.actions.map((a) => (a.params as { tool: string }).tool), ['techspec.approve', 'techspec.send_back']);
    await phone.call('tools.call', p.actions[0].params as { tool: string; args: object });
    assert.equal((await d.client.call('entities.get', { collection: 'specs', id: spec.id }))?.props.status, 'approved');
    await idle();
  });

  it('a change: its files, what the reviewer said, and changes.approve', async () => {
    shop = (await d.client.call('workspaces.create', { name: 'Shop', folder: { mode: 'existing', path: repo }, pm: false })).id;
    const ids: Record<string, string> = {};
    for (const name of ['Dev', 'Rev']) ids[name] = (await d.client.call('profiles.save', { name, soul: `${name} of the team.`, autonomy: 'ask' })).id;
    const card = (await d.client.call('entities.save', { collection: 'cards', props: { title: 'Price list', workspace: shop, lane: 'queued' } })).id;
    await d.client.call('scopes.assign', { scope: `cards/${card}`, profile: ids.Rev, role: 'reviewer' });
    await d.client.call('scopes.assign', { scope: `cards/${card}`, profile: ids.Dev, role: 'worker' });
    await d.client.call('scopes.say', { scope: `cards/${card}`, to: ids.Dev, text: 'write:prices.txt=Prices submit: Added the prices' });
    const item = await waitFor(shop, 'change');
    assert.equal(item.gate, 'Review the change');
    const c = await phone.call('home.item', { kind: 'change', id: item.id });
    assert.equal(c.kind, 'change');
    if (c.kind !== 'change') return;
    const one = c.changes[0];
    assert.equal(one.status, 'ready');
    assert.deepEqual(one.files.map((f) => [f.path, f.additions]), [['prices.txt', 1]]);
    assert.ok(one.review.some((r) => r.by === 'Rev' && /^Reviewed v1: good to go/.test(r.text)));
    assert.deepEqual(c.actions.map((a) => a.method), ['changes.approve', 'changes.reject', 'changes.comment']);
    assert.match((await phone.call('changes.diff', { id: one.id, path: 'prices.txt' })).diff!, /\+Prices/);
    await phone.call('changes.approve', c.actions[0].params as { ids: string[] });
    assert.equal(git('show', 'main:prices.txt'), 'Prices');
    await idle();
  });

  it('what the phone did is on Home as if done on the computer', async () => {
    const posts = (await phone.call('home.feed', { scope: `workspaces/${ws}`, limit: 300 })) as Post[];
    assert.ok(posts.some((p) => p.author === 'user' && p.text === 'ask-user'), 'its message is the user’s');
  });
});
