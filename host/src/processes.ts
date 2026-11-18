// Commands that packages run (capability processes): in a workspace's folder,
// or a folder inside it, with no shell. The command guard checks each one
// first, as it does an agent's: what it refuses never runs; what it would ask
// about runs only inside a tool call the user made (the user's click is the
// ask). Packages never read where keys live, whoever asked.
//
// A process started in a tool call belongs to it: it stops when the call ends
// or is cancelled, unless it is kept (a dev server). Each runs in its own
// process group, so stopping it stops what it started too. Output is kept as
// lines, the last KEEP_LINES of each, for the package to read from where it
// left off.
import { spawn, type ChildProcess } from 'node:child_process';
import { createReadStream, mkdtempSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join, relative, resolve } from 'node:path';
import type { ProcessInfo, ProcessLine } from '@drydock/sdk';
import { checkCommand } from './command-guard.js';
import { newId } from './files.js';

const KEEP_LINES = 2000;
const MAX_LINE = 4000;
const MAX_RUNNING = 20;
/** exited processes kept per package, for reading their last output */
const KEEP_EXITED = 50;
const KILL_AFTER_MS = 5000;
/** what a process gets from the daemon's environment; the rest it is given */
const BASE_ENV = ['PATH', 'HOME', 'USER', 'LOGNAME', 'SHELL', 'LANG', 'LC_ALL', 'LC_CTYPE', 'TMPDIR', 'TERM'];
/** guard rules a package is never let past, even in the user's call */
const NEVER = new Set(['secret-read', 'secret-out']);

export class ProcessError extends Error {
  constructor(
    readonly kind: 'forbidden' | 'invalid' | 'not-found' | 'busy',
    message: string,
  ) {
    super(message);
  }
}

export interface StartInput {
  /** none: an empty folder of its own (checking a server from Settings) */
  workspace?: string;
  command: string[];
  cwd: string;
  env: Record<string, string>;
  stdin?: string;
  /** a file in the workspace's folder, as stdin (an image to load on a server) */
  stdinFile?: string;
  call?: string;
  keep: boolean;
  /** secrets (by name) to show as •••• in its output, though it isn't given them: an app's log may print its own variables */
  redact?: string[];
  /** run `command` on another machine over ssh: its host key pinned, the key the user's ssh-agent or a secret's */
  remote?: { host: string; port: number; user: string; knownHost: string; key?: string };
}

export interface ProcessDeps {
  /** a workspace's folder, or null */
  folderOf(workspace: string): string | null;
  /** the commands a workspace lets skip asking */
  allowOf(workspace: string): string[];
  /** a tool call in flight: its package, and whether the user made it */
  callOf(call: string): { pkg: string; user: boolean } | null;
  /** a secret's value, when `pkg` may use it ({{secret:<name>}}), else null; undefined when it isn't set */
  secret(pkg: string, name: string): Promise<string | null | undefined>;
  /** a Google access token minted from a service account key the package may use ({{google-token:<name>}}) */
  googleToken?(pkg: string, name: string): Promise<string>;
  home: string;
  env: NodeJS.ProcessEnv;
  log: (msg: string, data?: object) => void;
}

interface Proc {
  id: string;
  pkg: string;
  workspace: string | null;
  command: string[];
  cwd: string;
  call: string | null;
  keep: boolean;
  startedAt: string;
  child: ChildProcess | null;
  pid: number | null;
  lines: ProcessLine[];
  total: number;
  partial: { stdout: string; stderr: string };
  exit: { code: number | null; signal: string | null } | null;
  exited: Promise<void>;
  /** the secret values it was given, in every form they could be printed in: shown as •••• */
  redact: string[];
}

const SECRET_REF = /\{\{(secret|google-token):([A-Za-z0-9][A-Za-z0-9_.:-]*)(\|base64)?\}\}/g;

/** A value and the forms it could be printed in (base64, base64url, URL-encoded, hex, inside a JSON string), longest first. */
export function redactions(value: string): string[] {
  if (value.length < 4) return [];
  const b = Buffer.from(value);
  return [...new Set([value, b.toString('base64'), b.toString('base64url'), encodeURIComponent(value), b.toString('hex'), JSON.stringify(value).slice(1, -1)])].sort((x, y) => y.length - x.length);
}

/** Text with every one of `values` (and only those) shown as ••••. */
export const redact = (text: string, values: string[]) => values.reduce((t, v) => (v && t.includes(v) ? t.split(v).join('••••') : t), text);

/** A command line as a shell would read it, for the guard: words quoted where they need it. */
export const shellLine = (argv: string[]) => argv.map((w) => (/^[A-Za-z0-9_\-./=:@%+,]+$/.test(w) ? w : `'${w.replace(/'/g, `'\\''`)}'`)).join(' ');

export class Processes {
  private procs = new Map<string, Proc>();

  constructor(private d: ProcessDeps) {}

  async start(pkg: string, input: StartInput): Promise<{ id: string }> {
    const folder = input.workspace ? this.d.folderOf(input.workspace) : mkdtempSync(join(tmpdir(), 'drydock-run-'));
    if (!folder) throw new ProcessError('not-found', `the workspace ${input.workspace} has no folder on this machine`);
    let root: string;
    let cwd: string;
    try {
      root = realpathSync(folder);
      cwd = realpathSync(resolve(root, input.cwd));
    } catch {
      throw new ProcessError('not-found', `${input.cwd} is not a folder in the workspace`);
    }
    const rel = relative(root, cwd);
    if (rel.startsWith('..') || isAbsolute(rel)) throw new ProcessError('forbidden', `${input.cwd} is outside the workspace's folder`);
    if (!statSync(cwd).isDirectory()) throw new ProcessError('invalid', `${input.cwd} is not a folder`);

    const call = input.call ? this.d.callOf(input.call) : null;
    if (input.call && call?.pkg !== pkg) throw new ProcessError('invalid', `no call ${input.call} of ${pkg} is running`);
    if (input.remote) {
      // another machine: only ever from something the user started (a deploy, a check they clicked)
      if (!call?.user) throw new ProcessError('forbidden', 'commands on another machine run only from something you started');
    } else {
      const verdict = checkCommand(shellLine(input.command), { cwd, home: this.d.home, worktree: false, allow: input.workspace ? this.d.allowOf(input.workspace) : [] });
      if (verdict?.level === 'refuse') throw new ProcessError('forbidden', `the command guard refuses it: ${verdict.reason}`);
      if (verdict && NEVER.has(verdict.rule)) throw new ProcessError('forbidden', `packages never run it: ${verdict.reason}`);
      if (verdict && !call?.user) throw new ProcessError('forbidden', `it needs you (${verdict.reason}): it runs only from something you started`);
    }
    let stdinPath: string | null = null;
    if (input.stdinFile) {
      stdinPath = resolve(root, input.stdinFile);
      const r = relative(root, stdinPath);
      if (r.startsWith('..') || isAbsolute(r)) throw new ProcessError('forbidden', `${input.stdinFile} is outside the workspace's folder`);
    }
    if ([...this.procs.values()].filter((p) => p.pkg === pkg && !p.exit).length >= MAX_RUNNING) throw new ProcessError('busy', `${pkg} already runs ${MAX_RUNNING} processes`);

    // secrets go in as {{secret:<name>}} in env and stdin, never on the command line (it shows in the process list)
    if (input.command.some((w) => w.includes('{{secret:') || w.includes('{{google-token:'))) throw new ProcessError('invalid', 'secrets go in env or stdin, never on the command line');
    const used: string[] = [];
    const fill = async (text: string) => {
      let out = text;
      for (const [whole, kind, name, b64] of [...text.matchAll(SECRET_REF)]) {
        let v: string | null | undefined;
        if (kind === 'google-token') {
          if (!this.d.googleToken || (await this.d.secret(pkg, name)) === null) throw new ProcessError('forbidden', `${name} is not in a secret space of ${pkg}'s`);
          v = await this.d.googleToken(pkg, name);
        } else v = await this.d.secret(pkg, name);
        if (v === null) throw new ProcessError('forbidden', `${name} is not in a secret space of ${pkg}'s`);
        if (v === undefined) throw new ProcessError('invalid', `the secret ${name} is not set`);
        used.push(v);
        const put = b64 ? Buffer.from(v).toString('base64') : v;
        if (b64) used.push(put);
        out = out.split(whole).join(put);
      }
      return out;
    };
    const env: Record<string, string> = {};
    for (const k of BASE_ENV) if (this.d.env[k] !== undefined) env[k] = this.d.env[k]!;
    for (const [k, v] of Object.entries(input.env)) env[k] = await fill(v);
    const stdin = input.stdin === undefined ? undefined : await fill(input.stdin);
    for (const name of input.redact ?? []) {
      const v = await this.d.secret(pkg, name).catch(() => undefined);
      if (typeof v === 'string') used.push(v);
    }
    // ssh: the host key pinned in a file of its own, the key (when not the user's ssh-agent) in another, both gone when it ends
    let argv = input.command;
    let scratch: string | null = null;
    if (input.remote) {
      const r = input.remote;
      if (!/^[A-Za-z0-9.-]+$|^\[?[0-9A-Fa-f:.]+\]?$/.test(r.host) || !/^[A-Za-z_][A-Za-z0-9_.-]*$/.test(r.user) || !Number.isInteger(r.port) || r.port < 1 || r.port > 65535) throw new ProcessError('invalid', 'host, user and port must be a plain host name or address, a user name and a port');
      if (!r.knownHost.trim() || /[\r\n]./.test(r.knownHost.trim())) throw new ProcessError('invalid', 'the server’s host key must be pinned first (one known_hosts line)');
      scratch = mkdtempSync(join(tmpdir(), 'drydock-ssh-'));
      writeFileSync(join(scratch, 'known_hosts'), `${r.knownHost.trim()}\n`, { mode: 0o600 });
      const opts = ['-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes', '-o', `UserKnownHostsFile=${join(scratch, 'known_hosts')}`, '-o', 'GlobalKnownHostsFile=/dev/null', '-o', 'ConnectTimeout=15', '-o', 'ServerAliveInterval=15'];
      if (r.key) {
        writeFileSync(join(scratch, 'key'), `${(await fill(`{{secret:${r.key}}}`)).trim()}\n`, { mode: 0o600 });
        opts.push('-o', 'IdentitiesOnly=yes', '-o', 'IdentityAgent=none', '-i', join(scratch, 'key'));
      } else if (this.d.env.SSH_AUTH_SOCK) env.SSH_AUTH_SOCK = this.d.env.SSH_AUTH_SOCK;
      argv = ['ssh', ...opts, '-p', String(r.port), '-l', r.user, r.host, '--', shellLine(input.command)];
    }
    if ([...this.procs.values()].filter((p) => p.pkg === pkg && !p.exit).length >= MAX_RUNNING) throw new ProcessError('busy', `${pkg} already runs ${MAX_RUNNING} processes`);
    const child = spawn(argv[0], argv.slice(1), { cwd, env, detached: true, stdio: [stdin === undefined && !stdinPath ? 'ignore' : 'pipe', 'pipe', 'pipe'] });
    let done!: () => void;
    const p: Proc = {
      id: `p${newId()}`,
      pkg,
      workspace: input.workspace ?? null,
      command: input.command,
      cwd: rel || '.',
      call: input.call ?? null,
      keep: input.keep,
      startedAt: new Date().toISOString(),
      child,
      pid: child.pid ?? null,
      lines: [],
      total: 0,
      partial: { stdout: '', stderr: '' },
      exit: null,
      exited: new Promise<void>((r) => (done = r)),
      redact: [...new Set(used.flatMap(redactions))].sort((x, y) => y.length - x.length),
    };
    this.procs.set(p.id, p);
    const finish = (code: number | null, signal: string | null) => {
      if (p.exit) return;
      if (scratch) rmSync(scratch, { recursive: true, force: true });
      if (!input.workspace) rmSync(folder, { recursive: true, force: true });
      for (const s of ['stdout', 'stderr'] as const) if (p.partial[s]) this.line(p, s, p.partial[s]);
      p.exit = { code, signal };
      p.child = null;
      done();
      this.prune(pkg);
    };
    child.stdout!.on('data', (b: Buffer) => this.take(p, 'stdout', b));
    child.stderr!.on('data', (b: Buffer) => this.take(p, 'stderr', b));
    child.on('error', (e) => {
      this.line(p, 'stderr', `could not start ${input.command[0]}: ${e.message}`);
      finish(null, null);
    });
    child.on('close', (code, signal) => finish(code, signal));
    if (stdin !== undefined) child.stdin!.end(stdin);
    else if (stdinPath) {
      const file = createReadStream(stdinPath);
      file.on('error', (e) => {
        this.line(p, 'stderr', `could not read ${input.stdinFile}: ${e.message}`);
        child.stdin!.end();
      });
      child.stdin!.on('error', () => file.destroy());
      file.pipe(child.stdin!);
    }
    this.d.log('package process started', { package: pkg, id: p.id, command: input.command[0], workspace: input.workspace });
    return { id: p.id };
  }

  private take(p: Proc, stream: 'stdout' | 'stderr', b: Buffer): void {
    const parts = (p.partial[stream] + b.toString('utf8')).split(/\r?\n/);
    p.partial[stream] = parts.pop() ?? '';
    for (const text of parts) this.line(p, stream, text);
    // a line that never ends is cut, not kept growing
    if (p.partial[stream].length > MAX_LINE) {
      this.line(p, stream, p.partial[stream]);
      p.partial[stream] = '';
    }
  }

  private line(p: Proc, stream: 'stdout' | 'stderr', text: string): void {
    p.lines.push({ n: p.total++, at: new Date().toISOString(), stream, text: redact(text, p.redact).slice(0, MAX_LINE) });
    if (p.lines.length > KEEP_LINES) p.lines.splice(0, p.lines.length - KEEP_LINES);
  }

  private own(pkg: string, id: string): Proc {
    const p = this.procs.get(id);
    if (!p || p.pkg !== pkg) throw new ProcessError('not-found', `no process ${id}`);
    return p;
  }

  read(pkg: string, id: string, from: number) {
    const p = this.own(pkg, id);
    return { lines: p.lines.filter((l) => l.n >= from), next: p.total, running: !p.exit, exit: p.exit };
  }

  private info(p: Proc): ProcessInfo {
    return { id: p.id, workspace: p.workspace ?? '', command: p.command, cwd: p.cwd, pid: p.pid, call: p.call, keep: p.keep, startedAt: p.startedAt, running: !p.exit, exit: p.exit };
  }

  list(pkg: string): ProcessInfo[] {
    return [...this.procs.values()].filter((p) => p.pkg === pkg).map((p) => this.info(p));
  }

  /** SIGTERM to the process's group, SIGKILL if it is still there after KILL_AFTER_MS. */
  private kill(p: Proc): void {
    if (p.exit || !p.pid) return;
    const signal = (s: NodeJS.Signals) => {
      try {
        process.kill(-p.pid!, s);
      } catch {
        // the group is gone already
      }
    };
    signal('SIGTERM');
    const t = setTimeout(() => !p.exit && signal('SIGKILL'), KILL_AFTER_MS);
    t.unref();
    void p.exited.then(() => clearTimeout(t));
  }

  stop(pkg: string, id: string): boolean {
    const p = this.own(pkg, id);
    if (p.exit) return false;
    this.kill(p);
    return true;
  }

  /** A tool call ended or was cancelled: stop what it started, but what it keeps. */
  endCall(call: string): void {
    for (const p of this.procs.values()) if (p.call === call && !p.keep) this.kill(p);
  }

  /** Forget the oldest exited processes beyond KEEP_EXITED. */
  private prune(pkg: string): void {
    const exited = [...this.procs.values()].filter((p) => p.pkg === pkg && p.exit);
    for (const p of exited.slice(0, Math.max(0, exited.length - KEEP_EXITED))) this.procs.delete(p.id);
  }

  /** The daemon stops: every process stops, killed outright if it takes more than 2 s. */
  async stopAll(): Promise<void> {
    const running = [...this.procs.values()].filter((p) => !p.exit && p.pid);
    for (const p of running) this.kill(p);
    const late = setTimeout(() => {
      for (const p of running)
        if (!p.exit)
          try {
            process.kill(-p.pid!, 'SIGKILL');
          } catch {
            // gone
          }
    }, 2000);
    await Promise.race([Promise.all(running.map((p) => p.exited)), new Promise((r) => setTimeout(r, 2500))]);
    clearTimeout(late);
  }
}
