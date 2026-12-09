// Drydock's own words to its user, held to the same check agents' plain messages
// are (docs/plain-language-plan.md, R3): the buttons on Home and the phone, the
// overview's next steps, a permission's answers and the line it leaves in chat.
import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';
import { plainProblems, type StatusItem } from '@drydock/sdk';
import { gateOf } from './home';
import { stepOf } from './overview';
import { optionLabel, recordOf } from './permissions';

const you = (text: string, href?: string): StatusItem => ({ text, waiting: 'you', source: 'core', ...(href ? { href } : {}) });
const ITEMS = [
  you('The Brief is ready: read it', 'workspaces/w1/brief'),
  you('Changes on “Login” are ready for your review', 'pr/c1'),
  you('The tech spec “Bookings” waits for your approval', 'p/techspec/spec/s1'),
  you('Dev asks your permission to run a command', 'agents/s1'),
  you('3 cards are stuck on the Board'),
  you('Ann asks you: How is it shipped?', 'workspaces/w1/chat/p1'),
  you('Builder asks to connect to dl.google.com', 'workspaces/w1/chat/p2'),
  you('2 proposed team members wait for you to add or turn down'),
  you('A proposed vertical, iOS app, waits for you'),
  you('Choose how agents’ changes are tested'),
  you('Agents want to remember 3 things'),
  you('Something else'),
];

const plain = (s: string) => assert.deepEqual(plainProblems(s), [], s);

describe('Drydock’s own words', () => {
  it('the buttons that act on what waits on you', () => {
    for (const i of ITEMS) plain(gateOf(i, 'w1', 'Ann'));
  });

  it('the overview’s next step and why', () => {
    for (const i of ITEMS) {
      const s = stepOf(i, 'w1', 'Ann');
      plain(s.button);
      plain(s.why.replace(i.text, ''));
    }
  });

  it('a permission’s answers, and the line it leaves', () => {
    for (const o of [
      { optionId: 'allow-once', name: 'Yes', kind: 'allow_once' },
      { optionId: 'allow-with-updates', name: "Yes, and don't ask again for git:* commands", kind: 'allow_always' },
      { optionId: 'exit-plan-bypass', name: 'Yes, and bypass permissions', kind: 'allow_always' },
      { optionId: 'exit-plan-auto', name: 'Yes, and use auto mode', kind: 'allow_always' },
      { optionId: 'reject', name: 'No', kind: 'reject_once' },
    ]) plain(optionLabel(o));
    const asked = { request: 'r1', title: 'mcp__drydock__delegate' };
    const at = '2026-12-08T09:00:00Z';
    for (const r of [recordOf(asked, 'Dev', true), recordOf(asked, 'Dev', false), recordOf({ ...asked, answer: { optionId: 'a', name: 'Yes', kind: 'allow_always', by: 'you', at } }, 'Dev', false), recordOf({ ...asked, answer: { optionId: null, name: null, kind: null, by: 'stopped', at } }, 'Dev', false)]) plain(r.text);
  });
});
