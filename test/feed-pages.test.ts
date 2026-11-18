// A long conversation loads in pages: its last posts first, older pages
// before a post, and everything from a post on (what the chat follows once
// older pages are in). A cursor that is gone reads as none.
import { strict as assert } from 'node:assert';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import type { Post } from '@drydock/sdk';
import { Sandbox, type Proc } from './helpers.js';

const box = new Sandbox();
let d: Proc;
const scope = 'home';
const page = async (params: Record<string, unknown>) => ((await d.client.call('home.feed', { scope, ...params })) as Post[]).map((p) => p.text);

before(async () => {
  // posts are Drydock's to write: put them in the library's files, which it reads when it starts
  d = await box.start();
  await d.stop();
  const dir = join(box.library, 'collections', 'posts');
  mkdirSync(dir, { recursive: true });
  const t0 = Date.parse('2026-11-01T00:00:00Z');
  for (let i = 0; i < 12; i++) writeFileSync(join(dir, `0mpage${String(i).padStart(2, '0')}.json`), JSON.stringify({ scope, author: 'user', authorName: 'You', kind: 'text', text: `m${i}`, at: new Date(t0 + i * 1000).toISOString() }));
  d = await box.start();
});
after(async () => {
  await d?.kill();
  box.cleanup();
});

describe('a conversation in pages', () => {
  it('the last page, then older pages before its first post, down to the start', async () => {
    assert.deepEqual(await page({ limit: 5 }), ['m7', 'm8', 'm9', 'm10', 'm11']);
    const ids = ((await d.client.call('home.feed', { scope, limit: 12 })) as Post[]).map((p) => p.id);
    assert.deepEqual(await page({ limit: 5, before: ids[7] }), ['m2', 'm3', 'm4', 'm5', 'm6']);
    assert.deepEqual(await page({ limit: 5, before: ids[2] }), ['m0', 'm1'], 'a short page: the start');
    assert.deepEqual(await page({ limit: 5, before: ids[0] }), []);
  });

  it('everything from a post on, whatever the limit; a cursor that is gone reads as none', async () => {
    const ids = ((await d.client.call('home.feed', { scope, limit: 12 })) as Post[]).map((p) => p.id);
    assert.deepEqual(await page({ limit: 2, from: ids[3] }), ['m3', 'm4', 'm5', 'm6', 'm7', 'm8', 'm9', 'm10', 'm11']);
    assert.deepEqual(await page({ limit: 2, from: 'gone' }), ['m10', 'm11']);
    assert.deepEqual(await page({ limit: 2, before: 'gone' }), ['m10', 'm11']);
  });
});
