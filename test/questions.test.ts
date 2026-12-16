// Questions go up the hierarchy: an agent's ask_user goes to whom it reports
// to on its scope (a worker → the team lead or the PM; a team lead → the PM),
// who answers it or passes it up; only the PM's (and the main agent's) reach
// the user, on a card. One who fails, stays silent or cannot run passes it up
// by itself. The answer goes back to the first asker. Against the fake agent,
// whose question's plan ([Name=act;…]) says what each one asked does.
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
let team: string;
const ids: Record<string, string> = {};

const feed = async (scope: string) => (await d.client.call('home.feed', { scope, limit: 500 })) as Post[];
const idle = () => until(async () => ((await d.client.call('entities.list', { collection: 'sessions', limit: 500 })).every((s) => ['closed', 'failed', 'ready'].includes(String(s.props.status))) ? true : null), 30_000, 'agents idle');
const found = (scope: string, test: (p: Post) => boolean, what: string) => until(async () => (await feed(scope)).find(test) ?? null, 30_000, what);
const questions = async () => (await feed(`workspaces/${ws}`)).filter((p) => p.card?.kind === 'question');
const noApprovals = async () => assert.ok(!(await feed(`workspaces/${ws}`)).some((p) => p.card?.kind === 'approval'), 'no permission asked on the way');

before(async () => {
  const bin = join(box.dir, 'bin');
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, 'claude'), `#!/bin/sh\ncase "$1" in --version) echo "2.1.314 (Claude Code)";; auth) echo '{"loggedIn":true,"authMethod":"claude.ai","apiProvider":"firstParty","subscriptionType":"max"}';; esac\n`, { mode: 0o755 });
  Object.assign(box.env, { DRYDOCK_WAKE_MS: '300', DRYDOCK_ACP_AGENT: JSON.stringify({ command: process.execPath, args: ['--import', TSX, join(import.meta.dirname, 'fixtures', 'fake-agent.ts')] }) });
  d = await box.start();
  await d.client.call('providers.scan');
  await d.client.call('providers.save', { name: 'openai', kind: 'openai', key: 'sk-test-0000000000' });
  ws = (await d.client.call('workspaces.create', { name: 'Garage', folder: { mode: 'new', path: join(box.dir, 'garage') } })).id;
  await idle();
  // the fake PM proposes a Mobile team: Mo its lead, Wes a worker under Mo
  await d.client.call('workspaces.send', { id: ws, text: 'vertical-team:Mobile' });
  const c = await found(`workspaces/${ws}`, (p) => p.card?.kind === 'team', 'the team card');
  await idle();
  for (const m of (await d.client.call('workspaces.decideMember', { post: c.id, add: true })).members) ids[m.name] = m.agent!;
  team = (await d.client.call('workspaces.state', { id: ws })).teams[0].id;
  ids.Dev = (await d.client.call('profiles.save', { name: 'Dev', soul: 'Builds things.', autonomy: 'ask' })).id;
  await d.client.call('scopes.assign', { scope: `workspaces/${ws}`, profile: ids.Dev, role: 'worker' });
});
after(async () => {
  await d?.kill();
  box.cleanup();
});

describe('questions up the hierarchy', () => {
  it('a worker’s question is answered by the PM, never reaching the user; the answer reaches the worker', async () => {
    await d.client.call('chat.send', { scope: `workspaces/${ws}`, to: 'Dev', text: 'ask-up:PM=answer' });
    const asked = await found(`workspaces/${ws}`, (p) => p.authorName === 'Dev' && /^Asks Garage PM:/.test(p.text ?? ''), 'Dev asking the PM');
    assert.equal(asked.text, 'Asks Garage PM:\n1. Which database? [PM=answer] (one of: Postgres / SQLite)\n2. Who signs off? (one or more of: Me / The client)');
    const answer = await found(`workspaces/${ws}`, (p) => p.authorName === 'Garage PM' && /^Answers Dev:/.test(p.text ?? ''), 'the PM answering');
    assert.equal(answer.text, 'Answers Dev:\nPostgres, says Garage PM');
    const back = await found(`workspaces/${ws}`, (p) => p.authorName === 'Dev' && /Garage PM answers the question you asked/.test(p.text ?? ''), 'Dev carrying on');
    assert.match(back.text!, /Garage PM’s answer:\nPostgres, says Garage PM\n\nCarry on/);
    await idle();
    assert.deepEqual(await questions(), [], 'no card for the user');
    await noApprovals();
  });

  it('the PM passes one up: a card for the user, whose answer reaches the worker', async () => {
    await d.client.call('chat.send', { scope: `workspaces/${ws}`, to: 'Dev', text: 'ask-up:PM=up' });
    const [c] = await until(async () => ((await questions()).length ? questions() : null), 30_000, 'the card');
    await idle();
    assert.equal(c.authorName, 'Dev', 'the card says who first asked');
    assert.match(c.summary!, /^Dev asks \(passed up by Garage PM, Drydock\): Which database\?/);
    const data = c.card!.data as { scope: string; profile: string; questions: { question: string; options: string[]; multiple: boolean }[]; via: { name: string }[] };
    assert.deepEqual([data.scope, data.profile, data.via.map((v) => v.name)], [`workspaces/${ws}`, ids.Dev, ['Garage PM', 'Drydock']]);
    assert.deepEqual(data.questions.map((q) => [q.options, q.multiple]), [[['Postgres', 'SQLite'], false], [['Me', 'The client'], true]], 'its options and several answers kept on the way');
    assert.ok((await feed(`workspaces/${ws}`)).some((p) => p.authorName === 'Garage PM' && /^Passes Dev’s question up to Drydock:/.test(p.text ?? '')), 'the PM passes it to the main agent');
    assert.ok((await feed(`workspaces/${ws}`)).some((p) => p.authorName === 'Drydock' && p.kind === 'line' && p.text === 'Passes Dev’s question up to you.'), 'which passes it to the user');
    await d.client.call('home.answer', { post: c.id, answers: [{ picked: ['SQLite'] }, { picked: ['Me'] }] });
    await found(`workspaces/${ws}`, (p) => p.authorName === 'Dev' && /The user says:\nMy answers:\n1\. Which database\? \[PM=up\]\n {3}SQLite/.test(p.text ?? ''), 'the answer reaching Dev');
    assert.ok((await feed(`workspaces/${ws}`)).some((p) => p.kind === 'line' && p.text === 'The user answered Dev’s question: Which database? [PM=up] SQLite · Who signs off? Me'), 'the PM is told');
    await idle();
    await noApprovals();
  });

  it('a vertical’s team: worker → team lead → PM, who answers; the team lead is told', async () => {
    await d.client.call('chat.send', { scope: `teams/${team}`, to: 'Wes', text: 'ask-up:Mo=up;PM=answer' });
    await found(`workspaces/${ws}`, (p) => p.authorName === 'Wes' && /^Asks Mo:/.test(p.text ?? ''), 'Wes asking Mo');
    await found(`workspaces/${ws}`, (p) => p.authorName === 'Mo' && /^Passes Wes’s question up to Garage PM:\n1\. Which database\? \[Mo=up;PM=answer\] \(one of: Postgres \/ SQLite\)/.test(p.text ?? ''), 'Mo passing it up');
    await found(`workspaces/${ws}`, (p) => p.authorName === 'Garage PM' && p.text === 'Answers Wes:\nPostgres, says Garage PM', 'the PM answering');
    await found(`teams/${team}`, (p) => p.authorName === 'Wes' && /Garage PM answers the question you asked on Mobile team/.test(p.text ?? ''), 'Wes carrying on, on its team');
    assert.ok((await feed(`teams/${team}`)).some((p) => p.kind === 'line' && p.text === 'Garage PM answered Wes’s question: Postgres, says Garage PM'), 'Mo is told');
    await idle();
    assert.deepEqual((await questions()).filter((p) => (p.card!.data as { status: string }).status === 'open'), []);
    await noApprovals();
  });

  it('a lead that fails, then a PM that stays silent: it moves up to the user, and never hangs', async () => {
    await d.client.call('chat.send', { scope: `teams/${team}`, to: 'Wes', text: 'ask-up:Mo=fail;PM=silent' });
    await found(`workspaces/${ws}`, (p) => p.text === 'Mo failed, so Wes’s question goes to Garage PM:\n1. Which database? [Mo=fail;PM=silent] (one of: Postgres / SQLite)\n2. Who signs off? (one or more of: Me / The client)', 'moved past Mo');
    await found(`workspaces/${ws}`, (p) => /^Garage PM did not answer, so Wes’s question goes to Drydock:/.test(p.text ?? ''), 'moved past the PM');
    const c = await found(`workspaces/${ws}`, (p) => p.card?.kind === 'question' && (p.card.data as { status: string }).status === 'open', 'the card');
    assert.deepEqual((c.card!.data as { via: { name: string }[] }).via.map((v) => v.name), ['Mo', 'Garage PM', 'Drydock']);
    await idle();
    await d.client.call('home.answer', { post: c.id, answers: [{ picked: ['Postgres'] }, {}] });
    await found(`teams/${team}`, (p) => p.authorName === 'Wes' && /The user says:\nMy answers:/.test(p.text ?? ''), 'the answer reaching Wes');
    assert.ok((await feed(`teams/${team}`)).some((p) => p.kind === 'line' && /^The user answered Wes’s question/.test(p.text ?? '')), 'Mo is told');
    await idle();
  });

  it('a lead that cannot be run (its budget spent) passes it up at once', async () => {
    await d.client.call('scopes.assign', { scope: `teams/${team}`, profile: ids.Mo, role: 'lead', budget: 1 });
    await d.client.call('chat.send', { scope: `teams/${team}`, to: 'Wes', text: 'ask-up:PM=answer' });
    await found(`workspaces/${ws}`, (p) => /^Mo cannot be run now \(Mobile team has used its 1 agent runs for today\), so Wes’s question goes to Garage PM:/.test(p.text ?? ''), 'moved past Mo');
    await found(`workspaces/${ws}`, (p) => p.authorName === 'Garage PM' && p.text === 'Answers Wes:\nPostgres, says Garage PM', 'the PM answering');
    await idle();
  });

  it('the main agent decides like a manager: it answers the PM, and the user is told on Home', async () => {
    await d.client.call('chat.send', { scope: `workspaces/${ws}`, to: 'Dev', text: 'ask-up:PM=up;Drydock=answer' });
    await found(`workspaces/${ws}`, (p) => p.authorName === 'Drydock' && p.text === 'Answers Dev:\nPostgres, says Drydock', 'the main agent answering');
    await found(`workspaces/${ws}`, (p) => p.authorName === 'Dev' && /Drydock answers the question you asked/.test(p.text ?? ''), 'Dev carrying on');
    const told = await found('home', (p) => p.authorName === 'Drydock' && /^Decided for Dev \(Garage\):/.test(p.text ?? ''), 'the user told on Home');
    assert.equal(told.attention, 'fyi', 'to read when they like, not a decision');
    await idle();
    assert.deepEqual((await questions()).filter((p) => (p.card!.data as { status: string }).status === 'open'), [], 'nothing reached the user');
  });

  it('the PM’s own question goes through the main agent, which passes it up; answering one never needs a permission', async () => {
    const before = (await questions()).length;
    await d.client.call('workspaces.send', { id: ws, text: 'ask-user' });
    const c = await until(async () => ((await questions()).length > before ? (await questions()).at(-1) : null), 30_000, 'the PM’s card');
    assert.equal(c.authorName, 'Garage PM');
    assert.deepEqual((c.card!.data as { via: { name: string }[] }).via.map((v) => v.name), ['Drydock']);
    await idle();
    await d.client.call('workspaces.send', { id: ws, text: 'use-tool: mcp__drydock__answer' });
    await found(`workspaces/${ws}`, (p) => /Tool: allow/.test(p.text ?? ''), 'the tool allowed');
    await idle();
    await assert.rejects(d.client.call('home.reply', { text: 'x' }), /only an agent session/);
  });
});

describe('a report while all that is left waits on the user', () => {
  it('does not wake the PM; the user’s next word does, with the report', async () => {
    const pmWakes = async () => (await d.client.call('entities.list', { collection: 'sessions', limit: 500 })).filter((x) => x.props.origin === 'wake' && x.props.scope === `workspaces/${ws}`).length;
    await d.client.call('workspaces.send', { id: ws, text: 'brief:Bookings' });
    await idle();
    await d.client.call('workspaces.send', { id: ws, text: 'submit-brief' });
    await idle();
    const a = await d.client.call('workspaces.activity', { id: ws });
    assert.ok(a.items.length && a.items.every((i) => i.waiting === 'you'), `parked on the user: ${JSON.stringify(a.items.map((i) => i.text))}`);
    const before = await pmWakes();
    await d.client.call('chat.send', { scope: `workspaces/${ws}`, to: 'Dev', text: 'report: Wired the booking form' });
    await found(`workspaces/${ws}`, (p) => p.card?.kind === 'report' && p.authorName === 'Dev', 'the report');
    await idle();
    await new Promise((r) => setTimeout(r, 1500)); // more than a wake's batch (300 ms)
    assert.equal(await pmWakes(), before, 'the PM is not woken for it');
    // the user acts: the PM is woken, and told what was held
    await d.client.call('workspaces.approveBrief', { id: ws });
    await until(async () => {
      for (const x of (await d.client.call('entities.list', { collection: 'sessions', limit: 500 })).filter((x) => x.props.scope === `workspaces/${ws}` && x.props.role === 'lead')) {
        const first = (await d.client.call('agents.transcript', { session: x.id, after: 0 })).entries.find((e) => e.kind === 'user')?.text ?? '';
        if (/Reports that came in while the work waited on the user[^\n]*\n- Dev, worker on Garage, reports: Wired the booking form/.test(first) && /approved the Brief/i.test(first)) return true;
      }
      return null;
    }, 30_000, 'the PM run with the held report');
    await idle();
  });
});

