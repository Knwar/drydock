// The editor must not change what a note says. Markdown in, Markdown out, the same.
import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';
import { MarkdownManager } from '@tiptap/markdown';
import { extensions } from './extensions.js';

const md = new MarkdownManager({ extensions: extensions() });
const roundTrip = (s: string) => md.serialize(md.parse(s)).trim();

const SAME = {
  headings: '# Title\n\n## Section\n\nSome text.',
  emphasis: 'Plain **bold** *italic* `code` ~~strike~~ and [a link](https://example.com).',
  bullets: '- one\n- two\n  - nested\n- three',
  ordered: '1. first\n2. second\n3. third',
  tasks: '- [ ] todo\n- [x] done',
  code: '```ts\nconst x: number = 1;\n```',
  quote: '> quoted line\n> second line',
  wiki: 'See [[Roadmap]], [[Ideas|my ideas]] and [[Plan#Goals]].',
  image: '![alt text](img.png)',
  rule: 'Above\n\n---\n\nBelow',
  hardbreak: 'line one  \nline two',
  paragraphs: 'First paragraph.\n\nSecond paragraph.',
};

describe('note editor: Markdown round trip', () => {
  for (const [name, text] of Object.entries(SAME)) it(name, () => assert.equal(roundTrip(text), text));

  it('tables keep their cells (padding may change)', () => {
    const out = roundTrip('| A | B |\n| --- | --- |\n| 1 | 2 |');
    assert.deepEqual(out.split('\n').map((l) => l.split('|').map((c) => c.trim())), [['', 'A', 'B', ''], ['', '---', '---', ''], ['', '1', '2', '']]);
  });
});
