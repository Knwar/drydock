import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';
import type { Post } from '@drydock/sdk';
import { auditWords } from './word-audit.js';

const post = (author: string, attention: Post['attention'], text: string): Post => ({ id: text, scope: 'home', author, at: '2026-12-08T09:00:00Z', kind: 'text', text, attention } as Post);

describe('the word audit', () => {
  it('counts what is open and folded, and what agents say open that is not plain', () => {
    const a = auditWords([
      post('user', 'conversation', 'Merge the branch'),
      post('agent:pm', 'conversation', 'Merged the branch into the worktree.\n\n`git merge main`'),
      post('agent:pm', 'needs-you', 'Can I add the login screen next?'),
      post('agent:dev', 'update', 'Ran `npm test` in lib/app.dart'),
    ]);
    assert.deepEqual([a.posts, a.open, a.folded, a.agentOpen, a.failing], [4, 3, 1, 2, 1], 'the user’s own words and the folded update are not counted against agents');
    assert.deepEqual(a.top.map((t) => t.problem), ['“worktree”', '“branch”']);
    assert.equal(a.examples[0], 'Merged the branch into the worktree.');
  });
});
