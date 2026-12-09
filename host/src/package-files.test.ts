// A package's own files in a workspace's folder (capability files): plain relative paths only, kept inside
// <folder>/.drydock/files/<package>/, each package apart from the others.
import { strict as assert } from 'node:assert';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { MAX_FILE, PackageFiles } from './package-files.js';

const root = mkdtempSync(join(tmpdir(), 'pkgfiles-'));
const files = new PackageFiles((ws) => (ws === 'w1' ? root : null));
const b64 = (s: string) => Buffer.from(s).toString('base64');
after(() => rmSync(root, { recursive: true, force: true }));

describe('package files', () => {
  it('writes, reads, lists and removes inside the package’s own folder', () => {
    files.write('w1', 'release', 'screens/home.png', b64('png'));
    assert.ok(existsSync(join(root, '.drydock', 'files', 'release', 'screens', 'home.png')));
    assert.equal(Buffer.from(files.read('w1', 'release', 'screens/home.png').data, 'base64').toString(), 'png');
    assert.deepEqual(files.list('w1', 'release').map((f) => f.path), ['screens/home.png']);
    assert.deepEqual(files.list('w1', 'other'), [], 'another package sees none of it');
    assert.equal(files.remove('w1', 'release', 'screens'), true);
    assert.deepEqual(files.list('w1', 'release'), []);
  });

  it('refuses paths that leave the folder, hidden names, odd names, a workspace with no folder and files too big', () => {
    for (const bad of ['../x.png', 'a/../../x', '/etc/passwd', '.hidden', 'a/.git/config', 'a//b', 'semi;colon', ''])
      assert.throws(() => files.write('w1', 'release', bad, b64('x')), /not a file name|not a relative path|outside/, bad);
    assert.throws(() => files.write('w1', '../evil', 'a.txt', b64('x')), /not a package name/);
    assert.throws(() => files.write('w2', 'release', 'a.txt', b64('x')), /no folder/);
    assert.throws(() => files.write('w1', 'release', 'a.txt', 'not base64!'), /base64/);
    assert.throws(() => files.write('w1', 'release', 'big.bin', Buffer.alloc(MAX_FILE + 1).toString('base64')), /MB/);
    assert.throws(() => files.read('w1', 'release', 'missing.png'), /there is no/);
  });
});
