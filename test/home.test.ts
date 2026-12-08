// Home (H1): the user talks to the main agent; each message is a fresh run
// with Drydock's digest; it can hand tasks to other agents, whose cards
// follow them; what agents wait on is posted on Home. Against the fake agent.
import { strict as assert } from 'node:assert';
import { createRequire } from 'node:module';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import type { Post } from '@drydock/sdk';
import { Sandbox, until, type Proc } from './helpers.js';

const box = new Sandbox();
const TSX = createRequire(import.meta.url).resolve('tsx');
let d: Proc;

const feed = async () => (await d.client.call('home.feed', { scope: 'home' })) as Post[];
const lastFrom = async (author: string) => (await feed()).filter((p) => p.authorName === author).at(-1);
const status = async (session: string) => (await d.client.call('entities.get', { collection: 'sessions', id: session }))!.props.status;

before(async () => {
  const bin = join(box.dir, 'bin');
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, 'claude'), `#!/bin/sh\ncase "$1" in --version) echo "2.1.314 (Claude Code)";; auth) echo '{"loggedIn":true,"authMethod":"claude.ai","apiProvider":"firstParty","subscriptionType":"max"}';; esac\n`, { mode: 0o755 });
  Object.assign(box.env, { DRYDOCK_ACP_AGENT: JSON.stringify({ command: process.execPath, args: ['--import', TSX, join(import.meta.dirname, 'fixtures', 'fake-agent.ts')] }) });
  d = await box.start();
  await d.client.call('providers.scan');
  // one provider only (the signed-in Claude Code): delegation, an automated run, runs on it
  assert.deepEqual((await d.client.call('providers.list')).policy, { providers: ['anthropic'], needed: 1, automated: true, requireTwo: false });
  await d.client.call('profiles.save', { name: 'Helper', soul: 'Does small jobs.', autonomy: 'ask' });
});
after(async () => {
  await d?.kill();
  box.cleanup();
});

describe('the main agent', () => {
  it('exists from the start, is called Drydock, and cannot be removed', async () => {
    const main = (await d.client.call('entities.get', { collection: 'agent_profiles', id: 'main' }))!;
    assert.deepEqual([main.props.name, main.props.main], ['Drydock', true]);
    assert.match((await d.client.call('profiles.get', { id: 'main' })).soul, /chief of staff/);
    await assert.rejects(d.client.call('profiles.delete', { id: 'main' }), /cannot be removed/);
  });

  it('answers a message on Home in a fresh run, told what is going on, and the run ends', async () => {
    const { post, session } = await d.client.call('home.send', { text: 'hello there' });
    await until(async () => (await lastFrom('Drydock')) ?? null, 30_000, 'the answer');
    const posts = await feed();
    assert.deepEqual(posts.map((p) => [p.authorName, p.kind]), [['You', 'text'], ['Drydock', 'text']]);
    assert.equal(posts[0].id, post);
    assert.equal(posts[0].session, session);
    // what the user said and the answer to it stay open; the answer says how long it took (R1)
    assert.deepEqual(posts.map((p) => p.attention), ['conversation', 'conversation']);
    assert.equal(typeof posts[1].took, 'number');
    assert.equal(typeof posts[1].steps, 'number');
    const answer = posts[1].text!;
    assert.match(answer, /What is going on \(kept by Drydock/, 'the digest was in its prompt');
    assert.match(answer, /The user says:\nhello there/);
    assert.match(answer, /system=append:You are Drydock, an agent in Drydock/);
    await until(async () => ((await status(session)) === 'closed' ? true : null), 10_000, 'the run closed');
    assert.ok((await d.client.call('entities.get', { collection: 'sessions', id: session }))!.props.headline);
  });

  it('posts progress as updates, folded in the chat, with their technical detail; something to read later as fyi', async () => {
    await d.client.call('home.send', { text: 'post-progress' });
    const plan = await until(async () => (await feed()).find((p) => p.text === 'Push notifications plan drafted') ?? null, 30_000, 'the posts');
    const line = (await feed()).find((p) => p.text === 'Packages resolved')!;
    assert.deepEqual([line.kind, line.attention, line.detail], ['line', 'update', 'pub get: 142 resolved']);
    assert.deepEqual([plan.kind, plan.attention, plan.detail], ['text', 'fyi', null]);
  });

  it('sends a progress line in jargon back to the agent once, with what to say instead; the next is posted', async () => {
    await d.client.call('home.send', { text: 'post-jargon' });
    const answer = await until(async () => ((await lastFrom('Drydock'))?.text?.includes('Post 2:') ? (await lastFrom('Drydock'))!.text! : null), 30_000, 'the answer');
    assert.match(answer, /Post 1: text is what the user reads first.*“worktree”: say the agent’s copy of the project/);
    assert.match(answer, /Post 2: posted/);
    const line = (await feed()).filter((p) => p.text === 'Merged the branch into the worktree');
    assert.equal(line.length, 1);
    assert.equal(line[0].detail, 'git merge main', 'the technical record is kept whole');
  });

  it('keeps an attached file, and tells the agent where it is', async () => {
    const { path } = await d.client.call('home.attach', { name: 'brief.txt', data: Buffer.from('The brief').toString('base64') });
    assert.ok(existsSync(path));
    assert.equal(readFileSync(path, 'utf8'), 'The brief');
    await d.client.call('home.send', { text: 'read this', attachments: [path] });
    await until(async () => ((await lastFrom('Drydock'))?.text?.includes(path) ? true : null), 30_000, 'the answer naming the file');
    assert.match((await feed()).filter((p) => p.authorName === 'You').at(-1)!.text!, /📎 brief\.txt/);
  });
});

describe('handing work on', () => {
  let delegated: string;

  it('the main agent gives an agent a task; its card follows the run, and its report is there to read', async () => {
    await d.client.call('home.send', { text: 'delegate: tidy the README' });
    const card = await until(async () => (await feed()).find((p) => p.kind === 'card' && p.card?.kind === 'task') ?? null, 30_000, 'the task card');
    assert.equal(card.authorName, 'Drydock');
    assert.deepEqual(card.card!.data, { agent: 'Helper', task: 'tidy the README' });
    assert.equal(card.attention, 'update', 'a task handed on is progress, not a decision');
    delegated = card.follows!.slice('sessions/'.length);
    const rec = (await d.client.call('entities.get', { collection: 'sessions', id: delegated }))!.props;
    assert.deepEqual([rec.origin, String(rec.label).split(' · ')[0]], ['delegate', 'Helper']);
    await until(async () => ((await status(delegated)) === 'closed' ? true : null), 30_000, 'the task done');
    const r = await d.client.call('home.reportOf', { session: delegated, depth: 'summary' });
    assert.match(r.text, /Drydock gives you this task:\ntidy the README/);
    assert.ok(r.headline);
    assert.match(await (await d.client.call('home.digest')).text, /Finished in the last day:\n- Helper: /);
  });

  it('what an agent waits on is posted on Home, and answered from there', async () => {
    await d.client.call('home.send', { text: 'delegate: ask before you edit' });
    const card = await until(async () => (await feed()).find((p) => p.card?.kind === 'approval') ?? null, 30_000, 'the approval card');
    assert.equal(card.attention, 'needs-you');
    const data = card.card!.data as { request: string; options: { optionId: string }[] };
    assert.deepEqual(data.options.map((o) => o.optionId), ['allow', 'reject']);
    const session = card.follows!.slice('sessions/'.length);
    await d.client.call('agents.permit', { session, request: data.request, optionId: 'allow' });
    await until(async () => ((await status(session)) === 'closed' ? true : null), 30_000, 'the task done');
  });

  it('agents show cards in their own scope; only agent sessions post', async () => {
    await d.client.call('home.send', { text: 'card: remember the MOT on Friday' });
    await until(async () => ((await lastFrom('Drydock'))?.text?.includes('Card: shown / an agent shows core cards of kind text, findings or workspace; nonsense is not one') ? true : null), 30_000, 'the card');
    const c = (await feed()).find((p) => p.card?.kind === 'text')!;
    assert.deepEqual([c.scope, c.summary, (c.card!.data as { body: string }).body], ['home', 'A highlighted note', 'remember the MOT on Friday']);
    await assert.rejects(d.client.call('home.post', { text: 'x' }), /only an agent session/);
  });

  it('the catalog lists the packages and the agents', async () => {
    const c = await d.client.call('home.catalog');
    assert.deepEqual(c.agents.map((a) => [a.name, a.main]).sort(), [['Drydock', true], ['Helper', false]]);
    assert.equal(c.agents.find((a) => a.name === 'Helper')!.role, 'Does small jobs.');
  });
});
