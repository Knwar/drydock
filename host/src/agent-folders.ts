// What belongs to the agents on this machine, apart from the user's: the
// processes they started (so stopping one is theirs to do), and the scratch
// folder in their home where throwaway copies and experiments go (one folder
// per card or project, cleared once nothing has touched it for a few days).
import { execFileSync } from 'node:child_process';
import { readdirSync, rmSync, statSync } from 'node:fs';
import { join, sep } from 'node:path';

/** Scratch folders untouched this long are cleared. */
export const SCRATCH_DAYS = 3;

/** The scratch folder for a scope: `cards/<id>` → scratch/<id>, a workspace → scratch/<id>, else scratch/home. */
export function scratchOf(agentHome: string, scope: string): string {
  const key = scope.includes('/') ? scope.split('/').pop()! : scope || 'home';
  return join(agentHome, 'scratch', key.replace(/[^\w.-]/g, '_') || 'home');
}

/** The newest change in a folder, looking two levels down (enough to tell a folder in use from a forgotten one). */
function newest(dir: string, depth = 2): number {
  let t = 0;
  try {
    t = statSync(dir).mtimeMs;
    if (depth > 0) for (const e of readdirSync(dir, { withFileTypes: true })) t = Math.max(t, e.isDirectory() ? newest(join(dir, e.name), depth - 1) : statSync(join(dir, e.name)).mtimeMs);
  } catch {
    // gone, or not ours to read
  }
  return t;
}

/** Clears scratch folders nothing has touched for SCRATCH_DAYS, except those in use. Returns the ones cleared. */
export function sweepScratch(agentHome: string, inUse: Set<string>, now = Date.now()): string[] {
  const root = join(agentHome, 'scratch');
  const cleared: string[] = [];
  let names: string[] = [];
  try {
    names = readdirSync(root);
  } catch {
    return cleared;
  }
  for (const name of names) {
    const dir = join(root, name);
    if (inUse.has(dir) || now - newest(dir) < SCRATCH_DAYS * 86_400_000) continue;
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
      cleared.push(dir);
    } catch {
      // something still writes there: next time
    }
  }
  return cleared;
}

const quiet = (cmd: string, args: string[]): string => {
  try {
    return execFileSync(cmd, args, { encoding: 'utf8', timeout: 3000, stdio: ['ignore', 'pipe', 'ignore'] });
  } catch (e) {
    // pgrep says 1 when nothing matches: that is an answer, not a failure
    return String((e as { stdout?: string }).stdout ?? '');
  }
};

/**
 * Whether every process a kill, pkill or killall would stop runs in one of
 * `dirs` (the agents' home, their worktrees, temp folders): then they are the
 * agents' own. Nothing matching counts as theirs (it stops nothing). Drydock
 * itself never is. Anything it cannot tell is not theirs.
 */
export function ownsProcesses(prog: string, args: string[], dirs: string[], self = process.pid): boolean {
  let pids: number[];
  if (prog === 'kill') {
    pids = args.filter((a) => /^\d+$/.test(a)).map(Number);
    if (!pids.length) return false;
  } else {
    // the pattern is the last word that is not an option (pkill -f "vite preview", killall node)
    const words = args.filter((a) => !a.startsWith('-'));
    // options that take a value (-u user, -t tty, -s signal, …) put it before the pattern
    const pattern = words.at(-1);
    if (!pattern || words.length > 1) return false;
    const full = prog === 'pkill' && args.some((a) => /^-[a-zA-Z]*f/.test(a));
    const out = quiet('pgrep', prog === 'killall' ? ['-x', pattern] : [...(full ? ['-f'] : []), pattern]);
    pids = out.split('\n').map((x) => Number(x.trim())).filter((n) => n > 0);
  }
  if (pids.includes(self) || pids.includes(process.ppid)) return false;
  if (!pids.length) return true;
  // where each runs: lsof's cwd for them all at once (p<pid>, then n<path>)
  const out = quiet('lsof', ['-a', '-d', 'cwd', '-Fn', '-p', pids.join(',')]);
  const where = new Map<number, string>();
  let at = 0;
  for (const line of out.split('\n')) {
    if (line.startsWith('p')) at = Number(line.slice(1));
    else if (line.startsWith('n') && at) where.set(at, line.slice(1));
  }
  const inside = (p: string) => dirs.some((d) => p === d || p.startsWith(d.endsWith(sep) ? d : d + sep));
  return pids.every((pid) => {
    const cwd = where.get(pid);
    return !!cwd && inside(cwd);
  });
}
