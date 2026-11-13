// The Tech spec package: new work is planned only from an approved spec. The
// PM starts it, writes it (or has the architect write it in its scope) with
// its decisions, submits it; the team's reviewer approves it or sends it
// back; the user approves it; then the PM plans, and a card's agent is told
// the decisions. A workspace can turn the requirement off. Against the fake
// agent.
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
let spec: string;

const feed = async (scope = `workspaces/${ws}`) => (await d.client.call('home.feed', { scope, limit: 300 })) as Post[];
const answered = (re: RegExp, scope?: string) => until(async () => (await feed(scope)).find((p) => p.author.startsWith('agent:') && re.test(p.text ?? '')) ?? null, 30_000, `an answer matching ${re}`);
/** Wait for the n-th answer matching: for what the PM says more than once. */
const answeredTimes = (re: RegExp, n: number) => until(async () => ((await feed()).filter((p) => p.author.startsWith('agent:') && re.test(p.text ?? '')).length >= n ? true : null), 30_000, `${n} answers matching ${re}`);
const idle = () => until(async () => ((await d.client.call('entities.list', { collection: 'sessions', limit: 500 })).every((s) => ['closed', 'failed', 'ready'].includes(String(s.props.status))) ? true : null), 30_000, 'agents idle');
const tool = async (t: string, args: object) => (await d.client.call('tools.call', { tool: `techspec.${t}`, args })).result as any;
const pm = async (text: string) => {
  await d.client.call('workspaces.send', { id: ws, text });
};
const specRec = async () => (await d.client.call('entities.get', { collection: 'specs', id: spec }))!;

before(async () => {
  const bin = join(box.dir, 'bin');
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, 'claude'), `#!/bin/sh\ncase "$1" in --version) echo "2.1.314 (Claude Code)";; auth) echo '{"loggedIn":true,"authMethod":"claude.ai","apiProvider":"firstParty","subscriptionType":"max"}';; esac\n`, { mode: 0o755 });
  Object.assign(box.env, { DRYDOCK_WAKE_MS: '300', DRYDOCK_ACP_AGENT: JSON.stringify({ command: process.execPath, args: ['--import', TSX, join(import.meta.dirname, 'fixtures', 'fake-agent.ts')] }) });
  d = await box.start();
  await d.client.call('providers.scan');
  await d.client.call('providers.save', { name: 'openai', kind: 'openai', key: 'sk-test-0000000000' });
  for (const source of ['bundled:board', 'bundled:plan', 'bundled:techspec']) await d.client.call('packages.enable', { name: (await d.client.call('packages.install', { source })).name });
  ws = (await d.client.call('workspaces.create', { name: 'Garage', folder: { mode: 'new', path: join(box.dir, 'garage') } })).id;
  await answered(/Phase: Kickoff/);
  await idle();
});
after(async () => {
  await d?.kill();
  box.cleanup();
});

describe('the package', () => {
  it('ships the architect and spec-review skills, listed while it is on', async () => {
    const skills = (await d.client.call('entities.query', { collection: 'skills', where: { package: 'techspec' } })) as Entity[];
    assert.deepEqual(skills.map((s) => [s.props.name, s.props.review, s.props.risk]).sort(), [['architect', 'approved', 'none'], ['spec-review', 'approved', 'none']]);
  });

  it('a workspace requires a spec unless the user turns it off', async () => {
    assert.deepEqual(await tool('settings', { workspace: ws }), { workspace: ws, required: true });
  });
});

describe('before a spec', () => {
  it('the PM is told to start one, and a plan is refused', async () => {
    await pm('spec-context plan-it');
    await answered(/Spec context: .*Tech specs: new work is planned only from an approved tech spec/);
    await answered(/Your team has no architect: for software work of any size, propose one/);
    await answered(/Planned: plan new work from an approved tech spec: start one with techspec\.start/);
    await idle();
  });
});

describe('writing it', () => {
  it('the PM starts it; only one at a time', async () => {
    await pm('spec-start:full');
    const a = await answered(/Spec started: \{/);
    spec = JSON.parse(/Spec started: (\{.*\})/.exec(a.text!)![1]).spec;
    assert.deepEqual([(await specRec()).props.status, (await specRec()).props.size], ['draft', 'full']);
    await idle();
    await pm('spec-start:note');
    await answered(/Spec started: "Garage bookings" \(specs\/\S+\) is being written: finish it first/);
    await idle();
  });

  it('the text must have the headings its size needs; decisions are numbered; a plan waits for it', async () => {
    await pm('spec-text:thin');
    await answered(/Spec written: a full spec needs these headings: Goals; Alternatives or Options; Risks; Testing or Test plan or Verification; Rollout or Release or Migration; Open questions/);
    await idle();
    await pm('spec-text:good spec-decide plan-it');
    await answered(/Spec written: \{"spec"/);
    await answered(/Decided: \{"decision":"\S+","number":1\}/);
    await answered(/Planned: the tech spec "Garage bookings" is being written: plan once the user approves it/);
    await idle();
  });
});

describe('a long spec', () => {
  it('is read as its outline, a section at a time, and revised one section at a time', async () => {
    const before = String((await specRec()).props.text);
    const long = before.replace('## Design\nAbout design.', `## Design\n${'The slot table holds one row per bay per hour. '.repeat(300)}`);
    await tool('write', { spec, text: long });
    const r = await tool('read', { spec });
    assert.equal(r.text, undefined, 'a long text is not returned whole');
    assert.deepEqual(r.outline.map((x: any) => x.heading), ['## Context', '## Goals and non-goals', '## Design', '## Alternatives', '## Risks', '## Testing', '## Rollout', '## Open questions']);
    assert.match(r.note, /read it a section at a time with section/);
    assert.match((await tool('read', { spec, section: 'design' })).text, /^## Design\nThe slot table/);
    assert.equal((await tool('read', { spec, whole: true })).text, long, 'the page still gets it whole');

    await tool('write', { spec, section: 'Design', text: '## Design\nAbout design.' });
    assert.equal(String((await specRec()).props.text), before, 'only that section changed');
    await assert.rejects(tool('write', { spec, section: 'Pricing', text: 'x' }), /there is no section "Pricing"; the sections are: Context; Goals and non-goals; Design/);
  });
});

describe('the review', () => {
  it('with a reviewer on the team, a submitted spec goes to them first', async () => {
    const rita = await d.client.call('profiles.save', { name: 'Rita', soul: 'Reviews designs.' });
    await d.client.call('scopes.assign', { scope: `workspaces/${ws}`, profile: rita.id, role: 'reviewer' });
    await pm('spec-submit');
    await answered(/Spec submitted: \{"spec":"\S+","status":"in_review","reviewer":"Rita"\}/);
    const card = await until(async () => (await feed()).find((p) => p.card?.package === 'techspec' && p.card.kind === 'spec') ?? null, 10_000, 'the spec card');
    assert.match(card.summary!, /submitted the tech spec "Garage bookings" for review/);
    await idle();
  });

  it('the reviewer, working in the spec, is told to review it, and sends it back', async () => {
    await d.client.call('workspaces.setBrief', { id: ws, text: '# Garage\n\nOnline MOT bookings.\n' });
    await pm(`delegate-to:Rita:specs/${spec} read-brief spec-context spec-review:changes-long`);
    await answered(/Brief: of Garage, 31 characters/, `specs/${spec}`);
    await answered(/Spec context: <context source="techspec"> The tech spec: "Garage bookings" .*with the reviewer.*Read its Brief first, with read_brief.*You are asked to review it/, `specs/${spec}`);
    await answered(/Spec reviewed: \{"spec":"\S+","status":"changes"\}/, `specs/${spec}`);
    assert.match(String((await specRec()).props.reviewComments), /^Say how double bookings are prevented\. Also check/, 'a review longer than a wake may quote is kept whole');
    await idle();
  });

  it('revised and submitted again, the reviewer approves it for the user; an agent cannot approve it', async () => {
    await pm('spec-text:good spec-submit');
    await answered(/Spec submitted: \{"spec":"\S+","status":"in_review"/);
    await idle();
    await pm(`delegate-to:Rita:specs/${spec} spec-review:approve`);
    await answered(/Spec reviewed: \{"spec":"\S+","status":"awaiting_user"\}/, `specs/${spec}`);
    await idle();
    const s = (await specRec()).props;
    assert.deepEqual([s.status, s.version, s.reviewer, s.verdict], ['awaiting_user', 2, 'Rita', 'approve']);
    await until(async () => (await feed()).find((p) => p.card?.kind === 'spec' && /Rita reviewed the tech spec "Garage bookings": it waits for your approval/.test(p.summary ?? '')) ?? null, 10_000, 'the review card');
  });
});

describe('approved', () => {
  it('the user approves it; the PM plans from it, once', async () => {
    await tool('approve', { spec });
    assert.equal((await specRec()).props.status, 'approved');
    await idle();
    await pm('plan-it');
    const planned = await answered(/Planned: \{"plan"/);
    const plan = JSON.parse(/Planned: (\{.*\})/.exec(planned.text!)![1]).plan;
    await idle();
    await d.client.call('tools.call', { tool: 'plan.approve', args: { plan } });
    await until(async () => ((await specRec()).props.planned === plan ? true : null), 10_000, 'the spec used up by the plan');
    await idle();
    await pm('plan-it');
    await answeredTimes(/Planned: plan new work from an approved tech spec/, 2);
    await idle();
  });

  it('a card’s agent is told the spec it follows and the decisions in force', async () => {
    const [card] = (await d.client.call('entities.query', { collection: 'cards', where: { workspace: ws } })) as Entity[];
    await pm(`delegate-to:Rita:cards/${card.id} spec-context`);
    await answered(/Spec context: <context source="techspec"> This work follows the approved tech spec "Garage bookings".*ADR-1 Postgres for bookings: Postgres: several staff book at once\./, `cards/${card.id}`);
    await idle();
  });

  it('the spec and its decisions read back whole', async () => {
    const s = await tool('read', { spec });
    assert.equal(s.status, 'approved');
    assert.match(s.text, /## Open questions/);
    assert.deepEqual(s.decisions.map((x: any) => [x.number, x.title, x.options.length, x.mine]), [[1, 'Postgres for bookings', 2, true]]);
  });
});

describe('turned off for a workspace', () => {
  it('the PM plans without a spec', async () => {
    assert.deepEqual(await tool('settings', { workspace: ws, required: false }), { workspace: ws, required: false });
    await pm('plan-it');
    await answeredTimes(/Planned: \{"plan"/, 2);
    await idle();
    const plans = (await d.client.call('entities.query', { collection: 'plans', where: { workspace: ws } })) as Entity[];
    assert.equal(plans.length, 2);
  });
});
