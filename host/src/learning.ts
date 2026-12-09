// What agents learn, kept without the user (docs/agents.md, "Scored learning"). An agent proposes a lesson or a
// fact with `learn` or `remember`; nothing waits on the user for it. Every so often the proposals not yet scored are:
//   1. dropped in code, for free, when they are about Drydock's own tools (a product problem to fix once, logged to
//      learning-friction.jsonl, not a lesson for one agent) or flagged by the danger check;
//   2. scored 0 to 10 by a light model, in one call for up to BATCH of them, on four questions: will it apply again,
//      is it non-obvious, did it work, is it specific;
//   3. counted up: +2 for each time agents proposed it again (the same thing in other words);
//   4. kept at KEEP and up, dropped under HOLD, and held quietly in between: a held one is kept if it comes up again
//      enough to reach KEEP, and dropped after HELD_DAYS.
// What was kept is listed in Settings › Agents, where the user removes or pins any line.
import { appendFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Entity } from '@drydock/sdk';
import type { Agents } from './agents.js';
import type { Profiles } from './profiles.js';
import type { Store } from './store.js';

export const KEEP = 8;
export const HOLD = 5;
const BATCH = 20;
const HELD_DAYS = 30;
const DAY = 86_400_000;

/** Lessons about Drydock's own tools and plumbing: what to fix in Drydock, not what one agent should remember. */
const DRYDOCK_TOOLS = /\b(drydock|mcp__|board_(move|list|get)|ask_user|techspec[._]|plan[._](propose|revise)|scopes?[._](report|say)|tool ?search|tool schemas?|deferred tools?|the `?(report|post|delegate|learn|remember)`? tool)\b/i;

export interface LearningDeps {
  store: Store;
  profiles: () => Profiles;
  agents: () => Agents;
  /** why automated runs may not start now (providers.ts), or null */
  automated: () => string | null;
  log: (msg: string, data?: object) => void;
}

export interface Scored {
  id: string;
  score: number;
}

/** What the model is asked: each candidate numbered, and a JSON answer. */
export function scorePrompt(items: { n: number; kind: string; agent: string; text: string; why: string }[]): string {
  return [
    'AI coding agents proposed these to keep in their memory for future work. Most are not worth keeping: keep only what would really change how the agent works next time.',
    'Score each from 0 to 10, adding up four parts (each 0 to 2.5):',
    '- reuse: will it apply again, beyond the task it came from?',
    '- non-obvious: would a capable engineer not do this anyway?',
    '- proven: does what happened (its "why") show it works, or that ignoring it failed?',
    '- specific: is it concrete enough to act on (a command, a file, a rule), not general advice?',
    'Facts about the user or their project (a preference, a decision, how the project is built) are worth keeping when they would otherwise be asked again: score those on reuse and specific.',
    '',
    ...items.map((i) => `${i.n}. [${i.kind}, ${i.agent}] ${i.text}${i.why ? `\n   why: ${i.why}` : ''}`),
    '',
    'Answer with JSON only: [{"n": 1, "score": 7}, ...], one entry for each.',
  ].join('\n');
}

/** The scores in the model's answer, by number; anything it did not score is left out. */
export function parseScores(text: string, count: number): Map<number, number> {
  const out = new Map<number, number>();
  const m = /\[[\s\S]*\]/.exec(text);
  if (!m) return out;
  try {
    for (const e of JSON.parse(m[0]) as { n?: unknown; score?: unknown }[]) {
      const n = Number(e?.n);
      const s = Number(e?.score);
      if (Number.isInteger(n) && n >= 1 && n <= count && Number.isFinite(s)) out.set(n, Math.max(0, Math.min(10, s)));
    }
  } catch {
    /* not JSON: nothing scored */
  }
  return out;
}

export class Learning {
  private running = false;
  constructor(private d: LearningDeps) {}

  private proposals(): Entity[] {
    return this.d.store.index.query('agent_proposals', { status: 'proposed' }, 2000);
  }

  private drop(pr: Entity, reason: string, score?: number): void {
    try {
      this.d.profiles().decide(pr.id, false, undefined, { decidedBy: 'score', reason });
      if (score !== undefined) this.note(pr, { score });
    } catch (e) {
      this.d.log('learning: could not drop', { proposal: pr.id, error: String(e) });
    }
  }

  private keep(pr: Entity, score: number): void {
    try {
      this.note(pr, { score, scoredAt: new Date().toISOString() });
      this.d.profiles().decide(pr.id, true, undefined, { decidedBy: 'score', reason: `scored ${score} of 10` });
    } catch (e) {
      this.d.log('learning: could not keep', { proposal: pr.id, error: String(e) });
    }
  }

  private note(pr: Entity, props: Record<string, unknown>): void {
    const cur = this.d.store.index.get('agent_proposals', pr.id);
    if (cur) this.d.store.write('agent_proposals', pr.id, { ...cur.props, ...props }, null, { kind: 'daemon' });
  }

  /** A held proposal's score with what came since: +2 each time it was proposed again. */
  private withRepeats(pr: Entity, base: number): number {
    return Math.min(10, base + 2 * Math.max(0, Number(pr.props.seen ?? 1) - 1));
  }

  /** Score and decide what waits. Returns how many were kept, held and dropped. */
  async score(): Promise<{ kept: number; held: number; dropped: number }> {
    const out = { kept: 0, held: 0, dropped: 0 };
    if (this.running) return out;
    this.running = true;
    try {
      const now = Date.now();
      const all = this.proposals();
      const fresh: Entity[] = [];
      for (const pr of all) {
        const text = String(pr.props.text);
        if (pr.props.risk && !['none', 'low'].includes(String(pr.props.risk))) {
          this.drop(pr, 'the danger check flagged it');
          out.dropped++;
        } else if (DRYDOCK_TOOLS.test(text)) {
          // a lesson about Drydock itself: logged for Drydock to fix, not kept by an agent
          try {
            appendFileSync(join(this.d.store.lib.data, 'learning-friction.jsonl'), `${JSON.stringify({ at: new Date().toISOString(), profile: pr.props.profile, text, why: pr.props.why ?? null })}\n`);
          } catch {}
          this.drop(pr, 'about Drydock’s own tools (logged for Drydock to fix)');
          out.dropped++;
        } else if (typeof pr.props.score === 'number') {
          // held: kept once it came up again enough, dropped when it has waited too long
          const s = this.withRepeats(pr, pr.props.score);
          if (s >= KEEP) (this.keep(pr, s), out.kept++);
          else if (now - Date.parse(String(pr.props.scoredAt ?? 0)) > HELD_DAYS * DAY) (this.drop(pr, `held ${HELD_DAYS} days and never came up again`, s), out.dropped++);
          else out.held++;
        } else fresh.push(pr);
      }
      if (!fresh.length) return out;
      const refused = this.d.automated();
      if (refused) {
        this.d.log('learning: not scored now', { why: refused, waiting: fresh.length });
        return out;
      }
      for (let i = 0; i < fresh.length; i += BATCH) {
        const batch = fresh.slice(i, i + BATCH);
        const items = batch.map((pr, k) => ({ n: k + 1, kind: String(pr.props.kind), agent: String(this.d.store.index.get('agent_profiles', String(pr.props.profile))?.props.name ?? 'an agent'), text: String(pr.props.text), why: String(pr.props.why ?? '') }));
        let scores: Map<number, number>;
        try {
          const r = await this.d.agents().ask(undefined, scorePrompt(items), 'Scoring what agents learned', 5 * 60_000, 'light');
          scores = parseScores(r.text, batch.length);
        } catch (e) {
          this.d.log('learning: scoring failed', { error: String(e) });
          break;
        }
        batch.forEach((pr, k) => {
          const base = scores.get(k + 1);
          if (base === undefined) return; // not scored this time: tried again next time
          const s = this.withRepeats(pr, base);
          if (s >= KEEP) (this.keep(pr, s), out.kept++);
          else if (s < HOLD) (this.drop(pr, `scored ${s} of 10: too basic to keep`, s), out.dropped++);
          else (this.note(pr, { score: base, scoredAt: new Date().toISOString() }), out.held++);
        });
      }
      this.d.log('learning: scored', out);
      return out;
    } finally {
      this.running = false;
    }
  }
}
