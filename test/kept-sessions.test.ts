// Kept sessions (docs/calm-plan.md): the same agent on the same scope carries on its last conversation where the
// engine can resume one, and is told only what is new; a reviewer, or a run asked to be fresh, starts fresh.
// Against the fake agent, started with --resume to play an engine that resumes.
import { strict as assert } from 'node:assert';
import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import type { Entity } from '@drydock/sdk';
import { Sandbox, until, type Proc } from './helpers.js';

const TSX = createRequire(import.meta.url).resolve('tsx');
const box = new Sandbox();
let d: Proc;
let ws: string;
const sessions = async () => (await d.client.call('entities.list', { collection: 'sessions', limit: 500 })) as Entity[];
const idle = () => until(async () => ((await sessions()).every((s) => ['closed', 'failed'].includes(String(s.props.status))) ? true : null), 30_000, 'agents idle');

before(async () => {
  const bin = join(box.dir, 'bin');
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, 'claude'), `#!/bin/sh\ncase "$1" in --version) echo "2.1.314 (Claude Code)";; auth) echo '{"loggedIn":true,"authMethod":"claude.ai","apiProvider":"firstParty","subscriptionType":"max"}';; esac\n`, { mode: 0o755 });
  Object.assign(box.env, { DRYDOCK_KEEP_MS: '600000', DRYDOCK_KEPT_LEAD_TOKENS: '5000', DRYDOCK_ACP_AGENT: JSON.stringify({ command: process.execPath, args: ['--import', TSX, join(import.meta.dirname, 'fixtures', 'fake-agent.ts'), '--resume'] }) });
  d = await box.start();
  await d.client.call('providers.scan');
  ws = (await d.client.call('workspaces.create', { name: 'Garage', folder: { mode: 'new', path: join(box.dir, 'garage') } })).id;
  await idle();
});
after(async () => {
  await d?.kill();
  box.cleanup();
});

describe('kept sessions', () => {
  it('the PM carries on its conversation, told only what is new', async () => {
    const first = (await sessions()).find((s) => s.props.scope === `workspaces/${ws}`)!;
    assert.equal(first.props.keep, true);
    assert.equal(typeof first.props.engineSession, 'string');
    const { session } = await d.client.call('workspaces.send', { id: ws, text: 'resume-check' });
    await idle();
    const s = (await sessions()).find((x) => x.id === session)!;
    assert.equal(s.props.resumedFrom, first.id);
    assert.equal(s.props.engineSession, first.props.engineSession, 'the same conversation');
    const said = (await d.client.call('agents.transcript', { session })).entries.filter((e) => e.kind === 'text').map((e) => e.text).join('');
    assert.match(said, new RegExp(`Resumed: ${String(first.props.engineSession)}; told the workspace again: no; since: yes`));
  });
  it('a PM whose conversation outgrew its limit starts afresh, though an older run of it was small', async () => {
    // the newest run of the conversation says 6000 tokens (over the lead's 5000 here); the first said 1234. Carrying on
    // used to pick the newest run under the limit, the first, and resume the same big conversation from it
    const { session: big } = await d.client.call('workspaces.send', { id: ws, text: 'context-tokens:6000 grew' });
    await idle();
    const grew = (await sessions()).find((x) => x.id === big)!;
    assert.equal(grew.props.contextTokens, 6000);
    const { session } = await d.client.call('workspaces.send', { id: ws, text: 'resume-check' });
    await idle();
    const s = (await sessions()).find((x) => x.id === session)!;
    assert.equal(s.props.resumedFrom, undefined, 'a fresh conversation');
    assert.notEqual(s.props.engineSession, grew.props.engineSession);
    const said = (await d.client.call('agents.transcript', { session })).entries.filter((e) => e.kind === 'text').map((e) => e.text).join('');
    assert.match(said, /Resumed: no; told the workspace again: yes/, 'told the workspace afresh: the Brief, the team, where the work stands');
  });
  it('a run with no conversation to carry on (an agent run by hand) does not', async () => {
    const pm = (await sessions()).find((s) => s.props.scope === `workspaces/${ws}`)!.props.profile as string;
    const { session } = await d.client.call('agents.run', { prompt: 'resume-check', profile: pm });
    await until(async () => ((await d.client.call('agents.transcript', { session })).entries.some((e) => e.kind === 'text' && /Resumed:/.test(e.text ?? '')) ? true : null), 30_000, 'answered');
    const said = (await d.client.call('agents.transcript', { session })).entries.filter((e) => e.kind === 'text').map((e) => e.text).join('');
    assert.match(said, /Resumed: no/, 'a run that is not a conversation starts fresh');
    await d.client.call('agents.close', { session });
  });
});

describe('the main agent', () => {
  it('carries on its conversation on Home', async () => {
    const a = (await d.client.call('home.send', { text: 'resume-check' })).session;
    await idle();
    const b = (await d.client.call('home.send', { text: 'resume-check' })).session;
    await idle();
    const all = await sessions();
    const first = all.find((s) => s.id === a)!;
    assert.equal(all.find((s) => s.id === b)!.props.resumedFrom, a);
    const said = (await d.client.call('agents.transcript', { session: b })).entries.filter((e) => e.kind === 'text').map((e) => e.text).join('');
    assert.match(said, new RegExp(`Resumed: ${String(first.props.engineSession)}`));
  });
});
