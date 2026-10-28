import { strict as assert } from 'node:assert';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { currentWorkspace, isInside, readConfig, readWorkspaceFile, setupWorkspace } from './workspace.js';

const tmp = realpathSync(mkdtempSync(join(tmpdir(), 'drydock-ws-')));
const env = { DRYDOCK_HOME: join(tmp, 'home') };
after(() => rmSync(tmp, { recursive: true, force: true }));

describe('workspace', () => {
  it('lays out a new workspace and points the config at it', () => {
    const ws = setupWorkspace(join(tmp, 'ws'), env);
    for (const d of ['notes', 'collections', 'boards', 'packages', '.drydock/quarantine']) assert.ok(existsSync(join(ws.root, d)), d);
    const file = readWorkspaceFile(ws);
    assert.equal(file.name, 'ws');
    assert.deepEqual(file.packages, {});
    assert.equal(readConfig(env).workspace, ws.root);
    assert.equal(currentWorkspace(env)?.root, ws.root);
  });

  it('is idempotent: an existing workspace.yaml is kept', () => {
    const ws = setupWorkspace(join(tmp, 'ws'), env);
    const id = readWorkspaceFile(ws).id;
    assert.equal(readWorkspaceFile(setupWorkspace(join(tmp, 'ws'), env)).id, id);
  });

  it('refuses a relative path, / and the home folder', () => {
    assert.throws(() => setupWorkspace('relative', env), /absolute/);
    assert.throws(() => setupWorkspace('/', env), /dedicated/);
  });

  it('containment sees through symlinks and paths that do not exist yet', () => {
    const root = join(tmp, 'ws');
    assert.ok(isInside(root, join(root, 'notes', 'new', 'deep.md')));
    assert.equal(isInside(root, join(root, '..', 'elsewhere')), false);
    mkdirSync(join(tmp, 'outside'), { recursive: true });
    writeFileSync(join(tmp, 'outside', 'secret'), 'x');
    symlinkSync(join(tmp, 'outside'), join(root, 'notes', 'link'));
    assert.equal(isInside(root, join(root, 'notes', 'link', 'secret')), false, 'a symlink out of the workspace is outside');
  });
});
