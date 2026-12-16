// How much of the plan's 5-hour limit is used, measured from the agents' own transcripts when Claude Code does not
// report it (a Max sign-in reported nothing, so the hold at 85% never fired: docs/calm-plan.md). Every Claude Code run
// writes each model call's token counts to its transcript; Drydock's agents' and the user's own sessions share one plan.
//
// A call is weighed the way it costs: fresh input 1, cache writes 1.25, cache reads 0.1, output 5. The plan's window
// starts with the first call after the last one ended and lasts 5 hours, so the window now is found by walking the calls.

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

export const WINDOW_MS = 5 * 3_600_000;

export interface Call {
  at: number;
  weight: number;
}

export interface Measured {
  /** weighted tokens used in the window now */
  used: number;
  /** when the window now ends; null when nothing ran in the last 5 hours */
  resetsAt: string | null;
}

export function weightOf(u: Record<string, unknown>): number {
  const n = (k: string) => Number(u[k] ?? 0) || 0;
  return n('input_tokens') + 1.25 * n('cache_creation_input_tokens') + 0.1 * n('cache_read_input_tokens') + 5 * n('output_tokens');
}

/** The calls in one transcript (JSON lines), each counted once: a response is written as several lines with the same id. */
export function callsIn(text: string): Call[] {
  const seen = new Set<string>();
  const out: Call[] = [];
  for (const line of text.split('\n')) {
    if (!line.includes('"usage"')) continue;
    let r: { type?: string; timestamp?: string; requestId?: string; message?: { id?: string; usage?: Record<string, unknown> } };
    try {
      r = JSON.parse(line);
    } catch {
      continue;
    }
    const u = r.message?.usage;
    if (r.type !== 'assistant' || !u || !r.timestamp) continue;
    const key = `${r.message?.id}:${r.requestId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ at: Date.parse(r.timestamp), weight: weightOf(u) });
  }
  return out;
}

/** The window now: it opened with the first call after the previous window ended, and holds the calls since. */
export function windowOf(calls: Call[], now: number): Measured {
  const sorted = calls.filter((c) => c.at > now - 2 * WINDOW_MS && c.at <= now).sort((a, b) => a.at - b.at);
  let start: number | null = null;
  let used = 0;
  for (const c of sorted) {
    if (start === null || c.at >= start + WINDOW_MS) {
      start = c.at;
      used = 0;
    }
    used += c.weight;
  }
  if (start === null || start + WINDOW_MS <= now) return { used: 0, resetsAt: null };
  return { used, resetsAt: new Date(start + WINDOW_MS).toISOString() };
}

/** Reads the transcripts under these folders, keeping what it parsed of each file until the file changes. */
export class Meter {
  private cache = new Map<string, { size: number; mtime: number; calls: Call[] }>();

  constructor(private roots: string[]) {}

  measure(now = Date.now()): Measured {
    const calls: Call[] = [];
    const live = new Set<string>();
    for (const root of this.roots) for (const f of transcripts(root, now - 2 * WINDOW_MS)) {
      live.add(f.path);
      const hit = this.cache.get(f.path);
      if (hit && hit.size === f.size && hit.mtime === f.mtime) {
        calls.push(...hit.calls);
        continue;
      }
      let text: string;
      try {
        text = readFileSync(f.path, 'utf8');
      } catch {
        continue;
      }
      const got = callsIn(text);
      this.cache.set(f.path, { size: f.size, mtime: f.mtime, calls: got });
      calls.push(...got);
    }
    for (const k of this.cache.keys()) if (!live.has(k)) this.cache.delete(k);
    return windowOf(calls, now);
  }
}

/** Transcript files (*.jsonl, subagents' included) written since `since`. */
function transcripts(root: string, since: number): { path: string; size: number; mtime: number }[] {
  const out: { path: string; size: number; mtime: number }[] = [];
  const walk = (dir: string, depth: number) => {
    let names: string[];
    try {
      names = readdirSync(dir);
    } catch {
      return;
    }
    for (const name of names) {
      const p = join(dir, name);
      let st;
      try {
        st = statSync(p);
      } catch {
        continue;
      }
      if (st.isDirectory()) {
        // a folder's own time does not change when a file in it grows: every folder is looked in
        if (depth < 4) walk(p, depth + 1);
      } else if (name.endsWith('.jsonl') && st.mtimeMs >= since) out.push({ path: p, size: st.size, mtime: st.mtimeMs });
    }
  };
  walk(root, 0);
  return out;
}
