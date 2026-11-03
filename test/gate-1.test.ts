// Phase 1 gate, over the wire: a fresh workspace, notes and a board, a
// schema-only package installed from a git URL, and its collection usable with
// no package code, with live notifications reaching a connected client.
// (Signed builds are the part of the gate this cannot cover.)
import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { WebSocket } from 'ws';
import { SHELL_DIR } from '../host/src/server.js';
import { Sandbox, TOKEN, until, type Proc } from './helpers.js';

const box = new Sandbox();
let d: Proc;
const repo = join(box.dir, 'reading-list');

before(async () => {
  mkdirSync(join(repo, 'schema'), { recursive: true });
  writeFileSync(join(repo, 'package.yaml'), 'name: reading-list\nversion: 1.0.0\nhostApi: ">=0.1 <1"\ncollections: [schema/books.json]\ncapabilities:\n  collections: { read: [books], write: [books] }\n');
  writeFileSync(join(repo, 'schema', 'books.json'), JSON.stringify({ name: 'books', title: 'Books', fields: { title: { type: 'text', required: true }, status: { type: 'select', options: ['to read', 'done'] } } }));
  const g = (...a: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd: repo, stdio: 'pipe' });
  g('init', '-q', '-b', 'main');
  g('add', '-A');
  g('commit', '-qm', 'v1');
  d = await box.start();
});
after(async () => {
  await d?.kill();
  box.cleanup();
});

describe('Phase 1 gate', () => {
  it('a client gets live notifications for what it may read', async () => {
    const ws = new WebSocket(`${d.url.replace('http', 'ws')}/ws`, { headers: { authorization: `Bearer ${TOKEN}` } });
    const got: { method: string; params: any }[] = [];
    ws.on('message', (m) => got.push(JSON.parse(m.toString())));
    await new Promise((r) => ws.once('open', r));
    ws.send(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'subscribe', params: {} }));
    await until(() => got.some((m: any) => m.id === 1));

    // notes and a board
    const note = await d.client.call('entities.save', { collection: 'notes', props: { title: 'Plan' }, body: 'See [[Launch]].' });
    assert.equal(note.id, 'Plan');
    await d.client.call('entities.save', { collection: 'notes', id: 'Launch', props: {}, body: 'Soon.' });
    assert.deepEqual(await d.client.call('entities.backlinks', { collection: 'notes', id: 'Launch' }), [{ collection: 'notes', id: 'Plan', kind: 'wiki', field: null }]);
    await d.client.call('entities.save', { collection: 'boards', id: 'ideas', props: { title: 'Ideas', columns: [{ id: 'c1', title: 'Ideas', cards: [{ id: 'a', text: 'Voice notes' }] }] } });
    await until(() => got.some((m) => m.method === 'entity.changed' && m.params.collection === 'boards'), 5000, 'board notification');

    // a schema-only package from a git URL
    await d.client.call('packages.install', { source: `file://${repo}` });
    await d.client.call('packages.enable', { name: 'reading-list' });
    await until(() => got.some((m) => m.method === 'workspace.changed'), 5000, 'collections notification');
    const books = (await d.client.call('collections.list')).find((c) => c.name === 'books');
    assert.equal(books?.schema?.title, 'Books');
    assert.equal(books?.schema?.owner, 'reading-list');
    const b = await d.client.call('entities.save', { collection: 'books', props: { title: 'Dune', status: 'to read' } });
    assert.ok(existsSync(join(box.workspace, `collections/books/${b.id}.json`)));
    assert.equal((await d.client.call('packages.list'))[0].active, false, 'no package code ran: there is none');
    ws.close();
  });

  it('serves the shell at /app/ when it is built', async () => {
    const res = await fetch(`${d.url}/app/`);
    if (!existsSync(join(SHELL_DIR, 'index.html'))) return assert.equal(res.status, 503);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-security-policy') ?? '', /default-src 'self'/);
    assert.match(await res.text(), /<div id="root">/);
    assert.equal((await fetch(`${d.url}/app/notes/anything`)).status, 200, 'client-side routes get the app');
    assert.doesNotMatch(await (await fetch(`${d.url}/app/%2e%2e/%2e%2e/package.json`)).text(), /"workspaces"/);
  });
});

describe('themes', () => {
  it('a theme package with only a theme/ folder changes the look; bad tokens are refused', async () => {
    await d.client.call('packages.install', { source: join(import.meta.dirname, '..', 'test-packages', 'sepia') });
    await d.client.call('packages.enable', { name: 'sepia' });
    const before = await d.client.call('themes.list');
    assert.equal(before.active, null);
    assert.equal(before.themes[0].tokens?.light.bg, '#f4ecd8');
    assert.deepEqual(await d.client.call('themes.use', { package: 'sepia' }), { active: 'sepia' });
    assert.equal((await d.client.call('themes.list')).active, 'sepia');

    writeFileSync(join(box.workspace, 'packages/sepia/theme/tokens.json'), JSON.stringify({ all: { bg: 'red; } body { display: none' } }));
    const broken = await d.client.call('themes.list');
    assert.equal(broken.active, null, 'a broken theme is not used');
    assert.match(broken.themes[0].error!, /all\.bg/);
  });
});

describe('notes as a vault, over the wire', () => {
  it('folders, renames that rewrite links, tags, and name resolution', async () => {
    await d.client.call('notes.mkdir', { path: 'Projects/Drydock' });
    await d.client.call('entities.save', { collection: 'notes', id: 'Projects/Drydock/Launch plan', props: {}, body: 'Ship it. #work/drydock' });
    await d.client.call('entities.save', { collection: 'notes', id: 'Inbox', props: {}, body: 'Read [[Launch plan]] first.' });
    const tree = await d.client.call('notes.tree');
    assert.ok(tree.folders.includes('Projects/Drydock'));
    assert.deepEqual((await d.client.call('notes.resolve', { name: 'Launch plan' })).id, 'Projects/Drydock/Launch plan');
    assert.deepEqual(await d.client.call('notes.tagged', { tag: 'work' }), ['Projects/Drydock/Launch plan']);

    const moved = await d.client.call('notes.move', { from: 'Projects/Drydock/Launch plan', to: 'Projects/Shipping' });
    assert.deepEqual(moved, { id: 'Projects/Shipping', linksUpdated: 1 });
    assert.equal((await d.client.call('entities.get', { collection: 'notes', id: 'Inbox' }))?.body, 'Read [[Shipping]] first.');
    await assert.rejects(d.client.call('notes.rmdir', { path: 'Projects' }), /not empty/);
    assert.deepEqual(await d.client.call('notes.rmdir', { path: 'Projects/Drydock' }), { removed: true });
    await assert.rejects(d.client.call('entities.save', { collection: 'books', id: 'a/b', props: { title: 'x' } }), /only notes can sit in folders/);
  });
});
