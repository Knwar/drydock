// Code as in an IDE: your own folder's git (status, stage, unstage, discard,
// commit, branches, pull and push, history, a commit's files), going to a file
// by name and searching the files' text, all done by the daemon and for the
// owner only; and what a card's agent has in its worktree before it submits.
// Over the socket, against temporary git repositories.
import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { createClient } from '@drydock/sdk';
import { Sandbox, until, type Proc } from './helpers.js';

const box = new Sandbox();
const TSX = createRequire(import.meta.url).resolve('tsx');
const repo = join(box.dir, 'repo');
const origin = join(box.dir, 'origin.git');
const plain = join(box.dir, 'plain');
let d: Proc;
let ws: string;
let flat: string;

const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' }).trim();
const write = (rel: string, text: string) => {
  mkdirSync(join(repo, rel, '..'), { recursive: true });
  writeFileSync(join(repo, rel), text);
};

before(async () => {
  mkdirSync(repo, { recursive: true });
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'You');
  git('config', 'user.email', 'you@example.com');
  write('README.md', 'Punjab Garage\nopening hours\n');
  write('src/app.ts', 'export const hello = "world";\nconst Hours = 9;\n');
  write('src/old.ts', 'gone soon\n');
  write('.gitignore', 'secret.log\n');
  git('add', '-A');
  git('commit', '-q', '-m', 'start', '-m', 'Drydock-Card: cards/abc');
  execFileSync('git', ['init', '-q', '--bare', origin]);
  git('remote', 'add', 'origin', origin);
  git('push', '-q', '-u', 'origin', 'main');
  mkdirSync(join(plain, 'node_modules', 'x'), { recursive: true });
  writeFileSync(join(plain, 'notes.txt'), 'hi\n');
  writeFileSync(join(plain, 'node_modules', 'x', 'index.js'), '\n');
  const bin = join(box.dir, 'bin');
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, 'claude'), `#!/bin/sh\ncase "$1" in --version) echo "2.1.314 (Claude Code)";; auth) echo '{"loggedIn":true,"authMethod":"claude.ai","apiProvider":"firstParty","subscriptionType":"max"}';; esac\n`, { mode: 0o755 });
  Object.assign(box.env, { DRYDOCK_WAKE_MS: '300', DRYDOCK_ACP_AGENT: JSON.stringify({ command: process.execPath, args: ['--import', TSX, join(import.meta.dirname, 'fixtures', 'fake-agent.ts')] }) });
  d = await box.start();
  ws = (await d.client.call('workspaces.create', { name: 'Punjab Garage', folder: { mode: 'existing', path: repo }, pm: false })).id;
  flat = (await d.client.call('workspaces.create', { name: 'Plain', folder: { mode: 'existing', path: plain }, git: false, pm: false })).id;
});
after(async () => {
  await d?.kill();
  box.cleanup();
});

describe('going to a file, and searching the files', () => {
  it('finds what git tracks and new files it does not ignore, never what is deleted or ignored', async () => {
    write('src/new.ts', 'export const fresh = true;\n');
    write('secret.log', 'ignored\n');
    execFileSync('rm', [join(repo, 'src/old.ts')]);
    const r = await d.client.call('workspaces.findFiles', { id: ws });
    assert.equal(r.git, true);
    assert.deepEqual([...r.files].sort(), ['.gitignore', 'README.md', 'src/app.ts', 'src/new.ts']);
  });

  it('walks a folder without git, skipping node_modules', async () => {
    assert.deepEqual(await d.client.call('workspaces.findFiles', { id: flat }), { files: ['notes.txt'], truncated: false, git: false });
    assert.deepEqual(await d.client.call('workspaces.search', { id: flat, query: 'hi' }), { git: false, results: [], truncated: false });
  });

  it('searches as a plain string in any case by default, with case and patterns when asked', async () => {
    const any = await d.client.call('workspaces.search', { id: ws, query: 'hours' });
    assert.deepEqual(any.results, [
      { path: 'README.md', lines: [{ line: 2, text: 'opening hours' }] },
      { path: 'src/app.ts', lines: [{ line: 2, text: 'const Hours = 9;' }] },
    ]);
    assert.deepEqual((await d.client.call('workspaces.search', { id: ws, query: 'Hours', matchCase: true })).results.map((r) => r.path), ['src/app.ts']);
    // a plain string: the dot is a dot
    assert.deepEqual((await d.client.call('workspaces.search', { id: ws, query: 'h.urs' })).results, []);
    assert.deepEqual((await d.client.call('workspaces.search', { id: ws, query: 'h.urs', regex: true })).results.map((r) => r.path), ['README.md', 'src/app.ts']);
    // new files too, never ignored ones; a query that starts with a dash is still a query
    assert.deepEqual((await d.client.call('workspaces.search', { id: ws, query: 'fresh' })).results.map((r) => r.path), ['src/new.ts']);
    assert.deepEqual((await d.client.call('workspaces.search', { id: ws, query: 'ignored' })).results, []);
    assert.deepEqual((await d.client.call('workspaces.search', { id: ws, query: '--no-index' })).results, []);
    await assert.rejects(d.client.call('workspaces.search', { id: ws, query: '(', regex: true }), /not a pattern/);
  });
});

describe('your folder’s git', () => {
  it('lists staged, changed and untracked files, with the branch and its upstream', async () => {
    write('README.md', 'Punjab Garage\nopening hours: 9 to 5\n');
    const st = await d.client.call('workspaces.gitStatus', { id: ws });
    assert.deepEqual([st.git, st.branch, st.upstream, st.ahead, st.behind, st.remote, st.busy], [true, 'main', 'origin/main', 0, 0, true, null]);
    assert.deepEqual(st.staged, []);
    assert.deepEqual(st.changes, [{ path: 'README.md', status: 'M' }, { path: 'src/old.ts', status: 'D' }]);
    assert.deepEqual(st.untracked, [{ path: 'src/new.ts', status: 'U' }]);
    assert.deepEqual(st.branches, ['main']);
  });

  it('shows diffs: unstaged, untracked as all added, against the last commit', async () => {
    assert.match((await d.client.call('workspaces.gitDiff', { id: ws, path: 'README.md', mode: 'unstaged' })).diff, /-opening hours\n\+opening hours: 9 to 5/);
    assert.match((await d.client.call('workspaces.gitDiff', { id: ws, path: 'src/new.ts', mode: 'untracked' })).diff, /\+export const fresh = true;/);
    assert.match((await d.client.call('workspaces.gitDiff', { id: ws, path: 'README.md', mode: 'head' })).diff, /\+opening hours: 9 to 5/);
  });

  it('stages and unstages, a deleted file too; the diff follows', async () => {
    let st = await d.client.call('workspaces.gitStage', { id: ws, paths: ['README.md', 'src/old.ts', 'src/new.ts'] });
    assert.deepEqual(st.staged, [{ path: 'README.md', status: 'M' }, { path: 'src/new.ts', status: 'A' }, { path: 'src/old.ts', status: 'D' }]);
    assert.deepEqual([st.changes, st.untracked], [[], []]);
    assert.match((await d.client.call('workspaces.gitDiff', { id: ws, path: 'README.md', mode: 'staged' })).diff, /\+opening hours: 9 to 5/);
    st = await d.client.call('workspaces.gitUnstage', { id: ws, paths: ['src/new.ts'] });
    assert.deepEqual(st.untracked, [{ path: 'src/new.ts', status: 'U' }]);
    assert.equal(st.staged.length, 2);
  });

  it('discards a file’s unstaged changes back to what is staged; a new file is never removed', async () => {
    write('README.md', 'Punjab Garage\nscribble\n');
    let st = await d.client.call('workspaces.gitDiscard', { id: ws, paths: ['README.md'] });
    assert.equal(readFileSync(join(repo, 'README.md'), 'utf8'), 'Punjab Garage\nopening hours: 9 to 5\n', 'back to the staged version');
    assert.deepEqual(st.changes, []);
    await assert.rejects(d.client.call('workspaces.gitDiscard', { id: ws, paths: ['src/new.ts'] }), /a new file stays/);
    assert.ok(existsSync(join(repo, 'src/new.ts')));
    st = await d.client.call('workspaces.gitStatus', { id: ws });
    assert.deepEqual(st.untracked, [{ path: 'src/new.ts', status: 'U' }]);
  });

  it('refuses paths outside the folder', async () => {
    await assert.rejects(d.client.call('workspaces.gitStage', { id: ws, paths: ['../outside.txt'] }), /outside the workspace’s folder/);
    await assert.rejects(d.client.call('workspaces.gitDiff', { id: ws, path: '../../etc/passwd', mode: 'untracked' }), /outside the workspace’s folder/);
  });

  it('commits what is staged with your own identity; all stages everything first', async () => {
    const one = await d.client.call('workspaces.gitCommit', { id: ws, message: 'Opening hours' });
    assert.equal(git('log', '-1', '--format=%s|%an|%ae'), 'Opening hours|You|you@example.com');
    assert.equal(one.commit, git('rev-parse', 'HEAD'));
    assert.deepEqual(one.status.untracked, [{ path: 'src/new.ts', status: 'U' }], 'only what was staged');
    assert.equal(one.status.ahead, 1);
    const two = await d.client.call('workspaces.gitCommit', { id: ws, message: 'Fresh\n\nWith a body', all: true });
    assert.deepEqual([two.status.staged, two.status.changes, two.status.untracked], [[], [], []]);
    assert.equal(git('log', '-1', '--format=%B').trim(), 'Fresh\n\nWith a body');
  });

  it('says what git says when it refuses: nothing to commit, a hook that fails', async () => {
    await assert.rejects(d.client.call('workspaces.gitCommit', { id: ws, message: 'Nothing' }), /nothing to commit|no changes added/);
    writeFileSync(join(repo, '.git', 'hooks', 'pre-commit'), '#!/bin/sh\necho "lint failed: src/app.ts" >&2\nexit 1\n', { mode: 0o755 });
    write('src/app.ts', 'export const hello = "there";\nconst Hours = 9;\n');
    await assert.rejects(d.client.call('workspaces.gitCommit', { id: ws, message: 'Hello', all: true }), /lint failed: src\/app\.ts/);
    execFileSync('rm', [join(repo, '.git', 'hooks', 'pre-commit')]);
    await d.client.call('workspaces.gitUnstage', { id: ws, paths: ['src/app.ts'] });
  });

  it('makes a branch and switches; git refuses to switch over changes it would lose', async () => {
    let st = await d.client.call('workspaces.gitSwitch', { id: ws, branch: 'feature/hours', create: true });
    assert.equal(st.branch, 'feature/hours');
    assert.deepEqual(st.changes, [{ path: 'src/app.ts', status: 'M' }], 'your edit came along');
    await assert.rejects(d.client.call('workspaces.gitSwitch', { id: ws, branch: 'feature/hours', create: true }), /already a branch/);
    await assert.rejects(d.client.call('workspaces.gitSwitch', { id: ws, branch: '--orphan', create: true }), /not a name git accepts/);
    await assert.rejects(d.client.call('workspaces.gitSwitch', { id: ws, branch: 'nope' }), /no branch nope/);
    await d.client.call('workspaces.gitCommit', { id: ws, message: 'Hello there', all: true });
    write('src/app.ts', 'export const hello = "again";\n');
    await assert.rejects(d.client.call('workspaces.gitSwitch', { id: ws, branch: 'main' }), /would be overwritten/);
    await d.client.call('workspaces.gitDiscard', { id: ws, paths: ['src/app.ts'] });
    st = await d.client.call('workspaces.gitSwitch', { id: ws, branch: 'main' });
    assert.deepEqual([st.branch, st.branches], ['main', ['feature/hours', 'main']]);
  });

  it('pushes the current branch, publishing one with no upstream; pulls fast-forward only', async () => {
    // never to main: it is pushed here by hand
    const was = execFileSync('git', ['-C', origin, 'rev-parse', 'main'], { encoding: 'utf8' }).trim();
    await assert.rejects(d.client.call('workspaces.gitPush', { id: ws }), /never pushes to main/);
    assert.equal(execFileSync('git', ['-C', origin, 'rev-parse', 'main'], { encoding: 'utf8' }).trim(), was, 'main is untouched');
    git('push', '-q', 'origin', 'main');
    let st = await d.client.call('workspaces.gitStatus', { id: ws });
    assert.deepEqual([st.ahead, st.behind], [0, 0]);
    await d.client.call('workspaces.gitSwitch', { id: ws, branch: 'feature/hours' });
    st = await d.client.call('workspaces.gitPush', { id: ws });
    assert.equal(st.upstream, 'origin/feature/hours');
    await d.client.call('workspaces.gitSwitch', { id: ws, branch: 'main' });
    // someone else pushes to main: you are behind, and a pull brings it
    const other = join(box.dir, 'other');
    execFileSync('git', ['clone', '-q', origin, other]);
    writeFileSync(join(other, 'theirs.txt'), 'theirs\n');
    execFileSync('git', ['-C', other, 'add', '-A']);
    execFileSync('git', ['-C', other, '-c', 'user.name=O', '-c', 'user.email=o@o', 'commit', '-q', '-m', 'Theirs']);
    execFileSync('git', ['-C', other, 'push', '-q']);
    git('fetch', '-q');
    assert.equal((await d.client.call('workspaces.gitStatus', { id: ws })).behind, 1);
    st = await d.client.call('workspaces.gitPull', { id: ws });
    assert.deepEqual([st.behind, existsSync(join(repo, 'theirs.txt'))], [0, true]);
    // both sides moved: a fast-forward is not possible, and nothing is merged
    writeFileSync(join(other, 'theirs.txt'), 'theirs, again\n');
    execFileSync('git', ['-C', other, '-c', 'user.name=O', '-c', 'user.email=o@o', 'commit', '-q', '-am', 'Theirs again']);
    execFileSync('git', ['-C', other, 'push', '-q']);
    write('mine.txt', 'mine\n');
    await d.client.call('workspaces.gitCommit', { id: ws, message: 'Mine', all: true });
    const before = git('rev-parse', 'HEAD');
    await assert.rejects(d.client.call('workspaces.gitPull', { id: ws }), /fast-forward|Not possible|diverg/i);
    assert.equal(git('rev-parse', 'HEAD'), before);
    await assert.rejects(d.client.call('workspaces.gitPush', { id: ws }), /never pushes to main/);
    git('reset', '-q', '--hard', 'origin/main');
  });

  it('pushes a branch made from origin/main to its own name, never to main', async () => {
    const main = execFileSync('git', ['-C', origin, 'rev-parse', 'main'], { encoding: 'utf8' }).trim();
    git('switch', '-q', '-c', 'fix/tracks-main', '--track', 'origin/main');
    write('fix.txt', 'fix\n');
    await d.client.call('workspaces.gitCommit', { id: ws, message: 'Fix', all: true });
    const st = await d.client.call('workspaces.gitPush', { id: ws });
    assert.equal(st.upstream, 'origin/fix/tracks-main');
    assert.equal(execFileSync('git', ['-C', origin, 'rev-parse', 'main'], { encoding: 'utf8' }).trim(), main, 'main is untouched');
    assert.equal(execFileSync('git', ['-C', origin, 'rev-parse', 'fix/tracks-main'], { encoding: 'utf8' }).trim(), git('rev-parse', 'HEAD'));
    git('switch', '-q', 'main');
  });

  it('refuses everything while git is in the middle of a merge', async () => {
    git('switch', '-q', '-c', 'side');
    write('README.md', 'side\n');
    git('commit', '-q', '-am', 'side');
    git('switch', '-q', 'main');
    write('README.md', 'main\n');
    git('commit', '-q', '-am', 'main');
    try {
      git('merge', '-q', 'side');
    } catch {}
    const st = await d.client.call('workspaces.gitStatus', { id: ws });
    assert.equal(st.busy, 'merging');
    assert.deepEqual(st.conflicted, [{ path: 'README.md', status: '!' }]);
    await assert.rejects(d.client.call('workspaces.gitCommit', { id: ws, message: 'x', all: true }), /in the middle of a merge/);
    await assert.rejects(d.client.call('workspaces.gitSwitch', { id: ws, branch: 'side' }), /in the middle of a merge/);
    await assert.rejects(d.client.call('workspaces.gitStage', { id: ws, paths: ['README.md'] }), /in the middle of a merge/);
    git('merge', '--abort');
    assert.equal((await d.client.call('workspaces.gitStatus', { id: ws })).busy, null);
  });

  it('lists the history with the cards commits came from, and shows one commit with its files and diffs', async () => {
    const log = await d.client.call('workspaces.gitLog', { id: ws, limit: 3 });
    assert.equal(log.commits.length, 3);
    assert.equal(log.more, true);
    assert.equal(log.commits[0].subject, 'main');
    const all = await d.client.call('workspaces.gitLog', { id: ws, limit: 100 });
    const start = all.commits.at(-1)!;
    assert.deepEqual([start.subject, start.card, all.more], ['start', 'cards/abc', false]);
    const c = await d.client.call('workspaces.gitShow', { id: ws, sha: start.sha });
    assert.deepEqual([c.subject, c.body, c.author, c.email, c.parents], ['start', 'Drydock-Card: cards/abc', 'You', 'you@example.com', []]);
    assert.deepEqual(c.files.map((f) => [f.path, f.status, f.additions]), [['.gitignore', 'A', 1], ['README.md', 'A', 2], ['src/app.ts', 'A', 2], ['src/old.ts', 'A', 1]]);
    assert.match((await d.client.call('workspaces.gitDiff', { id: ws, path: 'src/app.ts', mode: 'commit', sha: start.sha })).diff, /\+export const hello = "world";/);
    await assert.rejects(d.client.call('workspaces.gitShow', { id: ws, sha: 'abcdef12' }), /no commit abcdef12/);
  });

  it('is the owner’s only: an agent’s token is refused, for reading and for changing', async () => {
    const agent = createClient(d.url, (await d.client.call('connections.create', { name: 'outside' })).token);
    for (const [method, params] of [
      ['workspaces.gitStatus', { id: ws }],
      ['workspaces.gitStage', { id: ws, paths: ['README.md'] }],
      ['workspaces.gitUnstage', { id: ws, paths: ['README.md'] }],
      ['workspaces.gitDiscard', { id: ws, paths: ['README.md'] }],
      ['workspaces.gitCommit', { id: ws, message: 'x', all: true }],
      ['workspaces.gitSwitch', { id: ws, branch: 'side' }],
      ['workspaces.gitPull', { id: ws }],
      ['workspaces.gitPush', { id: ws }],
      ['workspaces.gitLog', { id: ws }],
      ['workspaces.gitShow', { id: ws, sha: 'abcdef12' }],
      ['workspaces.gitDiff', { id: ws, path: 'README.md', mode: 'head' }],
      ['workspaces.findFiles', { id: ws }],
      ['workspaces.search', { id: ws, query: 'x' }],
    ] as const) await assert.rejects(agent.call(method as 'workspaces.gitStatus', params as never), /for the owner only/, method);
  });
});

describe('what a card’s agent has not submitted yet', () => {
  it('shows the worktree’s commits and edits since the branch started, read-only; and says when the worktree is gone', async () => {
    await d.client.call('providers.scan');
    await d.client.call('providers.save', { name: 'openai', kind: 'openai', key: 'sk-test-0000000000' });
    await d.client.call('packages.enable', { name: (await d.client.call('packages.install', { source: 'bundled:board' })).name });
    const dev = (await d.client.call('profiles.save', { name: 'Dev', soul: 'Dev of the team.', autonomy: 'ask' })).id;
    const card = (await d.client.call('entities.save', { collection: 'cards', props: { title: 'Wire the form', workspace: ws, lane: 'queued' } })).id;
    await d.client.call('scopes.assign', { scope: `cards/${card}`, profile: dev, role: 'worker' });
    await d.client.call('scopes.say', { scope: `cards/${card}`, to: dev, text: 'write:form.txt=Booking_form' });
    const cs = await until(async () => (await d.client.call('entities.query', { collection: 'changesets', where: { scope: `cards/${card}` } }))[0], 30_000, 'the change set');
    const tree = await until(async () => {
      const p = await d.client.call('changes.progress', { id: cs.id });
      return p.files.length ? p : null;
    }, 30_000, 'the edit in the worktree');
    assert.deepEqual([tree.from, tree.gone, tree.uncommitted, tree.commits], ['base', false, true, []]);
    assert.deepEqual(tree.files.map((f) => [f.path, f.status, f.additions, f.committed]), [['form.txt', 'A', 1, false]]);
    assert.match(tree.files[0].diff, /\+Booking form/);
    // a commit in the worktree is listed, and its file marked committed
    execFileSync('git', ['-C', tree.worktree!, '-c', 'user.name=Dev', '-c', 'user.email=dev@x', 'commit', '-q', '-am', 'x', '--allow-empty']);
    execFileSync('git', ['-C', tree.worktree!, 'add', 'form.txt']);
    execFileSync('git', ['-C', tree.worktree!, '-c', 'user.name=Dev', '-c', 'user.email=dev@x', 'commit', '-q', '-m', 'The form']);
    const later = await d.client.call('changes.progress', { id: cs.id });
    assert.deepEqual(later.commits.map((c) => c.subject), ['The form', 'x']);
    assert.deepEqual([later.uncommitted, later.files.map((f) => [f.path, f.committed])], [false, [['form.txt', true]]]);
    // who works on it, and since when
    const info = await d.client.call('changes.get', { id: cs.id });
    assert.equal(info.worker, 'Dev');
    assert.ok(info.since && Date.parse(info.since) > 0);
    // nothing of this touched your folder
    assert.ok(!existsSync(join(repo, 'form.txt')));
    // turned down: its worktree goes, and progress says so
    await d.client.call('changes.reject', { ids: [cs.id] });
    const gone = await d.client.call('changes.progress', { id: cs.id });
    assert.deepEqual([gone.gone, gone.files], [true, []]);
  });
});
