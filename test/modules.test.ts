// The base system, over the wire, with the two first-party modules: Board
// requires Projects and plugs into it through Projects' own slot and hooks.
import { strict as assert } from 'node:assert';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { createClient, ErrorCode, RpcFault } from '@drydock/sdk';
import { Sandbox, TOKEN, until, type Proc } from './helpers.js';

const box = new Sandbox();
let d: Proc;
const BUNDLED = join(import.meta.dirname, '..', 'packages');
const fault = (code: number, re?: RegExp) => (e: RpcFault) => e.code === code && (!re || re.test(e.message));
const as = (pkg: string) => createClient(d.url, TOKEN, { asPackage: pkg });
let project = '';

before(async () => {
  d = await box.start();
  await d.client.call('packages.install', { source: join(BUNDLED, 'projects') });
  await d.client.call('packages.install', { source: join(BUNDLED, 'board') });
});
after(async () => {
  await d?.kill();
  box.cleanup();
});

describe('modules as packages', () => {
  it('a package cannot be turned on before what it requires', async () => {
    await assert.rejects(d.client.call('packages.enable', { name: 'board' }), (e: RpcFault) => e.code === ErrorCode.Conflict && (e.data as any).needs[0] === 'projects');
    await d.client.call('packages.enable', { name: 'projects' });
    const board = await d.client.call('packages.enable', { name: 'board' });
    assert.equal(board.error, null);
    assert.deepEqual(board.requires, { projects: '>=0.1 <1' });
    assert.deepEqual((await d.client.call('packages.list')).find((p) => p.name === 'projects')!.dependents, ['board']);
  });

  it('their UI lands in the core’s slots and in each other’s', async () => {
    const ui = await d.client.call('ui.contributions');
    const at = (slot: string) => ui.items.filter((i) => i.slot === slot).map((i) => `${i.package}:${i.id}`);
    assert.deepEqual(at('shell.sidebar'), ['projects:nav']);
    const nav = ui.items.find((i) => i.id === 'nav')!;
    assert.equal(nav.list?.page, 'project', 'Projects lists its projects under its sidebar heading');
    assert.equal(nav.action?.type, 'navigate');
    assert.deepEqual(at('shell.pages'), ['projects:list', 'projects:new', 'projects:project']);
    assert.deepEqual(at('projects.project.tabs'), ['board:board'], 'Board placed itself in Projects’ slot');
    assert.ok(ui.slots.some((s) => s.id === 'projects.project.tabs' && s.provider === 'projects'));
    const view: any = await d.client.call('ui.catalog', { package: 'projects', source: 'ui/project.json' });
    assert.equal(view.root.children[2].slot, 'projects.project.tabs');
  });

  it('package hook points join the catalog, and only their provider fires them', async () => {
    const points = await d.client.call('hooks.list');
    assert.equal(points.find((h) => h.point === 'projects.project.create.before')?.provider, 'projects');
    assert.equal(points.find((h) => h.point === 'board.card.move.after')?.kind, 'event');
    await assert.rejects(as('board').call('hooks.filter', { point: 'projects.project.create.before', payload: { project: { name: 'x' } } }), fault(ErrorCode.Forbidden, /only projects fires/));
    await assert.rejects(d.client.call('hooks.emit', { point: 'projects.project.create.after', payload: { project: {} } }), fault(ErrorCode.InvalidParams, /name/), 'payloads are checked against the provider’s schema');
  });

  it('a tool runs the package’s own hooks around its work', async () => {
    const { result } = await d.client.call('tools.call', { tool: 'projects.create', args: { props: { name: 'Drydock', description: 'The new one' } } });
    project = (result as { id: string }).id;
    const p = await d.client.call('entities.get', { collection: 'projects', id: project });
    assert.equal(p?.props.status, 'active');
    assert.match(String(p?.props.started), /^\d{4}-\d{2}-\d{2}$/);
  });

  it('a view acting for a package gets that package’s grant, no more', async () => {
    const card = await as('board').call('entities.save', { collection: 'cards', props: { title: 'Port the board', project, lane: 'backlog' } });
    await assert.rejects(as('board').call('entities.save', { collection: 'projects', props: { name: 'sneaky', status: 'active' } }), fault(ErrorCode.Forbidden));
    await assert.rejects(as('board').call('packages.disable', { name: 'projects' }), fault(ErrorCode.Forbidden));
    await assert.rejects(as('nobody').call('daemon.status'), () => true);

    // Board vetoes archiving a project that still has work open (a hook on Projects' own point)
    await as('board').call('tools.call', { tool: 'board.move', args: { id: card.id, to: 'in_progress' } });
    assert.equal((await d.client.call('entities.get', { collection: 'cards', id: card.id }))?.props.lane, 'in_progress');
    await assert.rejects(d.client.call('tools.call', { tool: 'projects.archive', args: { id: project } }), (e: RpcFault) => /1 card is not done yet/.test(e.message));
    await as('board').call('tools.call', { tool: 'board.move', args: { id: card.id, to: 'done' } });
    await d.client.call('tools.call', { tool: 'projects.archive', args: { id: project } });
    assert.equal((await d.client.call('entities.get', { collection: 'projects', id: project }))?.props.status, 'archived');
  });

  it('serves a started package’s iframe files, sandboxed', async () => {
    const res = await fetch(`${d.url}/pkg/board/ui/board.html`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-security-policy') ?? '', /^sandbox allow-scripts allow-forms;.*connect-src 'none'/);
    assert.equal((await fetch(`${d.url}/pkg/board/package.yaml`)).status, 404, 'only its ui/ folder');
    assert.equal((await fetch(`${d.url}/pkg/board/ui/%2e%2e/src/index.ts`)).status, 404);
  });

  it('turning off what others need asks first, then turns them off together; data stays', async () => {
    await assert.rejects(d.client.call('packages.disable', { name: 'projects' }), (e: RpcFault) => e.code === ErrorCode.Conflict && (e.data as any).dependents[0] === 'board');
    assert.deepEqual(await d.client.call('packages.disable', { name: 'projects', cascade: true }), { disabled: ['board', 'projects'] });
    assert.deepEqual((await d.client.call('ui.contributions')).items, []);
    assert.equal((await fetch(`${d.url}/pkg/board/ui/board.html`)).status, 404);
    assert.ok(!(await d.client.call('hooks.list')).some((h) => h.provider), 'their points are gone');
    assert.ok(existsSync(join(box.workspace, `collections/projects/${project}.json`)), 'the data is still there');
    await assert.rejects(d.client.call('packages.uninstall', { name: 'projects' }), fault(ErrorCode.Conflict, /board needs projects/));

    await d.client.call('packages.enable', { name: 'projects' });
    await d.client.call('packages.enable', { name: 'board' });
    await until(async () => (await d.client.call('ui.contributions')).items.length === 7, 5000, 'both back: 5 from projects, 2 from board');
  });
});
