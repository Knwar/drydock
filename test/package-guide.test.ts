// The package-maker guide's example, and the check agents run before handing a
// package over: the example passes, installs, starts and works; broken copies
// fail with problems an agent can act on.
import { strict as assert } from 'node:assert';
import { cpSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { Sandbox, type Proc } from './helpers.js';

const box = new Sandbox();
const EXAMPLE = join(import.meta.dirname, '..', 'skills', 'drydock-package', 'example', 'reading-list');
let d: Proc;

/** A copy of the example with one file changed. */
function broken(name: string, file: string, change: (text: string) => string): string {
  const dir = join(box.dir, name);
  cpSync(EXAMPLE, dir, { recursive: true });
  writeFileSync(join(dir, file), change(readFileSync(join(dir, file), 'utf8')));
  return dir;
}

before(async () => {
  d = await box.start();
});
after(async () => {
  await d?.kill();
  box.cleanup();
});

describe('checking a package before it is installed', () => {
  it('the guide’s example passes, and the check says what it would add', async () => {
    const c = await d.client.call('packages.check', { source: EXAMPLE });
    assert.deepEqual(c.problems, []);
    assert.equal(c.ok, true);
    assert.deepEqual(c.tools, ['reading-list.finish']);
    assert.deepEqual(c.hooks, ['entity.save.before']);
    assert.deepEqual(c.provides.hooks, ['reading-list.book.finish.before', 'reading-list.book.finish.after']);
  });

  it('broken copies fail with problems an agent can act on', async () => {
    const problems = async (dir: string) => (await d.client.call('packages.check', { source: dir })).problems.join('\n');
    assert.match(await problems(broken('p1', 'package.yaml', (t) => t.replace('- point: entity.save.before', '- point: entity.saved'))), /hooks "entity.saved", which neither the core nor a package it requires provides/);
    assert.match(await problems(broken('p2', 'package.yaml', (t) => t.replace('page: list', 'page: books'))), /its page "books" is not one of its shell.pages/);
    assert.match(await problems(broken('p3', 'ui/list.json', (t) => t.replace('"type": "heading"', '"type": "headline"'))), /ui\/list.json: root/);
    assert.match(await problems(broken('p4', 'package.yaml', (t) => t.replace('name: reading-list.finish', 'name: finish'))), /tools are named <package>.<tool>/);
    assert.match(await problems(broken('p5', 'schema/books.json', (t) => t.replace('"books"', '"projects-x"').replace('"type": "number"', '"type": "integer"'))), /schema\/books.json: fields.rating.type/);
    assert.match(await problems(broken('p6', 'package.yaml', (t) => t.replace('slot: shell.sidebar', 'slot: projects.project.tabs'))), /goes into "projects.project.tabs", which neither the core nor a package it requires provides/);
    assert.match(await problems(box.dir), /is not a package folder/);
  });
});

describe('the example, installed', () => {
  it('installs, starts, and shows its hooks, hook points, tools and UI', async () => {
    await d.client.call('packages.install', { source: EXAMPLE });
    await d.client.call('packages.enable', { name: 'reading-list' });
    assert.ok((await d.client.call('hooks.registered')).some((h) => h.point === 'entity.save.before' && h.package === 'reading-list'));
    assert.ok((await d.client.call('hooks.list')).some((h) => h.point === 'reading-list.book.finish.after' && h.provider === 'reading-list'));
    const tool = (await d.client.call('tools.list')).find((t) => t.name === 'reading-list.finish')!;
    assert.deepEqual(tool.inputSchema.required, ['id']);
    const ui = await d.client.call('ui.contributions');
    assert.deepEqual(ui.items.filter((i) => i.package === 'reading-list').map((i) => `${i.slot}:${i.id}`).sort(), ['shell.commands:add-book', 'shell.pages:list', 'shell.pages:new', 'shell.sidebar:nav']);
  });

  it('works: its filter tidies a book, its tool runs its own hooks', async () => {
    const book = await d.client.call('entities.save', { collection: 'books', props: { title: '  Dune  ', author: 'Frank Herbert' } });
    assert.deepEqual([book.props.title, book.props.status], ['Dune', 'to-read']);
    await assert.rejects(d.client.call('entities.save', { collection: 'books', props: { title: '  ' } }), /a book needs a title/);
    assert.deepEqual((await d.client.call('tools.call', { tool: 'reading-list.finish', args: { id: book.id, rating: 5 } })).result, { id: book.id, status: 'read' });
    assert.equal((await d.client.call('entities.get', { collection: 'books', id: book.id }))!.props.rating, 5);
  });
});
