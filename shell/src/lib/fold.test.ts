import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';
import type { Attention, Post } from '@drydock/sdk';
import { foldPosts, workOf } from './fold';

let n = 0;
const post = (attention: Attention, o: Partial<Post> = {}): Post => ({ id: `p${++n}`, scope: 'workspaces/w1', author: 'agent:pm', authorName: 'Ann', kind: 'text', text: 'Hello', summary: null, card: null, follows: null, session: null, attention, detail: null, took: null, steps: null, at: `2026-12-08T09:${String(n).padStart(2, '0')}:00Z`, ...o });

describe('a readable conversation', () => {
  it('keeps what needs you and what you talk about open, and folds a stretch of updates into one line', () => {
    const you = post('conversation', { author: 'user', authorName: 'You', text: 'Fix the iPhone build' });
    const answer = post('conversation', { text: 'On it.' });
    const ups = [post('update', { kind: 'line', text: 'Builder started' }), post('update', { authorName: 'Builder', text: 'Packages resolved\n\nAll 142 fit.' }), post('update', { authorName: 'Dev', kind: 'line', text: '12 of 18 tests pass' })];
    const ask = post('needs-you', { kind: 'card', summary: 'Builder asks to reach dl.google.com', card: { package: null, kind: 'access', data: {} } });
    const out = foldPosts([you, answer, ...ups, ask], 'readable');
    assert.deepEqual(out.map((e) => (e.kind === 'post' ? e.post.id : `fold:${e.posts.length}`)), [you.id, answer.id, 'fold:3', ask.id]);
    const fold = out[2] as Extract<(typeof out)[number], { kind: 'fold' }>;
    assert.equal(fold.label, '3 updates from Ann, Builder and 1 more · nothing for you');
    assert.equal(fold.from, ups[0].at);
    assert.equal(fold.to, ups[2].at);
  });

  it('leaves one short update as it is, folds one long one to its first line, and something to read later to its own line', () => {
    const line = post('update', { kind: 'line', text: 'Tests pass' });
    const long = post('update', { authorName: 'Builder', text: '## Build\n\nIt built in **2 minutes**.' });
    const fyi = post('fyi', { kind: 'card', summary: 'Push notifications plan drafted', card: { package: null, kind: 'text', data: {} } });
    const out = foldPosts([line, post('conversation'), long, fyi], 'readable');
    assert.equal(out[0].kind, 'post');
    assert.deepEqual(out[2].kind === 'fold' && [out[2].label, out[2].fyi], ['Builder: Build', false]);
    assert.deepEqual(out[3].kind === 'fold' && [out[3].label, out[3].fyi], ['Push notifications plan drafted · read when you like', true]);
  });

  it('keeps only the newest card for a record open: earlier rounds of a spec, answered or re-asked questions, and reports fold', () => {
    const spec = (v: number) => post('needs-you', { kind: 'card', summary: `Spec v${v}`, card: { package: 'techspec', kind: 'spec', data: { spec: 's1' } } });
    const q = (status: string) => post('needs-you', { kind: 'card', summary: 'Ann asks you', card: { package: null, kind: 'question', data: { status } } });
    const [v1, answered, report, v2, older, newer] = [spec(1), q('answered'), post('needs-you', { kind: 'card', summary: 'Done', card: { package: null, kind: 'report', data: {} } }), spec(2), q('open'), q('open')];
    report.attention = 'update';
    const out = foldPosts([v1, answered, report, v2, older, newer], 'readable');
    assert.deepEqual(out.map((e) => (e.kind === 'post' ? e.post.id : `fold:${e.posts.length}`)), ['fold:3', v2.id, 'fold:1', newer.id]);
  });

  it('reads posts from before attention was kept: your words, decision cards and answers to you open, the rest folds', () => {
    const none = undefined as unknown as Attention;
    const you = post(none, { author: 'user', authorName: 'You' });
    const answer = post(none);
    const later = post(none);
    const card = post(none, { kind: 'card', summary: 'Plan', card: { package: 'plan', kind: 'plan', data: { plan: 'p1' } } });
    const out = foldPosts([you, answer, later, card], 'readable');
    assert.deepEqual(out.map((e) => (e.kind === 'post' ? e.post.id : `fold:${e.posts.length}`)), [you.id, answer.id, 'fold:1', card.id]);
  });

  it('shows everything open, or only what needs you', () => {
    const all = [post('update'), post('fyi'), post('needs-you'), post('conversation')];
    assert.equal(foldPosts(all, 'everything').every((e) => e.kind === 'post'), true);
    assert.deepEqual(foldPosts(all, 'needs-you').map((e) => e.kind === 'post' && e.post.id), [all[2].id]);
  });

  it('says how an answer was worked out', () => {
    assert.equal(workOf(post('conversation', { took: 14, steps: 5 })), 'Worked for 14 seconds · 5 steps');
    assert.equal(workOf(post('conversation', { took: 130, steps: 1 })), 'Worked for 2 minutes · 1 step');
    assert.equal(workOf(post('conversation')), null);
  });
});
