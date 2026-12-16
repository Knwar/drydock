// The Tech spec package: new work is planned only from an approved spec. The
// PM starts it, writes it (or has the architect write it in its scope) with
// its decisions, submits it; a fresh reader reads it alone and its author
// compares; the team's reviewer, handed it fresh, gives findings that settle,
// in capped rounds; the user approves it; then the PM plans, a card's agent
// is told the decisions, and a phase done has its code checked against the
// spec. A workspace can turn the requirement off. Against the fake agent.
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

  it('asks a model through its ask capability, which it shows; no one else asks that way', async () => {
    const info = ((await d.client.call('packages.list')) as any[]).find((p) => p.name === 'techspec');
    assert.equal(info.capabilities.ask, true);
    await assert.rejects(d.client.call('packages.ask', { prompt: 'Hello', title: 'x' }), /only a package with the ask capability asks a model/);
  });

  it('a workspace requires a spec unless the user turns it off', async () => {
    assert.deepEqual(await tool('settings', { workspace: ws }), { workspace: ws, required: true, rounds: 3 });
  });
});

describe('before a spec', () => {
  it('the PM is told to start one, and a plan is refused', async () => {
    await pm('spec-context plan-it');
    await answered(/Spec context: .*Tech specs: work sized L \(several features, a new area\) is planned only from an approved tech spec/);
    await answered(/Your team has no architect: when work sized L comes, propose one/);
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
  it('is read as its outline, by section (several in one call), and revised by section', async () => {
    const before = String((await specRec()).props.text);
    const long = before.replace('## Design\nAbout design.', `## Design\n${'The slot table holds one row per bay per hour. '.repeat(300)}`);
    await tool('write', { spec, text: long });
    const r = await tool('read', { spec });
    assert.equal(r.text, undefined, 'a long text is not returned whole');
    assert.deepEqual(r.outline.map((x: any) => x.heading), ['## Context', '## Goals and non-goals', '## Design', '## Alternatives', '## Risks', '## Testing', '## Rollout', '## Open questions']);
    assert.match(r.note, /read the sections you need in one call \(sections: \[\.\.\.\]\)/);
    const two = await tool('read', { spec, sections: ['design', 'Risks', 'Pricing'] });
    assert.deepEqual(two.sections.map((x: any) => x.section), ['Design', 'Risks']);
    assert.deepEqual([two.notFound, two.headings.length], [['Pricing'], 8], 'one not there is named; the others still come');
    assert.match((await tool('read', { spec, section: 'design' })).text, /^## Design\nThe slot table/);
    assert.equal((await tool('read', { spec, whole: true })).text, long, 'the page still gets it whole');

    await tool('write', { spec, section: 'Design', text: '## Design\nAbout design.' });
    assert.equal(String((await specRec()).props.text), before, 'only that section changed');
    await tool('write', { spec, sections: [{ section: 'Risks', text: 'Bays double-booked.' }, { section: 'Rollout', text: '## Rollout\nAll at once.' }] });
    const now = String((await specRec()).props.text);
    assert.match(now, /## Risks\nBays double-booked\.\n\n## Testing/);
    assert.match(now, /## Rollout\nAll at once\.\n\n## Open questions/);
    await assert.rejects(tool('write', { spec, section: 'Pricing', text: 'x' }), /there is no section "Pricing"; the sections are: Context; Goals and non-goals; Design/);
  });
});

describe('the fresh reading', () => {
  it('a submitted spec is read first by a fresh reader, on another provider, and comes back to its author', async () => {
    const rita = await d.client.call('profiles.save', { name: 'Rita', soul: 'Reviews designs.' });
    await d.client.call('scopes.assign', { scope: `workspaces/${ws}`, profile: rita.id, role: 'reviewer' });
    await pm('spec-submit');
    await answered(/Spec submitted: \{"spec":"\S+","status":"checking"/);
    await until(async () => ((await specRec()).props.status === 'checked' ? true : null), 30_000, 'the fresh reading');
    const reading = (await tool('read', { spec })).reading;
    assert.deepEqual([reading.paraphrase, reading.guesses, reading.current], ['A fresh reading: a booking site. mcp=none', ['how a booking is stored'], true], 'it read the spec alone, with no tools');
    const sessions = (await d.client.call('entities.list', { collection: 'sessions', limit: 500 })) as Entity[];
    const asked = sessions.find((x) => /A fresh reading of "Garage bookings"/.test(String(x.props.title)))!;
    const submitted = sessions.find((x) => /spec-submit/.test(String(x.props.title)))!;
    assert.notEqual(asked.props.option, submitted.props.option, 'another provider than the author’s read it');
    await until(async () => (await feed()).find((p) => /A fresh reader read the tech spec "Garage bookings" \(its first reading\), and had to guess 1 point: back to its author/.test(p.text ?? '')) ?? null, 10_000, 'the reading posted');
    await idle();
    // on the live panel: with its author, to compare the reading
    const item = (await d.client.call('workspaces.activity', { id: ws })).items.find((i) => i.source === 'techspec')!;
    assert.match(item.text, /^The tech spec “Garage bookings” is back with .+, to compare its first fresh reading with what was meant$/);
    assert.deepEqual([item.waiting, item.scope, item.href], ['agent', `specs/${spec}`, `p/techspec/spec/${spec}`]);
  });

  it('its author says it compared before it goes to the reviewer', async () => {
    await assert.rejects(tool('submit', { spec, summary: 'A booking site on Postgres.' }), /a fresh reader read it as: A fresh reading: a booking site\. .*It had to guess: how a booking is stored/);
    await pm('spec-confirm');
    await answered(/Spec confirmed: \{"spec":"\S+","status":"in_review","reviewer":"Rita"\}/);
    const card = await until(async () => (await feed()).find((p) => p.card?.package === 'techspec' && p.card.kind === 'spec') ?? null, 10_000, 'the spec card');
    assert.match(card.summary!, /submitted the tech spec "Garage bookings" for review$/);
    await idle();
  });
});

describe('the review', () => {
  it('the reviewer, handed it fresh, works without its memory, and sends it back only for a blocker or major', async () => {
    await d.client.call('workspaces.setBrief', { id: ws, text: '# Garage\n\nOnline MOT bookings.\n' });
    await pm(`delegate-fresh-to:Rita:specs/${spec} read-brief spec-context memory-check spec-review:nits spec-review:changes-long`);
    await answered(/Brief: of Garage, 31 characters/, `specs/${spec}`);
    await answered(/Spec context: <context source="techspec"> The tech spec: "Garage bookings" .*with the reviewer.*Read its Brief first, with read_brief.*You are asked to review it \(round 1 of 3\).*A fresh reader, given the spec alone, had to guess: - how a booking is stored/, `specs/${spec}`);
    await answered(/Memory: none/, `specs/${spec}`);
    await answered(/Spec reviewed: send it back only for a blocker or major finding: nits alone are suggestions/, `specs/${spec}`);
    await answered(/Spec reviewed: \{"spec":"\S+","status":"changes","round":1,"open":\["F1"\]\}/, `specs/${spec}`);
    const s = (await specRec()).props;
    assert.match(String(s.reviewComments), /^F1 \(blocker\) Say how double bookings are prevented\. Also check/, 'a review longer than a wake may quote is kept whole');
    assert.deepEqual((s.findings as any[]).map((f) => [f.id, f.severity, f.status]), [['F1', 'blocker', 'open']]);
    const fresh = ((await d.client.call('entities.list', { collection: 'sessions', limit: 500 })) as Entity[]).find((x) => x.props.scope === `specs/${spec}` && x.props.origin === 'delegate')!;
    assert.equal(fresh.props.fresh, true);
    await idle();
  });

  it('its author answers each open finding; a spec edited after its reading is read again, stops for the user when no reader can run, and goes on unread when one answers nothing', async () => {
    await assert.rejects(tool('submit', { spec, summary: 'A booking site on Postgres.' }), /answer each open finding first, with answers \(fixed, or contested with why\): F1 \(blocker\) Say how double bookings/);
    const text = String((await specRec()).props.text).replace('## Design\nAbout design.', '## Design\nAbout design. A unique slot per bay and hour prevents double bookings. READER-FAILS');
    await tool('write', { spec, text });
    await assert.rejects(tool('submit', { spec, summary: 'x', answers: [{ id: 'F1', outcome: 'contested' }] }), /say why you contest F1/);
    // a reader that cannot run at all (its provider refuses the model, said as text the way Codex says it): the spec stops for the user, once, with the provider's words
    await tool('write', { spec, text: text.replace('READER-FAILS', 'READER-REFUSED') });
    assert.equal((await tool('submit', { spec, summary: 'A booking site on Postgres.', answers: [{ id: 'F1', outcome: 'fixed', why: 'Design says how.' }] })).status, 'checking');
    await until(async () => ((await specRec()).props.status === 'reader_failed' ? true : null), 30_000, 'stopped for the user');
    assert.match((await tool('read', { spec })).reading.failed, /could not run: The 'gpt-9-test' model is not supported when using Codex with a ChatGPT account\./);
    const stopped = await until(async () => (await feed()).find((p) => /^A fresh reader could not read the tech spec "Garage bookings": .*gpt-9-test.* It waits for you/.test(p.text ?? '')) ?? null, 10_000, 'said once');
    assert.ok(!(await feed()).some((p) => p.at > stopped.at && p.author.startsWith('agent:')), 'nobody is woken to hand it on');
    const item = (await d.client.call('workspaces.activity', { id: ws })).items.find((i) => i.source === 'techspec')!;
    assert.deepEqual([item.waiting, item.stalled], ['you', false], 'it waits on the user, so nothing nudges it on a timer');
    assert.match(item.text, /gpt-9-test/);
    const sessions = async () => ((await d.client.call('entities.list', { collection: 'sessions', limit: 500 })) as Entity[]).length;
    const runs = await sessions();
    await new Promise((r) => setTimeout(r, 1500));
    assert.equal(await sessions(), runs, 'and no run starts');
    // once the reader is fixed, its author submits it again
    await tool('write', { spec, text });
    assert.equal((await tool('submit', { spec, summary: 'A booking site on Postgres.' })).status, 'checking');
    await until(async () => ((await specRec()).props.status === 'in_review' ? true : null), 30_000, 'on to the reviewer, unread');
    assert.match((await tool('read', { spec })).reading.failed, /the reader answered nothing/);
    await until(async () => (await feed()).find((p) => /submitted the tech spec "Garage bookings" for review \(not read by a fresh reader first\)/.test(p.summary ?? '')) ?? null, 10_000, 'the unread card');
    await idle();
  });

  it('round 2: a fix that is not one stays open, under its id; a contested finding is settled', async () => {
    const r = await tool('review', { spec, verdict: 'changes', still: [{ id: 'F1', why: 'It does not say what happens when two book at once.' }], findings: [{ severity: 'major', what: 'Name the SMS provider.', where: 'Design' }, { severity: 'nit', what: 'Shorter Context.' }] });
    assert.deepEqual([r.status, r.round, r.open], ['changes', 2, ['F1', 'F2']]);
    await tool('submit', { spec, summary: 'A booking site on Postgres.', answers: [{ id: 'F1', outcome: 'fixed', why: 'The second booking is refused.' }, { id: 'F2', outcome: 'contested', why: 'ADR-1 leaves the provider to the first spike.' }] });
    await until(async () => ((await specRec()).props.status === 'in_review' ? true : null), 30_000, 'back with the reviewer');
    await assert.rejects(tool('review', { spec, verdict: 'changes', still: [{ id: 'F2', why: 'It must be named.' }] }), /F2 is settled: its author contested it \(ADR-1 leaves the provider to the first spike\.\); only the user reopens it/);
    await idle();
  });

  it('at the cap, it goes to the user with what is still open', async () => {
    const r = await tool('review', { spec, verdict: 'changes', still: [{ id: 'F1', why: 'Still no word on refunds.' }] });
    assert.deepEqual([r.status, r.round, r.open, r.capped], ['awaiting_user', 3, ['F1'], true]);
    const s = await tool('read', { spec });
    assert.deepEqual(s.findings.map((f: any) => [f.id, f.status]), [['F1', 'open'], ['F2', 'contested'], ['F3', 'nit']]);
    await until(async () => (await feed()).find((p) => p.card?.kind === 'spec' && /Rita|the reviewer/.test(p.summary ?? '') && /still has 1 open finding on the tech spec "Garage bookings" after 3 rounds/.test(p.summary ?? '')) ?? null, 10_000, 'the capped card');
    await idle();
  });

  it('the user reopens a contested finding and sends it back for another round; reviewed, it waits for the user', async () => {
    assert.deepEqual(await tool('reopen', { spec, finding: 'F2' }), { reopened: 'F2' });
    await tool('send_back', { spec, comments: 'One more round, please.' });
    assert.deepEqual([(await specRec()).props.status, (await specRec()).props.rounds], ['changes', 4]);
    await idle();
    await tool('submit', { spec, summary: 'A booking site on Postgres.', answers: [{ id: 'F1', outcome: 'fixed', why: 'Refunds are in Design.' }, { id: 'F2', outcome: 'fixed', why: 'Brevo, in Design.' }] });
    await until(async () => ((await specRec()).props.status === 'in_review' ? true : null), 30_000, 'back with the reviewer');
    await idle();
    await pm(`delegate-fresh-to:Rita:specs/${spec} spec-review:approve`);
    await answered(/Spec reviewed: \{"spec":"\S+","status":"awaiting_user","round":4,"open":\[\]\}/, `specs/${spec}`);
    await idle();
    const s = (await specRec()).props;
    assert.deepEqual([s.status, s.reviewer, s.verdict, (s.findings as any[]).map((f) => f.status)], ['awaiting_user', 'Rita', 'approve', ['closed', 'closed', 'nit']]);
    await until(async () => (await feed()).find((p) => p.card?.kind === 'spec' && /Rita reviewed the tech spec "Garage bookings": it waits for your approval/.test(p.summary ?? '')) ?? null, 10_000, 'the review card');
    const item = (await d.client.call('workspaces.activity', { id: ws })).items.find((i) => i.source === 'techspec')!;
    assert.deepEqual([item.text, item.waiting, item.stalled], ['The tech spec “Garage bookings” waits for your approval; plans start from it', 'you', false]);
  });
});

describe('approved', () => {
  it('the user approves it; the PM plans from it, once', async () => {
    const starter = async () => (await d.client.call('workspaces.state', { id: ws })).starter;
    assert.equal((await starter())?.spec, false, 'the starter list waits for the first spec');
    await tool('approve', { spec });
    assert.equal((await specRec()).props.status, 'approved');
    assert.deepEqual([(await starter())?.spec, (await starter())?.card], [true, false]);
    await idle();
    await pm('plan-it');
    const planned = await answered(/Planned: \{"plan"/);
    const plan = JSON.parse(/Planned: (\{.*\})/.exec(planned.text!)![1]).plan;
    await idle();
    assert.ok((await d.client.call('workspaces.activity', { id: ws })).items.some((i) => i.source === 'plan' && i.waiting === 'you' && /waits for your approval/.test(i.text)), 'the plan waits for the user on the live panel');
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
    const told = await answered(/Spec context: <context source="techspec"> This work follows the approved tech spec "Garage bookings".*ADR-1 Postgres for bookings: Postgres: several staff book at once\./, `cards/${card.id}`);
    assert.doesNotMatch(told.text!, /When you review a change on this card/, 'a worker is not told how to review');
    await idle();
    // the card's reviewer checks a change against the section the card points at
    const vic = await d.client.call('profiles.save', { name: 'Vic', soul: 'Reviews code.' });
    await d.client.call('scopes.assign', { scope: `cards/${card.id}`, profile: vic.id, role: 'reviewer' });
    await pm(`delegate-to:Vic:cards/${card.id} spec-context`);
    await answered(/Spec context: .*follows the approved tech spec "Garage bookings".*When you review a change on this card: read the spec section its description points at .*Send it back for a departure it does not explain\..*ADR-1/, `cards/${card.id}`);
    await idle();
  });

  it('the spec and its decisions read back whole', async () => {
    const s = await tool('read', { spec });
    assert.equal(s.status, 'approved');
    assert.match(s.text, /## Open questions/);
    assert.deepEqual(s.decisions.map((x: any) => [x.number, x.title, x.options.length, x.mine]), [[1, 'Postgres for bookings', 2, true]]);
  });
});

describe('changed after it was approved', () => {
  it('its author (or the PM) reopens it to write in what was settled since; it goes to the user again', async () => {
    assert.equal((await specRec()).props.status, 'approved');
    const text = String((await specRec()).props.text);
    await assert.rejects(tool('write', { spec, text }), /the spec is approved: to write in what was settled since, reopen it first with techspec\.revise/);
    await assert.rejects(tool('revise', { spec }), /say what changed/);
    const r = await tool('revise', { spec, why: 'Stop cancels the running tools (ADR-11)' });
    assert.deepEqual([r.status, (await specRec()).props.status, (await specRec()).props.approvedAt], ['draft', 'draft', undefined]);
    await until(async () => (await feed()).find((p) => /reopened the approved tech spec "Garage bookings" to write in: Stop cancels the running tools \(ADR-11\)\. It comes back to you for approval; the plan made from it stays/.test(p.text ?? '')) ?? null, 10_000, 'the reopening said');
    await assert.rejects(tool('revise', { spec, why: 'again' }), /techspec\.revise reopens an approved one/);
    await idle();
  });

  it('one fresh reading a round: once its author has compared it, what it submits next goes on unread', async () => {
    // (earlier tests left the stand-in reader's markers in it)
    let text = String((await specRec()).props.text).replace(/ ?READER-(FAILS|REFUSED)/g, '');
    const before = Number((await specRec()).props.readings ?? 0);
    text = text.replace('## Design\n', `## Design\nStop cancels the running tools (1).\n`);
    await tool('write', { spec, text });
    await tool('submit', { spec, summary: 'A booking site on Postgres; Stop cancels tools.' });
    await until(async () => ((await specRec()).props.status === 'checked' ? true : null), 30_000, 'the reading');
    assert.equal((await specRec()).props.roundReadings, 1);
    await idle();
    // the author revises after comparing, and submits: on to the reviewer, not read again
    text = text.replace('## Design\n', `## Design\nStop cancels the running tools (2).\n`);
    await tool('write', { spec, text });
    const out = await tool('submit', { spec, summary: 'A booking site on Postgres; Stop cancels tools.' });
    assert.equal(out.status, 'in_review', 'gone on unread');
    assert.equal((await specRec()).props.readings, before + 1, 'read once this round');
    assert.equal((await specRec()).props.roundReadings, 0, 'counted afresh from here');
    assert.deepEqual((await tool('read', { spec })).reading.guesses, ['how a booking is stored'], 'what it guessed stays on the spec');
    await idle();
    await tool('approve', { spec });
    assert.deepEqual([(await specRec()).props.status, !!(await specRec()).props.planned], ['approved', true], 'approved again; its plan stays');
    await idle();
  });
});

describe('the drift check', () => {
  it('a phase done has its code checked against the spec, by a reviewer handed it fresh', async () => {
    const [phase] = (await d.client.call('entities.query', { collection: 'phases', where: { workspace: ws } })) as Entity[];
    await d.client.call('entities.save', { collection: 'phases', id: phase.id, props: { ...phase.props, status: 'done' }, ifHash: phase.hash });
    await until(async () => (await feed()).find((p) => /is done: its code is checked against the tech spec "Garage bookings"/.test(p.text ?? '')) ?? null, 10_000, 'the drift check asked for');
    assert.equal(((await specRec()).props.driftDue as any).phase, phase.id);
    await idle();
    await pm(`delegate-fresh-to:Rita:specs/${spec} spec-context spec-drift:2`);
    await answered(/Spec context: .*You are asked for a drift check: the phase ".+" is done/, `specs/${spec}`);
    await answered(/Drifted: \{"spec":"\S+","phase":"\S+","differences":2\}/, `specs/${spec}`);
    await idle();
    const s = await tool('read', { spec });
    assert.deepEqual(s.drift.map((r: any) => [r.phase, r.by, r.differences.map((x: any) => x.kind)]), [[phase.id, 'Rita', ['missing', 'shortcut']]]);
    assert.equal((await specRec()).props.driftDue, undefined);
    await until(async () => (await feed()).find((p) => /Rita checked .+ against the tech spec "Garage bookings": 2 differences/.test(p.summary ?? '')) ?? null, 10_000, 'the drift posted');
    assert.equal((await tool('drift', { spec, phase: phase.id, differences: [] })).differences, 0, 'checked again, it replaces the report');
    assert.deepEqual((await tool('read', { spec })).drift.map((r: any) => r.differences.length), [0]);
    await idle();
  });
});

describe('turned off for a workspace', () => {
  it('the PM plans without a spec', async () => {
    assert.deepEqual(await tool('settings', { workspace: ws, required: false }), { workspace: ws, required: false, rounds: 3 });
    await pm('plan-it');
    await answeredTimes(/Planned: \{"plan"/, 2);
    await idle();
    const plans = (await d.client.call('entities.query', { collection: 'plans', where: { workspace: ws } })) as Entity[];
    assert.equal(plans.length, 2);
  });
});

describe('the starter list', () => {
  it('retires once the workspace’s first card is done', async () => {
    assert.ok((await d.client.call('workspaces.state', { id: ws })).starter);
    const [card] = (await d.client.call('entities.query', { collection: 'cards', where: { workspace: ws } })) as Entity[];
    await d.client.call('entities.save', { collection: 'cards', id: card.id, props: { ...card.props, lane: 'done' }, ifHash: card.hash });
    assert.equal((await d.client.call('workspaces.state', { id: ws })).starter, null);
    await idle();
  });
});
