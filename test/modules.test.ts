// The base system, over the wire, with the first-party Board: it plugs into
// the core's workspaces through the core's own slots and hooks. (Packages that
// require each other and fill each other's slots: host/src/packages.test.ts.)
import { strict as assert } from 'node:assert';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { createClient, ErrorCode, RpcFault } from '@drydock/sdk';
import { Sandbox, until, TOKEN, type Proc } from './helpers.js';

const box = new Sandbox();
let d: Proc;
const BUNDLED = join(import.meta.dirname, '..', 'packages');
const fault = (code: number, re?: RegExp) => (e: RpcFault) => e.code === code && (!re || re.test(e.message));
const as = (pkg: string) => createClient(d.url, TOKEN, { asPackage: pkg });
let workspace = '';

before(async () => {
  d = await box.start();
  await d.client.call('packages.install', { source: join(BUNDLED, 'board') });
});
after(async () => {
  await d?.kill();
  box.cleanup();
});

describe('modules as packages', () => {
  it('Board needs no other package: workspaces are built in', async () => {
    const board = await d.client.call('packages.enable', { name: 'board' });
    assert.equal(board.error, null);
    assert.deepEqual(board.requires, {});
  });

  it('its UI lands in the core’s workspace slots', async () => {
    const ui = await d.client.call('ui.contributions');
    const at = (slot: string) => ui.items.filter((i) => i.slot === slot).map((i) => `${i.package}:${i.id}`);
    assert.deepEqual(at('workspace.tabs'), ['board:board']);
    assert.deepEqual(at('workspace.widgets'), ['board:in-progress'], 'a summary, on the workspace’s Overview');
    assert.ok(ui.slots.some((s) => s.id === 'workspace.tabs' && s.provider === null), 'the core provides it');
  });

  it('package hook points join the catalog, and only their provider fires them', async () => {
    const points = await d.client.call('hooks.list');
    assert.equal(points.find((h) => h.point === 'workspace.create.before')?.provider, null);
    assert.equal(points.find((h) => h.point === 'board.card.move.after')?.provider, 'board');
    await assert.rejects(as('vault').call('hooks.filter', { point: 'board.card.move.before', payload: { card: 'x', from: 'backlog', to: 'done' } }), () => true);
    await assert.rejects(d.client.call('hooks.emit', { point: 'board.card.move.after', payload: { card: 'x' } }), fault(ErrorCode.InvalidParams, /from|to/), 'payloads are checked against the provider’s schema');
  });

  it('a workspace runs the core’s hooks around its creation', async () => {
    const w = await d.client.call('workspaces.create', { name: 'Drydock', description: 'The new one' });
    workspace = w.id;
    assert.equal(w.props.status, 'active');
    assert.match(String(w.props.started), /^\d{4}-\d{2}-\d{2}$/);
    await assert.rejects(d.client.call('entities.save', { collection: 'workspaces', props: { name: 'x', status: 'active' } }), fault(ErrorCode.Forbidden, /written by Drydock only/));
  });

  it('a view acting for a package gets that package’s grant, no more; Board vetoes archiving a workspace with open cards', async () => {
    const card = await as('board').call('entities.save', { collection: 'cards', props: { title: 'Port the board', workspace, lane: 'backlog' } });
    await assert.rejects(as('board').call('packages.disable', { name: 'board' }), fault(ErrorCode.Forbidden));
    await assert.rejects(as('nobody').call('daemon.status'), () => true);

    await as('board').call('tools.call', { tool: 'board.move', args: { id: card.id, to: 'in_progress' } });
    assert.equal((await d.client.call('entities.get', { collection: 'cards', id: card.id }))?.props.lane, 'in_progress');
    await assert.rejects(d.client.call('workspaces.archive', { id: workspace }), (e: RpcFault) => e.code === ErrorCode.Vetoed && /1 card is not done yet/.test(e.message));
    await as('board').call('tools.call', { tool: 'board.move', args: { id: card.id, to: 'done' } });
    assert.equal((await d.client.call('workspaces.archive', { id: workspace })).props.status, 'archived');
  });

  it('serves a started package’s iframe files, sandboxed', async () => {
    const res = await fetch(`${d.url}/pkg/board/ui/board.html`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-security-policy') ?? '', /^sandbox allow-scripts allow-forms;.*connect-src 'none'/);
    assert.equal((await fetch(`${d.url}/pkg/board/package.yaml`)).status, 404, 'only its ui/ folder');
    assert.equal((await fetch(`${d.url}/pkg/board/ui/%2e%2e/src/index.ts`)).status, 404);
  });

  it('turned off, its UI and points go; data stays; turned on, they are back', async () => {
    await d.client.call('packages.disable', { name: 'board' });
    assert.deepEqual((await d.client.call('ui.contributions')).items, []);
    assert.equal((await fetch(`${d.url}/pkg/board/ui/board.html`)).status, 404);
    assert.ok(!(await d.client.call('hooks.list')).some((h) => h.provider), 'its points are gone');
    assert.ok(existsSync(join(box.library, `collections/workspaces/${workspace}.json`)), 'the workspace is the core’s');
    await d.client.call('packages.enable', { name: 'board' });
    await until(async () => (await d.client.call('ui.contributions')).items.length === 2, 5000, 'Board’s two are back');
  });
});
