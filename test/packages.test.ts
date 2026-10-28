// The package manager, over the wire: install from a git URL, approve,
// upgrade with migrations (and a failed one rolled back), re-approval when
// capabilities grow, uninstall with archiving.
import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { ErrorCode, RpcFault } from '@drydock/sdk';
import { Sandbox, type Proc } from './helpers.js';

const box = new Sandbox();
let d: Proc;
const repo = join(box.dir, 'books-repo');
const url = `file://${repo}`;
const g = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: repo, stdio: 'pipe' }).toString().trim();

/** Write a version of the books package into the repo and commit it. */
function release(version: string, schema: object, opts: { migrations?: Record<string, string>; read?: string[] } = {}) {
  rmSync(join(repo, 'migrations'), { recursive: true, force: true });
  mkdirSync(join(repo, 'schema'), { recursive: true });
  writeFileSync(
    join(repo, 'package.yaml'),
    `name: books\nversion: ${version}\ndescription: A reading list.\nhostApi: ">=0.1 <1"\ncollections: [schema/books.json]\ncapabilities:\n  collections: { read: [${(opts.read ?? ['books']).join(', ')}], write: [books] }\n`,
  );
  writeFileSync(join(repo, 'schema', 'books.json'), JSON.stringify({ name: 'books', ...schema }));
  for (const [f, code] of Object.entries(opts.migrations ?? {})) {
    mkdirSync(join(repo, 'migrations'), { recursive: true });
    writeFileSync(join(repo, 'migrations', f), code);
  }
  g('add', '-A');
  g('commit', '-q', '-m', version);
}

before(async () => {
  mkdirSync(repo, { recursive: true });
  g('init', '-q', '-b', 'main');
  release('1.0.0', { version: 1, fields: { title: { type: 'text', required: true } } });
  d = await box.start();
});
after(async () => {
  await d?.kill();
  box.cleanup();
});

const wsGitLog = () => execFileSync('git', ['log', '--format=%s'], { cwd: box.workspace }).toString().trim().split('\n');

describe('package manager', () => {
  it('installs a schema-only package from a git URL, disabled until its capabilities are approved', async () => {
    const info = await d.client.call('packages.install', { source: url });
    assert.equal(info.name, 'books');
    assert.equal(info.enabled, false);
    assert.equal(info.needsApproval, true);
    assert.deepEqual((info.capabilities as any).collections, { read: ['books'], write: ['books'] });
    assert.ok(!existsSync(join(box.workspace, 'packages/books/.git')), 'no nested repo');
    assert.ok(!(await d.client.call('collections.list')).some((c) => c.name === 'books'), 'nothing of it is live yet');

    const on = await d.client.call('packages.enable', { name: 'books' });
    assert.equal(on.enabled, true);
    assert.equal(on.needsApproval, false);
    const books = (await d.client.call('collections.list')).find((c) => c.name === 'books');
    assert.equal(books?.schema?.owner, 'books', 'its collection is live, with no package code');
    await assert.rejects(d.client.call('entities.save', { collection: 'books', id: 'x', props: {} }), (e: RpcFault) => e.code === ErrorCode.SchemaViolation);
    await d.client.call('entities.save', { collection: 'books', id: 'dune', props: { title: 'Dune' } });
    await d.client.call('entities.save', { collection: 'books', id: 'emma', props: { title: 'Emma' } });
    await assert.rejects(d.client.call('packages.install', { source: url }), (e: RpcFault) => e.code === ErrorCode.Conflict);
    assert.ok(wsGitLog().includes('Install books 1.0.0'));
  });

  it('upgrades, running migrations over its records', async () => {
    release('1.1.0', { version: 2, fields: { title: { type: 'text', required: true }, read: { type: 'boolean', required: true } } }, {
      migrations: { '002-read-flag.js': 'export default { collection: "books", version: 2, up: (b) => ({ ...b, read: false }) };' },
    });
    const info = await d.client.call('packages.upgrade', { name: 'books' });
    assert.equal(info.version, '1.1.0');
    assert.equal(info.enabled, true, 'same capabilities: stays enabled');
    assert.equal((await d.client.call('entities.get', { collection: 'books', id: 'dune' }))!.props.read, false);
    assert.match(readFileSync(join(box.workspace, 'workspace.yaml'), 'utf8'), /books: 2/);
    assert.equal(wsGitLog()[0], 'Upgrade books 1.0.0 → 1.1.0');
  });

  it('a migration whose output fails the new schema changes nothing', async () => {
    release('1.2.0', { version: 3, fields: { title: { type: 'text', required: true }, read: { type: 'boolean', required: true }, pages: { type: 'number', required: true } } }, {
      migrations: { '003-pages.js': 'export default { collection: "books", version: 3, up: (b) => ({ ...b, pages: b.title === "Dune" ? 412 : "unknown" }) };' },
    });
    const head = wsGitLog()[0];
    await assert.rejects(d.client.call('packages.upgrade', { name: 'books' }), (e: RpcFault) => e.code === ErrorCode.SchemaViolation && /emma/.test(e.message));
    assert.equal((await d.client.call('packages.list')).find((p) => p.name === 'books')!.version, '1.1.0');
    assert.equal((await d.client.call('entities.get', { collection: 'books', id: 'dune' }))!.props.pages, undefined);
    assert.equal(wsGitLog()[0], head, 'not even a commit');
  });

  it('an upgrade that asks for more is disabled until approved again', async () => {
    release('2.0.0', { version: 2, fields: { title: { type: 'text', required: true }, read: { type: 'boolean', required: true } } }, { read: ['books', 'notes'] });
    const info = await d.client.call('packages.upgrade', { name: 'books' });
    assert.equal(info.enabled, false);
    assert.equal(info.needsApproval, true);
    assert.equal((await d.client.call('packages.enable', { name: 'books' })).needsApproval, false);
  });

  it('uninstalling archives its collections and keeps every record on disk', async () => {
    const out = await d.client.call('packages.uninstall', { name: 'books' });
    assert.deepEqual(out.archived, ['books']);
    assert.ok(existsSync(join(box.workspace, 'collections/_archived/books/books/dune.json')));
    assert.ok(!existsSync(join(box.workspace, 'packages/books')));
    assert.equal(await d.client.call('entities.get', { collection: 'books', id: 'dune' }), null);
    assert.equal((await d.client.call('collections.list')).find((c) => c.name === 'books')?.archived, true);
    assert.deepEqual(await d.client.call('packages.list'), []);
  });

  it('only the owner may manage packages', async () => {
    const res = await fetch(`${d.url}/rpc`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'packages.install', params: { source: url } }) });
    assert.equal((await res.json()).error.code, ErrorCode.Unauthorized);
  });
});
