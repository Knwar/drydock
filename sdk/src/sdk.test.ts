import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';
import { parse } from 'yaml';
import { entityPath, EntityId, hookCatalog, HOOK_POINTS, Manifest, METHODS, typeOf } from './index.js';

describe('protocol', () => {
  it('the catalog has the 23 points (the 22 of the plan, with the 5 of workspaces and changeset.approve.before, and workspace.brief.after), each with a JSON Schema payload', () => {
    const cat = hookCatalog();
    assert.equal(cat.length, 23);
    for (const h of cat) {
      assert.equal(typeof h.payload, 'object', h.point);
      if (h.point.endsWith('.before') || h.point === 'agent.select') assert.equal(h.kind, 'filter', h.point);
      if (h.point.endsWith('.after')) assert.equal(h.kind, 'event', h.point);
      if (h.point.endsWith('.stream')) assert.equal(h.kind, 'stream', h.point);
    }
    assert.ok('entity.save.before' in HOOK_POINTS);
  });

  it('every method has an access level and params a missing value satisfies or rejects cleanly', () => {
    for (const [name, spec] of Object.entries(METHODS)) {
      assert.ok(['public', 'granted', 'owner'].includes(spec.access), name);
      spec.params.safeParse(undefined);
    }
  });

  it('parses the example manifest from the plan', () => {
    const m = Manifest.parse(
      parse(`
name: kanban
version: 1.2.0
hostApi: ">=0.3 <1"
trust: local
collections:
  - schema/tasks.json
views:
  - id: board
    kind: catalog
    source: ui/board.json
hooks:
  - point: entity.save.before
    priority: 10
    timeout_ms: 300
  - point: agent.run.after
tools:
  - name: kanban.move_card
    schema: tools/move_card.json
capabilities:
  collections: { read: [tasks, projects], write: [tasks] }
  network: none
  connectors: []
  spawnAgents: false
activation:
  - onHook: entity.save.before
  - onView: board
`),
    );
    assert.equal(m.main, 'src/index.ts');
    assert.equal(m.hooks[1].priority, 100, 'default priority');
    assert.deepEqual(m.ui, [], 'no contributions unless declared');
    assert.equal(Manifest.safeParse({ ...m, hooks: [{ point: 'x', timeout_ms: 5000 }] }).success, false, 'filters cap at 2 s');
    assert.equal(Manifest.safeParse({ ...m, tools: [{ name: 'move_card' }] }).success, false, 'tools are namespaced');
    const tab = { slot: 'workspace.tabs', id: 'roadmap', label: 'Roadmap', view: { kind: 'iframe', source: 'ui/r.html' } };
    assert.equal(Manifest.parse({ ...m, ui: [{ ...tab, place: 'board' }] }).ui[0].place, 'board', 'a workspace page may name the place it belongs to');
    assert.equal(Manifest.safeParse({ ...m, ui: [{ ...tab, place: 'sidebar' }] }).success, false, 'only board, docs or code');
  });

  it('ids are file name stems and map to paths', () => {
    for (const ok of ['fix-login', 'Meeting notes 2026', '01J8ZQ', 'Projects/Plan', 'Café & Q&A']) assert.ok(EntityId.safeParse(ok).success, ok);
    for (const bad of ['../x', 'a//b', '.hidden', 'x.', '', 'a/.git/b', 'Ideas#top', 'a|b', '[[x]]']) assert.equal(EntityId.safeParse(bad).success, false, bad);
    assert.equal(entityPath('notes', 'a'), 'notes/a.md');
    assert.equal(entityPath('tasks', 'a'), 'collections/tasks/a.json');
    assert.equal(typeOf('tasks'), 'record');
  });
});
