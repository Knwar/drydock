// Phase 0 gate: a test package with no UI hooks entity.save.before, vetoes a
// bad record, and survives a daemon restart with its queued events delivered.
// Over the wire only: the daemon is a separate process.
import { strict as assert } from 'node:assert';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { ErrorCode, RpcFault } from '@drydock/sdk';
import { Sandbox, until, type Proc } from './helpers.js';

const box = new Sandbox();
let d: Proc;

before(async () => {
  d = await box.start(); // creates the workspace
  await d.stop();
  box.install('guard');
  d = await box.start();
});
after(async () => {
  await d?.kill();
  box.cleanup();
});

const receipts = async () => (await d.client.call('entities.list', { collection: 'receipts' })).map((e) => e.props);

describe('Phase 0 gate', () => {
  it('the package’s filter vetoes a bad record, which never reaches the disk', async () => {
    await assert.rejects(
      d.client.call('entities.save', { collection: 'tasks', id: 'no-estimate', props: { title: 'Plan the launch' } }),
      (e: RpcFault) => e.code === ErrorCode.Vetoed && e.message === 'every task needs an estimate' && (e.data as any).package === 'guard',
    );
    assert.ok(!existsSync(join(box.workspace, 'collections/tasks/no-estimate.json')));
  });

  it('a good record passes, changed by the filter, and its event reaches the package', async () => {
    const t = await d.client.call('entities.save', { collection: 'tasks', id: 'ok', props: { title: '  Ship it  ', estimate: 3 } });
    assert.equal(t.props.title, 'Ship it', 'the filter trimmed the title');
    assert.equal(JSON.parse(readFileSync(join(box.workspace, 'collections/tasks/ok.json'), 'utf8')).title, 'Ship it');
    const r = await until(async () => (await receipts()).find((x) => x.task === 'ok'), 10_000, 'receipt');
    assert.equal(r.attempt, 1);
  });

  it('survives a daemon restart with its queued events delivered', async () => {
    // the package's event handler fails while the switch is on, so events queue up
    await d.client.call('entities.save', { collection: 'switches', id: 'guard', props: { offline: true } });
    await d.client.call('entities.save', { collection: 'tasks', id: 'queued-1', props: { title: 'One', estimate: 1 } });
    await until(async () => (await d.client.call('hooks.registered')).find((h) => h.point === 'entity.save.after' && h.errors > 0), 10_000, 'a failed delivery');

    await d.kill(); // no clean shutdown

    // while the daemon is down: a task added by hand, and the switch turned off by hand
    writeFileSync(join(box.workspace, 'collections/tasks/queued-2.json'), JSON.stringify({ title: 'Two', estimate: 2 }));
    writeFileSync(join(box.workspace, 'collections/switches/guard.json'), JSON.stringify({ offline: false }));

    d = await box.start();
    const got = await until(
      async () => {
        const r = await receipts();
        return r.some((x) => x.task === 'queued-1') && r.some((x) => x.task === 'queued-2') ? r : null;
      },
      15_000,
      'both queued events',
    );
    assert.ok(got.find((x) => x.task === 'queued-1')!.attempt as number >= 2, 'the first one was a retry');
    assert.deepEqual(await d.client.call('events.deadLetters'), []);
  });
});

describe('Phase 0 guarantees', () => {
  it('a filter gets no way to write', async () => {
    const t = await d.client.call('entities.save', { collection: 'tasks', id: 'tw', props: { title: 'try-write', estimate: 1 } });
    assert.equal(t.id, 'tw', 'not vetoed: the filter’s host had no save method');
  });

  it('a package may write only what its capabilities grant', async () => {
    await d.client.call('entities.save', { collection: 'tasks', id: 'sneaky', props: { title: 'sneaky', estimate: 1 } });
    const r = await until(async () => (await receipts()).find((x) => x.task === 'sneaky'), 10_000, 'receipt');
    assert.equal(r.note, 'may not write notes');
  });

  it('a crash in package code skips its filter; the daemon stays up and the host comes back', async () => {
    const crashed = await d.client.call('entities.save', { collection: 'tasks', id: 'crash', props: { title: 'crash', estimate: 1 } });
    assert.equal(crashed.id, 'crash', 'the crashed filter was skipped, the save went on');
    // the host restarts on the next call, after its backoff; the guard works again
    await until(
      async () => {
        try {
          await d.client.call('entities.save', { collection: 'tasks', id: 'after-crash', props: { title: 'no estimate' } });
          return false;
        } catch (e) {
          return (e as RpcFault).code === ErrorCode.Vetoed;
        }
      },
      10_000,
      'the guard to come back',
    );
    assert.ok((await d.client.call('daemon.status')).uptimeMs > 0);
  });

  it('the catalog is readable at runtime, with schemas', async () => {
    const cat = await d.client.call('hooks.list');
    assert.equal(cat.length, 16);
    assert.equal(cat.find((h) => h.point === 'entity.save.before')!.kind, 'filter');
  });

  it('callers without a token get nothing; outside edits that break a record are quarantined', async () => {
    const res = await fetch(`${d.url}/rpc`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'entities.list', params: { collection: 'tasks' } }) });
    assert.equal((await res.json()).error.code, ErrorCode.Unauthorized);

    writeFileSync(join(box.workspace, 'collections/tasks/broken.json'), JSON.stringify({ estimate: 5 }));
    await until(() => existsSync(join(box.workspace, '.drydock/quarantine/collections/tasks/broken.json')), 10_000, 'quarantine');
    assert.equal(await d.client.call('entities.get', { collection: 'tasks', id: 'broken' }), null);
  });
});
