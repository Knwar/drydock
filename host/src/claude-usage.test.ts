import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';
import { windowsOf } from './claude-usage.js';

describe('Claude plan usage', () => {
  it('shows the session and weekly windows, then per-model weeks, skipping empty ones', () => {
    const w = windowsOf({
      subscription_type: 'max',
      rate_limits_available: true,
      rate_limits: {
        five_hour: { utilization: 5, resets_at: '2026-11-03T08:39:59Z' },
        seven_day: { utilization: 1, resets_at: '2026-11-10T02:59:59Z' },
        seven_day_opus: null,
        seven_day_sonnet: { utilization: null, resets_at: null },
        model_scoped: [{ display_name: 'Fable', utilization: 12, resets_at: '2026-11-10T02:59:59Z' }],
      },
    });
    assert.deepEqual(w, [
      { label: '5-hour session', usedPercent: 5, resetsAt: '2026-11-03T08:39:59Z' },
      { label: 'Weekly, all models', usedPercent: 1, resetsAt: '2026-11-10T02:59:59Z' },
      { label: 'Weekly, Fable', usedPercent: 12, resetsAt: '2026-11-10T02:59:59Z' },
    ]);
  });

  it('an API-key sign-in has no plan windows', () => {
    assert.deepEqual(windowsOf({ subscription_type: null, rate_limits_available: false, rate_limits: null }), []);
  });
});
