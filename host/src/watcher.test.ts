import { strict as assert } from 'node:assert';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import type { EntityChanged } from '@drydock/sdk';
import { Index } from './index-db.js';
import { Store } from './store.js';
import { Watcher } from './watcher.js';
import { setupLibrary } from './library.js';

const tmp = realpathSync(mkdtempSync(join(tmpdir(), 'drydock-watch-')));
const lib = setupLibrary(join(tmp, 'lib'), { DRYDOCK_HOME: join(tmp, 'home') });
const store = new Store(lib, new Index(lib.index));
const watcher = new Watcher(store, 30);
const seen: EntityChanged[] = [];
store.onChange((c) => seen.push(c));

/** Wait until `pred` holds, or fail after `ms`. */
async function until(pred: () => boolean, ms = 3000): Promise<void> {
  const end = Date.now() + ms;
  while (!pred()) {
    if (Date.now() > end) assert.fail('timed out');
    await new Promise((r) => setTimeout(r, 20));
  }
}

before(async () => {
  watcher.start();
  await new Promise((r) => setTimeout(r, 100)); // let the OS watcher arm
});
after(() => {
  watcher.stop();
  store.index.close();
  rmSync(tmp, { recursive: true, force: true });
});

describe('change feed', () => {
  it('turns an outside edit into one change, and a burst of writes into one too', async () => {
    const file = join(lib.root, 'notes', 'outside.md');
    for (let i = 0; i < 5; i++) writeFileSync(file, `draft ${i}`);
    await until(() => seen.some((c) => c.id === 'outside'));
    await new Promise((r) => setTimeout(r, 150));
    assert.equal(seen.filter((c) => c.id === 'outside').length, 1);
    assert.equal(store.index.get('notes', 'outside')!.body, 'draft 4');
  });

  it('sees deletions and new collections', async () => {
    rmSync(join(lib.root, 'notes', 'outside.md'));
    await until(() => seen.some((c) => c.id === 'outside' && c.op === 'delete'));
    mkdirSync(join(lib.root, 'collections', 'books'));
    writeFileSync(join(lib.root, 'collections', 'books', 'dune.json'), '{"title": "Dune"}');
    await until(() => store.index.get('books', 'dune') !== null);
  });

  it('ignores the daemon’s own folders and its own writes', async () => {
    const before = seen.length;
    writeFileSync(join(lib.root, '.drydock', 'log', 'x.log'), 'x');
    store.write('notes', 'mine', {}, 'by the daemon', { kind: 'local' });
    await new Promise((r) => setTimeout(r, 200));
    assert.equal(seen.length, before + 1, 'only the write itself was announced');
  });
});
