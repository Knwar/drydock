import { strict as assert } from 'node:assert';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { CollectionSchema } from '@drydock/sdk';
import { locate, newId, noteIdFromTitle, parseEntity, ParseError, serialize, validate, writeAtomic } from './files.js';

const tasks = CollectionSchema.parse({
  name: 'tasks',
  fields: {
    title: { type: 'text', required: true },
    points: { type: 'number' },
    due: { type: 'date' },
    status: { type: 'select', options: ['todo', 'done'] },
    project: { type: 'relation', collection: 'projects' },
    blockedBy: { type: 'relation', collection: 'tasks', multiple: true },
    urgent: { type: 'boolean' },
  },
});

describe('entity files', () => {
  it('locates entities by path, and nothing else', () => {
    assert.deepEqual(locate('notes/Meeting notes.md'), { collection: 'notes', id: 'Meeting notes' });
    assert.deepEqual(locate('boards/ideas.json'), { collection: 'boards', id: 'ideas' });
    assert.deepEqual(locate('collections/tasks/a1.json'), { collection: 'tasks', id: 'a1' });
    assert.deepEqual(locate('notes/Projects/Drydock/Plan.md'), { collection: 'notes', id: 'Projects/Drydock/Plan' }, 'notes may sit in folders');
    for (const p of ['collections/tasks/schema.json', 'collections/_archived/kanban/a.json', 'notes/.obsidian/x.md', 'notes/.trash/x.md', 'notes/.x.tmp', 'notes/a.txt', 'collections/notes/a.json', 'workspace.yaml', 'collections/Tasks/a.json', 'collections/tasks/sub/a.json'])
      assert.equal(locate(p), null, p);
  });

  it('parses a note: frontmatter, body, wiki-links', () => {
    const e = parseEntity('notes/plan.md', Buffer.from('---\ntags: [a]\n---\nSee [[Roadmap]], [[Roadmap|again]] and [[Ideas#top]].\n'), 1000.4, null);
    assert.deepEqual(e.props, { tags: ['a'] });
    assert.equal(e.body, 'See [[Roadmap]], [[Roadmap|again]] and [[Ideas#top]].\n');
    assert.deepEqual(e.links.filter((l) => l.kind === 'wiki').map((l) => l.target), ['notes/Roadmap', 'notes/Ideas']);
    assert.deepEqual(e.links.filter((l) => l.kind === 'tag').map((l) => l.target), ['tags/a'], 'frontmatter tags');
    assert.equal(e.type, 'note');
    assert.equal(e.updatedAt, 1000);
    assert.equal(parseEntity('notes/x.md', Buffer.from('no frontmatter'), 0, null).body, 'no frontmatter');
    assert.throws(() => parseEntity('notes/x.md', Buffer.from('---\n[bad\n---\n'), 0, null), ParseError);
  });

  it('parses a record and its relation links', () => {
    const e = parseEntity('collections/tasks/t1.json', Buffer.from(JSON.stringify({ title: 'x', project: 'p1', blockedBy: ['t2', 't3'] })), 0, tasks);
    assert.deepEqual(e.links.map((l) => [l.field, l.target]), [['project', 'projects/p1'], ['blockedBy', 'tasks/t2'], ['blockedBy', 'tasks/t3']]);
    assert.equal(e.body, null);
    assert.throws(() => parseEntity('collections/tasks/t1.json', Buffer.from('[1]'), 0, tasks), /JSON object/);
    assert.throws(() => parseEntity('collections/tasks/t1.json', Buffer.from('{'), 0, tasks), /valid JSON/);
  });

  it('serializes back to what parses to the same thing', () => {
    const note = serialize('notes', { tags: ['a'] }, 'Hello\n');
    assert.deepEqual(parseEntity('notes/n.md', Buffer.from(note), 0, null).props, { tags: ['a'] });
    assert.equal(serialize('notes', {}, 'Just text'), 'Just text', 'no empty frontmatter');
    assert.equal(serialize('tasks', { a: 1 }, null), '{\n  "a": 1\n}\n');
  });

  it('validates props against the schema', () => {
    assert.deepEqual(validate({ title: 'x', points: 3, due: '2026-10-28', status: 'todo', blockedBy: ['a'], urgent: true, extra: 'allowed' }, tasks), []);
    const errors = validate({ points: 'three', due: '28/10/2026', status: 'maybe', blockedBy: 'a', urgent: 'yes' }, tasks);
    assert.deepEqual(errors, ['title is required', 'points must be a number', 'due must be a date (YYYY-MM-DD or ISO 8601)', 'status must be one of: todo, done', 'blockedBy must be a list', 'urgent must be true or false']);
  });

  it('writes atomically and leaves no temp file behind', () => {
    const dir = mkdtempSync(join(tmpdir(), 'drydock-files-'));
    try {
      writeAtomic(join(dir, 'a', 'b.json'), '{}');
      assert.equal(readFileSync(join(dir, 'a', 'b.json'), 'utf8'), '{}');
      assert.deepEqual(readdirSync(join(dir, 'a')), ['b.json']);
      assert.ok(!existsSync(join(dir, 'a', '.tmp')));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('makes ids: time-ordered for records, from the title for notes', () => {
    assert.ok(newId(1000) < newId(2000));
    assert.equal(noteIdFromTitle('What: next? / plan'), 'What next plan');
    assert.equal(noteIdFromTitle('Café & Q&A'), 'Café & Q&A', 'any character a file name can hold');
    assert.equal(noteIdFromTitle('???'), 'Untitled');
  });

  it('reads tags the way Obsidian does', () => {
    const e = parseEntity('notes/t.md', Buffer.from('---\ntags: [Work, "#idea"]\n---\nShip #drydock/v1 today. Not #123, not a#b, not `#code`.\n```\n#nope\n```\n(#Later)'), 0, null);
    assert.deepEqual(e.links.filter((l) => l.kind === 'tag').map((l) => l.target).sort(), ['tags/drydock/v1', 'tags/idea', 'tags/later', 'tags/work']);
  });
});
