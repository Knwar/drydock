// A workspace's live panel (workspaces.activity): what waits on the user, who
// is at work and on what. A run cut off mid-turn, by Drydock stopping (asked
// to, or killed), is failed, said in its thread, and can be run again once.
// Workspaces move on by themselves: the user's decisions wake the PM, and the
// keeper wakes it for work nobody is on, a few times, then says it needs the
// user. Against the fake agent.
import { strict as assert } from 'node:assert';
import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import type { Post } from '@drydock/sdk';
import { Sandbox, until, type Proc } from './helpers.js';

const box = new Sandbox();
const TSX = createRequire(import.meta.url).resolve('tsx');
let d: Proc;
let ws: string;

const feed = async () => (await d.client.call('home.feed', { scope: `workspaces/${ws}`, limit: 200 })) as Post[];
const idle = () => until(async () => ((await d.client.call('entities.list', { collection: 'sessions', limit: 500 })).every((s) => ['closed', 'failed', 'ready'].includes(String(s.props.status))) ? true : null), 30_000, 'agents idle');

before(async () => {
  const bin = join(box.dir, 'bin');
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, 'claude'), `#!/bin/sh\ncase "$1" in --version) echo "2.1.314 (Claude Code)";; auth) echo '{"loggedIn":true,"authMethod":"claude.ai","apiProvider":"firstParty","subscriptionType":"max"}';; esac\n`, { mode: 0o755 });
  Object.assign(box.env, { DRYDOCK_WAKE_MS: '300', DRYDOCK_KEEP_MS: '300', DRYDOCK_STALL_MS: '0', DRYDOCK_NUDGE_MS: '800', DRYDOCK_ACP_AGENT: JSON.stringify({ command: process.execPath, args: ['--import', TSX, join(import.meta.dirname, 'fixtures', 'fake-agent.ts')] }) });
  d = await box.start();
  await d.client.call('providers.scan');
  // automated runs (a wake) need a second provider
  await d.client.call('providers.save', { name: 'openai', kind: 'openai', key: 'sk-test-0000000000' });
});
after(async () => {
  await d?.kill();
  box.cleanup();
});

describe('the live panel', () => {
  it('in Kickoff, the user is waited on to answer the PM', async () => {
    ws = (await d.client.call('workspaces.create', { name: 'Garage', folder: { mode: 'new', path: join(box.dir, 'garage') } })).id;
    await idle();
    const a = await d.client.call('workspaces.activity', { id: ws });
    assert.deepEqual(a.working, []);
    assert.deepEqual(a.items.map((i) => [i.waiting, i.source, i.stalled]), [['you', 'core', false]]);
    assert.match(a.items[0].text, /^Kickoff: answer Garage PM in Chat/);
    assert.equal(a.items[0].since, (await feed()).filter((p) => p.authorName === 'Garage PM').at(-1)?.at, 'waiting since the PM’s last word');
    assert.equal(a.recent[0].agent, 'Garage PM', 'the opening run just ended');
  });

  it('a run at work is listed with what it is doing', async () => {
    await d.client.call('workspaces.send', { id: ws, text: 'slow' });
    const run = await until(async () => (await d.client.call('workspaces.activity', { id: ws })).working[0] ?? null, 15_000, 'a run at work');
    assert.equal(run.agent, 'Garage PM');
    assert.equal(run.where, 'Chat');
    assert.ok(run.started);
    assert.ok(run.doing, 'its last step');
  });
});

describe('a run cut off', () => {
  let first: string;

  it('Drydock stopping mid-turn fails it, says so in its thread, and offers to run it again', async () => {
    first = (await d.client.call('workspaces.activity', { id: ws })).working[0].session;
    await d.stop();
    d = await box.start();
    const s = await d.client.call('entities.get', { collection: 'sessions', id: first });
    assert.equal(s?.props.status, 'failed');
    assert.equal(s?.props.interrupted, true);
    assert.equal(s?.props.error, 'Drydock stopped while it was working');
    const stopped = (await feed()).find((p) => p.card?.kind === 'stopped');
    assert.ok(stopped, 'a stopped card in the workspace’s thread');
    assert.equal((stopped.card!.data as { session: string }).session, first);
    const a = await d.client.call('workspaces.activity', { id: ws });
    assert.equal(a.recent.find((r) => r.session === first)?.retry, true);
  });

  it('it is run again once, with the same prompt; a kill is caught when Drydock starts again', async () => {
    const again = (await d.client.call('agents.retry', { session: first })).session;
    await until(async () => ((await d.client.call('workspaces.activity', { id: ws })).working.some((r) => r.session === again) ? true : null), 15_000, 'the run again at work');
    await assert.rejects(d.client.call('agents.retry', { session: first }), /run again already/);
    const t = await d.client.call('agents.transcript', { session: again, after: 0 });
    assert.match(String(t.entries.find((e) => e.kind === 'user')?.text), /The user says:\nslow/);
    await d.kill();
    d = await box.start();
    const s = await d.client.call('entities.get', { collection: 'sessions', id: again });
    assert.deepEqual([s?.props.status, s?.props.interrupted], ['failed', true]);
    assert.equal((await feed()).filter((p) => p.card?.kind === 'stopped').length, 2, 'said at start');
    await idle();
  });
});

describe('moving on by itself', () => {
  const wakes = async (re: RegExp) => {
    const out: string[] = [];
    for (const s of await d.client.call('entities.list', { collection: 'sessions', limit: 500 })) {
      if (s.props.origin !== 'wake' || s.props.scope !== `workspaces/${ws}`) continue;
      const first = (await d.client.call('agents.transcript', { session: s.id, after: 0 })).entries.find((e) => e.kind === 'user')?.text ?? '';
      if (re.test(first)) out.push(first);
    }
    return out;
  };

  it('an approved Brief with no team proposed is stalled: the keeper wakes the PM once, and when nothing moved, says it needs the user instead of waking it again', async () => {
    // a workspace of its own: the fake agent would take the slow run above, in the thread it is told, as its cue
    ws = (await d.client.call('workspaces.create', { name: 'Workshop', folder: { mode: 'new', path: join(box.dir, 'workshop') } })).id;
    await idle();
    await d.client.call('workspaces.send', { id: ws, text: 'brief:Bookings' });
    await idle();
    await d.client.call('workspaces.send', { id: ws, text: 'submit-brief' });
    await idle();
    const brief = (await d.client.call('workspaces.activity', { id: ws })).items.find((i) => i.href === `workspaces/${ws}/brief`);
    assert.equal(brief?.since, (await feed()).filter((p) => p.card?.kind === 'brief').at(-1)?.at, 'the Brief waits since its card');
    await d.client.call('workspaces.approveBrief', { id: ws });
    await idle();
    const item = (await d.client.call('workspaces.activity', { id: ws })).items.find((i) => /proposes the first team/.test(i.text));
    assert.equal(item?.waiting, 'agent');
    await until(async () => ((await wakes(/Stalled: Workshop PM proposes the first team for the approved Brief/)).length >= 1 ? true : null), 20_000, 'the PM woken for it');
    // it is woken knowing the workspace: the Brief, the thread, and what the user said (so it does not ask it again)
    const [woken] = await wakes(/Stalled: Workshop PM proposes the first team/);
    assert.match(woken, /^Workspace: Workshop/);
    assert.match(woken, /The Brief:\n# Brief\n\n## Goal\nBookings/);
    assert.match(woken, /What the user told you lately, in their words[^\n]*\n(- .*\n)*- \([^)]+\) submit-brief/);
    assert.match(woken, /Never ask the user again for what they already told you/);
    await until(async () => ((await d.client.call('home.feed', { scope: `workspaces/${ws}`, limit: 500 })) as Post[]).find((p) => p.authorName === 'Drydock' && /woke Workshop PM once for “Workshop PM proposes the first team for the approved Brief”, and it has not moved: it needs you/.test(p.text ?? '')) ?? null, 30_000, 'the line that it needs the user');
    assert.equal((await wakes(/Stalled: Workshop PM proposes the first team/)).length, 1, 'woken once: nothing moved, so it is not woken again');
    assert.equal((await d.client.call('workspaces.activity', { id: ws })).items.find((i) => /proposes the first team/.test(i.text))?.nudged, 1);
    await idle();
  });

  it('while the project waits on the user (its question, the PM asking in Chat), the keeper does not wake the PM to ask again', async () => {
    const kiln = (await d.client.call('workspaces.create', { name: 'Kiln', folder: { mode: 'new', path: join(box.dir, 'kiln') } })).id;
    await idle();
    await d.client.call('workspaces.send', { id: kiln, text: 'brief:Pottery' });
    await idle();
    await d.client.call('workspaces.send', { id: kiln, text: 'submit-brief' });
    await idle();
    await d.client.call('workspaces.approveBrief', { id: kiln });
    // the PM asks at once, before the keeper looks: a question card, open, after the user's last word
    await d.client.call('workspaces.send', { id: kiln, text: 'ask-user' });
    await until(async () => ((await d.client.call('home.feed', { scope: `workspaces/${kiln}`, limit: 200 })) as Post[]).find((p) => p.card?.kind === 'question' && (p.card.data as { status?: string }).status === 'open') ?? null, 20_000, 'the question');
    await idle();
    const stalled = async () => {
      let n = 0;
      for (const s of await d.client.call('entities.list', { collection: 'sessions', limit: 500 })) {
        if (s.props.origin !== 'wake' || s.props.scope !== `workspaces/${kiln}`) continue;
        const first = (await d.client.call('agents.transcript', { session: s.id, after: 0 })).entries.find((e) => e.kind === 'user')?.text ?? '';
        if (/Stalled: Kiln PM proposes the first team/.test(first)) n++;
      }
      return n;
    };
    assert.ok((await d.client.call('workspaces.activity', { id: kiln })).items.some((i) => i.stalled), 'something is stalled');
    const before = await stalled();
    await new Promise((r) => setTimeout(r, 3000)); // the keeper looks every 300 ms, and may nudge every 800
    assert.equal(await stalled(), before, 'not woken while the question waits');
    // the user writes; the PM answers with a question of its own: that waits on the user too, so still no nudge
    await d.client.call('workspaces.send', { id: kiln, text: 'Postgres, and I sign off.' });
    await idle();
    assert.ok((await d.client.call('workspaces.activity', { id: kiln })).items.some((i) => i.waiting === 'you'), 'the PM’s question waits on the user');
    await new Promise((r) => setTimeout(r, 3000));
    assert.equal(await stalled(), before, 'not woken while anything waits on the user');
    await idle();
  });

  it('paused, Drydock wakes no agent by itself; resumed, it does again', async () => {
    const forge = (await d.client.call('workspaces.create', { name: 'Forge', folder: { mode: 'new', path: join(box.dir, 'forge') } })).id;
    await idle();
    assert.deepEqual(await d.client.call('background.set', { background: false }), { background: false, safetyCheck: true, runs: { perWorkspace: 50, total: 100, holdAtPercent: 85, budget: 0 }, usage: { percent: 0, resetsAt: null, source: 'plan' } });
    await d.client.call('workspaces.send', { id: forge, text: 'brief:Iron' });
    await idle();
    await d.client.call('workspaces.send', { id: forge, text: 'submit-brief' });
    await idle();
    await d.client.call('workspaces.approveBrief', { id: forge });
    await idle();
    const stalled = async () => {
      let n = 0;
      for (const s of await d.client.call('entities.list', { collection: 'sessions', limit: 500 })) {
        if (s.props.origin !== 'wake' || s.props.scope !== `workspaces/${forge}`) continue;
        const first = (await d.client.call('agents.transcript', { session: s.id, after: 0 })).entries.find((e) => e.kind === 'user')?.text ?? '';
        if (/Stalled: Forge PM/.test(first)) n++;
      }
      return n;
    };
    await new Promise((r) => setTimeout(r, 3000));
    assert.equal(await stalled(), 0, 'not woken while paused');
    await d.client.call('background.set', { background: true });
    await until(async () => ((await stalled()) >= 1 ? true : null), 20_000, 'woken once resumed');
    await idle();
  });

  it('the user’s decisions wake the PM to carry on', async () => {
    await d.client.call('workspaces.send', { id: ws, text: 'propose-vertical:Admin' });
    const post = await until(async () => (await feed()).find((p) => p.card?.kind === 'vertical') ?? null, 20_000, 'a vertical card');
    await idle();
    await d.client.call('workspaces.decideVertical', { post: post.id, add: true });
    await until(async () => ((await wakes(/The user added the vertical Admin\. Carry on with what you were asked for, if anything; start no new work\./)).length ? true : null), 20_000, 'the PM woken by the decision');
    await idle();
  });
});

describe('the PM waits on you', () => {
  it('when its last message in Chat asks for your decision, whatever else waits', async () => {
    await d.client.call('workspaces.send', { id: ws, text: 'Decision for you: run the spike, or skip it and note the fee as unchecked.' });
    await idle();
    const items = (await d.client.call('workspaces.activity', { id: ws })).items;
    const asked = items.find((i) => /asked you something in Chat/.test(i.text));
    assert.equal(asked?.waiting, 'you');
    assert.equal(asked?.href, `workspaces/${ws}/chat`);
  });
});

describe('what an agent does without asking', () => {
  it('a command that only reads runs; one that writes waits for the user', async () => {
    await d.client.call('workspaces.send', { id: ws, text: 'run-command: git log --oneline | head -5' });
    await until(async () => (await feed()).find((p) => /Command: allow/.test(p.text ?? '')) ?? null, 20_000, 'the reading command allowed');
    await idle();
    await d.client.call('workspaces.send', { id: ws, text: 'run-command: rm -rf build' });
    const asks = await until(async () => (await feed()).find((p) => p.card?.kind === 'approval' && /rm -rf build/.test(p.detail ?? '')) ?? null, 20_000, 'the user asked');
    assert.ok(asks);
    const s = (await d.client.call('entities.list', { collection: 'sessions', limit: 500 })).find((x) => x.props.status === 'waiting')!;
    await d.client.call('agents.cancel', { session: s.id });
    await idle();
  });
});

describe('where a permission is asked', () => {
  it('a run Drydock started in a workspace asks in the workspace’s chat, not on Home', async () => {
    // scopes.say wakes the PM: a run Drydock starts, not one from the chat box
    await d.client.call('scopes.say', { scope: `workspaces/${ws}`, text: 'run-command: npm install left-pad' });
    const woke = await until(async () => (await d.client.call('entities.list', { collection: 'sessions', limit: 500 })).find((x) => x.props.origin === 'wake' && x.props.status === 'waiting') ?? null, 20_000, 'the woken PM asking');
    const asks = await until(async () => (await feed()).find((p) => p.card?.kind === 'approval' && p.follows === `sessions/${woke.id}`) ?? null, 20_000, 'asked in the workspace');
    const home = (await d.client.call('home.feed', { scope: 'home', limit: 200 })) as Post[];
    assert.ok(!home.some((p) => p.card?.kind === 'approval' && p.follows === `sessions/${woke.id}`), 'not on Home');
    const s = woke;
    await d.client.call('agents.permit', { session: s!.id, request: (asks.card!.data as { request: string }).request, optionId: 'reject' });
    await idle();
  });
});

describe('the permission tray’s source', () => {
  const waitingFor = (command: string) => until(async () => (await d.client.call('agents.waiting', {})).find((p) => p.detail === command) ?? null, 20_000, `asked to run ${command}`);
  const cardOf = async (request: string) => (await feed()).find((p) => p.card?.kind === 'approval' && (p.card.data as { request: string }).request === request)!;

  it('lists every request waiting, with who asks, where and since when; its Overview item names the run', async () => {
    const t0 = new Date().toISOString();
    await d.client.call('workspaces.send', { id: ws, text: 'run-command: npm install left-pad' });
    const p = await waitingFor('npm install left-pad');
    assert.deepEqual([p.agent, p.workspace, p.project, p.on, p.kind, p.guard, p.options.map((o) => o.optionId)], ['Workshop PM', ws, 'Workshop', null, 'execute', null, ['allow', 'reject']]);
    assert.ok(p.at >= t0, 'since when');
    const item = (await d.client.call('workspaces.activity', { id: ws })).items.find((i) => /asks your permission/.test(i.text));
    assert.equal(item?.href, `agents/${p.session}`);
    assert.ok(!(await d.client.call('agents.transcript', { session: p.session, after: 0 })).pending.some((x) => 'at' in x || 'kind' in x), 'the transcript is as before');
  });

  it('answered, it leaves the list, and its card in the chat keeps the answer', async () => {
    const p = (await d.client.call('agents.waiting', {})).find((x) => x.detail === 'npm install left-pad')!;
    await d.client.call('agents.permit', { session: p.session, request: p.id, optionId: 'allow' });
    assert.ok(!(await d.client.call('agents.waiting', {})).some((x) => x.id === p.id));
    const data = (await until(async () => (((await cardOf(p.id)).card!.data as { answer?: unknown }).answer ? await cardOf(p.id) : null), 10_000, 'the answer kept')).card!.data as { status: string; kind: string; answer: { optionId: string; name: string; kind: string; by: string; at: string } };
    assert.deepEqual([data.status, data.kind, data.answer.optionId, data.answer.name, data.answer.kind, data.answer.by], ['answered', 'execute', 'allow', 'Allow', 'allow_once', 'you']);
    assert.ok(data.answer.at >= p.at);
    await idle();
  });

  it('a run stopped before the user answered says so on its card', async () => {
    await d.client.call('workspaces.send', { id: ws, text: 'run-command: npm install right-pad' });
    const p = await waitingFor('npm install right-pad');
    await d.client.call('agents.cancel', { session: p.session });
    const data = (await until(async () => (((await cardOf(p.id)).card!.data as { answer?: unknown }).answer ? await cardOf(p.id) : null), 10_000, 'the end kept')).card!.data as { answer: { optionId: string | null; by: string } };
    assert.deepEqual([data.answer.optionId, data.answer.by], [null, 'stopped']);
    assert.deepEqual(await d.client.call('agents.waiting', {}), []);
    await idle();
  });
});
