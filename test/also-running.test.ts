// What a workspace's overview shows under "Also running" (docs/plain-language-plan.md,
// R2): what Drydock does for it beside the board's tasks, in plain words with the
// exact record beside it, the running and the waiting first.
import { strict as assert } from 'node:assert';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { plainProblems, type Process, type WorkingNow } from '@drydock/sdk';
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

  it('Home gathers every project: what agents do now, other work under way, and the next two tasks of each; nothing that ended', async () => {
    await d.client.call('packages.enable', { name: (await d.client.call('packages.install', { source: 'bundled:board' })).name });
    for (const [title, order] of [['Sign in with Apple', 1], ['Dark mode', 2], ['Offline mode', 3]] as const) await d.client.call('entities.save', { collection: 'cards', props: { title, workspace: ws, lane: 'queued', order } });
    const w = (await d.client.call('home.working', {})) as WorkingNow;
    assert.deepEqual(w.next.map((n) => [n.project, n.title]), [['Phone App', 'Sign in with Apple'], ['Phone App', 'Dark mode']]);
    assert.deepEqual(w.tasks, []);
    assert.ok(!w.others.some((p) => p.kind === 'device'), 'the run on the device ended: it is history, not on Home');
  });
});
