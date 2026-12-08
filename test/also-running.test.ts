// What a workspace's overview shows under "Also running" (docs/plain-language-plan.md,
// R2): what Drydock does for it beside the board's tasks, in plain words with the
// exact record beside it, the running and the waiting first.
import { strict as assert } from 'node:assert';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { plainProblems, type Process, type WorkingNow, type WorkspaceTasks } from '@drydock/sdk';
import { Sandbox, until, type Proc } from './helpers.js';

const box = new Sandbox();
let d: Proc;
let ws: string;

describe('also running', () => {
  before(async () => {
    d = await box.start();
    ws = (await d.client.call('workspaces.create', { name: 'Phone App', folder: { mode: 'new', path: join(box.dir, 'projects', 'phone-app') } })).id;
  });
  after(async () => {
    await d?.kill();
    box.cleanup();
  });

  const list = async () => (await d.client.call('workspaces.processes', { id: ws })) as Process[];

  it('is empty for a quiet workspace, and says so for one that is not there', async () => {
    assert.deepEqual(await list(), []);
    await assert.rejects(d.client.call('workspaces.processes', { id: 'nope' }), /no workspace/);
  });

  it('shows a run on a device: ready when the user is, then running, then how it ended, in plain words with what it printed beside them', async () => {
    await d.client.call('workspaces.setDeviceCommand', { id: ws, command: 'echo built; echo installed' });
    const [idle] = await list();
    assert.deepEqual([idle.kind, idle.state, idle.detail], ['device', 'idle', 'echo built; echo installed']);
    await d.client.call('workspaces.runOnDevice', { id: ws, device: null });
    const done = await until(async () => (await list()).find((p) => p.kind === 'device' && p.state === 'done') ?? null, 10_000, 'the run to end');
    assert.equal(done.say, 'It finished.');
    assert.equal(done.detail, 'built\ninstalled');
    for (const p of await list()) assert.deepEqual(plainProblems(p.say), [], p.say);
  });

  it('Home gathers what is under way in every project, and nothing else: no queue, nothing that ended', async () => {
    await d.client.call('packages.enable', { name: (await d.client.call('packages.install', { source: 'bundled:board' })).name });
    for (const [title, order] of [['Sign in with Apple', 1], ['Dark mode', 2], ['Offline mode', 3]] as const) await d.client.call('entities.save', { collection: 'cards', props: { title, workspace: ws, lane: 'queued', order, description: 'So people can sign in fast. More later.' } });
    const w = (await d.client.call('home.working', {})) as WorkingNow;
    assert.deepEqual(Object.keys(w).sort(), ['others', 'tasks']);
    assert.deepEqual(w.tasks, []);
    assert.ok(!w.others.some((p) => p.kind === 'device'), 'the run on the device ended: it is history, not on Home');
  });

  it('a workspace gives its queue in order and its finished tasks newest first, a page at a time, with the changes that made them', async () => {
    const at = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
    const done: string[] = [];
    for (const [title, ago] of [['Login screen', 30], ['Chat list', 20], ['Settings', 10]] as const) done.push((await d.client.call('entities.save', { collection: 'cards', props: { title, workspace: ws, lane: 'done', laneSince: at(ago), criteria: [{ text: 'Works offline', done: true }] } })).id);
    const t = (await d.client.call('workspaces.tasks', { id: ws, next: 2, done: 2 })) as WorkspaceTasks;
    assert.deepEqual(t.next.map((c) => [c.title, c.why]), [['Sign in with Apple', 'So people can sign in fast.'], ['Dark mode', 'So people can sign in fast.']]);
    assert.deepEqual(t.done.map((c) => c.title), ['Settings', 'Chat list']);
    assert.deepEqual([t.doneTotal, t.doneThisWeek, t.now.length], [3, 3, 0]);
    assert.deepEqual(t.done[0].criteria, [{ text: 'Works offline', done: true }]);
    const more = (await d.client.call('workspaces.tasks', { id: ws, done: 2, before: t.done.at(-1)!.finished! })) as WorkspaceTasks;
    assert.deepEqual(more.done.map((c) => c.title), ['Login screen']);
    await assert.rejects(d.client.call('workspaces.tasks', { id: 'nope' }), /no workspace/);
  });
});
