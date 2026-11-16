// The library backed up to a remote of the user's (docs/git-plan.md step 6):
// nothing goes anywhere until a remote is set; then its history is committed and
// pushed, with the outcome kept; cleared, the remote is gone.
import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { Sandbox, type Proc } from './helpers.js';

const box = new Sandbox();
const remote = join(box.dir, 'backup.git');
let d: Proc;
const git = (dir: string, ...args: string[]) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8' }).trim();

before(async () => {
  execFileSync('git', ['init', '-q', '--bare', remote]);
  d = await box.start();
});
after(async () => {
  await d?.kill();
  box.cleanup();
});

describe('packages that ship with Drydock', () => {
  it('those not in the library yet are offered; installed, they are not', async () => {
    const names = async () => (await d.client.call('packages.available', {})).map((p) => p.name);
    assert.ok((await names()).includes('forges') && (await names()).includes('board'));
    assert.match((await d.client.call('packages.available', {})).find((p) => p.name === 'forges')!.description, /GitHub or Gitea/);
    await d.client.call('packages.install', { source: 'bundled:forges' });
    assert.ok(!(await names()).includes('forges'));
  });
});

describe('library backup', () => {
  it('goes nowhere until a remote is set; then the library and its history are pushed there', async () => {
    assert.deepEqual(await d.client.call('library.backup', {}), { remote: null, daily: false, last: null });
    await assert.rejects(d.client.call('library.backupNow', {}), /set where to back up first/);
    await assert.rejects(d.client.call('library.setBackup', { remote: '--upload-pack=x', daily: false }), /not a git remote/);
    assert.deepEqual(await d.client.call('library.setBackup', { remote, daily: true }), { remote, daily: true, last: null });
    await d.client.call('entities.save', { collection: 'notes', id: 'Garage plans', props: {}, body: 'Open on Sundays' });
    const b = await d.client.call('library.backupNow', {});
    assert.deepEqual([b.last?.ok, b.last?.message], [true, `Backed up to ${remote}`]);
    const branch = git(box.library, 'branch', '--show-current');
    assert.equal(git(remote, 'rev-parse', branch), b.last!.commit, 'the remote has the library’s history');
    assert.match(git(remote, 'show', `${branch}:notes/Garage plans.md`), /Open on Sundays/);
  });

  it('cleared, the remote is removed and daily turned off', async () => {
    assert.deepEqual([(await d.client.call('library.setBackup', { remote: null, daily: true })).remote, (await d.client.call('library.backup', {})).daily], [null, false]);
    assert.equal(git(box.library, 'remote'), '');
  });
});
