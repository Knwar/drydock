// Workspaces (W1): built in, each a folder on the machine. A new folder, an
// existing one, or a git repository cloned into one; git set up by default
// with .drydock/ kept out of it; what belongs to a workspace (Board's cards,
// its feed) is kept in its folder; a moved folder can be pointed at again;
// the core's workspace hooks reach packages. Projects from before become
// workspaces.
import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { ErrorCode, RpcFault } from '@drydock/sdk';
import { Sandbox, until, type Proc } from './helpers.js';

const box = new Sandbox();
const where = join(box.dir, 'work');
let d: Proc;
const git = (dir: string, ...args: string[]) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8' }).trim();
const fault = (code: number, re?: RegExp) => (e: RpcFault) => e.code === code && (!re || re.test(e.message));
const card = (workspace: string, title: string) => d.client.call('entities.save', { collection: 'cards', props: { title, workspace, lane: 'backlog' } });

before(async () => {
  mkdirSync(where, { recursive: true });
  // the computer's folder dialog, played by a script: it prints what the test put in picked.txt, or exits 1 (cancelled)
  const picker = join(box.dir, 'picker.sh');
  writeFileSync(picker, `#!/bin/sh\ncat "${join(box.dir, 'picked.txt')}" 2>/dev/null || exit 1\n`, { mode: 0o755 });
  Object.assign(box.env, { DRYDOCK_PICKER: picker });
  d = await box.start();
  for (const source of ['bundled:board', join(import.meta.dirname, '..', 'test-packages', 'wsguard')]) await d.client.call('packages.enable', { name: (await d.client.call('packages.install', { source })).name });
});
after(async () => {
  await d?.kill();
  box.cleanup();
});

describe('starting a workspace', () => {
  let id: string;
  const folder = join(where, 'Punjab Garage');

  it('in a new folder: git is set up, and .drydock/ is kept out of it', async () => {
    const w = await d.client.call('workspaces.create', { name: 'Punjab Garage', description: 'A booking site', folder: { mode: 'new', path: folder } });
    id = w.id;
    assert.equal(w.props.folder, folder);
    assert.equal(w.props.description, 'A booking site (checked)', 'a package’s workspace.create.before changed it');
    assert.ok(existsSync(join(folder, '.git')));
    assert.match(readFileSync(join(folder, '.git', 'info', 'exclude'), 'utf8'), /^\.drydock\/$/m);
    assert.deepEqual(JSON.parse(readFileSync(join(folder, '.drydock', 'workspace.json'), 'utf8')), { id, name: 'Punjab Garage' });
    assert.deepEqual(await d.client.call('workspaces.folder', { id }), { path: folder, exists: true, git: true, branch: 'main', remote: null, target: 'main', landing: 'squash', push: false, approver: 'reviewer', phaseBranches: false });
  });

  it('what belongs to it is kept in its folder: its cards, its feed', async () => {
    const c = await card(id, 'Wire the booking form');
    assert.ok(existsSync(join(folder, '.drydock', 'collections', 'cards', `${c.id}.json`)));
    assert.ok(!existsSync(join(box.library, 'collections', 'cards', `${c.id}.json`)), 'not in the library');
    await d.client.call('scopes.say', { scope: `workspaces/${id}`, text: 'Kick-off on Monday' });
    const post = (await d.client.call('home.feed', { scope: `workspaces/${id}` })).at(-1)!;
    assert.ok(existsSync(join(folder, '.drydock', 'collections', 'posts', `${post.id}.json`)));
    assert.ok(existsSync(join(box.library, 'collections', 'workspaces', `${id}.json`)), 'the workspace itself is listed in the library');
    assert.equal(git(folder, 'status', '--porcelain'), '', 'nothing of Drydock’s shows in its git');
  });

  it('an edit made in the folder is picked up', async () => {
    writeFileSync(join(folder, '.drydock', 'collections', 'cards', 'by-hand.json'), JSON.stringify({ title: 'Written by hand', workspace: id, lane: 'queued' }));
    await until(async () => (await d.client.call('entities.get', { collection: 'cards', id: 'by-hand' })) ?? null, 5000, 'the card written by hand');
  });

  it('a remote can be added; Drydock never pushes', async () => {
    const f = await d.client.call('workspaces.setRemote', { id, url: 'https://github.com/example/garage.git' });
    assert.equal(f.remote, 'https://github.com/example/garage.git');
  });

  it('a moved folder shows as missing, keeps its records, and can be pointed at again', async () => {
    const moved = join(where, 'Garage (moved)');
    await d.stop();
    renameSync(folder, moved);
    d = await box.start();
    assert.equal((await d.client.call('workspaces.folder', { id })).exists, false);
    assert.ok(await d.client.call('entities.get', { collection: 'cards', id: 'by-hand' }), 'its cards stay known while it is missing');
    await d.client.call('workspaces.setFolder', { id, path: moved });
    assert.equal((await d.client.call('workspaces.folder', { id })).exists, true);
    const c = await card(id, 'After the move');
    assert.ok(existsSync(join(moved, '.drydock', 'collections', 'cards', `${c.id}.json`)));
  });

  it('a package can veto one', async () => {
    await assert.rejects(d.client.call('workspaces.create', { name: 'Forbidden' }), fault(ErrorCode.Vetoed, /not allowed/));
  });

  it('refuses a folder that is not empty when asked for a new one, or one inside the library', async () => {
    await assert.rejects(d.client.call('workspaces.create', { name: 'Again', folder: { mode: 'new', path: join(where, 'Garage (moved)') } }), fault(ErrorCode.Conflict, /not empty/));
    await assert.rejects(d.client.call('workspaces.create', { name: 'Inside', folder: { mode: 'new', path: join(box.library, 'x') } }), fault(ErrorCode.InvalidParams, /inside the Drydock library/));
    await assert.rejects(d.client.call('workspaces.create', { name: 'Relative', folder: { mode: 'new', path: 'x' } }), fault(ErrorCode.InvalidParams, /full path/));
  });
});

describe('other folders', () => {
  it('an existing folder without git, when asked not to set it up', async () => {
    const folder = join(where, 'Notes');
    mkdirSync(folder);
    writeFileSync(join(folder, 'idea.txt'), 'hello');
    const w = await d.client.call('workspaces.create', { name: 'Notes', folder: { mode: 'existing', path: folder }, git: false });
    assert.equal((await d.client.call('workspaces.folder', { id: w.id })).git, false);
    assert.ok(!existsSync(join(folder, '.git')));
  });

  it('a git repository cloned into a new folder', async () => {
    const origin = join(box.dir, 'origin');
    mkdirSync(origin);
    git(origin, 'init', '-q', '-b', 'trunk');
    writeFileSync(join(origin, 'README.md'), '# App\n');
    git(origin, 'add', '-A');
    git(origin, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'start');
    const folder = join(where, 'App');
    const w = await d.client.call('workspaces.create', { name: 'App', folder: { mode: 'clone', path: folder, url: origin } });
    assert.equal(readFileSync(join(folder, 'README.md'), 'utf8'), '# App\n');
    const f = await d.client.call('workspaces.folder', { id: w.id });
    assert.deepEqual([f.git, f.branch, f.remote], [true, 'trunk', origin]);
    await assert.rejects(d.client.call('workspaces.create', { name: 'Bad', folder: { mode: 'clone', path: join(where, 'Bad'), url: join(box.dir, 'nothing-here') } }), fault(ErrorCode.InvalidParams, /could not clone/));
  });

  it('a workspace without a folder gets one later, and its records move into it', async () => {
    const w = await d.client.call('workspaces.create', { name: 'Later' });
    const c = await card(w.id, 'Before it had a folder');
    assert.ok(existsSync(join(box.library, 'collections', 'cards', `${c.id}.json`)));
    const folder = join(where, 'Later');
    await d.client.call('workspaces.setFolder', { id: w.id, path: folder, create: true });
    assert.ok(existsSync(join(folder, '.drydock', 'collections', 'cards', `${c.id}.json`)));
    assert.ok(!existsSync(join(box.library, 'collections', 'cards', `${c.id}.json`)));
  });

  it('the folder browser lists folders, which are git repositories and which are workspaces', async () => {
    mkdirSync(join(where, '.hidden'));
    const l = await d.client.call('fs.list', { path: where });
    assert.equal(l.path, where);
    const byName = Object.fromEntries(l.dirs.map((x) => [x.name, [x.git, x.workspace]]));
    assert.deepEqual(byName.App, [true, true]);
    assert.deepEqual(byName.Notes, [false, true]);
    assert.ok(!('.hidden' in byName));
    assert.deepEqual(await d.client.call('fs.mkdir', { path: join(where, 'Fresh') }), { path: join(where, 'Fresh') });
  });
});

describe('the workspaces folder', () => {
  it('is chosen once (onboarding); new workspaces get a folder there, named after them and free, fresh or cloned', async () => {
    assert.equal((await d.client.call('setup.status', {})).projects, null);
    await assert.rejects(d.client.call('workspaces.create', { name: 'Early', folder: { mode: 'new' } }), /choose where workspaces go first/);
    await assert.rejects(d.client.call('setup.setProjects', { path: box.library }), /cannot sit inside the Drydock library/);
    await assert.rejects(d.client.call('setup.setProjects', { path: 'relative/place' }), /full path/);
    const projects = join(box.dir, 'Drydock Projects');
    assert.deepEqual((await d.client.call('setup.setProjects', { path: projects })).projects, projects);
    assert.ok(existsSync(projects), 'made');
    assert.deepEqual(await d.client.call('workspaces.planFolder', { name: 'Punjab Garage' }), { projects, folderName: 'punjab-garage', path: join(projects, 'punjab-garage') });
    // fresh: no folder given, one is made, and a second of the same name gets -2
    const a = await d.client.call('workspaces.create', { name: 'Punjab Garage', folder: { mode: 'new' } });
    assert.equal(a.props.folder, join(projects, 'punjab-garage'));
    assert.equal(git(join(projects, 'punjab-garage'), 'branch', '--show-current'), 'main', 'git set up');
    assert.equal((await d.client.call('workspaces.planFolder', { name: 'Punjab Garage' })).folderName, 'punjab-garage-2');
    const b = await d.client.call('workspaces.create', { name: 'Punjab Garage', folder: { mode: 'new', folderName: 'Garage Two' } });
    assert.equal(b.props.folder, join(projects, 'garage-two'));
    // cloned: named after the repository
    const origin = join(box.dir, 'shop-api.git');
    git(box.dir, 'init', '-q', '--bare', origin);
    const seed = join(box.dir, 'seed');
    mkdirSync(seed);
    git(seed, 'init', '-q', '-b', 'main');
    writeFileSync(join(seed, 'README.md'), '# Shop API\n');
    git(seed, 'add', '-A');
    git(seed, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'start');
    git(seed, 'push', '-q', origin, 'main');
    const c = await d.client.call('workspaces.create', { name: 'Shop API', folder: { mode: 'clone', url: origin } });
    assert.equal(c.props.folder, join(projects, 'shop-api'));
    assert.equal(readFileSync(join(projects, 'shop-api', 'README.md'), 'utf8'), '# Shop API\n');
  });
});

describe('projects from before', () => {
  const old = new Sandbox();
  after(() => old.cleanup());

  it('become workspaces with the same ids; scopes that named them name the workspace', async () => {
    let p = await old.start();
    await p.stop();
    const put = (rel: string, data: object) => {
      mkdirSync(join(old.library, rel, '..'), { recursive: true });
      writeFileSync(join(old.library, rel), JSON.stringify(data, null, 2));
    };
    put('collections/projects/schema.json', { name: 'projects', title: 'Projects', owner: 'projects', version: 2, fields: { name: { type: 'text', required: true } } });
    put('collections/projects/p1.json', { name: 'Punjab Garage', description: 'Bookings', status: 'active', started: '2026-10-30' });
    put('collections/posts/x1.json', { scope: 'projects/p1', author: 'user', authorName: 'You', kind: 'text', text: 'Hello', at: '2026-11-01T10:00:00.000Z' });
    p = await old.start();
    try {
      const w = await p.client.call('entities.get', { collection: 'workspaces', id: 'p1' });
      assert.deepEqual([w?.props.name, w?.props.description, w?.props.status, w?.props.started], ['Punjab Garage', 'Bookings', 'active', '2026-10-30']);
      assert.equal((await p.client.call('entities.get', { collection: 'posts', id: 'x1' }))?.props.scope, 'workspaces/p1');
    } finally {
      await p.kill();
    }
  });
});

describe('mistakes and removal', () => {
  it('a new folder inside an existing project is refused: open the project itself', async () => {
    const project = join(where, 'Kusic');
    mkdirSync(project);
    git(project, 'init', '-q', '-b', 'main');
    writeFileSync(join(project, 'pubspec.yaml'), 'name: kusic\n');
    assert.equal((await d.client.call('fs.list', { path: project })).repo, project);
    await assert.rejects(d.client.call('workspaces.create', { name: 'Kusic', folder: { mode: 'new', path: join(project, 'Kusic') } }), fault(ErrorCode.Conflict, /is a project already .*open it as an existing folder/));
    assert.ok(!existsSync(join(project, 'Kusic')), 'nothing was made inside it');
  });

  it('an archived workspace is removed from Drydock; its folder stays, and it can be opened again', async () => {
    const project = join(where, 'Kusic');
    const w = await d.client.call('workspaces.create', { name: 'Kusic', folder: { mode: 'existing', path: project } });
    const c = await card(w.id, 'A card in it');
    await assert.rejects(d.client.call('workspaces.remove', { id: w.id }), fault(ErrorCode.Conflict, /archive the workspace first/));
    await d.client.call('entities.save', { collection: 'cards', id: c.id, props: { ...c.props, lane: 'done' } });
    await d.client.call('workspaces.archive', { id: w.id });
    assert.deepEqual(await d.client.call('workspaces.remove', { id: w.id }), { removed: true, folder: project });
    assert.equal(await d.client.call('entities.get', { collection: 'workspaces', id: w.id }), null);
    assert.equal(await d.client.call('entities.get', { collection: 'cards', id: c.id }), null, 'Drydock forgets what was in it');
    assert.ok(existsSync(join(project, 'pubspec.yaml')) && existsSync(join(project, '.drydock', 'collections', 'cards', `${c.id}.json`)), 'the folder is as it was');
    // a place on the team for an agent this library does not have (a folder from another machine)
    writeFileSync(join(project, '.drydock', 'collections', 'assignments', 'stray.json'), JSON.stringify({ scope: `workspaces/${w.id}`, profile: 'not-here', role: 'senior' }));
    const again = await d.client.call('workspaces.create', { name: 'Kusic', folder: { mode: 'existing', path: project } });
    assert.ok(await d.client.call('entities.get', { collection: 'cards', id: c.id }), 'opened again, its records are back');
    assert.equal(again.id, w.id);
    const team = (await d.client.call('scopes.get', { scope: `workspaces/${w.id}` })).assignments;
    assert.deepEqual(team.map((a) => [a.name, a.role]), [['Kusic PM', 'lead']], 'only its new PM: the old PM and the stray place are gone');
  });
});

describe('the folder dialog', () => {
  it('gives back the folder chosen in the computer’s own dialog, or nothing when cancelled', async () => {
    writeFileSync(join(box.dir, 'picked.txt'), `${where}/Notes/\n`);
    assert.deepEqual(await d.client.call('fs.pick', { prompt: 'Choose a folder' }), { supported: true, path: join(where, 'Notes') });
    rmSync(join(box.dir, 'picked.txt'));
    assert.deepEqual(await d.client.call('fs.pick', {}), { supported: true, path: null });
  });

  it('says whether a folder is empty, and which project it is in', async () => {
    const l = await d.client.call('fs.list', { path: join(where, 'Fresh') });
    assert.deepEqual([l.empty, l.repo], [true, null]);
    assert.equal((await d.client.call('fs.list', { path: join(where, 'Notes') })).empty, false);
  });
});


describe('a workspace’s files', () => {
  let id: string;
  const folder = join(where, 'Shop');

  before(async () => {
    mkdirSync(join(folder, 'src'), { recursive: true });
    writeFileSync(join(folder, 'README.md'), '# Shop\n');
    writeFileSync(join(folder, 'src', 'main.ts'), 'export const x = 1;\n');
    writeFileSync(join(folder, 'logo.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0]));
    writeFileSync(join(folder, '.gitignore'), 'build/\n');
    mkdirSync(join(folder, 'build'));
    id = (await d.client.call('workspaces.create', { name: 'Shop', folder: { mode: 'existing', path: folder }, pm: false })).id;
  });

  it('lists a folder: folders first, what git ignores (and Drydock’s own) marked', async () => {
    const top = await d.client.call('workspaces.files', { id, path: '' });
    assert.deepEqual(top.entries.map((e) => [e.name, e.dir, e.ignored]), [['.drydock', true, true], ['build', true, true], ['src', true, false], ['.gitignore', false, false], ['logo.png', false, false], ['README.md', false, false]]);
    assert.deepEqual((await d.client.call('workspaces.files', { id, path: 'src' })).entries.map((e) => e.path), ['src/main.ts']);
  });

  it('reads a file as text; a binary file is not shown', async () => {
    assert.deepEqual(await d.client.call('workspaces.readFile', { id, path: 'src/main.ts' }), { path: 'src/main.ts', size: 20, text: 'export const x = 1;\n', binary: false, tooBig: false });
    const png = await d.client.call('workspaces.readFile', { id, path: 'logo.png' });
    assert.equal(png.binary, true);
    assert.equal(png.text, null);
  });

  it('shows nothing outside its folder', async () => {
    await assert.rejects(d.client.call('workspaces.readFile', { id, path: '../Kusic/pubspec.yaml' }), /outside the workspace’s folder/);
    await assert.rejects(d.client.call('workspaces.files', { id, path: '/etc' }), /no \/etc|outside/);
  });
});
