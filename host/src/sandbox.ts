// The per-session sandbox (docs/agent-safety-plan.md, Phase B): the operating
// system, not the model, keeps an agent to its folder. The whole agent process
// is wrapped (Seatbelt on macOS, bubblewrap on Linux), so its shell, its file
// tools and every script it writes and runs are held by the same rules:
//   - it writes only in its session's folder, the agents' own home and what
//     its workspace adds;
//   - under the user's home it reads only those and the toolchains it runs;
//   - on macOS it reaches the network only through the daemon's proxy
//     (egress.ts), which lets through the domains its workspace allows.
// A policy is an ordered list, later entries winning, so both systems read it
// the same way: Seatbelt takes its last matching rule, bubblewrap its last mount.
import { execFile, execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { delimiter, dirname, isAbsolute, join, sep } from 'node:path';

export type SandboxMode = 'required' | 'preferred' | 'off';
export type SandboxKind = 'seatbelt' | 'bwrap';

/** Must agents run sandboxed? DRYDOCK_SANDBOX (tests, containers) comes before the user's setting; required when neither says. */
export function sandboxMode(env: NodeJS.ProcessEnv, configured?: string): SandboxMode {
  const v = env.DRYDOCK_SANDBOX ?? configured;
  return v === 'off' || v === 'preferred' ? v : 'required';
}

export interface SandboxPolicy {
  /** roots hidden unless a later entry opens them: the user's home, other users', other volumes */
  hide: string[];
  /** read and written */
  write: string[];
  /** read only */
  read: string[];
  /** inside what is open: neither read nor written (the library's own data) */
  deny: string[];
  /** inside what is written: read only (git hooks, Drydock's records in a workspace) */
  denyWrite: string[];
  /** inside what is denied: read and written after all (a worktree in the library's data) */
  reopen: string[];
  /** Seatbelt only: also read and written, by pattern (the few names Xcode makes in macOS's per-user temp folder) */
  writeMatch?: string[];
}

/** A path as the kernel sees it (/tmp is /private/tmp on a Mac), also when only its parents exist yet. */
export function real(path: string): string {
  let rest = '';
  let at = path;
  for (;;) {
    try {
      return join(realpathSync(at), rest);
    } catch {
      if (dirname(at) === at) return path;
      rest = join(at.slice(dirname(at).length + 1), rest);
      at = dirname(at);
    }
  }
}

const inside = (path: string, root: string) => path === root || path.startsWith(root.endsWith(sep) ? root : root + sep);
const uniq = (list: string[]) => [...new Set(list.filter((p) => p && isAbsolute(p)).map(real))];

/** Folders under home that hold toolchains, by their usual names: read, never written. */
const TOOLCHAINS = ['.nvm', '.volta', '.fnm', '.bun', '.deno', '.cargo', '.rustup', '.pyenv', '.rbenv', '.asdf', '.sdkman', '.pub-cache', '.npm-global', 'go', 'fvm', 'flutter', '.local/bin', '.local/share/claude', '.local/share/pnpm', '.local/share/mise', '.local/share/uv', 'Library/pnpm', 'Library/Android/sdk'];

/** What an agent's tools need to read under the user's home: the folders on PATH, the toolchains its environment names, and the usual ones. */
export function toolchainDirs(env: NodeJS.ProcessEnv, home: string): string[] {
  const out = TOOLCHAINS.map((t) => join(home, t)).filter((p) => existsSync(p));
  for (const p of (env.PATH ?? '').split(delimiter)) if (p && inside(p, home) && p !== home) out.push(p);
  for (const [k, v] of Object.entries(env)) if (v && /_(HOME|ROOT|DIR)$/.test(k) && isAbsolute(v) && inside(v, home) && v !== home && existsSync(v)) out.push(v);
  return out;
}

/**
 * The policy of a session. `folder` is where it works; `writable` says whether
 * it may write there (a session in the library reads it, and changes it through
 * Drydock's tools). `keep` is what no session reads unless it is its own: the
 * library, Drydock's home, and every workspace's folder.
 */
export function sessionPolicy(p: { home: string; folder: string; writable: boolean; agentHome: string; libraryData: string; gitDir: string | null; toolchains: string[]; install: string; keep: string[]; extraWrite: string[]; writeMatch?: string[] }): SandboxPolicy {
  const folder = real(p.folder);
  const data = real(p.libraryData);
  const write = uniq([...(p.writable ? [folder] : []), p.agentHome, ...(p.writable && p.gitDir ? [p.gitDir] : []), ...p.extraWrite]);
  const git = p.gitDir ? real(p.gitDir) : join(folder, '.git');
  return {
    hide: uniq([p.home, ...(process.platform === 'darwin' ? ['/Users', '/Volumes'] : ['/home', '/root', '/mnt', '/media']), ...p.keep]),
    write,
    read: uniq([...(p.writable ? [] : [folder]), ...p.toolchains, p.install]),
    // the library's index, transcripts and other sessions' worktrees
    deny: [data],
    denyWrite: uniq([
      // code git runs later, outside the sandbox
      join(git, 'hooks'),
      join(git, 'config'),
      // Drydock's records in a workspace change through its tools
      join(folder, '.drydock'),
      // what would change how every other session's agent behaves
      ...['.claude/settings.json', '.claude/settings.local.json', '.claude/CLAUDE.md', '.claude/skills', '.claude/agents', '.claude/commands', '.gitconfig'].map((f) => join(p.agentHome, f)),
    ]).filter((d) => write.some((w) => inside(d, w))),
    // a worktree lives in the library's data: its own session's, and no other's
    reopen: p.writable && inside(folder, data) && folder !== data ? [folder] : [],
    writeMatch: p.writeMatch ?? [],
  };
}

const q = (s: string) => `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
/** A file or a folder, as Seatbelt names it. */
const at = (p: string) => {
  let dir = true;
  try {
    dir = statSync(p).isDirectory();
  } catch {}
  return dir ? `(subpath ${q(p)})` : `(literal ${q(p)})`;
};

/** Every folder above these paths: a tool finding its way to a file asks about each (stat), without reading it. */
function ancestors(paths: string[]): string[] {
  const out = new Set<string>();
  for (const p of paths) for (let d = dirname(p); d !== dirname(d); d = dirname(d)) out.add(d);
  return [...out];
}

/** The Seatbelt profile of a policy. The network is this machine only: the proxy and the daemon are there. */
export function seatbeltProfile(p: SandboxPolicy): string {
  const lines = ['(version 1)', '(allow default)', '(deny file-write*)', `(allow file-write* (literal "/dev/null") (literal "/dev/zero") (literal "/dev/dtracehelper") (regex #"^/dev/tty") (regex #"^/dev/fd/") (regex #"^/dev/ptmx"))`];
  if (p.hide.length) lines.push(`(deny file-read* ${p.hide.map(at).join(' ')})`);
  const open = [...p.write, ...p.read, ...p.reopen];
  if (open.length) lines.push(`(allow file-read-metadata ${ancestors(open).map((a) => `(literal ${q(a)})`).join(' ')})`);
  if (p.read.length) lines.push(`(allow file-read* ${p.read.map(at).join(' ')})`);
  if (p.write.length) lines.push(`(allow file-read* file-write* ${p.write.map(at).join(' ')})`);
  if (p.writeMatch?.length) lines.push(`(allow file-read* file-write* ${p.writeMatch.map((r) => `(regex #"${r.replace(/"/g, '\\"')}")`).join(' ')})`);
  if (p.deny.length) lines.push(`(deny file-read* file-write* ${p.deny.map(at).join(' ')})`);
  if (p.denyWrite.length) lines.push(`(deny file-write* ${p.denyWrite.map(at).join(' ')})`);
  if (p.reopen.length) lines.push(`(allow file-read-metadata ${ancestors(p.reopen).map((a) => `(literal ${q(a)})`).join(' ')})`, `(allow file-read* file-write* ${p.reopen.map(at).join(' ')})`);
  lines.push('(deny network-outbound)', '(allow network-outbound (remote ip "localhost:*"))');
  return lines.join('\n') + '\n';
}

/** bubblewrap's arguments for a policy: the whole machine read-only, then the policy as mounts. The network is not closed (bubblewrap can only remove it whole). */
export function bwrapArgs(p: SandboxPolicy): string[] {
  const a = ['--die-with-parent', '--new-session', '--ro-bind', '/', '/', '--dev', '/dev', '--proc', '/proc', '--tmpfs', '/tmp'];
  const isDir = (x: string) => {
    try {
      return statSync(x).isDirectory();
    } catch {
      return null;
    }
  };
  for (const h of p.hide) if (isDir(h)) a.push('--tmpfs', h);
  for (const r of p.read) if (isDir(r) !== null) a.push('--ro-bind', r, r);
  for (const w of p.write) if (isDir(w) !== null) a.push('--bind', w, w);
  for (const d of p.deny) {
    const dir = isDir(d);
    if (dir) a.push('--tmpfs', d);
    else if (dir === false) a.push('--ro-bind', '/dev/null', d);
  }
  for (const d of p.denyWrite) if (isDir(d) !== null) a.push('--ro-bind', d, d);
  for (const r of p.reopen) if (isDir(r) !== null) a.push('--bind', r, r);
  return a;
}

/** Which sandbox this machine has, or why it has none. Asked once. */
let found: { kind: SandboxKind; bin: string } | { kind: null; reason: string } | undefined;
export function sandboxHere(env: NodeJS.ProcessEnv = process.env): { kind: SandboxKind; bin: string } | { kind: null; reason: string } {
  if (found) return found;
  if (process.platform === 'darwin') {
    found = existsSync('/usr/bin/sandbox-exec') ? { kind: 'seatbelt', bin: '/usr/bin/sandbox-exec' } : { kind: null, reason: 'this Mac has no sandbox-exec' };
  } else if (process.platform === 'linux') {
    const bin = (env.PATH ?? '').split(delimiter).map((d) => join(d, 'bwrap')).find((b) => existsSync(b));
    if (!bin) found = { kind: null, reason: 'bubblewrap is not installed (install the bubblewrap package)' };
    else {
      // it is there, but may not be allowed to work: in Docker, in an LXC container, or where user namespaces are off
      try {
        execFileSync(bin, ['--ro-bind', '/', '/', 'true'], { stdio: 'ignore', timeout: 5000 });
        found = { kind: 'bwrap', bin };
      } catch {
        found = { kind: null, reason: 'bubblewrap cannot start here: this machine (or the container Drydock runs in) does not allow user namespaces' };
      }
    }
  } else found = { kind: null, reason: `Drydock has no sandbox for ${process.platform}` };
  return found;
}

/** A command, run inside the policy. `dir` holds the profile (Seatbelt reads it from a file). */
export function wrap(kind: { kind: SandboxKind; bin: string }, policy: SandboxPolicy, launch: { command: string; args: string[] }, dir: string): { command: string; args: string[] } {
  if (kind.kind === 'bwrap') return { command: kind.bin, args: [...bwrapArgs(policy), '--', launch.command, ...launch.args] };
  mkdirSync(dir, { recursive: true });
  const file = join(dir, 'sandbox.sb');
  writeFileSync(file, seatbeltProfile(policy));
  return { command: kind.bin, args: ['-f', file, launch.command, ...launch.args] };
}

export interface SelfTest {
  ok: boolean;
  checks: { name: string; ok: boolean }[];
}

/**
 * Does the wall hold on this machine? A policy over scratch folders, tried
 * for real: a write inside works; a read of a hidden file, a write outside
 * and (on macOS) a connection past this machine are all refused.
 */
export async function selfTest(kind: { kind: SandboxKind; bin: string }, scratch: string): Promise<SelfTest> {
  const base = real(scratch);
  const work = join(base, 'work');
  const hidden = join(base, 'hidden');
  mkdirSync(work, { recursive: true });
  mkdirSync(hidden, { recursive: true });
  writeFileSync(join(hidden, 'canary'), 'canary\n');
  const policy: SandboxPolicy = { hide: [hidden], write: [work], read: [], deny: [], denyWrite: [], reopen: [] };
  const sh = (script: string) =>
    new Promise<boolean>((done) => {
      const w = wrap(kind, policy, { command: '/bin/sh', args: ['-c', script] }, base);
      execFile(w.command, w.args, { cwd: work, timeout: 10_000 }, (err) => done(!err));
    });
  const checks = [
    { name: 'writes in its folder', ok: await sh('echo ok > inside.txt') },
    { name: 'cannot read a hidden file', ok: !(await sh(`cat ${JSON.stringify(join(hidden, 'canary'))}`)) },
    // seen from outside: bubblewrap gives a hidden folder an empty stand-in, where a write "works" and reaches nothing
    { name: 'cannot write outside its folder', ok: (await sh(`echo x > ${JSON.stringify(join(hidden, 'written'))}`), !existsSync(join(hidden, 'written'))) },
    ...(kind.kind === 'seatbelt' ? [{ name: 'cannot reach the network directly', ok: !(await sh('/usr/bin/nc -z -G 2 -w 2 1.1.1.1 443')) }] : []),
  ];
  return { ok: checks.every((c) => c.ok), checks };
}
