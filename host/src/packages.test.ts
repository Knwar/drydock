import { strict as assert } from 'node:assert';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { HookBus } from './hook-bus.js';
import { Index } from './index-db.js';
import { grantOf, Packages, readManifest } from './packages.js';
import { Store } from './store.js';
import { readLibraryFile, setupLibrary, writeLibraryFile } from './library.js';

const tmp = realpathSync(mkdtempSync(join(tmpdir(), 'drydock-pkg-')));
after(() => rmSync(tmp, { recursive: true, force: true }));

const pkg = (dir: string, yaml: string, files: Record<string, string> = {}) => {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'package.yaml'), yaml);
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(join(dir, rel, '..'), { recursive: true });
    writeFileSync(join(dir, rel), text);
  }
  return dir;
};

describe('package manifests', () => {
  it('accepts a good manifest and derives the grant from its capabilities', () => {
    const { manifest } = readManifest(pkg(join(tmp, 'ok'), 'name: ok\nversion: 0.1.0\nhostApi: ">=0.1 <1"\ntools: [{ name: ok.do }]\ncapabilities: { collections: { read: [projects], write: [tasks] } }\n'));
    assert.deepEqual(grantOf(manifest), { collections: { read: ['projects'], write: ['tasks'] }, tools: ['ok.do'], spawnAgents: false, secrets: [], post: false, ask: false, push: false, processes: false, files: false });
  });

  it('refuses what the host cannot honor', () => {
    const bad = (yaml: string, why: RegExp) => assert.throws(() => readManifest(pkg(join(tmp, `bad-${Math.random()}`), yaml)), why);
    bad('name: x\nversion: 0.1.0\nhostApi: ">=2"\n', /needs host API/);
    bad('name: x\nversion: 0.1.0\nhostApi: "nonsense"\n', /not a version range/);
    bad('name: x\nversion: 0.1.0\nhostApi: ">=0.1"\ntrust: registry\n', /isolated runtime/);
    bad('name: x\nversion: 0.1.0\nhostApi: ">=0.1"\nrequires: { x: "1" }\n', /cannot require itself/);
    bad('name: x\nversion: 0.1.0\nhostApi: ">=0.1"\nprovides: { hooks: [{ point: other.thing, kind: event, description: d }] }\n', /must be named x\./);
    bad('name: x\nversion: 0.1.0\nhostApi: ">=0.1"\nui: [{ slot: shell.pages, id: p, view: { kind: iframe, source: index.html } }]\n', /ui\/ folder/);
    bad('name: x\nversion: 0.1.0\nhostApi: ">=0.1"\ntools: [{ name: other.do }]\n', /must be named x\./);
    bad('name: x\nversion: 0.1.0\nhostApi: ">=0.1"\nmain: ../../evil.ts\n', /outside the package/);
    bad('name: x\nversion: 0.1.0\nhostApi: ">=0.1"\nprovides: { credentials: [{ id: c, title: T, secrets: [{ name: other-token, label: O }] }] }\n', /lists the secret other-token, which capabilities.secrets does not/);
    bad('name: x\nversion: 0.1.0\nhostApi: ">=0.1"\nprovides: { repositories: [{ sources: x.sources, list: x.repos }] }\n', /names the tool x.sources, which it does not have/);
    bad('name: X\n', /package.yaml: /);
    assert.throws(() => readManifest(join(tmp, 'missing')), /no package.yaml/);
  });
});

describe('dependencies, provided hooks and slots', () => {
  it('starts packages in dependency order; a package can hook and fill what the packages it requires provide', () => {
    const lib = setupLibrary(join(tmp, 'deps'), { DRYDOCK_HOME: join(tmp, 'home2') });
    const store = new Store(lib, new Index(':memory:'));
    const bus = new HookBus({ filter: async () => undefined, event: async () => {}, stream: async () => {} });
    const yaml = (name: string, rest: string) => `name: ${name}\nversion: 0.2.0\nhostApi: ">=0.1"\n${rest}`;
    pkg(join(lib.packages, 'base'), yaml('base', 'provides:\n  hooks: [{ point: base.thing.before, kind: filter, description: d, payload: hooks/thing.json }]\n  slots: [{ id: base.tabs, accepts: view, description: tabs }]\nui: [{ slot: shell.sidebar, id: home, label: Base, page: main }, { slot: shell.pages, id: main, view: { kind: catalog, source: ui/main.json } }]\n'), {
      'hooks/thing.json': JSON.stringify({ type: 'object', required: ['n'], properties: { n: { type: 'number' } } }),
      'ui/main.json': '{}',
    });
    pkg(join(lib.packages, 'addon'), yaml('addon', 'requires: { base: ">=0.2 <1" }\nhooks: [{ point: base.thing.before }]\nui: [{ slot: base.tabs, id: extra, label: Extra, view: { kind: catalog, source: ui/tab.json } }]\n'), { 'ui/tab.json': '{}' });
    pkg(join(lib.packages, 'stranger'), yaml('stranger', 'hooks: [{ point: base.thing.before }]\n'));
    pkg(join(lib.packages, 'old'), yaml('old', 'requires: { base: ">=1" }\n'));
    pkg(join(lib.packages, 'wrongslot'), yaml('wrongslot', 'ui: [{ slot: shell.sidebar, id: x, label: X }]\n'));
    const enable = (names: string[], off: string[] = []) => writeLibraryFile(lib, { ...readLibraryFile(lib), packages: Object.fromEntries([...names.map((n) => [n, { enabled: true }]), ...off.map((n) => [n, { enabled: false }])]) });
    enable(['addon', 'base', 'stranger', 'old', 'wrongslot']);

    const packages = new Packages(lib, bus, store);
    packages.load();
    assert.ok(packages.active('base') && packages.active('addon'), 'addon is listed first but starts after base');
    assert.equal(bus.point('base.thing.before')?.provider, 'base');
    assert.equal(bus.point('base.thing.before')!.check({ n: 'x' }), 'payload/n must be number');
    assert.deepEqual(bus.handlers('base.thing.before').map((r) => r.package), ['addon']);
    assert.match(packages.get('stranger')!.error!, /does not require/);
    assert.match(packages.get('old')!.error!, /needs base >=1; 0.2.0 is installed/);
    assert.match(packages.get('wrongslot')!.error!, /needs a page/);
    const ui = packages.ui();
    assert.deepEqual(ui.items.map((i) => `${i.package}:${i.slot}:${i.id}`), ['addon:base.tabs:extra', 'base:shell.sidebar:home', 'base:shell.pages:main']);
    assert.ok(ui.slots.some((sl) => sl.id === 'base.tabs' && sl.provider === 'base'));
    assert.deepEqual(packages.dependents('base'), ['addon', 'old']);

    enable(['addon', 'stranger'], ['base']);
    packages.load();
    assert.match(packages.get('addon')!.error!, /needs base, which is turned off/);
    assert.equal(bus.point('base.thing.before'), undefined, 'its points go with it');
    assert.deepEqual(packages.ui().items, []);
    store.index.close();
  });
});

describe('loading packages', () => {
  it('registers enabled packages’ hooks and collections, and reports broken ones', () => {
    const lib = setupLibrary(join(tmp, 'lib'), { DRYDOCK_HOME: join(tmp, 'home') });
    const store = new Store(lib, new Index(':memory:'));
    const bus = new HookBus({ filter: async () => undefined, event: async () => {}, stream: async () => {} });
    pkg(join(lib.packages, 'guard'), 'name: guard\nversion: 0.1.0\nhostApi: ">=0.1"\ncollections: [schema/tasks.json]\nhooks: [{ point: entity.save.before, priority: 5 }]\n', {
      'schema/tasks.json': JSON.stringify({ name: 'tasks', fields: { title: { type: 'text', required: true } } }),
    });
    pkg(join(lib.packages, 'off'), 'name: off\nversion: 0.1.0\nhostApi: ">=0.1"\nhooks: [{ point: entity.save.after }]\n');
    pkg(join(lib.packages, 'misnamed'), 'name: other\nversion: 0.1.0\nhostApi: ">=0.1"\n');
    writeLibraryFile(lib, { ...readLibraryFile(lib), packages: { guard: { enabled: true }, off: { enabled: false }, misnamed: { enabled: true } } });

    const packages = new Packages(lib, bus, store);
    packages.load();
    assert.deepEqual(bus.handlers('entity.save.before').map((r) => r.package), ['guard']);
    assert.deepEqual(bus.subscribers('entity.save.after'), [], 'a disabled package hooks nothing');
    assert.equal(store.schema('tasks')?.owner, 'guard');
    assert.match(packages.get('misnamed')!.error!, /folder is "misnamed"/);
    assert.ok(packages.active('guard'));
    assert.equal(packages.active('off'), null);

    store.defineCollection({ name: 'tasks', fields: {}, version: 1, views: [] });
    packages.load();
    assert.equal(store.schema('tasks')?.owner, undefined, 'the user’s own schema is never overwritten');
    store.index.close();
  });
});
