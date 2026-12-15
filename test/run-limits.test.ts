// How many agents run at once (scopes.ts start, drain): work past the limit waits and starts by itself when there is
// room, best first (work on a card already under way, then reviews, then leads, then new cards); one agent never runs
// twice on one card at once; past the plan's limit new cards wait. Against the fake agent, which a prompt with "slow"
// keeps busy until its turn is stopped.
import { strict as assert } from 'node:assert';
import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import type { Entity, Post } from '@drydock/sdk';
import { Sandbox, until, type Proc } from './helpers.js';

const TSX = createRequire(import.meta.url).resolve('tsx');

async function start(extra: Record<string, string>): Promise<{ box: Sandbox; d: Proc; project: string; ids: Record<string, string> }> {
  const box = new Sandbox();
  const bin = join(box.dir, 'bin');
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, 'claude'), `#!/bin/sh\ncase "$1" in --version) echo "2.1.314 (Claude Code)";; auth) echo '{"loggedIn":true,"authMethod":"claude.ai","apiProvider":"firstParty","subscriptionType":"max"}';; esac\n`, { mode: 0o755 });
  Object.assign(box.env, { DRYDOCK_WAKE_MS: '300', DRYDOCK_DRAIN_MS: '300', DRYDOCK_DIGEST_MS: '60000', ...extra, DRYDOCK_ACP_AGENT: JSON.stringify({ command: process.execPath, args: ['--import', TSX, join(import.meta.dirname, 'fixtures', 'fake-agent.ts')] }) });
  const d = await box.start();
  await d.client.call('providers.scan');
  for (const source of ['bundled:board']) await d.client.call('packages.enable', { name: (await d.client.call('packages.install', { source })).name });
  const project = (await d.client.call('workspaces.create', { name: 'Punjab Garage', pm: false })).id;
  const ids: Record<string, string> = {};
  for (const name of ['Lead', 'Dev', 'Dev2']) ids[name] = (await d.client.call('profiles.save', { name, soul: `${name} of the team.`, autonomy: 'ask' })).id;
  await d.client.call('scopes.assign', { scope: `workspaces/${project}`, profile: ids.Lead, role: 'lead' });
  return { box, d, project, ids };
}

const sessionsOf = async (d: Proc, scope: string) => ((await d.client.call('entities.list', { collection: 'sessions', limit: 500 })) as Entity[]).filter((s) => s.props.scope === scope);
const busy = (s: Entity) => ['starting', 'running', 'waiting'].includes(String(s.props.status));
const newCard = async (d: Proc, project: string, title: string, profile: string) => {
  const id = (await d.client.call('entities.save', { collection: 'cards', props: { title, workspace: project, lane: 'queued', size: 'S' } })).id;
  await d.client.call('scopes.assign', { scope: `cards/${id}`, profile, role: 'worker' });
  return id;
};
/** Keep an agent busy on a card until its turn is stopped; returns the session. */
const hold = async (d: Proc, card: string, profile: string) => {
  await d.client.call('scopes.say', { scope: `cards/${card}`, to: profile, text: 'slow' });
  return until(async () => (await sessionsOf(d, `cards/${card}`)).find((s) => busy(s))?.id ?? null, 20_000, 'the slow run');
};
const stop = (d: Proc, session: string) => d.client.call('agents.cancel', { session });
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('one agent at a time in a workspace (DRYDOCK_RUNS_PER_WORKSPACE=1)', () => {
  let box: Sandbox;
  let d: Proc;
  let project: string;
  let ids: Record<string, string>;
  before(async () => ({ box, d, project, ids } = await start({ DRYDOCK_RUNS_PER_WORKSPACE: '1', DRYDOCK_RUNS_TOTAL: '5' })));
  after(async () => {
    await d?.kill();
    box.cleanup();
  });

  it('a second run waits while the first works, and starts by itself when it ends', async () => {
    const a = await newCard(d, project, 'Booking form', ids.Dev);
    const b = await newCard(d, project, 'Price list', ids.Dev2);
    const first = await hold(d, a, ids.Dev);
    await d.client.call('scopes.say', { scope: `cards/${b}`, to: ids.Dev2, text: 'Have a look' });
    await pause(1500);
    assert.equal((await sessionsOf(d, `cards/${b}`)).length, 0, 'no room: it waits');
    const limits = await d.client.call('background.get');
    assert.equal(limits.runs.perWorkspace, 1);
    await stop(d, first);
    await until(async () => ((await sessionsOf(d, `cards/${b}`)).length ? true : null), 20_000, 'the waiting run started');
  });

  it('what waits starts best first: work on a card under way before a new card', async () => {
    const a = await newCard(d, project, 'Parking map', ids.Dev);
    const fresh = await newCard(d, project, 'Opening hours', ids.Dev2);
    // the Price list card from above: Dev2 has worked on it, so more work there is a follow-up
    const under = (await d.client.call('entities.list', { collection: 'cards', limit: 100 })).find((c) => c.props.title === 'Price list')!.id;
    await until(async () => ((await sessionsOf(d, `cards/${under}`)).every((s) => !busy(s)) ? true : null), 20_000, 'the earlier run done');
    const first = await hold(d, a, ids.Dev);
    await d.client.call('scopes.say', { scope: `cards/${fresh}`, to: ids.Dev2, text: 'Start on it' });
    await pause(400);
    await d.client.call('scopes.say', { scope: `cards/${under}`, to: ids.Dev2, text: 'One more thing' });
    await pause(1000);
    await stop(d, first);
    const runOn = (card: string) => until(async () => (await sessionsOf(d, `cards/${card}`)).filter((s) => String(s.props.startedAt) > '').sort((x, y) => String(y.props.startedAt).localeCompare(String(x.props.startedAt)))[0] ?? null, 20_000, `a run on ${card}`);
    const followUp = await until(async () => (await sessionsOf(d, `cards/${under}`)).length >= 2 ? runOn(under) : null, 20_000, 'the follow-up');
    const newer = await runOn(fresh);
    assert.ok(String(followUp.props.startedAt) < String(newer.props.startedAt), 'the follow-up went first, though it was asked for later');
  });

  it('a task for an agent still at work on the card waits for that run, never a second run beside it', async () => {
    const c = await newCard(d, project, 'Receipts', ids.Dev);
    await until(async () => ((await d.client.call('entities.list', { collection: 'sessions', limit: 500 })).every((s) => !busy(s)) ? true : null), 30_000, 'idle');
    const first = await hold(d, c, ids.Dev);
    await d.client.call('scopes.say', { scope: `cards/${c}`, to: ids.Dev, text: 'And the totals' });
    await pause(1500);
    assert.equal((await sessionsOf(d, `cards/${c}`)).filter(busy).length, 1, 'one run of it on the card');
    await stop(d, first);
    await until(async () => ((await sessionsOf(d, `cards/${c}`)).length === 2 ? true : null), 20_000, 'the follow-up after it');
  });
});

describe('past the plan’s limit (DRYDOCK_PLAN_PERCENT=90, holding new cards at 85%)', () => {
  let box: Sandbox;
  let d: Proc;
  let project: string;
  let ids: Record<string, string>;
  before(async () => ({ box, d, project, ids } = await start({ DRYDOCK_PLAN_PERCENT: '90' })));
  after(async () => {
    await d?.kill();
    box.cleanup();
  });

  it('a new card waits, the workspace hears why once; work on a card under way goes on', async () => {
    const fresh = await newCard(d, project, 'Loyalty points', ids.Dev);
    await d.client.call('scopes.say', { scope: `cards/${fresh}`, to: ids.Dev, text: 'Start on it' });
    const line = await until(async () => ((await d.client.call('home.feed', { scope: `workspaces/${project}` })) as Post[]).find((p) => p.text?.startsWith('New work waits: 90% of the 5-hour limit is used')) ?? null, 20_000, 'the hold said');
    assert.ok(line);
    assert.equal((await sessionsOf(d, `cards/${fresh}`)).length, 0, 'the new card waits');
    // work already started goes on until 95%: a review here
    const under = (await d.client.call('entities.save', { collection: 'cards', props: { title: 'Invoices', workspace: project, lane: 'in_review', size: 'S' } })).id;
    await d.client.call('scopes.assign', { scope: `cards/${under}`, profile: ids.Dev2, role: 'reviewer' });
    await d.client.call('scopes.say', { scope: `cards/${under}`, to: ids.Dev2, text: 'Have a look' });
    await until(async () => ((await sessionsOf(d, `cards/${under}`)).length ? true : null), 20_000, 'work under way goes on');
  });
});

describe('a card’s report reaches the lead in a digest (DRYDOCK_RUNS_PER_WORKSPACE=2, digest after a minute)', () => {
  let box: Sandbox;
  let d: Proc;
  let project: string;
  let ids: Record<string, string>;
  before(async () => ({ box, d, project, ids } = await start({ DRYDOCK_RUNS_PER_WORKSPACE: '2', DRYDOCK_RUNS_TOTAL: '5', DRYDOCK_DIGEST_MS: '60000' })));
  after(async () => {
    await d?.kill();
    box.cleanup();
  });

  it('not while the workspace is full and work waits; at once when it has room and nothing waits', async () => {
    const leadRuns = async () => (await sessionsOf(d, `workspaces/${project}`)).filter((s) => s.props.profile === ids.Lead);
    const a = await newCard(d, project, 'Booking form', ids.Dev);
    const b = await newCard(d, project, 'Price list', ids.Dev2);
    const c = await newCard(d, project, 'Opening hours', ids.Dev);
    const first = await hold(d, a, ids.Dev);
    // B reports and ends; C (a new card, asked for while B worked) takes its room, so the lead's digest waits
    await d.client.call('scopes.say', { scope: `cards/${b}`, to: ids.Dev2, text: 'report: Price list is done' });
    await d.client.call('scopes.say', { scope: `cards/${c}`, to: ids.Dev, text: 'slow' });
    const second = await until(async () => (await sessionsOf(d, `cards/${c}`)).find(busy)?.id ?? null, 20_000, 'C started when B ended');
    await pause(1500);
    assert.equal((await leadRuns()).length, 0, 'the lead is not woken while its workspace is full');
    await stop(d, second);
    await stop(d, first);
    const run = await until(async () => (await leadRuns())[0] ?? null, 20_000, 'the lead woken once there is room');
    const prompt = await until(async () => (await d.client.call('agents.transcript', { session: run.id })).entries.find((e) => e.kind === 'user')?.text || null, 20_000, 'its prompt');
    assert.match(prompt, /reports: Price list is done/);
  });
});
