import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';
import type { StatusItem, WaitingPermission } from '@drydock/sdk';
import { clip, explained, fullOf, isDangerous, riskOf, isLong, optionLabel, ordered, phraseOf, pillOf, recordOf, requestFor, shownWhole, titleWith, whatOf, whereOf, type ApprovalData } from './permissions';

const options = [
  { optionId: 'allow', name: 'Allow', kind: 'allow_once' },
  { optionId: 'always', name: 'Always allow', kind: 'allow_always' },
  { optionId: 'reject', name: 'Reject', kind: 'reject_once' },
];
const req = (id: string, at: string, more: Partial<WaitingPermission> = {}): WaitingPermission => ({ id, title: 'npm install', detail: 'npm install', options, guard: null, session: 's1', agent: 'Dev', kind: 'execute', at, workspace: 'w1', project: 'Garage', on: null, ...more });

describe('which permissions the tray shows', () => {
  it('oldest first; asked at the same moment, in the daemon’s order', () => {
    const a = req('a', '2026-12-04T10:00:02Z');
    const b = req('b', '2026-12-04T10:00:01Z');
    const c = req('c', '2026-12-04T10:00:02Z');
    assert.deepEqual(ordered([a, b, c]).map((p) => p.id), ['b', 'a', 'c']);
  });

  it('a Home or Overview item opens the oldest request of the run it names', () => {
    const list = [req('late', '2026-12-04T10:05:00Z'), req('early', '2026-12-04T10:00:00Z'), req('other', '2026-12-04T09:00:00Z', { session: 's2' })];
    const item: StatusItem = { text: 'Dev asks your permission: npm install', waiting: 'you', href: 'agents/s1', source: 'core' };
    assert.equal(requestFor(item, list)?.id, 'early');
    assert.equal(requestFor({ ...item, href: 'agents/gone' }, list), null, 'answered meanwhile');
    assert.equal(requestFor({ ...item, text: 'Changes on “Login” are ready for your review', href: 'pr/c1' }, list), null, 'not a permission');
  });
});

describe('what a request says', () => {
  it('names Drydock’s own tools by what they do, and another server’s tools with where they come from', () => {
    assert.equal(whatOf({ title: 'mcp__drydock__delegate' }), 'hand work to another agent');
    assert.equal(whatOf({ title: 'mcp__drydock__board_move' }), 'use one of Drydock’s tools (board move)');
    assert.equal(whatOf({ title: 'mcp.drydock.write_note' }), 'use one of Drydock’s tools (write note)');
    assert.equal(whatOf({ title: 'mcp__github__create_issue' }), 'use “create issue”, a tool from github (outside Drydock)');
    assert.equal(whatOf({ title: 'npm install', kind: 'execute' }), 'run a command');
    assert.equal(whatOf({ title: 'Edit plan.md', kind: 'edit' }), 'change a file');
    assert.equal(whatOf({ title: 'Something' }), 'take its next step', 'a post from before kinds were kept');
  });

  it('says where it is asked', () => {
    assert.equal(whereOf({ project: 'Garage', on: null }), 'in Garage');
    assert.equal(whereOf({ project: 'Garage', on: 'Bookings' }), 'on “Bookings” in Garage');
    assert.equal(whereOf({ project: null, on: null }), 'outside any project');
  });

  it('shows the exact thing asked: the command or the tool’s input, else its title', () => {
    assert.equal(fullOf({ title: '`ls`', detail: 'ls -la' }), 'ls -la');
    assert.equal(fullOf({ title: 'mcp__drydock__delegate', detail: null }), 'mcp__drydock__delegate');
  });

  it('cuts a long command, with the whole of it a click away; a dangerous one is always shown whole', () => {
    const long = `python3 -c "${'x'.repeat(300)}"`;
    assert.ok(isLong(long));
    assert.ok(isLong('a\nb\nc\nd'), 'more than three lines');
    assert.ok(!isLong('npm install'));
    assert.equal(clip('abcdefghij', 6), 'abcd …');
    assert.equal(shownWhole({ title: long, detail: long }, false), false);
    assert.equal(shownWhole({ title: long, detail: long }, true), true);
    assert.equal(shownWhole({ title: 'npm install' }, false), true, 'a short one needs no expanding');
    const risky = { title: long, detail: long, guard: 'it deletes outside the agent’s folder' };
    assert.ok(isDangerous(risky));
    assert.ok(!isDangerous({ guard: null }));
    assert.equal(shownWhole(risky, false), true);
  });
});

describe('the tab and the pill', () => {
  it('prefixes the title with the count while any wait, and restores it after', () => {
    assert.equal(titleWith(2, 'Drydock'), '(2) Drydock');
    assert.equal(titleWith(3, '(2) Drydock'), '(3) Drydock');
    assert.equal(titleWith(0, '(3) Drydock'), 'Drydock');
    assert.equal(titleWith(0, 'Drydock'), 'Drydock');
  });

  it('says how many wait', () => {
    assert.equal(pillOf(1), '1 permission waiting');
    assert.equal(pillOf(3), '3 permissions waiting');
  });
});

describe('what the chat keeps', () => {
  const asked: ApprovalData = { request: 'r1', title: 'python3 build.py --all', detail: 'python3 build.py --all', options, kind: 'execute' };
  const at = '2026-12-04T10:00:00Z';
  it('waiting: a line pointing to the tray', () => {
    assert.deepEqual(recordOf(asked, 'Architect', true), { state: 'waiting', text: 'Architect asks your permission to run python3 build.py --all', at: null });
  });
  it('decided: who decided what, and when', () => {
    assert.deepEqual(recordOf({ ...asked, answer: { optionId: 'allow', name: 'Allow', kind: 'allow_once', by: 'you', at } }, 'Architect', false), { state: 'allowed', text: 'You allowed Architect to run python3 build.py --all', at });
    assert.equal(recordOf({ ...asked, answer: { optionId: 'always', name: 'Always allow', kind: 'allow_always', by: 'you', at } }, 'Architect', false).text, 'You allowed Architect to run python3 build.py --all, always, in this project');
    assert.deepEqual(recordOf({ ...asked, answer: { optionId: 'reject', name: 'Reject', kind: 'reject_once', by: 'you', at } }, 'Architect', false), { state: 'refused', text: 'You refused to let Architect run python3 build.py --all', at });
    assert.equal(recordOf({ ...asked, answer: { optionId: null, name: null, kind: null, by: 'you', at } }, 'Architect', false).state, 'refused');
  });
  it('the run ended first; or an old post with nothing recorded', () => {
    assert.equal(recordOf({ ...asked, answer: { optionId: null, name: null, kind: null, by: 'stopped', at } }, 'Architect', false).text, 'Architect asked to run python3 build.py --all; it stopped working before you answered');
    assert.equal(recordOf({ request: 'r0', title: 'Edit plan.md' }, 'Dev', false).text, 'Dev asked to take its next step (Edit plan.md); it no longer needs an answer');
  });
  it('words a long command short, and tools by what they do', () => {
    assert.equal(phraseOf({ title: 'x', detail: `rm -r ${'d/'.repeat(60)}`, kind: 'execute' }), `run rm -r ${'d/'.repeat(26)} …`);
    assert.equal(phraseOf({ title: 'mcp__drydock__delegate', detail: 'agent: Quill', kind: 'other' }), 'hand work to another agent');
    assert.equal(phraseOf({ title: 'Edit plan.md', detail: 'file_path: plan.md', kind: 'edit' }), 'change a file (Edit plan.md)');
  });
});

describe('the answers to a permission, in Drydock’s words', () => {
  it('says what each does and for how long, never the engine’s “bypass permissions”', () => {
    const o = (optionId: string, name: string, kind: string) => optionLabel({ optionId, name, kind });
    assert.equal(o('allow-once', 'Yes', 'allow_once'), 'Allow');
    assert.equal(o('reject', 'No', 'reject_once'), 'Refuse');
    assert.equal(o('allow-with-updates', "Yes, and don't ask again for npm:* commands", 'allow_always'), 'Always allow npm commands in this project');
    assert.equal(o('allow-with-updates', "Yes, and don't ask again for docs.flutter.dev", 'allow_always'), 'Always allow docs.flutter.dev in this project');
    assert.equal(o('exit-plan-bypass', 'Yes, and bypass permissions', 'allow_always'), 'Start building without asking me anything');
    assert.equal(o('exit-plan-auto', 'Yes, and use auto mode', 'allow_always'), 'Start building: ask me only when it is risky');
    assert.equal(o('exit-plan-clear-auto', 'Yes, clear context (40% used) and use auto mode', 'allow_always'), 'Start fresh from the plan, without asking me');
    assert.equal(o('reject', 'No, keep planning', 'reject_once'), 'Keep planning');
  });
});

describe('in everyday words', () => {
  const push = { title: 'git push origin feat/x', detail: 'git push origin feat/x', kind: 'execute', guard: 'it publishes to the remote', plain: { says: 'Send the draft saving work to GitHub', risk: 'Others can see it.', checked: true } };
  it('says what it does in the safety check’s words, not the command', () => {
    assert.equal(whatOf(push), 'send the draft saving work to GitHub');
    assert.equal(phraseOf(push), 'send the draft saving work to GitHub');
    assert.equal(riskOf(push), 'Others can see it.');
  });
  it('an explained command opens on request; an unexplained dangerous one is shown whole', () => {
    assert.ok(explained(push));
    assert.equal(shownWhole({ ...push, detail: 'x'.repeat(400) }, false), false);
    assert.equal(shownWhole({ ...push, detail: 'x'.repeat(400), plain: null }, false), true);
  });
});
