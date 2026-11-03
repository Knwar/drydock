// A ChatGPT plan's Codex usage, as Codex reports it. Drydock starts
// `codex app-server` (the protocol Codex's editor integrations use), says
// hello, and asks `account/rateLimits/read`; no prompt is sent. Codex reads the
// plan with its own sign-in. Every failure comes back as a reason.
import { spawn } from 'node:child_process';
import type { UsageWindow } from '@drydock/sdk';
import type { PlanUsage } from './claude-usage.js';

const TIMEOUT_MS = 20_000;

interface Window {
  usedPercent: number;
  windowDurationMins?: number | null;
  resetsAt?: number | null;
}
interface Snapshot {
  limitId?: string | null;
  limitName?: string | null;
  primary?: Window | null;
  secondary?: Window | null;
  planType?: string | null;
}
export interface RawCodexLimits {
  rateLimits?: Snapshot | null;
  rateLimitsByLimitId?: Record<string, Snapshot> | null;
}

const PLANS: Record<string, string> = { prolite: 'pro lite', promax: 'pro max', go: 'go', plus: 'plus', pro: 'pro', team: 'team', business: 'business', enterprise: 'enterprise', edu: 'edu', free: 'free' };

/** "5-hour session", "Weekly, all models", or the window's length. */
function labelOf(mins: number | null | undefined, name: string | null): string {
  const base = mins === 300 ? '5-hour session' : mins === 10080 ? 'Weekly' : mins ? (mins % 1440 === 0 ? `${mins / 1440}-day` : `${Math.round(mins / 60)}-hour`) : 'Limit';
  if (name) return `${base}, ${name}`;
  return base === 'Weekly' ? 'Weekly, all models' : base;
}

/** The windows to show: the main limit's, then any other limits' (a model's own, say). */
export function codexWindows(raw: RawCodexLimits): UsageWindow[] {
  const snaps = [raw.rateLimits, ...Object.values(raw.rateLimitsByLimitId ?? {}).filter((s) => s.limitId !== raw.rateLimits?.limitId)].filter((s): s is Snapshot => Boolean(s));
  const out: UsageWindow[] = [];
  for (const [i, s] of snaps.entries()) {
    for (const w of [s.primary, s.secondary]) {
      if (!w) continue;
      out.push({ label: labelOf(w.windowDurationMins, i === 0 ? null : (s.limitName ?? s.limitId ?? null)), usedPercent: w.usedPercent, resetsAt: w.resetsAt ? new Date(w.resetsAt * 1000).toISOString() : null });
    }
  }
  // the session window first, as Claude's are
  return out.sort((a, b) => Number(b.label.startsWith('5-hour')) - Number(a.label.startsWith('5-hour')));
}

export function codexPlan(raw: RawCodexLimits): string | null {
  const t = raw.rateLimits?.planType;
  return t ? (PLANS[t] ?? t) : null;
}

/** Ask Codex. `env` is the environment it runs with (no API key: the plan is what is asked about). */
export function codexPlanUsage(executable: string, env: NodeJS.ProcessEnv): Promise<PlanUsage | { error: string }> {
  return new Promise((done) => {
    const p = spawn(executable, ['app-server'], { env, stdio: ['pipe', 'pipe', 'ignore'] });
    let buf = '';
    let settled = false;
    const finish = (v: PlanUsage | { error: string }) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      p.kill();
      done(v);
    };
    const timer = setTimeout(() => finish({ error: 'Codex did not answer in time' }), TIMEOUT_MS);
    const send = (m: object) => p.stdin!.write(JSON.stringify(m) + '\n');
    p.on('error', (e) => finish({ error: e.message }));
    p.on('exit', () => finish({ error: 'Codex stopped before it answered' }));
    p.stdout!.on('data', (d) => {
      buf += d;
      for (let i = buf.indexOf('\n'); i >= 0; i = buf.indexOf('\n')) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 1);
        let m: { id?: number; result?: RawCodexLimits; error?: { message?: string } };
        try {
          m = JSON.parse(line);
        } catch {
          continue;
        }
        if (m.id === 1) {
          send({ method: 'initialized' });
          send({ id: 2, method: 'account/rateLimits/read' });
        } else if (m.id === 2) {
          if (m.error || !m.result) finish({ error: m.error?.message ?? 'no answer' });
          else finish({ plan: codexPlan(m.result), windows: codexWindows(m.result), model: null });
        }
      }
    });
    send({ id: 1, method: 'initialize', params: { clientInfo: { name: 'drydock', version: '0.1.0' } } });
  });
}
