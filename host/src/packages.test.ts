import { strict as assert } from 'node:assert';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { HookBus } from './hook-bus.js';
import { Index } from './index-db.js';
import { grantOf, Packages, readManifest } from './packages.js';
import { Store } from './store.js';
import { readWorkspaceFile, setupWorkspace, writeWorkspaceFile } from './workspace.js';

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
    assert.deepEqual(grantOf(manifest), { collections: { read: ['projects'], write: ['tasks'] }, tools: ['ok.do'], spawnAgents: false });
  });

  it('refuses what the host cannot honor', () => {
    const bad = (yaml: string, why: RegExp) => assert.throws(() => readManifest(pkg(join(tmp, `bad-${Math.random()}`), yaml)), why);
    bad('name: x\nversion: 0.1.0\nhostApi: ">=2"\n', /needs host API/);
    bad('name: x\nversion: 0.1.0\nhostApi: "nonsense"\n', /not a version range/);
    bad('name: x\nversion: 0.1.0\nhostApi: ">=0.1"\ntrust: registry\n', /isolated runtime/);
    bad('name: x\nversion: 0.1.0\nhostApi: ">=0.1"\nhooks: [{ point: entity.saved }]\n', /not a hook point/);
    bad('name: x\nversion: 0.1.0\nhostApi: ">=0.1"\ntools: [{ name: other.do }]\n', /must be named x\./);
    bad('name: x\nversion: 0.1.0\nhostApi: ">=0.1"\nmain: ../../evil.ts\n', /outside the package/);
    bad('name: X\n', /package.yaml: /);
    assert.throws(() => readManifest(join(tmp, 'missing')), /no package.yaml/);
  });
});

describe('loading packages', () => {
  it('registers enabled packages’ hooks and collections, and reports broken ones', () => {
    const ws = setupWorkspace(join(tmp, 'ws'), { DRYDOCK_HOME: join(tmp, 'home') });
    const store = new Store(ws, new Index(':memory:'));
    const bus = new HookBus({ filter: async () => undefined, event: async () => {}, stream: async () => {} });
    pkg(join(ws.packages, 'guard'), 'name: guard\nversion: 0.1.0\nhostApi: ">=0.1"\ncollections: [schema/tasks.json]\nhooks: [{ point: entity.save.before, priority: 5 }]\n', {
      'schema/tasks.json': JSON.stringify({ name: 'tasks', fields: { title: { type: 'text', required: true } } }),
    });
    pkg(join(ws.packages, 'off'), 'name: off\nversion: 0.1.0\nhostApi: ">=0.1"\nhooks: [{ point: entity.save.after }]\n');
    pkg(join(ws.packages, 'misnamed'), 'name: other\nversion: 0.1.0\nhostApi: ">=0.1"\n');
    writeWorkspaceFile(ws, { ...readWorkspaceFile(ws), packages: { guard: { enabled: true }, off: { enabled: false }, misnamed: { enabled: true } } });

    const packages = new Packages(ws, bus, store);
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
