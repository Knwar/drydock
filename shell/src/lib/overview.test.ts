import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';
import type { StatusItem } from '@drydock/sdk';
import { grouped, healthOf, ranked, starterSteps, stepOf } from './overview';

const item = (text: string, href?: string): StatusItem => ({ text, waiting: 'you', source: 'core', ...(href ? { href } : {}) });
const brief = item('The Brief is ready: read it, and approve it to start the work', 'workspaces/w1/brief');
const review = item('Changes on “Login screen” are ready for your review', 'pr/c1');
const question = item('kusic PM asks you: How is it shipped today? (and 2 more)', 'workspaces/w1/chat/p1');
const kickoff = item('Kickoff: answer kusic PM in Chat; it writes the Brief from what you say', 'workspaces/w1/chat');
const stuck = item('2 cards are stuck on the Board', 'workspaces/w1/board.board');
const permission = item('Dev asks your permission: Running npm install', 'agents/s1');
const spec = item('The tech spec “Bookings” waits for your approval; plans start from it', 'p/techspec/spec/s1');

describe('the Overview’s next step', () => {
  it('is the Brief first, then reviews, permissions, answers (a particular question before Chat in general), decisions, stuck cards', () => {
    assert.deepEqual(ranked([stuck, kickoff, question, permission, review, brief], 'w1'), [brief, review, permission, question, kickoff, stuck]);
    assert.deepEqual(ranked([review, spec], 'w1'), [spec, review], 'an approval comes before a review');
  });

  it('is named as an action, with what doing it unlocks', () => {
    assert.equal(stepOf(brief, 'w1', 'kusic PM').title, 'Read and approve the Brief');
    assert.match(stepOf(brief, 'w1', 'kusic PM').why, /lets kusic PM propose the team/);
    assert.equal(stepOf(review, 'w1', 'PM').title, 'Review the change: Login screen');
    assert.deepEqual(stepOf(question, 'w1', 'PM'), { title: 'Answer kusic PM', why: 'How is it shipped today? (and 2 more) kusic PM carries on when you answer.', button: 'Answer' });
    assert.equal(stepOf(kickoff, 'w1', 'kusic PM').title, 'Answer kusic PM');
    assert.equal(stepOf(spec, 'w1', 'PM').title, 'Read and approve “Bookings”');
    assert.equal(stepOf(permission, 'w1', 'PM').title, 'Allow or refuse a step');
  });

  it('leaves the rest grouped under what the user does with them', () => {
    assert.deepEqual(grouped([stuck, question, kickoff, review]).map(([v, l]) => [v, l.length]), [['Review', 1], ['Answer', 2], ['Unblock', 1]]);
  });
});

describe('the health mark', () => {
  const now = Date.parse('2026-12-04T12:00:00Z');
  const base = { ws: 'w1', working: 0, recent: 0, lastAt: null, now };
  it('waits on you for the Brief, or for anything once under way; a new project otherwise has just started', () => {
    assert.equal(healthOf({ ...base, phase: 'discovery', you: [brief] }).label, 'Waiting on you');
    assert.equal(healthOf({ ...base, phase: 'kickoff', you: [kickoff] }).label, 'Just started');
    assert.equal(healthOf({ ...base, phase: 'active', you: [review], working: 2 }).label, 'Waiting on you');
  });
  it('is on track while work goes on or ended today, and quiet otherwise', () => {
    assert.equal(healthOf({ ...base, phase: 'active', you: [], working: 1 }).label, 'On track');
    assert.equal(healthOf({ ...base, phase: 'active', you: [], recent: 1 }).label, 'On track');
    assert.equal(healthOf({ ...base, phase: 'active', you: [], lastAt: '2026-11-21T10:00:00Z' }).label, 'Quiet for 13 days');
    assert.equal(healthOf({ ...base, phase: 'active', you: [], lastAt: '2026-12-04T08:00:00Z' }).label, 'Quiet today');
    assert.equal(healthOf({ ...base, phase: 'active', you: [] }).label, 'Nothing has happened yet');
  });
});

describe('the starter list', () => {
  it('marks the first step not done as current, and leaves out a package’s step while it is off', () => {
    const steps = starterSteps({ brief: true, team: false, spec: null, card: false });
    assert.deepEqual(steps.map((s) => [s.label, s.done, s.current]), [
      ['The Brief is approved', true, false],
      ['The team is added', false, true],
      ['The first card is done', false, false],
    ]);
  });
});
