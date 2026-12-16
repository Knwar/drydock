// Cards from packages (H2): a package declares card kinds with views and a
// data schema; agents show them; the shell learns them from ui.contributions;
// a card keeps its summary when its package is off. Plus the core's learning
// and findings cards. Against the fake agent.
import { strict as assert } from 'node:assert';
import { cpSync, mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import type { Post } from '@drydock/sdk';
import { Sandbox, until, type Proc } from './helpers.js';

const box = new Sandbox();
const TSX = createRequire(import.meta.url).resolve('tsx');
const CARDKIT = join(import.meta.dirname, '..', 'test-packages', 'cardkit');
let d: Proc;
const feed = async () => (await d.client.call('home.feed', { scope: 'home' })) as Post[];
const answer = async (mark: string) => until(async () => (await feed()).find((p) => p.authorName === 'Drydock' && p.text?.includes(mark)) ?? null, 30_000, mark);

before(async () => {
  const bin = join(box.dir, 'bin');
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, 'claude'), `#!/bin/sh\ncase "$1" in --version) echo "2.1.314 (Claude Code)";; auth) echo '{"loggedIn":true,"authMethod":"claude.ai","apiProvider":"firstParty","subscriptionType":"max"}';; esac\n`, { mode: 0o755 });
  Object.assign(box.env, { DRYDOCK_ACP_AGENT: JSON.stringify({ command: process.execPath, args: ['--import', TSX, join(import.meta.dirname, 'fixtures', 'fake-agent.ts')] }) });
  d = await box.start();
  await d.client.call('providers.scan');
  for (const source of ['bundled:board', CARDKIT]) {
    const p = await d.client.call('packages.install', { source });
    await d.client.call('packages.enable', { name: p.name });
  }
});
after(async () => {
  await d?.kill();
  box.cleanup();
});

describe('cards from packages', () => {
  it('are declared in package.yaml and listed for the shell', async () => {
    const { cards } = await d.client.call('ui.contributions');
    assert.deepEqual(cards.map((c) => `${c.package}/${c.kind}`).sort(), ['board/card', 'cardkit/score']);
    assert.ok(await d.client.call('ui.catalog', { package: 'board', source: 'ui/card-compact.json' }), 'its catalog views are served');
    assert.ok((await d.client.call('home.catalog')).packages.find((p) => p.name === 'board')!.cards.some((c) => c.kind === 'card'), 'the main agent sees them');
  });

  it('a broken card view fails the pre-install check', async () => {
    const dir = join(box.dir, 'cardkit-broken');
    cpSync(CARDKIT, dir, { recursive: true });
    writeFileSync(join(dir, 'ui', 'score.json'), '{ "root": { "type": "nonsense" } }');
    assert.match((await d.client.call('packages.check', { source: dir })).problems.join('\n'), /ui\/score\.json: root/);
  });

  it('an agent shows a package’s card with data its schema accepts, and a findings card', async () => {
    await d.client.call('home.send', { text: 'pkgcard: 7' });
    const a = await answer('Pkgcard:');
    assert.match(a.text!, /Pkgcard: shown \/ .*data\/score must be number.* \/ shown/);
    const card = (await feed()).find((p) => p.card?.package === 'cardkit')!;
    assert.deepEqual([card.card!.kind, card.card!.data, card.summary], ['score', { score: 7 }, 'Score 7']);
    assert.ok((await feed()).some((p) => p.card?.kind === 'findings'));
  });

  it('turned off, its cards keep their summary and no new ones are shown', async () => {
    await d.client.call('packages.disable', { name: 'cardkit' });
    assert.equal((await feed()).find((p) => p.card?.package === 'cardkit')!.summary, 'Score 7');
    assert.ok(!(await d.client.call('ui.contributions')).cards.some((c) => c.package === 'cardkit'));
    await d.client.call('home.send', { text: 'pkgcard: 3' });
    assert.match((await answer('Pkgcard: no started')).text!, /Pkgcard: no started package cardkit/);
  });
});

describe('the core’s learning card', () => {
  it('what an agent wants to keep is not posted in the chat; it waits, and is decided in Settings › Agents', async () => {
    await d.client.call('profiles.save', { id: 'main', name: 'Drydock', soul: 'Chief of staff.', approval: 'approve' });
    await d.client.call('home.send', { text: 'remember: the garage closes at 14:00 on Saturdays' });
    const pr = await until(async () => ((await d.client.call('entities.query', { collection: 'agent_proposals', where: { status: 'proposed' }, limit: 200 })) as { id: string; props: Record<string, unknown> }[]).find((x) => /14:00 on Saturdays/.test(String(x.props.text))) ?? null, 30_000, 'the proposal');
    assert.ok(!(await feed()).some((p) => p.card?.kind === 'learning'), 'no learning card in the chat');
    const proposal = pr.id;
    await d.client.call('profiles.decide', { proposal, approve: true });
    assert.match((await d.client.call('profiles.get', { id: 'main' })).memory[0].text, /14:00 on Saturdays/);
  });
});
