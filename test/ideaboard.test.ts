// The Ideaboard: a floated idea is started on Home by the main agent (not a
// workspace); talking on it goes to the main agent, told what is on the board;
// the agent keeps the board (adds, links, frames; takes its own items off with
// a reason; never touches the user's), records decisions, and every change can
// be undone; wrapping up writes a note; taken into a workspace, the idea is
// planned there (kept in its folder, read-only) and the PM is woken to plan it.
// An idea floated with a PM stays in its workspace, which then shows Ideas.
// Against the fake agent.
import { strict as assert } from 'node:assert';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import type { Entity, Post } from '@drydock/sdk';
import { Sandbox, until, type Proc } from './helpers.js';

const box = new Sandbox();
const TSX = createRequire(import.meta.url).resolve('tsx');
let d: Proc;

const feed = async (scope: string) => (await d.client.call('home.feed', { scope, limit: 300 })) as Post[];
const answered = (scope: string, re: RegExp) => until(async () => (await feed(scope)).find((p) => p.author.startsWith('agent:') && re.test(p.text ?? '')) ?? null, 30_000, `an answer matching ${re}`);
const idle = () => until(async () => ((await d.client.call('entities.list', { collection: 'sessions', limit: 500 })).every((s) => ['closed', 'failed', 'ready'].includes(String(s.props.status))) ? true : null), 30_000, 'agents idle');
const tool = async (t: string, args: object) => (await d.client.call('tools.call', { tool: `ideaboard.${t}`, args })).result as any;
const idea = async (id: string) => (await d.client.call('entities.get', { collection: 'ideas', id })) as Entity;
const live = (e: Entity) => (e.props.elements as any[]).filter((x) => !x.isDeleted);
const textOf = (e: Entity, id: string) => live(e).find((x) => x.containerId === id)?.text;

before(async () => {
  const bin = join(box.dir, 'bin');
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, 'claude'), `#!/bin/sh\ncase "$1" in --version) echo "2.1.314 (Claude Code)";; auth) echo '{"loggedIn":true,"authMethod":"claude.ai","apiProvider":"firstParty","subscriptionType":"max"}';; esac\n`, { mode: 0o755 });
  Object.assign(box.env, { DRYDOCK_WAKE_MS: '300', DRYDOCK_ACP_AGENT: JSON.stringify({ command: process.execPath, args: ['--import', TSX, join(import.meta.dirname, 'fixtures', 'fake-agent.ts')] }) });
  d = await box.start();
  await d.client.call('providers.scan');
  await d.client.call('providers.save', { name: 'openai', kind: 'openai', key: 'sk-test-0000000000' });
  for (const source of ['bundled:board', 'bundled:ideaboard']) await d.client.call('packages.enable', { name: (await d.client.call('packages.install', { source })).name });
});
after(async () => {
  await d?.kill();
  box.cleanup();
});

describe('an idea on Home', () => {
  let id: string;
  let scope: string;

  it('the main agent starts it on the Ideaboard when one is floated, and fills the board', async () => {
    await d.client.call('home.send', { text: 'idea-start:Sell_parts_online' });
    const a = await answered('home', /Started:/);
    assert.match(a.text!, /Started: \{"idea":"[^"]+","title":"Sell parts online","where":"home","link":"#\/p\/ideaboard\/idea\/[^"]+","question":"[^"]+","card":\{"kind":"idea","package":"ideaboard","data":\{"idea":"[^"]+"\},"follows":"ideas\/[^"]+","summary":"Idea board created: Sell parts online"\},"next":"Show the user this card with show_card[^"]*"\} \/ \{"idea"/);
    const [i] = (await d.client.call('entities.query', { collection: 'ideas', where: { level: 'home', status: 'open' } })) as Entity[];
    id = i.id;
    scope = `ideas/${id}`;
    const els = live(i);
    const boxes = els.filter((e) => e.type === 'rectangle');
    assert.deepEqual(boxes.map((b) => b.customData.kind).sort(), ['note', 'option', 'question', 'source']);
    assert.equal(boxes.find((b) => b.customData.kind === 'source').link, 'https://www.gov.uk/');
    assert.match(textOf(i, boxes.find((b) => b.customData.kind === 'source').id), /14 days\n— gov\.uk/);
    // each card in its question's column: under the question, at its left edge, options first
    const q = boxes.find((b) => b.customData.kind === 'question');
    const under = boxes.filter((b) => b !== q);
    assert.ok(under.every((b) => b.customData.about === q.id && b.x === q.x && b.y > q.y), 'the cards stack under their question');
    assert.deepEqual([...under].sort((a, b) => a.y - b.y).map((b) => b.customData.kind), ['note', 'source', 'option'], 'in the order they came (Tidy up puts options first)');
    const arrows = els.filter((e) => e.type === 'arrow');
    assert.equal(arrows.length, 2);
    assert.ok(arrows.every((a) => a.startBinding?.elementId && a.endBinding?.elementId), 'its links are bound to what they join');
    // nothing on top of anything else
    const r = (e: any) => [e.x, e.y, e.x + e.width, e.y + e.height];
    for (const a of boxes) for (const b of boxes) if (a !== b) assert.ok(r(a)[2] <= r(b)[0] || r(b)[2] <= r(a)[0] || r(a)[3] <= r(b)[1] || r(b)[3] <= r(a)[1], 'boxes do not overlap');
    assert.equal((await d.client.call('entities.query', { collection: 'workspaces', where: {} })).length, 0, 'no workspace was made');
    // the user is shown a card that the board was made, with a button to open it, not a link
    const card = (await feed('home')).find((p) => p.kind === 'card' && p.card?.package === 'ideaboard');
    assert.deepEqual([card?.card?.kind, (card?.card?.data as any)?.idea, card?.summary], ['idea', i.id, 'Idea board created: Sell parts online']);
    await idle();
  });

  it('talking on it goes to the main agent, told what is on the board', async () => {
    assert.equal((await d.client.call('chat.agent', { scope })).name, 'Drydock');
    await d.client.call('chat.send', { scope, text: 'board-brief' });
    const a = await answered(scope, /Board:/);
    assert.match(a.text!, /You are talking the idea “Sell parts online” through with the user, on its board/);
    assert.match(a.text!, /\] question: Is it worth doing\?/);
    assert.match(a.text!, /\] source: Online buyers can cancel within 14 days — gov\.uk · https:\/\/www\.gov\.uk\//);
    assert.match(a.text!, /Links:\n- \[/);
    await idle();
  });

  it('the agent adds in frames, takes off its own items only with a reason, and never touches the user’s', async () => {
    await d.client.call('chat.send', { scope, text: 'board-add' });
    const added = await answered(scope, /Added:/);
    assert.match(added.text!, /Loose: .*say which question the point “Loose” is about \(about: the question's id or ref\), or general: true/);
    await idle();
    let i = await idea(id);
    const frame = live(i).find((e) => e.type === 'frame');
    assert.equal(frame.name, 'Research');
    const inside = live(i).find((e) => e.type === 'rectangle' && e.frameId === frame.id);
    assert.ok(inside && inside.x >= frame.x && inside.y >= frame.y && inside.x + inside.width <= frame.x + frame.width && inside.y + inside.height <= frame.y + frame.height, 'the source sits inside its frame');
    // the user draws a box of their own
    await d.client.call('entities.save', { collection: 'ideas', id, props: { ...i.props, elements: [...(i.props.elements as unknown[]), { id: 'mine', type: 'rectangle', x: -600, y: -600, width: 100, height: 60, version: 1, versionNonce: 1, isDeleted: false, boundElements: [] }] }, ifHash: i.hash });
    const risk = live(i).find((e) => e.customData?.kind === 'risk');
    await d.client.call('chat.send', { scope, text: `board-touch-user:mine board-remove:${risk.id}` });
    const a = await answered(scope, /Removed:/);
    assert.match(a.text!, /Touched: .*mine is the user's: add a note beside it instead of changing it \/ .*mine is the user's: an agent does not take the user's items off/);
    assert.match(a.text!, /Removed: .*say why it comes off \(why\) \/ \{"idea":"[^"]+","change":"[^"]+"\}/);
    await idle();
    i = await idea(id);
    assert.ok(live(i).some((e) => e.id === 'mine'), 'the user’s box is still there');
    assert.ok(!live(i).some((e) => e.id === risk.id), 'the risk is off');
    const [removal] = (await d.client.call('entities.query', { collection: 'idea_changes', where: { idea: id, kind: 'remove' } })) as Entity[];
    assert.deepEqual([removal.props.by, removal.props.summary, removal.props.why], ['Drydock', 'Removed “Stock ties up cash”', 'Tyres are too bulky to post']);
    // the user undoes it: it is back
    await tool('undo', { change: removal.id });
    assert.ok(live(await idea(id)).some((e) => e.id === risk.id), 'undone, the risk is back');
    assert.equal((await d.client.call('entities.get', { collection: 'idea_changes', id: removal.id }))!.props.undone, true);
  });

  it('decisions and open questions are recorded; the item decided is marked', async () => {
    await d.client.call('chat.send', { scope, text: 'board-decide' });
    await answered(scope, /Decided:/);
    await idle();
    const i = await idea(id);
    assert.deepEqual((i.props.decisions as any[]).map((x) => [x.status, x.text, x.by]), [['decided', 'Click and collect', 'Drydock'], ['open', 'Which supplier?', 'Drydock']]);
    const option = live(i).find((e) => e.customData?.kind === 'option');
    assert.deepEqual([option.customData.decided, option.strokeColor], [true, '#2f9e44']);
    // choosing an option answers its question; an open question is a question card of its own
    const [worth, supplier] = live(i).filter((e) => e.customData?.kind === 'question');
    assert.equal(worth.customData.decided, true, 'Is it worth doing? is answered');
    assert.equal(textOf(i, supplier.id), 'Which supplier?');
    assert.deepEqual([(i.props.decisions as any[])[0].question, (i.props.decisions as any[])[1].item], [worth.id, supplier.id]);
    assert.ok(supplier.x > worth.x, 'in a column of its own, to the right');
  });

  it('the user settles a question with words, drops a decision, moves a card to another question, and tidies the board into columns', async () => {
    let i = await idea(id);
    const [worth, supplier] = live(i).filter((e) => e.customData?.kind === 'question');
    await tool('decide', { idea: id, item: supplier.id, text: 'The local wholesaler' });
    i = await idea(id);
    const settled = (i.props.decisions as any[]).find((x) => x.item === supplier.id);
    assert.deepEqual([settled.status, settled.text, settled.answer, settled.by], ['decided', 'Which supplier?', 'The local wholesaler', 'You']);
    assert.equal((i.props.decisions as any[]).length, 2, 'the open question was settled, not added to');
    // nothing else was open: the round ended, and the answer went to the agent on its own
    assert.equal(settled.told, true);
    await until(async () => (await feed(scope)).find((p) => p.authorName === 'Ideaboard' && p.text === 'You answered on the board:\n- “Which supplier?” → The local wholesaler') ?? null, 10_000, 'the round sent');
    await idle();
    // dropping the option's decision: neither it nor its question is marked any more
    await tool('decide', { idea: id, drop: (i.props.decisions as any[])[0].id });
    i = await idea(id);
    assert.deepEqual(live(i).filter((e) => e.id === worth.id || e.customData?.kind === 'option').map((e) => e.customData.decided), [false, false]);
    // a card moves to the other question: to the foot of its column
    const note = live(i).find((e) => e.customData?.kind === 'note');
    await tool('update', { idea: id, items: [{ id: note.id, about: supplier.id }] });
    i = await idea(id);
    const moved = live(i).find((e) => e.id === note.id);
    assert.deepEqual([moved.customData.about, moved.x], [supplier.id, supplier.x]);
    // the user tidies: one column per question, then the idea as a whole
    const t = await tool('tidy', { idea: id });
    i = await idea(id);
    const cards = live(i).filter((e) => e.type === 'rectangle' && e.customData?.kind && !e.frameId);
    const xs = [...new Set(cards.map((e) => e.x))].sort((a, b) => a - b);
    assert.equal(xs.length, 3, 'two questions and the idea as a whole');
    const colOf = (e: any) => xs.indexOf(e.x);
    assert.deepEqual(cards.filter((e) => e.customData.kind === 'question').map(colOf), [0, 1]);
    assert.equal(colOf(cards.find((e) => e.customData.kind === 'risk')), 2, 'the general risk is last');
    assert.deepEqual(cards.filter((e) => colOf(e) === 0).sort((a, b) => a.y - b.y).map((e) => e.customData.kind), ['question', 'option', 'source'], 'options first under their question');
    const r = (e: any) => [e.x, e.y, e.x + e.width, e.y + e.height];
    for (const a of cards) for (const b of cards) if (a !== b) assert.ok(r(a)[2] <= r(b)[0] || r(b)[2] <= r(a)[0] || r(a)[3] <= r(b)[1] || r(b)[3] <= r(a)[1], 'cards do not overlap');
    // undone like any change
    await tool('undo', { change: t.change });
    assert.equal(live(await idea(id)).find((e) => e.id === worth.id).x, worth.x);
  });

  it('wrapping up writes a note of what was settled', async () => {
    assert.deepEqual(await tool('wrap_up', { idea: id }), { note: 'Ideas/Sell parts online' });
    const note = await d.client.call('entities.get', { collection: 'notes', id: 'Ideas/Sell parts online' });
    assert.match(note!.body!, /# Sell parts online[\s\S]*## Decisions\n- Which supplier\?: The local wholesaler\n\n## Open questions\n- Is it worth doing\?\n\n## Question by question\n\n### Is it worth doing\? \(open\)\n- Option: Click and collect\n- Source: \[Online buyers can cancel within 14 days — gov\.uk\]\(https:\/\/www\.gov\.uk\/\)\n\n### Which supplier\? \(answered\)\n- Decided: The local wholesaler\n- Note: Regulars ask for parts\n\n## About the idea as a whole\n- Risk: Stock ties up cash[\s\S]*## Other notes\n- Chains deliver fast[\s\S]*\[Open the board\]\(#\/p\/ideaboard\/idea\//);
  });

  it('the agent asks with answers to pick and follow-ups they lead to; the user answers a round on the board, and the agent reviews it as a whole', async () => {
    await d.client.call('chat.send', { scope, text: 'board-ask' });
    await answered(scope, /Asked:/);
    await idle();
    let i = await idea(id);
    const q = live(i).find((e) => e.customData?.kind === 'question' && textOf(i, e.id) === 'How will customers pay?');
    assert.equal(q.customData.multiple, true, 'several answers can apply');
    const opts = live(i).filter((e) => e.customData?.kind === 'option' && e.customData.about === q.id);
    assert.deepEqual(opts.map((o) => textOf(i, o.id)), ['Card', 'Invoice', 'Both']);
    // the user picks two, with words of their own: the branch on Card is asked at once, with no run
    const before = (await feed(scope)).length;
    const picked = await tool('decide', { idea: id, choose: [opts[0].id, opts[1].id], text: 'Invoice for trade only' });
    i = await idea(id);
    const settled = (i.props.decisions as any[]).find((x) => x.question === q.id);
    assert.deepEqual([settled.status, settled.answer, settled.chosen, settled.told], ['decided', 'Card; Invoice; Invoice for trade only', [opts[0].id, opts[1].id], false]);
    assert.deepEqual(live(i).filter((e) => [q.id, ...opts.map((o) => o.id)].includes(e.id)).map((e) => !!e.customData.decided), [true, true, true, false]);
    const provider = live(i).find((e) => e.id === picked.led[0]);
    assert.deepEqual([textOf(i, provider.id), provider.customData.follows, provider.customData.author, provider.customData.settles], ['Which card provider?', q.id, 'Drydock', true]);
    assert.equal((await feed(scope)).length, before, 'nothing sent yet: a question is still open');
    // a pick the agent planned for still joins the round (answers together can raise what each alone does not), and ends nothing while others are open
    const stripe = live(i).find((e) => e.customData?.about === provider.id && textOf(i, e.id) === 'Stripe');
    await tool('decide', { idea: id, choose: [stripe.id] });
    assert.equal(((await idea(id)).props.decisions as any[]).find((x) => x.question === provider.id).told, false);
    assert.equal((await feed(scope)).length, before, 'still nothing sent');
    // where one answer applies, one only
    const two = await tool('ask', { idea: id, question: 'Open on Sundays?', options: ['Yes', 'No'] });
    await assert.rejects(tool('decide', { idea: id, choose: two.options }), /takes one answer: choose one option/);
    // the user ends the round: one post, one run reviewing the answers together, and its agent asks the next round there
    assert.deepEqual(await tool('send', { idea: id }), { idea: id, sent: 2 });
    await until(async () => (await feed(scope)).find((p) => p.authorName === 'Ideaboard' && p.text === 'You answered on the board:\n- “How will customers pay?” → Card; Invoice; Invoice for trade only (it led to “Which card provider?”, asked already)\n- “Which card provider?” → Stripe (you said any pick settles it)') ?? null, 10_000, 'the round sent');
    await answered(scope, /Followed up:/);
    await idle();
    i = await idea(id);
    const follow = live(i).find((e) => e.customData?.kind === 'question' && textOf(i, e.id) === 'Who sends the invoices?');
    assert.equal(follow.customData.follows, q.id, 'it follows up the question answered');
    assert.deepEqual(await tool('send', { idea: id }), { idea: id, sent: 0 }, 'nothing is sent twice');
    // the review brought the idea's brief up to date: what it understands, and what will be built
    const brief = i.props.brief as { understood: string; build: string[]; by: string };
    assert.deepEqual([brief.understood, brief.build.length, brief.by], ['An online parts shop for the garage, paid by card (Stripe) or invoice for trade.', 3, 'Drydock']);
    assert.match((await tool('summary', { idea: id })).markdown, /^# Sell parts online\n\n## What it is\nAn online parts shop[^\n]*\n\n## What will be built\n- A parts catalogue with click and collect\n- Card checkout with Stripe\n- Invoices for trade customers\n\n## Decisions/);
    assert.match((await tool('summary', { idea: id })).markdown, /### Which card provider\? \(answered; follows up “How will customers pay\?”\)\n- Decided: Stripe\n- Option: Stripe \(chosen\)\n- Option: Square/);
  });

  it('taken into a workspace, it is planned there (in its folder, read-only), and its PM is woken to plan it', async () => {
    const folder = join(box.dir, 'garage');
    const ws = (await d.client.call('workspaces.create', { name: 'Garage', folder: { mode: 'new', path: folder } })).id;
    await answered(`workspaces/${ws}`, /Phase: Kickoff/);
    await idle();
    assert.deepEqual(await tool('move', { idea: id, workspace: ws }), { idea: id, workspace: ws, status: 'planned' });
    const i = await idea(id);
    assert.deepEqual([i.props.workspace, i.props.level, i.props.status, i.props.from], [ws, 'workspace', 'planned', 'home']);
    assert.ok(existsSync(join(folder, '.drydock', 'collections', 'ideas', `${id}.json`)), 'kept in the workspace’s folder');
    assert.ok((await feed(`workspaces/${ws}`)).some((p) => p.authorName === 'Ideaboard' && /The idea “Sell parts online” moved here from Home/.test(p.text ?? '')));
    const woken = await until(async () => (await d.client.call('entities.list', { collection: 'sessions', limit: 100 })).find((s) => s.props.origin === 'wake' && s.props.scope === `workspaces/${ws}`) ?? null, 10_000, 'the PM woken');
    assert.ok(woken);
    await assert.rejects(tool('add', { idea: id, items: [{ kind: 'note', text: 'More' }] }), /is planned in its workspace now/);
    await idle();
  });
});

describe('an idea in a workspace', () => {
  it('floated with the PM, it stays in the workspace, whose Ideas then lists it; its PM talks it through', async () => {
    const ws = (await d.client.call('entities.query', { collection: 'workspaces', where: { name: 'Garage' } }))[0].id;
    await d.client.call('workspaces.send', { id: ws, text: 'idea-start:Loyalty_card' });
    await answered(`workspaces/${ws}`, /Started: \{"idea":"[^"]+","title":"Loyalty card","where":"workspace"/);
    await idle();
    const ideas = (await d.client.call('entities.query', { collection: 'ideas', where: { workspace: ws, status: 'open' } })) as Entity[];
    assert.deepEqual(ideas.map((i) => [i.props.title, i.props.level]), [['Loyalty card', 'workspace']]);
    const pm = (await d.client.call('workspaces.state', { id: ws })).pm!;
    assert.deepEqual(await d.client.call('chat.agent', { scope: `ideas/${ideas[0].id}` }), { profile: pm.id, name: pm.name });
    // its page has the conversation beside it; the workspace's section lists its ideas
    const { items } = await d.client.call('ui.contributions');
    assert.equal(items.find((c) => c.package === 'ideaboard' && c.id === 'idea')!.chat, 'ideas/{{params.0}}');
    assert.ok(items.find((c) => c.package === 'ideaboard' && c.slot === 'workspace.tabs')!.list);
  });

  it('a workspace started from an idea: its PM starts from it, so it is not woken again', async () => {
    const started = await tool('start', { title: 'Mobile van', question: 'Fit at the customer’s home?' });
    assert.equal(started.where, 'home');
    const fresh = (await d.client.call('workspaces.create', { name: 'Mobile van', folder: { mode: 'new', path: join(box.dir, 'van') }, pm: false, context: (await tool('summary', { idea: started.idea })).markdown })).id;
    assert.match(String((await d.client.call('entities.get', { collection: 'workspaces', id: fresh }))!.props.startedFrom), /# Mobile van[\s\S]*Fit at the customer’s home\?/);
    await tool('move', { idea: started.idea, workspace: fresh, fresh: true });
    assert.equal((await idea(started.idea)).props.status, 'planned');
    assert.ok(!(await feed(`workspaces/${fresh}`)).some((p) => p.authorName === 'Ideaboard'), 'nothing posted: its PM begins from the idea');
  });
});
