// Changes held for review (H4): a card's code is written on its own branch and
// merged only when the user approves; the reviewer agent looks first; a comment
// goes back to the same worker and the next version shows what changed since;
// Board approves a phase of cards together; held note edits apply on approval;
// a note an agent makes at once can be undone. Against the fake agent.
import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import type { Post } from '@drydock/sdk';
import { Sandbox, until, type Proc } from './helpers.js';

const box = new Sandbox();
const TSX = createRequire(import.meta.url).resolve('tsx');
const repo = join(box.dir, 'repo');
let d: Proc;
let project: string;
const ids: Record<string, string> = {};

const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' }).trim();
const feed = async (scope: string) => (await d.client.call('home.feed', { scope, limit: 200 })) as Post[];
const idle = () => until(async () => ((await d.client.call('entities.list', { collection: 'sessions', limit: 500 })).every((s) => ['closed', 'failed', 'ready'].includes(String(s.props.status))) ? true : null), 30_000, 'agents idle');
const setOf = async (card: string) => (await d.client.call('entities.query', { collection: 'changesets', where: { scope: `cards/${card}` } })).at(-1);
const cardIn = async (title: string, phase?: string) => (await d.client.call('entities.save', { collection: 'cards', props: { title, workspace: project, lane: 'queued', ...(phase ? { phase } : {}) } })).id;
const reviewCard = (title: string) => until(async () => (await feed('home')).find((p) => p.card?.kind === 'review' && (p.card.data as { title: string }).title === title) ?? null, 30_000, `the review of ${title}`);

before(async () => {
  mkdirSync(repo, { recursive: true });
  git('init', '-q', '-b', 'main');
  writeFileSync(join(repo, 'README.md'), 'Punjab Garage\n');
  git('add', '-A');
  git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'start');
  const bin = join(box.dir, 'bin');
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, 'claude'), `#!/bin/sh\ncase "$1" in --version) echo "2.1.314 (Claude Code)";; auth) echo '{"loggedIn":true,"authMethod":"claude.ai","apiProvider":"firstParty","subscriptionType":"max"}';; esac\n`, { mode: 0o755 });
  Object.assign(box.env, { DRYDOCK_WAKE_MS: '300', DRYDOCK_ACP_AGENT: JSON.stringify({ command: process.execPath, args: ['--import', TSX, join(import.meta.dirname, 'fixtures', 'fake-agent.ts')] }) });
  d = await box.start();
  await d.client.call('providers.scan');
  await d.client.call('providers.save', { name: 'openai', kind: 'openai', key: 'sk-test-0000000000' });
  for (const source of ['bundled:board']) await d.client.call('packages.enable', { name: (await d.client.call('packages.install', { source })).name });
  project = (await d.client.call('workspaces.create', { name: 'Punjab Garage', folder: { mode: 'existing', path: repo }, pm: false })).id;
  for (const name of ['Dev', 'Rev']) ids[name] = (await d.client.call('profiles.save', { name, soul: `${name} of the team.`, autonomy: 'ask' })).id;
});
after(async () => {
  await d?.kill();
  box.cleanup();
});

describe('code held on the card’s branch', () => {
  let card: string;
  let cs: string;

  it('the worker writes on its own branch; the reviewer sends it back; the second version reaches the user', async () => {
    card = await cardIn('Wire the booking form');
    await d.client.call('scopes.assign', { scope: `cards/${card}`, profile: ids.Rev, role: 'reviewer' });
    await d.client.call('scopes.assign', { scope: `cards/${card}`, profile: ids.Dev, role: 'worker' });
    await d.client.call('scopes.say', { scope: `cards/${card}`, to: ids.Dev, text: 'write:form.txt=Booking_form submit: Built the form, needs-work' });
    const review = await reviewCard('Wire the booking form');
    cs = (review.card!.data as { ids: string[] }).ids[0];
    const info = await d.client.call('changes.get', { id: cs });
    assert.equal(info.changeset.props.status, 'ready');
    assert.equal(info.changeset.props.version, 2);
    assert.deepEqual(info.items.map((i) => [i.kind, i.path, i.op, i.additions]), [['code', 'form.txt', 'add', 1]]);
    // Board moves the card as its changes go: ready for the user is in review
    await until(async () => ((await d.client.call('entities.get', { collection: 'cards', id: card }))!.props.lane === 'in_review' ? true : null), 10_000, 'the card in review');
    // nothing is live yet: the repository's main branch is as it was
    assert.ok(!existsSync(join(repo, 'form.txt')));
    assert.match((await d.client.call('changes.diff', { id: cs, path: 'form.txt', since: 'base' })).diff!, /\+Booking form v2/);
    const posts = await feed(`cards/${card}`);
    assert.ok(posts.some((p) => p.authorName === 'Rev' && p.text?.startsWith('Changes requested on v1')));
    assert.ok(posts.some((p) => p.authorName === 'Rev' && p.text?.startsWith('Reviewed v2: good to go')));
    assert.ok((await feed(`workspaces/${project}`)).some((p) => p.kind === 'line' && p.text === 'Wire the booking form: v2 ready for review'));
    await idle();
  });

  it('a comment goes back to the same worker, the lead’s scope is told, and v3 shows only what changed since', async () => {
    await d.client.call('changes.comment', { id: cs, text: 'Call it write:form.txt=Final_form', anchor: 'form.txt' });
    assert.ok((await feed(`workspaces/${project}`)).some((p) => p.text?.startsWith('Asked for changes on Wire the booking form v2')));
    await until(async () => ((await d.client.call('changes.get', { id: cs })).changeset.props.version === 3 && (await d.client.call('changes.get', { id: cs })).changeset.props.status === 'ready' ? true : null), 30_000, 'v3 ready');
    const since = (await d.client.call('changes.diff', { id: cs, path: 'form.txt', since: 'comment' })).diff!;
    assert.match(since, /-Booking form v2/);
    assert.match(since, /\+Final form/);
    await idle();
  });

  it('approving merges into the repository; undo reverts it', async () => {
    assert.deepEqual(await d.client.call('changes.approve', { ids: [cs] }), { applied: [cs] });
    assert.equal(readFileSync(join(repo, 'form.txt'), 'utf8'), 'Final form\n');
    await until(async () => ((await d.client.call('entities.get', { collection: 'cards', id: card }))!.props.lane === 'done' ? true : null), 10_000, 'the card done once approved');
    assert.ok((await feed('home')).some((p) => p.card?.kind === 'applied' && (p.card.data as { changeset: string }).changeset === cs));
    await d.client.call('changes.undo', { id: cs });
    assert.ok(!existsSync(join(repo, 'form.txt')));
    assert.equal((await d.client.call('changes.get', { id: cs })).changeset.props.status, 'reverted');
    await assert.rejects(d.client.call('changes.approve', { ids: [cs] }), /is reverted, not ready/);
  });
});

describe('a phase is approved together', () => {
  it('Board groups cards by phase: the review waits for every card of it', async () => {
    const a = await cardIn('Header', 'P1');
    const b = await cardIn('Footer', 'P1');
    for (const c of [a, b]) await d.client.call('scopes.assign', { scope: `cards/${c}`, profile: ids.Dev, role: 'worker' });
    await d.client.call('scopes.say', { scope: `cards/${a}`, to: ids.Dev, text: 'write:header.txt=Header submit: Header done' });
    await until(async () => ((await setOf(a))?.props.status === 'ready' ? true : null), 30_000, 'the header ready');
    await idle();
    assert.ok(!(await feed('home')).some((p) => p.card?.kind === 'review' && (p.card.data as { phase: string }).phase === 'P1'), 'the phase waits for the footer');
    await d.client.call('scopes.say', { scope: `cards/${b}`, to: ids.Dev, text: 'write:footer.txt=Footer submit: Footer done' });
    const review = await reviewCard('P1 (2 cards)');
    const data = review.card!.data as { ids: string[]; counts: string };
    assert.equal(data.ids.length, 2);
    assert.equal(data.counts, '2 code files +2 −0');
    await d.client.call('changes.approve', { ids: data.ids });
    assert.ok(existsSync(join(repo, 'header.txt')) && existsSync(join(repo, 'footer.txt')));
    assert.match(git('log', '--oneline', '-3'), /Drydock: Footer \(v1\)/);
    await idle();
  });
});

describe('notes', () => {
  let card: string;

  it('an edit to a note is held, shown before and after, and applied on approval', async () => {
    await d.client.call('entities.save', { collection: 'notes', id: 'Plan', props: {}, body: 'Old plan' });
    card = await cardIn('Update the plan');
    await d.client.call('scopes.assign', { scope: `cards/${card}`, profile: ids.Dev, role: 'worker' });
    await d.client.call('scopes.say', { scope: `cards/${card}`, to: ids.Dev, text: 'edit-note:Plan=New_plan submit: Updated the plan' });
    const review = await reviewCard('Update the plan');
    const id = (review.card!.data as { ids: string[] }).ids[0];
    assert.equal((await d.client.call('entities.get', { collection: 'notes', id: 'Plan' }))!.body?.trim(), 'Old plan');
    const diff = await d.client.call('changes.diff', { id, path: 'notes/Plan', since: 'base' });
    assert.deepEqual([diff.kind, diff.before?.trim(), diff.after?.trim()], ['note', 'Old plan', 'New plan']);
    await d.client.call('changes.approve', { ids: [id] });
    assert.equal((await d.client.call('entities.get', { collection: 'notes', id: 'Plan' }))!.body?.trim(), 'New plan');
    await d.client.call('changes.undo', { id });
    assert.equal((await d.client.call('entities.get', { collection: 'notes', id: 'Plan' }))!.body?.trim(), 'Old plan');
    await idle();
  });

  it('a new note is made at once, said where the agent works, and can be undone', async () => {
    await d.client.call('scopes.say', { scope: `cards/${card}`, to: ids.Dev, text: 'make-note' });
    const post = await until(async () => (await feed(`cards/${card}`)).find((p) => p.card?.kind === 'applied') ?? null, 30_000, 'the applied line');
    assert.deepEqual(post.card!.data, { collection: 'notes', id: 'From agent' });
    assert.ok(await d.client.call('entities.get', { collection: 'notes', id: 'From agent' }));
    await d.client.call('changes.undoAuto', { post: post.id });
    assert.equal(await d.client.call('entities.get', { collection: 'notes', id: 'From agent' }), null);
  });
});
