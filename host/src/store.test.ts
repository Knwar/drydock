import { strict as assert } from 'node:assert';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import type { EntityChanged } from '@drydock/sdk';
import { Index } from './index-db.js';
import { SchemaError, Store } from './store.js';
import { setupLibrary, type LibraryPaths } from './library.js';

let tmp: string;
let lib: LibraryPaths;
let store: Store;
const put = (rel: string, text: string) => {
  mkdirSync(join(lib.root, rel, '..'), { recursive: true });
  writeFileSync(join(lib.root, rel), text);
};
const events = () => (store.index.db.prepare('SELECT point, payload FROM outbox ORDER BY id').all() as { point: string; payload: string }[]).map((r) => ({ point: r.point, ...JSON.parse(r.payload) }));
const snapshot = (s: Store) => ['notes', 'tasks', 'projects'].flatMap((c) => s.index.list(c, 1000)).sort((a, b) => a.path.localeCompare(b.path));

beforeEach(() => {
  tmp = realpathSync(mkdtempSync(join(tmpdir(), 'drydock-store-')));
  lib = setupLibrary(join(tmp, 'lib'), { DRYDOCK_HOME: join(tmp, 'home') });
  put('collections/tasks/schema.json', JSON.stringify({ name: 'tasks', fields: { title: { type: 'text', required: true }, project: { type: 'relation', collection: 'projects' } } }));
  store = new Store(lib, new Index(lib.index));
});
afterEach(() => {
  store.index.close();
  rmSync(tmp, { recursive: true, force: true });
});

describe('notes as a vault', () => {
  it('finds notes in folders, resolves [[Name]] by name, and lists tags', () => {
    put('notes/Projects/Drydock/Plan.md', 'See [[Roadmap]] and [[Projects/Drydock/Plan]]. #work/drydock');
    put('notes/Roadmap.md', 'Back to [[Plan]]. #work');
    put('notes/Archive/Plan.md', 'An older plan, deeper in another folder? No: same depth. #old');
    put('notes/.obsidian/config.md', 'ignored');
    store.reconcileAll();
    assert.deepEqual(store.noteFolders(), ['Archive', 'Projects', 'Projects/Drydock']);
    assert.equal(store.index.resolveNote('Roadmap'), 'Roadmap');
    assert.equal(store.index.resolveNote('Plan'), 'Archive/Plan', 'two notes named Plan: the shorter path wins, then the name order');
    assert.equal(store.index.resolveNote('Projects/Drydock/Plan'), 'Projects/Drydock/Plan');
    assert.equal(store.index.get('notes', 'config'), null);
    assert.deepEqual(store.index.backlinks('notes', 'Roadmap').map((b) => b.src), ['notes/Projects/Drydock/Plan']);
    assert.deepEqual(store.index.tags(), [{ tag: 'old', count: 1 }, { tag: 'work', count: 1 }, { tag: 'work/drydock', count: 1 }]);
    assert.deepEqual(store.index.tagged('work'), ['Projects/Drydock/Plan', 'Roadmap'], 'nested tags count for their parent');
    const g = store.index.noteGraph();
    assert.deepEqual(g.edges.map((e) => `${e.from} → ${e.to}`).sort(), ['Projects/Drydock/Plan → Roadmap', 'Roadmap → Archive/Plan'], 'self-links left out');
    assert.equal(g.nodes.length, 3);
  });

  it('renames a note and rewrites the links to it, keeping how each was written', () => {
    put('notes/Ideas.md', 'Start here.');
    put('notes/A.md', 'See [[Ideas]], [[Ideas|my ideas]] and [[Ideas#Top]].');
    put('notes/Deep/B.md', 'Also [[Ideas]]. Not [[Ideas2]].');
    store.reconcileAll();
    assert.equal(store.moveNote('Ideas', 'Thinking/Ideas 2026'), 2);
    assert.ok(!existsSync(join(lib.root, 'notes/Ideas.md')));
    assert.equal(readFileSync(join(lib.root, 'notes/Thinking/Ideas 2026.md'), 'utf8'), 'Start here.');
    assert.equal(readFileSync(join(lib.root, 'notes/A.md'), 'utf8'), 'See [[Ideas 2026]], [[Ideas 2026|my ideas]] and [[Ideas 2026#Top]].');
    assert.equal(readFileSync(join(lib.root, 'notes/Deep/B.md'), 'utf8'), 'Also [[Ideas 2026]]. Not [[Ideas2]].');
    assert.deepEqual(store.index.backlinks('notes', 'Thinking/Ideas 2026').map((b) => b.src).sort(), ['notes/A', 'notes/Deep/B']);
    assert.throws(() => store.moveNote('A', 'Deep/B'), /already/);
  });
});

describe('store', () => {
  it('indexes files written by hand, and rebuilds an identical index after the database is deleted', () => {
    put('notes/Plan.md', '---\ntags: [q4]\n---\nSee [[Roadmap]] and [[Missing]].\n');
    put('notes/Roadmap.md', 'The roadmap.');
    put('collections/projects/p2.json', '{"name": "Other"}');
    put('collections/projects/p1.json', '{"name": "Drydock"}');
    put('collections/tasks/t1.json', '{"title": "Ship it", "project": "p1"}');
    assert.equal(store.reconcileAll(), 5);
    assert.equal(store.reconcileAll(), 0, 'nothing changed the second time');

    const plan = store.index.get('notes', 'Plan')!;
    assert.deepEqual(plan.props, { tags: ['q4'] });
    assert.deepEqual(plan.links.filter((l) => l.kind === 'wiki').map((l) => [l.target, l.resolved]), [['notes/Roadmap', true], ['notes/Missing', false]]);
    assert.deepEqual(store.index.get('tasks', 't1')!.links.map((l) => [l.target, l.resolved]), [['projects/p1', true]]);
    assert.deepEqual(store.index.backlinks('projects', 'p1'), [{ src: 'tasks/t1', kind: 'relation', field: 'project' }]);
    assert.deepEqual(store.index.search('ship', () => true).map((h) => h.id), ['t1']);
    assert.deepEqual(store.index.search('ship', (c) => c !== 'tasks'), [], 'search hides what the caller may not read');
    assert.deepEqual(store.index.query('tasks', { project: 'p1' }).map((e) => e.id), ['t1']);
    assert.deepEqual(store.index.collections().map((c) => [c.name, Boolean(c.schema)]), [['projects', false], ['tasks', true]]);
    assert.equal(events().filter((e) => e.point === 'entity.save.after' && e.caller.kind === 'daemon').length, 5, 'outside edits are events too');

    const before = snapshot(store);
    store.index.close();
    rmSync(lib.index);
    store = new Store(lib, new Index(lib.index));
    store.reconcileAll();
    assert.deepEqual(snapshot(store), before);
  });

  it('notices outside edits and deletions', () => {
    put('collections/tasks/t1.json', '{"title": "One"}');
    store.reconcileAll();
    put('collections/tasks/t1.json', '{"title": "Two"}');
    assert.equal(store.reconcile('collections/tasks/t1.json'), true);
    assert.equal(store.index.get('tasks', 't1')!.props.title, 'Two');
    rmSync(join(lib.root, 'collections/tasks/t1.json'));
    assert.equal(store.reconcile('collections/tasks/t1.json'), true);
    assert.equal(store.index.get('tasks', 't1'), null);
    assert.deepEqual(events().map((e) => e.point), ['entity.save.after', 'entity.save.after', 'entity.delete.after']);
  });

  it('quarantines a record an outside edit broke, with the reason', () => {
    put('collections/tasks/t1.json', '{"title": "Fine"}');
    store.reconcileAll();
    put('collections/tasks/t1.json', '{"project": "p1"}');
    store.reconcile('collections/tasks/t1.json');
    assert.ok(!existsSync(join(lib.root, 'collections/tasks/t1.json')));
    assert.equal(readFileSync(join(lib.root, '.drydock/quarantine/collections/tasks/t1.json.error.txt'), 'utf8'), 'title is required\n');
    assert.equal(store.index.get('tasks', 't1'), null);
    assert.equal(store.index.quarantined()[0].path, 'collections/tasks/t1.json');

    put('collections/projects/b.json', '{not json');
    store.reconcile('collections/projects/b.json');
    assert.match(store.index.quarantined().find((q) => q.path === 'collections/projects/b.json')!.error, /valid JSON/);
  });

  it('keeps a note whose frontmatter is broken, as plain text', () => {
    put('notes/n.md', '---\n[oops\n---\nSee [[Other]]');
    store.reconcileAll();
    const n = store.index.get('notes', 'n')!;
    assert.deepEqual(n.props, {});
    assert.match(n.body!, /\[oops/);
    assert.equal(n.links[0].target, 'notes/Other');
  });

  it('writes files, indexes them, queues the event and announces the change', () => {
    const seen: EntityChanged[] = [];
    store.onChange((c) => seen.push(c));
    const e = store.write('tasks', 't9', { title: 'Write' }, null, { kind: 'local' });
    assert.equal(readFileSync(join(lib.root, 'collections/tasks/t9.json'), 'utf8'), '{\n  "title": "Write"\n}\n');
    assert.equal(e.props.title, 'Write');
    assert.equal(store.reconcile('collections/tasks/t9.json'), false, 'the watcher seeing our own write is a no-op');
    assert.deepEqual(events().at(-1)!.caller, { kind: 'local' });
    assert.deepEqual(seen, [{ op: 'save', collection: 'tasks', id: 't9', hash: e.hash }]);

    assert.throws(() => store.write('tasks', 't10', {}, null, { kind: 'local' }), SchemaError);
    assert.ok(!existsSync(join(lib.root, 'collections/tasks/t10.json')), 'an invalid write never reaches the disk');

    store.write('notes', 'hello', { tags: ['a'] }, 'Hi', { kind: 'local' });
    assert.equal(readFileSync(join(lib.root, 'notes/hello.md'), 'utf8'), '---\ntags:\n  - a\n---\nHi');
    store.write('scratch', 'x', { any: 1 }, null, { kind: 'local' });
    assert.ok(store.index.collections().some((c) => c.name === 'scratch' && c.schema === null), 'a new collection without a schema');

    store.delete(store.index.get('tasks', 't9')!, { kind: 'local' });
    assert.ok(!existsSync(join(lib.root, 'collections/tasks/t9.json')));
    assert.equal(seen.at(-1)!.op, 'delete');
  });
});
