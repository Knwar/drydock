// Signing an agent's CLI in at the agents' own home (docs/agent-safety-plan.md,
// Phase B): sandboxed agents never use the user's own sign-in, which on a Mac
// sits in the Keychain beside everything else they keep there. The CLI's own
// login command runs with HOME set to the agents' home; Drydock passes along
// the link it prints and, for Claude Code, the code the user pastes back. It
// never keeps the code and never reads what the CLI stores.
// Nothing is opened on this machine: Drydock may run on another computer than
// the browser, so the user opens the link themselves.
import { spawn, type ChildProcess } from 'node:child_process';
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { delimiter, dirname, join } from 'node:path';
import type { CliAgent } from '@drydock/sdk';
import { atAgentHome } from './clis.js';

export class SignInError extends Error {}

export interface SignInStart {
  /** the page to open, in the user's own browser */
  url: string;
  /** a code to type on that page (Codex), when the CLI gives one */
  code: string | null;
  /** the page shows a code to paste back here (Claude Code) */
  paste: boolean;
}

interface Flow {
  proc: ChildProcess;
  out: string;
  exited: Promise<number | null>;
}

const ANSI = /\x1b\[[0-9;?]*[A-Za-z]/g;
const URL_RE = /https:\/\/[^\s"'<>]+/g;

/** How each CLI signs in without a browser on this machine. */
const LOGIN: Partial<Record<CliAgent['id'], { args: string[]; paste: boolean; code: RegExp | null }>> = {
  claude: { args: ['auth', 'login'], paste: true, code: null },
  codex: { args: ['login', '--device-auth'], paste: false, code: /\b[A-Z0-9]{4}-[A-Z0-9]{4,6}\b/ },
};

export class AgentSignIn {
  private flows = new Map<string, Flow>();

  constructor(
    private d: {
      agentHome: () => string;
      env: NodeJS.ProcessEnv;
      clis: () => CliAgent[];
      /** look at the CLIs again: a sign-in changed */
      rescan: () => Promise<unknown>;
      log: (msg: string, data?: object) => void;
    },
  ) {}

  /** The environment of a login: the agents' home, and stand-ins for whatever would open a browser here. */
  private env(cli: CliAgent): NodeJS.ProcessEnv {
    const home = this.d.agentHome();
    const shim = join(home, '.drydock-shim');
    mkdirSync(shim, { recursive: true });
    for (const name of ['open', 'xdg-open']) {
      writeFileSync(join(shim, name), '#!/bin/sh\nexit 0\n');
      chmodSync(join(shim, name), 0o755);
    }
    const env = atAgentHome(this.d.env, home);
    return { ...env, PATH: [shim, dirname(cli.path!), env.PATH ?? ''].join(delimiter), BROWSER: join(shim, 'open') };
  }

  /** Start a sign-in: the CLI's login runs, and what it asks the user to open comes back. */
  async start(agent: string): Promise<SignInStart> {
    const how = LOGIN[agent as CliAgent['id']];
    const cli = this.d.clis().find((c) => c.id === agent);
    if (!how) throw new SignInError(`Drydock cannot sign ${agent} in for agents yet`);
    if (!cli?.installed || !cli.path) throw new SignInError(`${cli?.name ?? agent} is not installed on the computer Drydock runs on`);
    this.cancel(agent);
    const proc = spawn(cli.path, how.args, { env: this.env(cli), stdio: ['pipe', 'pipe', 'pipe'] });
    const flow: Flow = { proc, out: '', exited: new Promise((done) => proc.once('exit', (code) => done(code)).once('error', () => done(1))) };
    const take = (b: Buffer) => (flow.out = (flow.out + b.toString().replace(ANSI, '')).slice(-8000));
    proc.stdout!.on('data', take);
    proc.stderr!.on('data', take);
    this.flows.set(agent, flow);
    // a login nobody finishes does not stay for ever
    setTimeout(() => this.flows.get(agent) === flow && this.cancel(agent), 15 * 60_000).unref();

    // the link is whole once the CLI goes quiet (a prompt for the code, or waiting)
    const end = Date.now() + 30_000;
    let settled = '';
    for (;;) {
      const urls = flow.out.match(URL_RE) ?? [];
      const code = how.code ? (flow.out.match(how.code)?.[0] ?? null) : null;
      // the last link: Claude Code prints the one to open by hand after "visit:"
      if (urls.length && (!how.code || code) && flow.out === settled) return { url: urls.at(-1)!, code, paste: how.paste };
      settled = flow.out;
      if (proc.exitCode !== null || Date.now() > end) {
        this.cancel(agent);
        throw new SignInError(`${cli.name} did not start its sign-in: ${flow.out.trim().split('\n').slice(-2).join(' ') || 'it said nothing'}`);
      }
      await new Promise((r) => setTimeout(r, 400));
    }
  }

  /** The code the sign-in page showed (Claude Code): handed to the CLI, which finishes by itself. Not kept. */
  async code(agent: string, code: string): Promise<{ signedIn: boolean; message: string }> {
    const flow = this.flows.get(agent);
    if (!flow || flow.proc.exitCode !== null) throw new SignInError('that sign-in is over: start it again');
    const before = flow.out.length;
    flow.proc.stdin!.write(code.trim() + '\n');
    // it finishes by itself (signed in), or says what is wrong with the code and waits for another
    const end = Date.now() + 60_000;
    let seen = -1;
    while (flow.proc.exitCode === null && Date.now() < end) {
      const said = flow.out.slice(before).trim();
      if (said && flow.out.length === seen) return { signedIn: false, message: said.split('\n').at(-1)!.slice(0, 300) };
      seen = flow.out.length;
      await new Promise((r) => setTimeout(r, 1500));
    }
    const ok = flow.proc.exitCode === 0;
    this.cancel(agent);
    return this.settle(agent, ok, flow.out.slice(before));
  }

  /** Has a sign-in that needs no code here (Codex) finished? */
  async check(agent: string): Promise<{ signedIn: boolean; message: string; waiting: boolean }> {
    const flow = this.flows.get(agent);
    if (flow && flow.proc.exitCode === null) return { signedIn: false, message: 'Waiting for you to finish on the sign-in page.', waiting: true };
    this.flows.delete(agent);
    return { ...(await this.settle(agent, flow ? flow.proc.exitCode === 0 : true, flow?.out ?? '')), waiting: false };
  }

  private async settle(agent: string, ok: boolean, said: string): Promise<{ signedIn: boolean; message: string }> {
    await this.d.rescan().catch(() => {});
    const cli = this.d.clis().find((c) => c.id === agent);
    const signedIn = cli?.forAgents?.signedIn === true;
    this.d.log('agent sign-in', { agent, signedIn });
    if (signedIn) return { signedIn, message: `${cli!.name} is signed in for agents${cli!.forAgents!.detail ? ` (${cli!.forAgents!.detail})` : ''}.` };
    const last = said.trim().split('\n').filter(Boolean).slice(-2).join(' ');
    return { signedIn, message: ok ? `${cli?.name ?? agent} finished, but is not signed in for agents.` : `${cli?.name ?? agent} did not sign in${last ? `: ${last.slice(0, 300)}` : '.'}` };
  }

  cancel(agent: string): void {
    this.flows.get(agent)?.proc.kill();
    this.flows.delete(agent);
  }

  stop(): void {
    for (const a of [...this.flows.keys()]) this.cancel(a);
  }
}
