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
// a change in a project is said in its chat; one in no project, on Home
const both = async () => [...(await feed('home')), ...(project ? await feed(`workspaces/${project}`) : [])];
const reviewCard = (title: string) => until(async () => (await both()).find((p) => p.card?.kind === 'review' && (p.card.data as { title: string }).title === title) ?? null, 30_000, `the review of ${title}`);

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
  // these tests walk the user's own approval; the reviewer landing work by itself is tested below
  await d.client.call('workspaces.setGit', { id: project, approver: 'you' });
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
    // nobody was asked how changes are tested: the first change used what the project suggests (here nothing), saved, and said so once
    assert.equal((await feed(`workspaces/${project}`)).filter((p) => p.text === 'The project suggests no checks, so agents\' changes here are not tested before review. Add some in Code › Settings.').length, 1);
    assert.deepEqual(await d.client.call('workspaces.checks', { id: project }), { setup: null, checks: [], gate: 'block' });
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
    assert.ok((await both()).some((p) => p.card?.kind === 'applied' && (p.card.data as { changeset: string }).changeset === cs));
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
    assert.ok(!(await both()).some((p) => p.card?.kind === 'review' && (p.card.data as { phase: string }).phase === 'P1'), 'the phase waits for the footer');
    await d.client.call('scopes.say', { scope: `cards/${b}`, to: ids.Dev, text: 'write:footer.txt=Footer submit: Footer done' });
    const review = await reviewCard('P1 (2 cards)');
    const data = review.card!.data as { ids: string[]; counts: string };
    assert.equal(data.ids.length, 2);
    assert.equal(data.counts, '2 code files +2 −0');
    await d.client.call('changes.approve', { ids: data.ids });
    assert.ok(existsSync(join(repo, 'header.txt')) && existsSync(join(repo, 'footer.txt')));
    // squashed: one commit per card on main, authored by the agent, with the card it was for
    assert.deepEqual(git('log', '--format=%s|%an', '-2').split('\n').sort(), ['Footer|Dev (Drydock)', 'Header|Dev (Drydock)']);
    assert.match(git('log', '-1', '--format=%B'), /Drydock-Card: cards\/[\w]+\nApproved-By: /);
    // the phase's last card landed: a milestone, with a digest in the workspace, a tag, and release notes
    const digest = (await feed(`workspaces/${project}`)).find((p) => p.summary === 'P1 landed: 2 cards');
    assert.match(String((digest?.card?.data as { body: string }).body), /- \*\*Header\*\*: Header done\n- \*\*Footer\*\*: Footer done[\s\S]*tagged `phase\/p1`[\s\S]*\[\[Releases\/Punjab Garage\/P1\]\]/);
    assert.equal(git('tag', '--list', 'phase/*'), 'phase/p1');
    assert.match((await d.client.call('entities.get', { collection: 'notes', id: 'Releases/Punjab Garage/P1' }))!.body!, /^# Punjab Garage: P1\n\n- \*\*Header\*\*/);
    await idle();
  });
});

describe('landing spares your checkout', () => {
  // a card worked on and submitted (no reviewer): its change set, ready for the user
  const work = async (title: string, file: string, text: string) => {
    const c = await cardIn(title);
    await d.client.call('scopes.assign', { scope: `cards/${c}`, profile: ids.Dev, role: 'worker' });
    await d.client.call('scopes.say', { scope: `cards/${c}`, to: ids.Dev, text: `write:${file}=${text} submit: ${title}` });
    await until(async () => ((await setOf(c))?.props.status === 'ready' ? true : null), 30_000, `${title} ready`);
    await idle();
    return (await setOf(c))!.id;
  };
  const worktrees = () => git('worktree', 'list', '--porcelain').split('\n').filter((l) => l.startsWith('worktree ')).length;

  it('lands on main while you are on another branch: your folder is untouched', async () => {
    const cs = await work('Prices', 'prices.txt', 'Prices');
    git('switch', '-q', '-c', 'mine');
    await d.client.call('changes.approve', { ids: [cs] });
    assert.equal(git('branch', '--show-current'), 'mine');
    assert.ok(!existsSync(join(repo, 'prices.txt')), 'nothing written into your folder');
    assert.equal(git('show', 'main:prices.txt'), 'Prices');
    assert.equal(worktrees(), 1, 'the card’s worktree is gone');
    git('switch', '-q', 'main');
  });

  it('with main checked out, your folder is brought along and your other edits kept; edits to the same file refuse it', async () => {
    const a = await work('Hours', 'hours.txt', 'Hours');
    writeFileSync(join(repo, 'README.md'), 'Punjab Garage, edited\n');
    await d.client.call('changes.approve', { ids: [a] });
    assert.equal(readFileSync(join(repo, 'hours.txt'), 'utf8'), 'Hours\n');
    assert.equal(readFileSync(join(repo, 'README.md'), 'utf8'), 'Punjab Garage, edited\n', 'your edit is kept');
    const b = await work('Readme', 'README.md', 'New_readme');
    await assert.rejects(d.client.call('changes.approve', { ids: [b] }), /main is checked out in .* with uncommitted changes to README\.md: commit or stash them/);
    assert.equal((await d.client.call('changes.get', { id: b })).changeset.props.status, 'ready', 'still waiting');
    git('checkout', '-q', '--', 'README.md');
    await d.client.call('changes.approve', { ids: [b] });
    assert.equal(readFileSync(join(repo, 'README.md'), 'utf8'), 'New readme\n');
    // undone the same way: a commit that reverses it, and your folder brought along
    await d.client.call('changes.undo', { id: b });
    assert.equal(readFileSync(join(repo, 'README.md'), 'utf8'), 'Punjab Garage\n');
    assert.match(git('log', '-1', '--format=%s'), /^Undo: Readme/);
  });

  it('a workspace can land with merge commits instead; turning work down removes its worktree', async () => {
    const info = await d.client.call('workspaces.setGit', { id: project, landing: 'merge' });
    assert.deepEqual([info.target, info.landing], ['main', 'merge']);
    await assert.rejects(d.client.call('workspaces.setGit', { id: project, target: 'nope' }), /there is no branch nope/);
    const cs = await work('Map', 'map.txt', 'Map');
    await d.client.call('changes.approve', { ids: [cs] });
    assert.equal(git('log', '-1', '--format=%p').split(' ').length, 2, 'a merge commit');
    assert.match(git('log', '-1', '--format=%s'), /^Merge drydock\/cards-\w+: Map$/);
    await d.client.call('workspaces.setGit', { id: project, landing: 'squash' });
    const no = await work('Logo', 'logo.txt', 'Logo');
    assert.equal(worktrees(), 2);
    await d.client.call('changes.reject', { ids: [no] });
    assert.equal(worktrees(), 1);
    assert.ok(git('branch', '--list', 'drydock/*').includes('drydock/cards-'), 'its branch is kept a while');
  });
});

describe('checks on every version', () => {
  const start = async (title: string, file: string) => {
    const c = await cardIn(title);
    await d.client.call('scopes.assign', { scope: `cards/${c}`, profile: ids.Dev, role: 'worker' });
    await d.client.call('scopes.say', { scope: `cards/${c}`, to: ids.Dev, text: `write:${file}=${title} submit: ${title}` });
    return c;
  };
  const settled = (c: string, status: string) => until(async () => ((await setOf(c))?.props.status === status ? setOf(c) : null), 30_000, `${status}`);

  it('the project suggests checks; none runs until saved', async () => {
    writeFileSync(join(repo, 'package.json'), JSON.stringify({ scripts: { test: 'node --test', lint: 'eslint .', dev: 'vite' } }));
    assert.deepEqual(await d.client.call('workspaces.suggestChecks', { id: project }), { setup: 'npm install', checks: [{ name: 'Lint', command: 'npm run lint' }, { name: 'Tests', command: 'npm run test' }], gate: 'block' });
    assert.deepEqual((await d.client.call('workspaces.checks', { id: project })).checks, [], 'only suggested');
    execFileSync('rm', [join(repo, 'package.json')]);
    // a Flutter app
    writeFileSync(join(repo, 'pubspec.yaml'), 'name: app\ndependencies:\n  flutter:\n    sdk: flutter\n');
    mkdirSync(join(repo, 'test'));
    assert.deepEqual(await d.client.call('workspaces.suggestChecks', { id: project }), { setup: 'flutter pub get', checks: [{ name: 'Analyze', command: 'flutter analyze' }, { name: 'Tests', command: 'flutter test' }], gate: 'block' });
    execFileSync('rm', ['-r', join(repo, 'pubspec.yaml'), join(repo, 'test')]);
  });

  it('a version that fails a check goes back to its worker with the output; one that passes goes on; approving waits for them', async () => {
    await d.client.call('workspaces.setChecks', { id: project, setup: 'touch .setup-ran', checks: [{ name: 'Has the file', command: 'test -f gate.txt || (echo "gate.txt is missing"; exit 1)' }, { name: 'Slow', command: 'sleep 1' }], gate: 'block' });
    const bad = await start('No gate', 'other.txt');
    const failed = await settled(bad, 'changes_requested');
    const run = failed.props.checks as { status: string; results: { name: string; ok: boolean; output: string }[] };
    assert.deepEqual([run.status, run.results.map((r) => [r.name, r.ok])], ['failed', [['Has the file', false], ['Slow', true]]]);
    assert.match(run.results[0].output, /gate\.txt is missing/);
    assert.ok((await feed(`cards/${bad}`)).some((p) => p.text === 'Checks failed on v1: Has the file'));
    await idle();
    const good = await start('Gate', 'gate.txt');
    await settled(good, 'checking');
    await assert.rejects(d.client.call('changes.approve', { ids: [(await setOf(good))!.id] }), /still being checked, not ready/);
    const passed = await settled(good, 'ready');
    assert.equal((passed.props.checks as { status: string }).status, 'passed');
    await d.client.call('changes.approve', { ids: [passed.id] });
    await idle();
  });

  it('a workspace that only warns lets a failing version through, marked', async () => {
    await d.client.call('workspaces.setChecks', { id: project, setup: null, checks: [{ name: 'Never', command: 'exit 3' }], gate: 'warn' });
    const c = await start('Warned', 'warned.txt');
    const ready = await settled(c, 'ready');
    assert.equal((ready.props.checks as { status: string }).status, 'failed');
    await d.client.call('changes.approve', { ids: [ready.id] });
    await d.client.call('workspaces.setChecks', { id: project, setup: null, checks: [], gate: 'block' });
    await idle();
  });
});

describe('a bug is fixed when its reproduction proves it', () => {
  const bug = async (title: string) => (await d.client.call('entities.save', { collection: 'cards', props: { title, workspace: project, lane: 'queued', kind: 'bug' } })).id;
  const settled = (c: string, status: string) => until(async () => ((await setOf(c))?.props.status === status ? setOf(c) : null), 30_000, `${status}`);

  it('no reproduction, no submit', async () => {
    const c = await bug('Slots double-booked');
    await d.client.call('scopes.assign', { scope: `cards/${c}`, profile: ids.Dev, role: 'worker' });
    await d.client.call('scopes.say', { scope: `cards/${c}`, to: ids.Dev, text: 'write:slots.txt=fixed submit: Fixed the double booking' });
    const said = await until(async () => (await feed(`cards/${c}`)).find((p) => /Submitted:/.test(p.text ?? '')), 30_000, 'the refusal');
    assert.match(said.text!, /this card is a bug: reproduce it first/);
    await idle();
  });

  it('it must fail on main and pass with the fix: then it goes on', async () => {
    const c = await bug('Hours shown in UTC');
    await d.client.call('tools.call', { tool: 'board.repro', args: { card: c, command: 'test "$(cat hours.txt 2>/dev/null)" = local' } });
    await d.client.call('scopes.assign', { scope: `cards/${c}`, profile: ids.Dev, role: 'worker' });
    await d.client.call('scopes.say', { scope: `cards/${c}`, to: ids.Dev, text: 'write:hours.txt=local submit: Hours in local time' });
    const ready = await settled(c, 'ready');
    const run = ready.props.checks as { results: { name: string; ok: boolean }[] };
    assert.deepEqual(run.results.map((r) => [r.name, r.ok]), [['Reproduction passes with the fix', true], ['Reproduction fails on main', true]]);
    await d.client.call('changes.approve', { ids: [ready.id] });
    await idle();
  });

  it('a reproduction that passes on main too doesn’t show the bug: it goes back', async () => {
    const c = await bug('Logo too small');
    await d.client.call('tools.call', { tool: 'board.repro', args: { card: c, command: 'true' } });
    await d.client.call('scopes.assign', { scope: `cards/${c}`, profile: ids.Dev, role: 'worker' });
    await d.client.call('scopes.say', { scope: `cards/${c}`, to: ids.Dev, text: 'write:logo.txt=big submit: Bigger logo' });
    const back = await settled(c, 'changes_requested');
    const run = back.props.checks as { results: { name: string; ok: boolean; output: string }[] };
    assert.deepEqual(run.results.map((r) => [r.name, r.ok]), [['Reproduction passes with the fix', true], ['Reproduction fails on main', false]]);
    assert.match(run.results[1].output, /passes on main too: the test doesn't show the bug/);
    await idle();
  });
});

describe('branches kept fresh', () => {
  it('two cards change the same file: landing them together stops at the second, which goes back to its worker, who merges main in; then it lands', async () => {
    const make = async (title: string, text: string) => {
      const c = await cardIn(title);
      await d.client.call('scopes.assign', { scope: `cards/${c}`, profile: ids.Dev, role: 'worker' });
      await d.client.call('scopes.say', { scope: `cards/${c}`, to: ids.Dev, text: `write:shared.txt=${text} submit: ${title}` });
      await until(async () => ((await setOf(c))?.props.status === 'ready' ? true : null), 30_000, `${title} ready`);
      await idle();
      return c;
    };
    const a = await make('Shared A', 'From_A');
    const b = await make('Shared B', 'From_B');
    const [sa, sb] = [(await setOf(a))!.id, (await setOf(b))!.id];
    await assert.rejects(d.client.call('changes.approve', { ids: [sa, sb] }), /Shared A was applied; then Shared B was not applied: it does not merge cleanly into main: shared\.txt changed there too/);
    assert.equal(readFileSync(join(repo, 'shared.txt'), 'utf8'), 'From A\n');
    // main moved: B is checked again, marked, and its worker told; it merges main in and submits again
    const fresh = (await setOf(b))!.props.fresh as { conflicts: string[] };
    assert.deepEqual(fresh.conflicts, ['shared.txt']);
    assert.ok((await feed(`cards/${b}`)).some((p) => p.text === 'main moved: this card now conflicts with it in shared.txt'));
    await until(async () => ((await setOf(b))?.props.status === 'ready' && (await setOf(b))?.props.version === 2 ? true : null), 30_000, 'B resolved');
    await idle();
    assert.deepEqual(((await setOf(b))!.props.fresh as { conflicts: string[]; behind: number }), { ...((await setOf(b))!.props.fresh as object), conflicts: [], behind: 0 });
    await d.client.call('changes.approve', { ids: [sb] });
    assert.equal(readFileSync(join(repo, 'shared.txt'), 'utf8'), 'From B\n');
  });
});

describe('pull requests you start, and the Code tab', () => {
  it('a pull request from your own branch: reviewed, new commits make new versions, a comment is kept, it lands and your branch stays', async () => {
    git('switch', '-q', '-c', 'feature/menu');
    writeFileSync(join(repo, 'menu.txt'), 'Menu\n');
    git('add', '-A');
    git('-c', 'user.name=Kanwar', '-c', 'user.email=k@x', 'commit', '-q', '-m', 'Add the menu');
    git('switch', '-q', 'main');
    await assert.rejects(d.client.call('changes.open', { workspace: project, branch: 'main', title: 'x' }), /main is the branch pull requests land on/);
    await assert.rejects(d.client.call('changes.open', { workspace: project, branch: 'nope', title: 'x' }), /there is no branch nope/);
    const pr = await d.client.call('changes.open', { workspace: project, branch: 'feature/menu', title: 'The menu', description: 'Adds the menu page' });
    await assert.rejects(d.client.call('changes.open', { workspace: project, branch: 'feature/menu', title: 'x' }), /already has an open pull request/);
    let info = await d.client.call('changes.get', { id: pr.id });
    assert.deepEqual([info.title, info.changeset.props.status, info.items.map((i) => i.path)], ['The menu', 'ready', ['menu.txt']]);
    await reviewCard('The menu');
    // you commit again on the branch: the next look at it is version 2
    git('switch', '-q', 'feature/menu');
    writeFileSync(join(repo, 'menu.txt'), 'Menu, with prices\n');
    git('-c', 'user.name=Kanwar', '-c', 'user.email=k@x', 'commit', '-qam', 'Prices on the menu');
    git('switch', '-q', 'main');
    info = await d.client.call('changes.get', { id: pr.id });
    assert.deepEqual([info.changeset.props.version, info.versions.at(-1)!.summary], [2, 'New commits on feature/menu']);
    await d.client.call('changes.comment', { id: pr.id, text: 'Looks right', anchor: 'menu.txt' });
    assert.equal((await d.client.call('changes.get', { id: pr.id })).changeset.props.status, 'ready', 'no worker to send it back to');
    // the Code tab: where it lands, your branch with its pull request, the history with the cards
    const code = await d.client.call('workspaces.code', { id: project });
    assert.deepEqual([code.target, code.landing, code.current], ['main', 'squash', 'main']);
    const b = code.branches.find((x) => x.name === 'feature/menu')!;
    assert.deepEqual([b.ahead, b.conflicts, b.changeset?.title, b.changeset?.pr], [2, [], 'The menu', true]);
    assert.ok(code.log.some((l) => l.subject === 'Header' && l.cardTitle === 'Header'), 'a card’s commit names its card');
    await d.client.call('changes.approve', { ids: [pr.id] });
    assert.equal(readFileSync(join(repo, 'menu.txt'), 'utf8'), 'Menu, with prices\n');
    assert.match(git('log', '-1', '--format=%s%n%b'), /^The menu\n[\s\S]*Drydock-PR: \w+/);
    assert.ok(git('branch', '--list', 'feature/menu'), 'your branch stays');
  });
});

describe('a card finished with nothing submitted', () => {
  it('its change set goes, with its worktree and empty branch; one on a card still in progress stays', async () => {
    const done = await cardIn('Talk to the supplier');
    const going = await cardIn('Price list');
    const gone = await cardIn('Old idea');
    for (const c of [done, going, gone]) {
      await d.client.call('scopes.assign', { scope: `cards/${c}`, profile: ids.Dev, role: 'worker' });
      await d.client.call('scopes.say', { scope: `cards/${c}`, to: ids.Dev, text: 'Look around' });
    }
    await idle();
    for (const c of [done, going, gone]) assert.deepEqual([(await setOf(c))?.props.status, (await setOf(c))?.props.version], ['open', 0], 'a run on a card opens its change set');
    const code = await d.client.call('workspaces.code', { id: project });
    const placeholder = code.branches.find((b) => b.name === `drydock/cards-${going}`)?.changeset;
    assert.deepEqual([placeholder?.version, placeholder?.items, placeholder?.worker], [0, 0, 'Dev'], 'Code says nothing was submitted yet, and who works on it');
    const c = (await d.client.call('entities.get', { collection: 'cards', id: done }))!;
    await d.client.call('entities.save', { collection: 'cards', id: done, props: { ...c.props, lane: 'done' } });
    await d.client.call('entities.delete', { collection: 'cards', id: gone });
    await until(async () => (!(await setOf(done)) && !(await setOf(gone)) ? true : null), 10_000, 'the finished cards’ change sets gone');
    for (const x of [done, gone]) {
      assert.equal(git('branch', '--list', `drydock/cards-${x}`), '', 'its branch had no commits of its own: it goes');
      assert.ok(!git('worktree', 'list').includes(`cards-${x}`), 'its worktree goes');
    }
    assert.equal((await setOf(going))?.props.status, 'open', 'a card in progress keeps its change set');
    assert.ok(git('branch', '--list', `drydock/cards-${going}`));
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

describe('the reviewer agent approves for the workspace', () => {
  it('a card with no reviewer of its own gets the team’s; its approval lands the work and the card is done, without the user', async () => {
    await d.client.call('workspaces.setGit', { id: project, approver: 'reviewer' });
    await d.client.call('scopes.assign', { scope: `workspaces/${project}`, profile: ids.Rev, role: 'reviewer' });
    try {
      const card = await cardIn('Opening hours');
      await d.client.call('scopes.assign', { scope: `cards/${card}`, profile: ids.Dev, role: 'worker' });
      await d.client.call('scopes.say', { scope: `cards/${card}`, to: ids.Dev, text: 'write:hours.txt=Open_9_to_5 submit: Added the opening hours' });
      await until(async () => ((await setOf(card))?.props.status === 'applied' ? true : null), 30_000, 'the work landed');
      assert.equal(readFileSync(join(repo, 'hours.txt'), 'utf8'), 'Open 9 to 5\n');
      await until(async () => ((await d.client.call('entities.get', { collection: 'cards', id: card }))!.props.lane === 'done' ? true : null), 10_000, 'the card done');
      const roles = (await d.client.call('scopes.get', { scope: `cards/${card}` })).assignments.map((a) => [a.name, a.role]);
      assert.deepEqual(roles.sort(), [['Dev', 'worker'], ['Rev', 'reviewer']]);
      // the reviewer read it fresh: its soul and skill, without what it remembers
      const reviews = (await d.client.call('entities.list', { collection: 'sessions', limit: 500 })).filter((x) => x.props.scope === `cards/${card}` && x.props.role === 'reviewer');
      assert.ok(reviews.length && reviews.every((x) => x.props.fresh === true), 'every review run is fresh');
      // nothing asked the user for it
      assert.ok(!(await both()).some((p) => p.card?.kind === 'review' && (p.card.data as { title: string }).title === 'Opening hours'));
    } finally {
      await d.client.call('scopes.unassign', { scope: `workspaces/${project}`, profile: ids.Rev }).catch(() => {});
      await d.client.call('workspaces.setGit', { id: project, approver: 'you' });
      await idle();
    }
  });
  it('each card of a phase lands when its reviewer approves it; the milestone waits for the last', async () => {
    await d.client.call('workspaces.setGit', { id: project, approver: 'reviewer' });
    await d.client.call('scopes.assign', { scope: `workspaces/${project}`, profile: ids.Rev, role: 'reviewer' });
    try {
      const a = await cardIn('Drinks', 'P2');
      const b = await cardIn('Desserts', 'P2');
      for (const c of [a, b]) await d.client.call('scopes.assign', { scope: `cards/${c}`, profile: ids.Dev, role: 'worker' });
      await d.client.call('scopes.say', { scope: `cards/${a}`, to: ids.Dev, text: 'write:drinks.txt=Drinks submit: Drinks done' });
      // the first lands on its own: it does not wait for the rest of its phase
      await until(async () => ((await setOf(a))?.props.status === 'applied' ? true : null), 30_000, 'the drinks landed');
      assert.ok(existsSync(join(repo, 'drinks.txt')));
      await idle();
      assert.ok(!(await feed(`workspaces/${project}`)).some((p) => p.summary?.startsWith('P2 landed')), 'no milestone before the phase’s last card');
      await d.client.call('scopes.say', { scope: `cards/${b}`, to: ids.Dev, text: 'write:desserts.txt=Desserts submit: Desserts done' });
      await until(async () => ((await setOf(b))?.props.status === 'applied' ? true : null), 30_000, 'the desserts landed');
      await until(async () => ((await feed(`workspaces/${project}`)).find((p) => p.summary === 'P2 landed: 2 cards') ?? null), 10_000, 'the milestone');
    } finally {
      await d.client.call('scopes.unassign', { scope: `workspaces/${project}`, profile: ids.Rev }).catch(() => {});
      await d.client.call('workspaces.setGit', { id: project, approver: 'you' });
      await idle();
    }
  });
});

describe('a change is reviewed as hard as its card is big', () => {
  it('a change is reviewed at its card’s size: an XS at XS, an S at S; a sensitive file raises a small card’s review to M', async () => {
    await d.client.call('workspaces.setGit', { id: project, approver: 'reviewer' });
    await d.client.call('scopes.assign', { scope: `workspaces/${project}`, profile: ids.Rev, role: 'reviewer' });
    try {
      const sized = async (title: string, size: string, write: string) => {
        const id = (await d.client.call('entities.save', { collection: 'cards', props: { title, workspace: project, lane: 'queued', size } })).id;
        await d.client.call('scopes.assign', { scope: `cards/${id}`, profile: ids.Dev, role: 'worker' });
        await d.client.call('scopes.say', { scope: `cards/${id}`, to: ids.Dev, text: `write:${write} submit: ${title} done` });
        await until(async () => ((await setOf(id))?.props.status === 'applied' ? true : null), 30_000, `${title} landed`);
        await idle();
        const all = (await d.client.call('entities.list', { collection: 'sessions', limit: 500 })).filter((x) => x.props.scope === `cards/${id}`);
        return [all.find((x) => x.props.role === 'worker')?.props.cardSize ?? null, all.find((x) => x.props.role === 'reviewer')?.props.cardSize ?? null];
      };
      assert.deepEqual(await sized('Fix a typo', 'XS', 'typo.txt=Fixed'), ['XS', 'XS']);
      assert.deepEqual(await sized('Opening note', 'S', 'note.txt=Note'), ['S', 'S']);
      assert.deepEqual(await sized('Bump a library', 'XS', 'package.json=x'), ['XS', 'M'], 'dependencies are never reviewed lightly');
      assert.deepEqual(await sized('New booking flow', 'M', 'flow.txt=Flow'), ['M', 'M']);
    } finally {
      await d.client.call('scopes.unassign', { scope: `workspaces/${project}`, profile: ids.Rev }).catch(() => {});
      await d.client.call('workspaces.setGit', { id: project, approver: 'you' });
      await idle();
    }
  });
});

describe('the board follows the work by itself', () => {
  it('a queued card goes in progress when its worker starts on it', async () => {
    const card = await cardIn('Parking map');
    await d.client.call('scopes.assign', { scope: `cards/${card}`, profile: ids.Dev, role: 'worker' });
    await d.client.call('scopes.say', { scope: `cards/${card}`, to: ids.Dev, text: 'Have a look at where the map goes' });
    await until(async () => ((await d.client.call('entities.get', { collection: 'cards', id: card }))!.props.lane === 'in_progress' ? true : null), 20_000, 'the card in progress');
    await idle();
  });

  it('an agent that blocks its card says why, and the reason is among what waits', async () => {
    const card = await cardIn('Online payments');
    await d.client.call('scopes.assign', { scope: `cards/${card}`, profile: ids.Dev, role: 'worker' });
    await d.client.call('scopes.say', { scope: `cards/${card}`, to: ids.Dev, text: `block-card:${card}` });
    await until(async () => (await feed(`cards/${card}`)).find((p) => p.text?.includes('Blocked: say why it is blocked')) ?? null, 20_000, 'refused without a reason').catch(async (e) => { throw new Error(`${e.message}: ${(await feed(`cards/${card}`)).map((p) => p.text?.slice(-200)).join(' | ')}`); });
    await idle();
    await d.client.call('scopes.say', { scope: `cards/${card}`, to: ids.Dev, text: `block-card:${card} It needs the shop's payment account` });
    await until(async () => ((await d.client.call('entities.get', { collection: 'cards', id: card }))!.props.blockedWhy === 'It needs the shop\'s payment account' ? true : null), 20_000, 'blocked with why');
    assert.ok((await d.client.call('workspaces.activity', { id: project })).items.some((i) => i.text === '“Online payments” is blocked: It needs the shop\'s payment account'));
    await idle();
    const c = (await d.client.call('entities.get', { collection: 'cards', id: card }))!;
    await d.client.call('entities.save', { collection: 'cards', id: card, props: { ...c.props, blocked: false } });
    assert.equal((await d.client.call('entities.get', { collection: 'cards', id: card }))!.props.blockedWhy, undefined, 'unblocked, the reason goes');
  });

  it('board.tidy puts a card back where its change says', async () => {
    const landed = (await d.client.call('entities.list', { collection: 'changesets', limit: 500 })).find((c) => c.props.status === 'applied' && String(c.props.scope).startsWith('cards/'))!;
    const id = String(landed.props.scope).slice('cards/'.length);
    const card = (await d.client.call('entities.get', { collection: 'cards', id }))!;
    await d.client.call('entities.save', { collection: 'cards', id, props: { ...card.props, lane: 'queued' } });
    const out = (await d.client.call('tools.call', { tool: 'board.tidy', args: { workspace: project } })).result as { moved: { card: string; from: string; to: string }[] };
    assert.deepEqual(out.moved.filter((m) => m.card === id).map((m) => [m.from, m.to]), [['queued', 'done']]);
    assert.equal((await d.client.call('entities.get', { collection: 'cards', id }))!.props.lane, 'done');
  });
});
