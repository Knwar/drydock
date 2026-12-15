import { strict as assert } from 'node:assert';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { callsIn, Meter, WINDOW_MS, weightOf, windowOf } from './budget.js';

const line = (at: number, id: string, usage: Record<string, number>, part = 'text') =>
  JSON.stringify({ type: 'assistant', timestamp: new Date(at).toISOString(), requestId: `r-${id}`, message: { id, content: [{ type: part }], usage } });

describe('usage measured from transcripts', () => {
  it('weighs a call by what it costs', () => {
    assert.equal(weightOf({ input_tokens: 10, cache_creation_input_tokens: 100, cache_read_input_tokens: 1000, output_tokens: 20 }), 10 + 125 + 100 + 100);
  });

  it('counts a response written as several lines once', () => {
    const u = { output_tokens: 10 };
    const text = [line(1000, 'a', u, 'thinking'), line(1000, 'a', u, 'tool_use'), line(2000, 'b', u), '{"type":"user"}', 'not json'].join('\n');
    assert.deepEqual(callsIn(text).map((c) => c.weight), [50, 50]);
  });

  it('finds the window now: it opens with the first call after the last one closed', () => {
    const h = 3_600_000;
    const now = 10 * h;
    // a window from 2h to 7h (closed), then one opened at 8h: only that one counts
    const calls = [{ at: 2 * h, weight: 5 }, { at: 6 * h, weight: 5 }, { at: 8 * h, weight: 7 }, { at: 9 * h, weight: 3 }];
    assert.deepEqual(windowOf(calls, now), { used: 10, resetsAt: new Date(8 * h + WINDOW_MS).toISOString() });
    assert.deepEqual(windowOf([{ at: 2 * h, weight: 5 }], now), { used: 0, resetsAt: null });
  });

  it('reads every transcript under its folders, subagents included, and sees a file grow', () => {
    const root = mkdtempSync(join(tmpdir(), 'meter-'));
    try {
      const now = Date.now();
      mkdirSync(join(root, 'proj', 'sess', 'subagents'), { recursive: true });
      const f = join(root, 'proj', 'a.jsonl');
      writeFileSync(f, line(now - 60_000, 'a', { output_tokens: 100 }));
      writeFileSync(join(root, 'proj', 'sess', 'subagents', 'b.jsonl'), line(now - 30_000, 'b', { input_tokens: 40 }));
      const m = new Meter([root, join(root, 'missing')]);
      assert.equal(m.measure(now).used, 540);
      writeFileSync(f, [line(now - 60_000, 'a', { output_tokens: 100 }), line(now - 10_000, 'c', { output_tokens: 1 })].join('\n'));
      assert.equal(m.measure(now).used, 545);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
