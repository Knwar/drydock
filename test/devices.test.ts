// Running a workspace's app on a device: the user's command, run by the daemon
// as the user (outside the sandbox, where the phone and the signing keys are),
// only when the user presses Run. Agents can neither set it nor start it.
import { strict as assert } from 'node:assert';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { createClient, type Client } from '@drydock/sdk';
import { Sandbox, until, type Proc } from './helpers.js';

const box = new Sandbox();
let d: Proc;
let ws: string;
let agent: Client;
const folder = join(box.dir, 'projects', 'phone-app');

describe('running the app on a device', () => {
  before(async () => {
    d = await box.start();
    ws = (await d.client.call('workspaces.create', { name: 'Phone App', folder: { mode: 'new', path: folder } })).id;
    const { token } = await d.client.call('connections.create', { name: 'an-agent' });
    agent = createClient(d.url, token);
  });
  after(async () => {
    await d?.kill();
    box.cleanup();
  });

  it('suggests Flutter’s command in a Flutter project, and runs nothing until the user sets one', async () => {
    assert.deepEqual(await d.client.call('workspaces.device', { id: ws }), { command: null, suggested: null, run: { running: false, command: null, device: null, startedAt: null, endedAt: null, exitCode: null, lines: [] } });
    writeFileSync(join(folder, 'pubspec.yaml'), 'name: phone_app\n');
    assert.equal((await d.client.call('workspaces.device', { id: ws })).suggested, 'flutter run --release -d {device}');
    await assert.rejects(d.client.call('workspaces.runOnDevice', { id: ws, device: null }), /set the command first/);
  });

  it('is the user’s alone: an agent can neither set the command nor run it', async () => {
    await assert.rejects(agent.call('workspaces.setDeviceCommand', { id: ws, command: 'echo pwned' }));
    await assert.rejects(agent.call('workspaces.runOnDevice', { id: ws, device: null }));
    await assert.rejects(agent.call('entities.save', { collection: 'workspaces', id: ws, props: { name: 'Phone App', deviceCommand: 'echo pwned' } }));
    assert.equal((await d.client.call('workspaces.device', { id: ws })).command, null);
  });

  it('runs the command in the workspace’s folder, as the user, for the device chosen, and keeps its output', async () => {
    await d.client.call('workspaces.setDeviceCommand', { id: ws, command: 'echo "installing on {device}" && pwd && echo "home $HOME"' });
    await assert.rejects(d.client.call('workspaces.runOnDevice', { id: ws, device: null }), /choose a device/);
    await d.client.call('workspaces.runOnDevice', { id: ws, device: "Ann's iPhone" });
    const run = await until(async () => {
      const r = (await d.client.call('workspaces.device', { id: ws })).run;
      return r.running ? null : r;
    }, 10_000, 'the run to end');
    assert.equal(run.exitCode, 0);
    assert.equal(run.device, "Ann's iPhone");
    const { realpathSync } = await import('node:fs');
    assert.deepEqual(run.lines, ["installing on Ann's iPhone", realpathSync(folder), `home ${box.env.HOME}`]);
  });

  it('runs one at a time, and stops when asked', async () => {
    await d.client.call('workspaces.setDeviceCommand', { id: ws, command: 'echo started; sleep 30' });
    await d.client.call('workspaces.runOnDevice', { id: ws, device: null });
    await assert.rejects(d.client.call('workspaces.runOnDevice', { id: ws, device: null }), /running already/);
    await until(async () => ((await d.client.call('workspaces.device', { id: ws })).run.lines.includes('started') ? true : null), 10_000, 'it starts');
    await d.client.call('workspaces.stopDevice', { id: ws });
    const run = await until(async () => {
      const r = (await d.client.call('workspaces.device', { id: ws })).run;
      return r.running ? null : r;
    }, 10_000, 'it stops');
    assert.notEqual(run.exitCode, 0);
  });
});
