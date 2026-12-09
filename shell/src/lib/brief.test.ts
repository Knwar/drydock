import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';
import { changedSince, markOf, parseBrief, questionsOf } from './brief';

const BRIEF = `# Pikachat

A chat app for small teams.

## What it is
A chat app.

## Scope
- Channels
- Direct messages

## Out of scope
- Video calls

## Open questions
1. Which sign-in?
2. Self-hosted or cloud?

\`\`\`
## not a heading
\`\`\`
`;

describe('the Brief, read as its parts', () => {
  it('a single top heading is the title; sections are the ## headings; fenced text stays text', () => {
    const p = parseBrief(BRIEF);
    assert.equal(p.title, 'Pikachat');
    assert.equal(p.intro, 'A chat app for small teams.');
    assert.deepEqual(p.sections.map((s) => [s.heading, s.kind]), [['What it is', 'plain'], ['Scope', 'scope'], ['Out of scope', 'out'], ['Open questions', 'questions']]);
    assert.match(p.sections[3].body, /## not a heading/);
  });

  it('a Brief with no title, or with # sections, still splits', () => {
    assert.deepEqual(parseBrief('# A\nx\n# B\ny').sections.map((s) => s.heading), ['A', 'B']);
    const flat = parseBrief('Just text, no headings.');
    assert.deepEqual([flat.title, flat.intro, flat.sections.length], [null, 'Just text, no headings.', 0]);
  });

  it('open questions are its list items, or its paragraphs', () => {
    assert.deepEqual(questionsOf('1. Which sign-in?\n2. Self-hosted or cloud?\n\n## not a heading'), ['Which sign-in?', 'Self-hosted or cloud?']);
    assert.deepEqual(questionsOf('Who decides?\n\nWhat is the budget?'), ['Who decides?', 'What is the budget?']);
  });

  it('what changed since the user last read it: new and changed sections, nothing on a first reading', () => {
    const before = parseBrief(BRIEF);
    const mark = markOf(before);
    assert.equal(changedSince(before, null).size, 0);
    assert.equal(changedSince(before, mark).size, 0);
    const after = parseBrief(BRIEF.replace('- Video calls', '- Video calls\n- Bots').replace('## Open questions', '## Risks\nNone yet.\n\n## Open questions'));
    assert.deepEqual([...changedSince(after, mark)], [['Out of scope', 'changed'], ['Risks', 'new']]);
  });
});
