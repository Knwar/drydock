import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';
import type { Entity } from '@drydock/sdk';
import { kindOfRun, runsByDay } from './usage-view.js';

const run = (startedBy: string, title: string, startedAt: string, endedAt?: string): Entity => ({ id: Math.random().toString(36).slice(2), collection: 'sessions', props: { startedBy, title, startedAt, ...(endedAt ? { endedAt } : {}) }, createdAt: 0, updatedAt: 0 }) as unknown as Entity;

describe('agent runs by kind', () => {
  it('tells what each run was for', () => {
    assert.equal(kindOfRun(run('user', 'Discovery', '')), 'yours');
    assert.equal(kindOfRun(run('daemon', 'Safety check', '')), 'safety');
    assert.equal(kindOfRun(run('daemon', 'Itslink PM catches up', '')), 'woken');
    assert.equal(kindOfRun(run('agent:session:x', 'Do this card: login', '')), 'work');
    assert.equal(kindOfRun(run('daemon', 'techspec: A fresh reading of "X"', '')), 'specs');
    assert.equal(kindOfRun(run('daemon', 'Scoring what agents learned', '')), 'learning');
  });

  it('counts each day of the last days, newest first, with minutes', () => {
    const now = Date.parse('2026-12-11T15:00:00');
    const days = runsByDay([
      run('daemon', 'Safety check', '2026-12-11T10:00:00', '2026-12-11T10:01:00'),
      run('daemon', 'Safety check', '2026-12-11T11:00:00', '2026-12-11T11:01:00'),
      run('user', 'Hello', '2026-12-10T09:00:00', '2026-12-10T09:10:00'),
      run('user', 'Too old', '2026-11-01T09:00:00', '2026-11-01T09:10:00'),
    ], 3, now);
    assert.deepEqual(days.map((d) => d.date), ['2026-12-11', '2026-12-10', '2026-12-09']);
    assert.deepEqual(days[0], { date: '2026-12-11', total: 2, kinds: { safety: 2 }, minutes: 2 });
    assert.deepEqual(days[1].kinds, { yours: 1 });
    assert.equal(days[2].total, 0);
  });
});
