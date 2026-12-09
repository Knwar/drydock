// Visual brief (docs/visual-brief.md): a diagram of a workspace's Brief,
// drawn once when the PM first submits it, then only on request. What the
// model returns is made safe (no scripts, no remote fonts, no handlers), its
// layout checked and fixed once, and kept in the workspace's folder. A Brief
// that changes afterwards is not redrawn on its own; a failed redraw keeps the
// last drawing. Against the fake agent.
import { strict as assert } from 'node:assert';
import { createRequire } from 'node:module';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import type { Entity } from '@drydock/sdk';
import { Sandbox, until, type Proc } from './helpers.js';

const box = new Sandbox();
const TSX = createRequire(import.meta.url).resolve('tsx');
let d: Proc;
let ws: string;

const diagrams = async () => (await d.client.call('entities.query', { collection: 'brief_diagrams', where: { workspace: ws }, limit: 10 })) as Entity[];
const settled = (what: string, ok: (e: Entity) => boolean) => until(async () => (await diagrams()).find(ok) ?? null, 30_000, what);
const idle = () => until(async () => ((await d.client.call('entities.list', { collection: 'sessions', limit: 500 })).every((s) => ['closed', 'failed', 'ready'].includes(String(s.props.status))) ? true : null), 30_000, 'agents idle');
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

before(async () => {
  const bin = join(box.dir, 'bin');
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, 'claude'), `#!/bin/sh\ncase "$1" in --version) echo "2.1.314 (Claude Code)";; auth) echo '{"loggedIn":true,"authMethod":"claude.ai","apiProvider":"firstParty","subscriptionType":"max"}';; esac\n`, { mode: 0o755 });
  Object.assign(box.env, { DRYDOCK_WAKE_MS: '300', DRYDOCK_ACP_AGENT: JSON.stringify({ command: process.execPath, args: ['--import', TSX, join(import.meta.dirname, 'fixtures', 'fake-agent.ts')] }) });
  d = await box.start();
  await d.client.call('providers.scan');
  await d.client.call('providers.save', { name: 'openai', kind: 'openai', key: 'sk-test-0000000000' });
});
after(async () => {
  await d?.kill();
  box.cleanup();
});

describe('Visual brief', () => {
  it('comes with Drydock, off, and asks for what it may do', async () => {
    assert.ok((await d.client.call('packages.available')).some((p) => p.name === 'brief-diagrams'), 'offered with Drydock');
    const installed = await d.client.call('packages.install', { source: 'bundled:brief-diagrams' });
    assert.ok(installed, 'installed');
    assert.equal(installed!.enabled, false, 'it starts off');
    assert.equal(installed!.needsApproval, true);
    assert.deepEqual(installed!.skills.map((s) => [s.name, s.blocked, s.risk]), [['diagram-design', null, 'none']], 'its skill passes Drydock’s checks');
    await d.client.call('packages.enable', { name: 'brief-diagrams' });
  });

  it('a Brief only written is not drawn; submitted for approval, it is drawn once, made safe, its layout fixed, and kept in the folder', async () => {
    const w = await d.client.call('workspaces.create', { name: 'Pikachat', description: 'Chat for small teams', folder: { mode: 'new', path: join(box.dir, 'pikachat') } });
    ws = w.id;
    await idle();
    await d.client.call('workspaces.send', { id: ws, text: 'brief:Chat_for_small_teams' });
    await idle();
    await pause(500);
    assert.equal((await diagrams()).length, 0, 'writing the Brief draws nothing');

    await d.client.call('workspaces.send', { id: ws, text: 'submit-brief' });
    const done = await settled('a drawn diagram', (e) => e.props.status === 'ready');
    const p = done.props as any;
    assert.equal(p.kind, 'journey', 'a new project (Kickoff): what it does, and for whom');
    assert.match(p.html, /<svg\b/);
    assert.doesNotMatch(p.html, /<script|fonts\.googleapis|onclick|example\.com/i, 'nothing that runs or reaches out');
    assert.match(p.html, /How it is built \(fixed\) mcp=none/, 'the fixed drawing, from a model with no tools');
    assert.equal(p.title, 'Diagram', 'its title, from the drawing');
    assert.deepEqual(p.findings ?? [], [], 'the overlap was fixed');
    const brief = await d.client.call('workspaces.brief', { id: ws });
    assert.equal(p.briefHash, brief.hash);
    assert.equal(brief.phase, 'kickoff');
    assert.ok(existsSync(join(box.dir, 'pikachat', '.drydock', 'collections', 'brief_diagrams', `${done.id}.json`)), 'kept in the workspace’s folder');
    await idle();
  });

  it('a Brief changed later is not redrawn on its own; Redraw draws it from the Brief as it is now', async () => {
    const before = (await diagrams())[0];
    await d.client.call('workspaces.setBrief', { id: ws, text: '# Brief\n\n## Goal\nChat for small teams, with bots.\n' });
    await d.client.call('workspaces.approveBrief', { id: ws });
    await idle();
    await pause(500);
    const still = (await diagrams())[0];
    assert.equal(still.props.drawnAt, before.props.drawnAt, 'not redrawn');
    const now = await d.client.call('workspaces.brief', { id: ws });
    assert.notEqual(still.props.briefHash, now.hash, 'and older than the Brief, which the page says');

    const r = (await d.client.call('tools.call', { tool: 'brief-diagrams.draw', args: { workspace: ws } })).result as any;
    assert.deepEqual(r.queued.map((q: any) => q.status), ['queued']);
    const again = await settled('a redrawn diagram', (e) => e.props.status === 'ready' && e.props.drawnAt !== before.props.drawnAt);
    assert.equal(again.props.briefHash, now.hash);
  });

  it('a redraw that fails keeps the last drawing and says why', async () => {
    const last = (await diagrams())[0];
    await d.client.call('workspaces.setBrief', { id: ws, text: '# Brief\n\nDIAGRAM-FAILS\n' });
    await d.client.call('tools.call', { tool: 'brief-diagrams.draw', args: { workspace: ws } });
    const failed = await settled('a failed redraw', (e) => e.props.status === 'failed');
    assert.match(String(failed.props.error), /did not return a diagram/);
    assert.equal(failed.props.html, last.props.html, 'the last drawing is kept');
  });

  it('an empty Brief has nothing to draw', async () => {
    await d.client.call('workspaces.setBrief', { id: ws, text: '' });
    await assert.rejects(d.client.call('tools.call', { tool: 'brief-diagrams.draw', args: { workspace: ws } }), /the Brief is empty/);
  });
});
