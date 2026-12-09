import { strict as assert } from 'node:assert';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { allowed, Auth, canCallTool, canRead, canSpawnAgents, canWrite, cookieValue, type Grant, type Principal } from './auth.js';

const grant = (g: Partial<Grant> = {}): Grant => ({ collections: { read: [], write: [] }, tools: [], spawnAgents: false, secrets: [], post: false, ask: false, push: false, processes: false, files: false, ...g });
const kanban: Principal = { kind: 'package', id: 'kanban', grant: grant({ collections: { read: ['projects'], write: ['tasks'] }, tools: ['kanban.move_card'] }) };

describe('callers and tokens', () => {
  it('keeps the local token in a file only the user can read, and reuses it', () => {
    const home = mkdtempSync(join(tmpdir(), 'drydock-auth-'));
    try {
      const a = new Auth(home, {});
      assert.equal(new Auth(home, {}).localToken, a.localToken, 'a second daemon reads the same token');
      assert.equal(statSync(join(home, 'token')).mode & 0o777, 0o600);
      assert.equal(a.resolve({ authorization: `Bearer ${a.localToken}` }).kind, 'local');
      assert.equal(a.resolve({ cookie: `x=1; drydock_session=${a.sessionKey}` }).kind, 'user');
      assert.equal(a.resolve({ authorization: 'Bearer nope' }).kind, 'none');
      assert.equal(a.resolve({}).kind, 'none');
      assert.equal(cookieValue('a=1; b=2=3', 'b'), '2=3');
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it('a minted token speaks as its package or agent until revoked or expired', () => {
    const a = new Auth('/nonexistent', { DRYDOCK_TOKEN: 'x'.repeat(32) });
    const t = a.mint(kanban as Extract<Principal, { kind: 'package' }>);
    assert.match(t, /^pkg_/);
    assert.deepEqual(a.resolve({ authorization: `Bearer ${t}` }), kanban);
    a.revoke(t);
    assert.equal(a.resolve({ authorization: `Bearer ${t}` }).kind, 'none', 'revoked');

    const s = a.mint({ kind: 'agent', id: 'session-1', grant: grant() }, { ttlMs: 1000, now: 0 });
    assert.match(s, /^agt_/);
    assert.equal(a.resolve({ authorization: `Bearer ${s}` }, 999).kind, 'agent');
    assert.equal(a.resolve({ authorization: `Bearer ${s}` }, 1000).kind, 'none', 'expired');
    assert.equal(a.resolve({ authorization: `Bearer ${s}` }, 0).kind, 'none', 'and forgotten once seen expired');
  });
});

describe('MCP connections', () => {
  it('get a lasting token, kept only as a hash, that speaks as that agent until removed', () => {
    const home = mkdtempSync(join(tmpdir(), 'drydock-con-'));
    try {
      const a = new Auth(home, { DRYDOCK_TOKEN: 'x'.repeat(32) });
      const ro = grant({ collections: { read: ['*'], write: [] }, tools: [] });
      const t = a.addConnection('claude-code', ro);
      assert.match(t, /^con_/);
      assert.doesNotMatch(readFileSync(join(home, 'connections.json'), 'utf8'), new RegExp(t), 'the token itself is never stored');
      assert.equal(statSync(join(home, 'connections.json')).mode & 0o777, 0o600);
      const again = new Auth(home, { DRYDOCK_TOKEN: 'x'.repeat(32) });
      assert.deepEqual(again.resolve({ authorization: `Bearer ${t}` }), { kind: 'agent', id: 'mcp:claude-code', grant: ro }, 'survives a restart');
      assert.deepEqual(again.listConnections().map((c) => c.name), ['claude-code']);
      assert.ok(again.removeConnection('claude-code'));
      assert.equal(again.resolve({ authorization: `Bearer ${t}` }).kind, 'none');
      assert.throws(() => a.addConnection('Bad Name', ro), /lowercase/);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});

describe('what each caller may do', () => {
  it('access levels', () => {
    for (const p of [{ kind: 'user' }, { kind: 'local' }] as Principal[]) assert.ok(allowed('owner', p));
    assert.equal(allowed('owner', kanban), false, 'a package is never the owner');
    assert.ok(allowed('granted', kanban));
    assert.equal(allowed('granted', { kind: 'none' }), false);
    assert.ok(allowed('public', { kind: 'none' }));
  });

  it('a package may touch only what its grant names', () => {
    assert.ok(canWrite(kanban, 'tasks'));
    assert.ok(canRead(kanban, 'tasks'), 'writing implies reading');
    assert.ok(canRead(kanban, 'projects'));
    assert.equal(canWrite(kanban, 'projects'), false);
    assert.equal(canRead(kanban, 'notes'), false);
    assert.ok(canCallTool(kanban, 'kanban.move_card'));
    assert.equal(canCallTool(kanban, 'other.tool'), false);
    assert.equal(canSpawnAgents(kanban), false);
  });

  it('"*" grants all; the owner may do anything; nobody else may do anything', () => {
    const all: Principal = { kind: 'agent', id: 's', grant: grant({ collections: { read: ['*'], write: [] }, tools: ['*'], spawnAgents: true }) };
    assert.ok(canRead(all, 'anything'));
    assert.equal(canWrite(all, 'anything'), false);
    assert.ok(canCallTool(all, 'x.y'));
    assert.ok(canSpawnAgents(all));
    assert.ok(canWrite({ kind: 'local' }, 'tasks'));
    assert.equal(canRead({ kind: 'none' }, 'tasks'), false);
  });
});
