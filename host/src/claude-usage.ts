// A Claude plan's usage, as Claude Code reports it: the structured data behind
// its /usage command (5-hour and weekly windows), and its default model.
// Drydock starts the Claude Agent SDK with no prompt (nothing is sent to a
// model) and asks it; the SDK reads the plan with its own sign-in. The SDK
// marks the call experimental, so it lives here alone and every failure comes
// back as a reason, never an exception.
import { query } from '@anthropic-ai/claude-agent-sdk';
import type { UsageWindow } from '@drydock/sdk';

const TIMEOUT_MS = 20_000;

type Window = { utilization?: number | null; resets_at?: string | null } | null | undefined;
export interface RawUsage {
  subscription_type: string | null;
  rate_limits_available: boolean;
  rate_limits: (Record<string, unknown> & { model_scoped?: { display_name: string; utilization: number | null; resets_at: string | null }[] }) | null;
}

const WINDOWS: [string, string][] = [
  ['five_hour', '5-hour session'],
  ['seven_day', 'Weekly, all models'],
  ['seven_day_opus', 'Weekly, Opus'],
  ['seven_day_sonnet', 'Weekly, Sonnet'],
];

/** The windows worth showing, in order: the session, the week, then per-model weeks. */
export function windowsOf(u: RawUsage): UsageWindow[] {
  if (!u.rate_limits_available || !u.rate_limits) return [];
  const out: UsageWindow[] = [];
  for (const [key, label] of WINDOWS) {
    const w = u.rate_limits[key] as Window;
    if (w && (w.utilization !== null || w.resets_at)) out.push({ label, usedPercent: w.utilization ?? null, resetsAt: w.resets_at ?? null });
  }
  for (const m of u.rate_limits.model_scoped ?? []) out.push({ label: `Weekly, ${m.display_name}`, usedPercent: m.utilization, resetsAt: m.resets_at });
  return out;
}

export interface PlanUsage {
  plan: string | null;
  windows: UsageWindow[];
  /** the default model's name, e.g. Opus 5.5 */
  model: string | null;
}

/** Ask Claude Code. `env` is the environment it runs with (no API key: the plan is what is asked about). */
export async function claudePlanUsage(executable: string | undefined, env: NodeJS.ProcessEnv): Promise<PlanUsage | { error: string }> {
  let stop = () => {};
  const idle = (async function* () {
    await new Promise<void>((r) => (stop = r));
  })();
  const q = query({ prompt: idle, options: { ...(executable ? { pathToClaudeCodeExecutable: executable } : {}), env, cwd: env.HOME ?? '/', settingSources: ['user'] } });
  let timer: NodeJS.Timeout | undefined;
  try {
    const timeout = new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error('Claude Code did not answer in time')), TIMEOUT_MS)));
    const [init, usage] = await Promise.race([Promise.all([q.initializationResult(), q.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET({ skipBehaviors: true })]), timeout]);
    const def = init.models.find((m) => m.value === 'default');
    return { plan: usage.subscription_type, windows: windowsOf(usage as RawUsage), model: def?.description.split(' · ')[0] ?? def?.displayName ?? null };
  } catch (e) {
    return { error: (e as Error).message.split('\n')[0] };
  } finally {
    clearTimeout(timer);
    stop();
    q.close();
  }
}
