import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';
import { codexPlan, codexWindows } from './codex-usage.js';

describe('Codex plan usage', () => {
  it('turns Codex’s limits into windows: the weekly one, then a model’s own', () => {
    const raw = {
      rateLimits: { limitId: 'codex', planType: 'prolite', primary: { usedPercent: 9, windowDurationMins: 10080, resetsAt: 1793927538 }, secondary: null },
      rateLimitsByLimitId: {
        codex: { limitId: 'codex', primary: { usedPercent: 9, windowDurationMins: 10080, resetsAt: 1793927538 } },
        spark: { limitId: 'spark', limitName: 'Spark', primary: { usedPercent: 30, windowDurationMins: 300, resetsAt: null } },
      },
    };
    assert.deepEqual(codexWindows(raw), [
      { label: '5-hour session, Spark', usedPercent: 30, resetsAt: null },
      { label: 'Weekly, all models', usedPercent: 9, resetsAt: new Date(1793927538 * 1000).toISOString() },
    ]);
    assert.equal(codexPlan(raw), 'pro lite');
  });

  it('a 5-hour and a weekly window on the main limit', () => {
    const w = codexWindows({ rateLimits: { primary: { usedPercent: 40, windowDurationMins: 300 }, secondary: { usedPercent: 12, windowDurationMins: 10080 } } });
    assert.deepEqual(w.map((x) => x.label), ['5-hour session', 'Weekly, all models']);
  });
});
