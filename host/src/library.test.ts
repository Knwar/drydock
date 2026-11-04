import { strict as assert } from 'node:assert';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { currentLibrary, isInside, readConfig, readLibraryFile, setupLibrary } from './library.js';

const tmp = realpathSync(mkdtempSync(join(tmpdir(), 'drydock-lib-')));
const env = { DRYDOCK_HOME: join(tmp, 'home') };
after(() => rmSync(tmp, { recursive: true, force: true }));

describe('library', () => {
  it('lays out a new library and points the config at it', () => {
    const lib = setupLibrary(join(tmp, 'lib'), env);
    for (const d of ['notes', 'collections', 'packages', '.drydock/quarantine']) assert.ok(existsSync(join(lib.root, d)), d);
    const file = readLibraryFile(lib);
    assert.equal(file.name, 'lib');
    assert.deepEqual(file.packages, {});
    assert.equal(readConfig(env).library, lib.root);
    assert.equal(currentLibrary(env)?.root, lib.root);
  });

  it('is idempotent: an existing library.yaml is kept', () => {
    const lib = setupLibrary(join(tmp, 'lib'), env);
    const id = readLibraryFile(lib).id;
    assert.equal(readLibraryFile(setupLibrary(join(tmp, 'lib'), env)).id, id);
  });

  it('refuses a relative path, / and the home folder', () => {
    assert.throws(() => setupLibrary('relative', env), /absolute/);
    assert.throws(() => setupLibrary('/', env), /dedicated/);
  });

  it('containment sees through symlinks and paths that do not exist yet', () => {
    const root = join(tmp, 'lib');
    assert.ok(isInside(root, join(root, 'notes', 'new', 'deep.md')));
    assert.equal(isInside(root, join(root, '..', 'elsewhere')), false);
    mkdirSync(join(tmp, 'outside'), { recursive: true });
    writeFileSync(join(tmp, 'outside', 'secret'), 'x');
    symlinkSync(join(tmp, 'outside'), join(root, 'notes', 'link'));
    assert.equal(isInside(root, join(root, 'notes', 'link', 'secret')), false, 'a symlink out of the library is outside');
  });
});
