// Scopes and the hierarchy (H3): a workspace is a scope; packages declare more (a card
// inside it); agents are assigned with roles; reports go up one level and wake
// the agent above (blocking issues straight to Home too); agents write only
// inside their scope; a lead's budget caps runs. Against the fake agent.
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
let project: string;
let other: string;
let card: string;
const ids: Record<string, string> = {};

const feed = async (scope: string) => (await d.client.call('home.feed', { scope })) as Post[];
const idle = () => until(async () => ((await d.client.call('entities.list', { collection: 'sessions', limit: 200 })).every((s) => ['closed', 'failed', 'ready'].includes(String(s.props.status))) ? true : null), 30_000, 'agents idle');

before(async () => {
  const bin = join(box.dir, 'bin');
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, 'claude'), `#!/bin/sh\ncase "$1" in --version) echo "2.1.314 (Claude Code)";; auth) echo '{"loggedIn":true,"authMethod":"claude.ai","apiProvider":"firstParty","subscriptionType":"max"}';; esac\n`, { mode: 0o755 });
  Object.assign(box.env, { DRYDOCK_WAKE_MS: '300', DRYDOCK_ACP_AGENT: JSON.stringify({ command: process.execPath, args: ['--import', TSX, join(import.meta.dirname, 'fixtures', 'fake-agent.ts')] }) });
  d = await box.start();
  await d.client.call('providers.scan');
  await d.client.call('providers.save', { name: 'openai', kind: 'openai', key: 'sk-test-0000000000' });
  for (const source of ['bundled:board']) await d.client.call('packages.enable', { name: (await d.client.call('packages.install', { source })).name });
  project = (await d.client.call('workspaces.create', { name: 'Punjab Garage', pm: false })).id;
  other = (await d.client.call('workspaces.create', { name: 'Packing list', pm: false })).id;
  card = (await d.client.call('entities.save', { collection: 'cards', props: { title: 'Wire the booking form', workspace: project, lane: 'queued' } })).id;
  for (const name of ['Lead', 'Senior', 'Dev']) ids[name] = (await d.client.call('profiles.save', { name, soul: `${name} of the team.`, autonomy: 'ask' })).id;
});
after(async () => {
  await d?.kill();
  box.cleanup();
});

describe('scopes', () => {
  it('a workspace is a scope; a card is one inside it', async () => {
    const c = await d.client.call('scopes.get', { scope: `cards/${card}` });
    assert.equal(c.title, 'Wire the booking form');
    assert.deepEqual(c.chain, [{ scope: `workspaces/${project}`, title: 'Punjab Garage' }, { scope: 'home', title: 'Home' }]);
    await assert.rejects(d.client.call('scopes.get', { scope: 'notes/x' }), /is not a scope/);
  });

  it('roles decide who reports to whom: worker → reviewer → the workspace’s lead → the main agent', async () => {
    await d.client.call('scopes.assign', { scope: `workspaces/${project}`, profile: ids.Lead, role: 'lead', budget: 50 });
    await d.client.call('scopes.assign', { scope: `cards/${card}`, profile: ids.Senior, role: 'reviewer' });
    const p = await d.client.call('scopes.get', { scope: `workspaces/${project}` });
    assert.deepEqual(p.assignments.map((a) => [a.name, a.role, a.reportsTo]), [['Lead', 'lead', 'Drydock (Home)']]);
    assert.deepEqual(p.budget, { limit: 50, used: 0, scope: `workspaces/${project}` });
    await assert.rejects(d.client.call('scopes.assign', { scope: 'home', profile: ids.Dev, role: 'worker' }), /Home is the main agent/);
  });
});

describe('the chain at work', () => {
  it('the lead puts a worker on a card; the worker’s report goes to the lead who handed it out (its reviewer checks changes, and is not its manager)', async () => {
    await d.client.call('scopes.say', { scope: `workspaces/${project}`, text: `delegate-card: cards/${card} report: Form built and tested` });
    // the worker reported on its card
    await until(async () => (await feed(`cards/${card}`)).find((p) => p.card?.kind === 'report' && p.authorName === 'Dev') ?? null, 30_000, 'the worker’s report');
    const c = await d.client.call('scopes.get', { scope: `cards/${card}` });
    assert.deepEqual(c.assignments.map((a) => [a.name, a.role, a.reportsTo]), [['Senior', 'reviewer', 'Lead (Punjab Garage)'], ['Dev', 'worker', 'Lead (Punjab Garage)']]);
    // the lead was woken by it and reported to the main agent: in the project, which its line on Home shows; Home itself holds only the main agent's own work
    const report = await until(async () => (await feed(`workspaces/${project}`)).find((p) => p.card?.kind === 'report' && p.summary === 'Rolled up: Form built and tested') ?? null, 30_000, 'the lead’s report in the project');
    assert.equal(report.authorName, 'Lead');
    assert.ok(!(await feed('home')).some((p) => p.authorName === 'Lead'), 'not on Home');
    assert.ok((await feed(`workspaces/${project}`)).some((p) => p.kind === 'line' && p.text === 'Dev (Wire the booking form): Form built and tested'));
    assert.ok(!(await d.client.call('entities.list', { collection: 'sessions', limit: 500 })).some((x) => x.props.scope === `cards/${card}` && x.props.role === 'reviewer'), 'the reviewer was not woken for a report');
    assert.equal((await d.client.call('scopes.get', { scope: `cards/${card}` })).assignments.find((a) => a.name === 'Dev')!.headline, 'Form built and tested');
    assert.ok(!(await feed('home')).some((p) => p.text?.includes('Form built and tested') && p.authorName === 'Dev'), 'the worker’s own report does not skip to Home');
    await idle();
  });

  it('a blocking issue is said at once in the project, as needing you, and wakes the agent above at once', async () => {
    await d.client.call('scopes.say', { scope: `cards/${card}`, to: ids.Dev, text: 'report: Checkout blocked' });
    const card2 = await until(async () => (await feed(`workspaces/${project}`)).find((p) => p.card?.kind === 'findings' && p.summary?.includes('Wire the booking form')) ?? null, 30_000, 'the issue in the project');
    assert.equal(card2.attention, 'needs-you');
    assert.ok(!(await feed('home')).some((p) => p.card?.kind === 'findings' && p.summary?.includes('Wire the booking form')), 'not on Home');
    assert.deepEqual((card2.card!.data as { items: { text: string; where: string }[] }).items.map((i) => [i.text, i.where]), [['No Stripe test key', 'Dev · needs you']]);
    await idle();
  });

  it('an agent writes only inside its scope', async () => {
    await d.client.call('scopes.say', { scope: `cards/${card}`, to: ids.Dev, text: `touch-other: ${other}` });
    await until(async () => (await feed(`cards/${card}`)).find((p) => p.authorName === 'Dev' && p.text?.includes('may not change cards outside it')) ?? null, 30_000, 'refused outside');
    await idle();
    await d.client.call('scopes.say', { scope: `cards/${card}`, to: ids.Dev, text: `touch-own: ${card} workspace=${project}` });
    await until(async () => ((await d.client.call('entities.get', { collection: 'cards', id: card }))!.props.lane === 'in_review' ? true : null), 30_000, 'its own card changed');
    await idle();
  });

  it('a lead’s budget caps the runs under it, and its project says so', async () => {
    const used = (await d.client.call('scopes.get', { scope: `workspaces/${project}` })).budget!.used;
    await d.client.call('scopes.assign', { scope: `workspaces/${project}`, profile: ids.Lead, role: 'lead', budget: used });
    await d.client.call('scopes.say', { scope: `cards/${card}`, to: ids.Dev, text: 'report: one more' });
    await until(async () => (await feed(`workspaces/${project}`)).find((p) => p.kind === 'line' && p.text?.includes(`Punjab Garage has used its ${used} agent runs for today`)) ?? null, 30_000, 'the budget line');
  });
});
