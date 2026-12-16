import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';
import type { StatusItem } from '@drydock/sdk';
import { finishedToday, gateOf, happened, lineOf, long, ordered, summary, trail, waitWidth, type LineIn } from './home';

const now = Date.parse('2026-12-04T12:00:00Z');
const ago = (ms: number) => new Date(now - ms).toISOString();
const H = 3_600_000;
const you = (text: string, href?: string, since?: string): StatusItem => ({ text, waiting: 'you', source: 'core', ...(href ? { href } : {}), ...(since ? { since } : {}) });
const base: LineIn = { id: 'w1', name: 'kusic', pm: 'kusic PM', ws: 'w1', items: [], working: [], recent: [], posts: [], starter: null, queued: [] };
const run = (agent: string, where: string, o: Partial<LineIn['working'][number]> = {}) => ({ agent, title: 'Chat run', where, status: 'running', started: ago(H), ended: null, ...o });

describe('the desk button', () => {
  it('reads an item’s kind when it has one, whatever its words', () => {
    const k = (text: string, kind: StatusItem['kind']): StatusItem => ({ text, waiting: 'you', source: 'core', kind, subject: 'x' });
    assert.equal(gateOf(k('Bookings waits for you', 'spec'), 'w1', 'PM'), 'Approve the spec');
    assert.equal(gateOf(k('Something new is here', 'plan'), 'w1', 'PM'), 'Approve the plan');
    assert.equal(gateOf(k('Phase 2 needs a go', 'phase'), 'w1', 'PM'), 'Start it');
    assert.equal(gateOf(k('Anything at all', 'chat'), 'w1', 'Garage PM'), 'Answer Garage PM');
  });
  it('names the top item by what you do with it', () => {
    assert.equal(gateOf(you('The Brief is ready: read it', 'workspaces/w1/brief'), 'w1', 'PM'), 'Approve the Brief');
    assert.equal(gateOf(you('The tech spec “Bookings” waits for your approval; plans start from it', 'p/techspec/spec/s1'), 'w1', 'PM'), 'Approve the spec');
    assert.equal(gateOf(you('Changes on “Login” are ready for your review', 'pr/c1'), 'w1', 'PM'), 'Review the change');
    assert.equal(gateOf(you('kusic PM asks you: How is it shipped? (and 2 more)', 'workspaces/w1/chat/p1'), 'w1', 'PM'), 'Answer 3 questions');
    assert.equal(gateOf(you('kusic PM asked you something in Chat and waits for your answer', 'workspaces/w1/chat'), 'w1', 'PM'), 'Answer kusic PM');
    assert.equal(gateOf(you('Kickoff: answer Garage PM in Chat; it writes the Brief from what you say', 'workspaces/w1/chat'), 'w1', 'PM'), 'Answer Garage PM');
    assert.equal(gateOf(you('Dev asks your permission: Running npm install', 'agents/s1'), 'w1', 'PM'), 'Allow or refuse');
    assert.equal(gateOf(you('Choose how agents’ changes are tested: the checks Drydock suggests from the project, or none', 'workspaces/w1/checks'), 'w1', 'PM'), 'Choose how changes are tested');
    assert.equal(gateOf(you('2 proposed team members wait for you to add or turn down'), 'w1', 'PM'), 'Decide on the team');
    assert.equal(gateOf(you('Staging is down: connection refused'), 'w1', 'PM'), 'See the deploy');
    assert.equal(gateOf(you('Phase 1 is ready: start it from its card on the plan'), 'w1', 'PM'), 'Start it');
  });
});

describe('a line', () => {
  it('stops at your desk: the most important item leads, the wait runs from the oldest, and nobody working is said', () => {
    const l = lineOf({ ...base, items: [you('Changes on “Login” are ready for your review', 'pr/c1', ago(2 * H)), you('The Brief is ready', 'workspaces/w1/brief', ago(30 * 60_000))] }, now);
    assert.equal(l.state, 'stopped');
    assert.equal(l.status, 'Nobody working');
    assert.equal(l.gate, 'Approve the Brief');
    assert.equal(l.desk.length, 2);
    assert.equal(l.waited, '2 hours');
  });

  it('says who works, and what they do is next, live; an item with no since leaves the wait unsaid', () => {
    const l = lineOf({ ...base, items: [you('No checks are set up', 'workspaces/w1/code')], working: [run('Architect', 'Bookings')] }, now);
    assert.equal(l.status, 'Architect working');
    assert.equal(l.waited, null);
    assert.deepEqual(l.next[0], { text: 'Architect: Bookings', live: true });
  });

  it('is moving with someone at work or an agent on an item, quiet otherwise', () => {
    assert.equal(lineOf({ ...base, working: [run('Dev', 'Login'), run('QA', 'Login')] }, now).status, 'Dev and QA working');
    const held = lineOf({ ...base, items: [{ text: 'The reviewer reads the changes on “Login”', waiting: 'agent', agent: 'The reviewer', source: 'core', stalled: false }] }, now);
    assert.deepEqual([held.state, held.status, held.next[0]], ['moving', 'Moving', { text: 'The reviewer reads the changes on “Login”', live: false }]);
    const quiet = lineOf(base, now);
    assert.deepEqual([quiet.state, quiet.status, quiet.next], ['quiet', 'Quiet', []]);
  });

  it('a run waiting for permission is not counted as working', () => {
    const l = lineOf({ ...base, items: [you('Dev asks your permission: npm i', 'agents/s1')], working: [run('Dev', 'Login', { status: 'waiting' })] }, now);
    assert.equal(l.status, 'Nobody working');
  });

  it('when stopped, what comes next is what the starter list says follows, else the PM picks it up; never invented', () => {
    const brief = you('The Brief is ready', 'workspaces/w1/brief', ago(H));
    assert.deepEqual(lineOf({ ...base, items: [brief], starter: { brief: false, team: false, spec: true, card: false } }, now).next, [{ text: 'kusic PM proposes the team', live: false }]);
    assert.deepEqual(lineOf({ ...base, items: [brief] }, now).next, [{ text: 'kusic PM picks it up', live: false }]);
    assert.deepEqual(lineOf({ ...base, ws: '', items: [you('Drydock asks you: which?', 'home/p1')] }, now).next, [], 'the main agent’s line says nothing it does not know');
    assert.deepEqual(lineOf({ ...base, items: [brief], queued: ['Login screen', 'Search', 'Settings'] }, now).next.map((x) => x.text), ['Login screen', 'Search']);
  });
});

describe('what happened', () => {
  it('is the last few posts and card runs, oldest first, a report without its author’s name in front', () => {
    const chips = happened({
      posts: [
        { author: 'user', authorName: 'You', kind: 'line', text: 'Approved the Brief', summary: null, at: ago(5 * H) },
        { author: 'agent:a', authorName: 'Architect', kind: 'line', text: 'Architect (Bookings): Spec written', summary: null, at: ago(3 * H) },
        { author: 'agent:p', authorName: 'kusic PM', kind: 'text', text: '## Plan\n\nI will **split** it.', summary: null, at: ago(H) },
      ],
      recent: [run('Dev', 'Login', { status: 'closed', ended: ago(2 * H) }), run('PM', 'Chat', { status: 'closed', ended: ago(10 * 60_000) })],
    }, now);
    assert.deepEqual(chips, [
      { who: 'Architect', what: 'Spec written', when: '3 h ago', you: false },
      { who: 'Dev', what: 'worked on Login', when: '2 h ago', you: false },
      { who: 'kusic PM', what: 'Plan', when: '1 h ago', you: false },
    ]);
    assert.equal(trail(chips.slice(-1)), 'kusic PM: Plan (1 h ago)');
  });
});

describe('the page', () => {
  const stopped = (id: string, hours: number | null, n = 1) => lineOf({ ...base, id, items: Array.from({ length: n }, (_, i) => you(`Decide ${i}`, undefined, hours === null ? undefined : ago(hours * H))) }, now);
  it('orders stopped lines first, the longest waiting first, then moving, then quiet', () => {
    const quiet = lineOf({ ...base, id: 'q' }, now);
    const moving = lineOf({ ...base, id: 'm', working: [run('Dev', 'Login')] }, now);
    assert.deepEqual(ordered([quiet, stopped('short', 1), moving, stopped('unknown', null), stopped('long', 48)]).map((l) => l.id), ['long', 'short', 'unknown', 'm', 'q']);
    assert.deepEqual(ordered([stopped('one', 2), stopped('three', 2, 3)]).map((l) => l.id), ['three', 'one'], 'the same wait: the most waiting first');
  });

  it('counts decisions and the projects they stop, and the projects at work', () => {
    const lines = [stopped('a', 1, 3), stopped('home', 1), lineOf({ ...base, id: 'b', working: [run('Dev', 'Login')] }, now)];
    assert.deepEqual(summary(lines, new Set(['a', 'b'])), { desk: '4 decisions waiting on you, holding up 1 project', work: '1 project has an agent working' });
    assert.deepEqual(summary([lineOf(base, now)], new Set(['w1'])), { desk: 'Nothing is waiting on you', work: 'No agent is working' });
  });

  it('says waits in words and draws them wider as they grow', () => {
    assert.deepEqual([long(30_000), long(5 * 60_000), long(H), long(16 * 24 * H)], ['a moment', '5 minutes', '1 hour', '16 days']);
    assert.ok(waitWidth(H) < waitWidth(24 * H) && waitWidth(400 * 24 * H) === 240);
  });

  it('counts cards done today', () => {
    const today = new Date(now);
    const midnight = new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime();
    assert.equal(finishedToday([{ updatedAt: midnight + 60_000 }, { updatedAt: midnight - 60_000 }], Math.max(now, midnight + 120_000)), 1);
  });
});
