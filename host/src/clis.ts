// The CLI scanner: which coding agents are installed here and signed in, so a
// subscription the user already has (Claude Max through Claude Code, ChatGPT
// through Codex, a Google account through Gemini CLI) counts as a provider
// without any key. Each CLI is asked through its own status command, with no
// stdin and a short timeout, so nothing interactive runs. Drydock never reads
// a CLI's credentials and never reuses its login: that subscription is used
// only by running the vendor's own CLI (P2-T3).
import { execFile } from 'node:child_process';
import { accessSync, constants, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { delimiter, dirname, join } from 'node:path';
import type { CliAgent } from '@drydock/sdk';

/** Run a CLI; its exit code and output (stdout and stderr), never throwing. */
function run(bin: string, args: string[], env: NodeJS.ProcessEnv): Promise<{ code: number; out: string }> {
  return new Promise((done) => {
    const child = execFile(bin, args, { env, timeout: 8000, maxBuffer: 1 << 20 }, (err, stdout, stderr) =>
      done({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, out: `${stdout}\n${stderr}`.trim() }),
    );
    child.stdin?.end(); // answer any prompt with nothing
  });
}

const VERSION = /\d+\.\d+(?:\.\d+)?(?:[-+.][\w.]+)?/;

type Status = Pick<CliAgent, 'signedIn' | 'auth' | 'detail'>;
const unknown: Status = { signedIn: null, auth: null, detail: null };

interface Spec {
  id: CliAgent['id'];
  name: string;
  vendor: string;
  bins: string[];
  status(bin: string, env: NodeJS.ProcessEnv): Promise<Status>;
}

const SPECS: Spec[] = [
  {
    id: 'claude',
    name: 'Claude Code',
    vendor: 'anthropic',
    bins: ['claude'],
    // `claude auth status` prints JSON: loggedIn, authMethod, subscriptionType
    async status(bin, env) {
      const r = await run(bin, ['auth', 'status', '--json'], env);
      let s: { loggedIn?: boolean; authMethod?: string; apiProvider?: string; subscriptionType?: string | null };
      try {
        s = JSON.parse(r.out.slice(r.out.indexOf('{'), r.out.lastIndexOf('}') + 1));
      } catch {
        return unknown;
      }
      if (!s.loggedIn) return { signedIn: false, auth: null, detail: 'not signed in: run claude auth login' };
      if (s.apiProvider && s.apiProvider !== 'firstParty') return { signedIn: true, auth: 'cloud', detail: `through ${s.apiProvider}` };
      if (s.authMethod === 'claude.ai') {
        const plan = s.subscriptionType ? `${s.subscriptionType[0].toUpperCase()}${s.subscriptionType.slice(1)} ` : '';
        return { signedIn: true, auth: 'subscription', detail: `Claude ${plan}subscription` };
      }
      return { signedIn: true, auth: 'api-key', detail: 'Anthropic API key' };
    },
  },
  {
    id: 'codex',
    name: 'Codex',
    vendor: 'openai',
    bins: ['codex'],
    // `codex login status`: "Logged in using ChatGPT" / "Logged in using an API key …" / "Not logged in"
    async status(bin, env) {
      const r = await run(bin, ['login', 'status'], env);
      if (/not logged in/i.test(r.out)) return { signedIn: false, auth: null, detail: 'not signed in: run codex login' };
      if (/logged in using chatgpt/i.test(r.out)) return { signedIn: true, auth: 'subscription', detail: 'ChatGPT subscription' };
      if (/logged in using an api key/i.test(r.out)) return { signedIn: true, auth: 'api-key', detail: 'OpenAI API key' };
      return unknown;
    },
  },
  {
    id: 'gemini',
    name: 'Gemini CLI',
    vendor: 'google',
    bins: ['gemini'],
    // no status command: its settings say which sign-in it uses (the credentials themselves are never opened)
    async status(_bin, env) {
      const dir = join(env.HOME ?? '', '.gemini');
      let type: string | undefined;
      try {
        const s = JSON.parse(readFileSync(join(dir, 'settings.json'), 'utf8'));
        type = s.security?.auth?.selectedType ?? s.selectedAuthType;
      } catch {
        return { signedIn: false, auth: null, detail: 'not set up: run gemini once to sign in' };
      }
      if (type === 'oauth-personal') return existsSync(join(dir, 'oauth_creds.json')) ? { signedIn: true, auth: 'subscription', detail: 'Google account' } : { signedIn: false, auth: null, detail: 'Google sign-in chosen but not finished' };
      if (type === 'gemini-api-key') return { signedIn: Boolean(env.GEMINI_API_KEY), auth: 'api-key', detail: 'Gemini API key' };
      if (type === 'vertex-ai') return { signedIn: true, auth: 'cloud', detail: 'Vertex AI' };
      return unknown;
    },
  },
  { id: 'copilot', name: 'GitHub Copilot CLI', vendor: 'github', bins: ['copilot'], status: async () => unknown },
  { id: 'cursor', name: 'Cursor Agent', vendor: 'cursor', bins: ['cursor-agent'], status: async () => unknown },
];

/** Where to look: DRYDOCK_CLI_PATH if set (only there), else PATH, then the usual install folders (a daemon started at login has a short PATH). */
export function searchDirs(env: NodeJS.ProcessEnv): string[] {
  if (env.DRYDOCK_CLI_PATH !== undefined) return env.DRYDOCK_CLI_PATH.split(delimiter).filter(Boolean);
  const home = env.HOME ?? '';
  const extra = [join(home, '.local', 'bin'), join(home, '.npm-global', 'bin'), join(home, '.bun', 'bin'), join(home, '.cargo', 'bin'), dirname(process.execPath), '/opt/homebrew/bin', '/usr/local/bin'];
  return [...new Set([...(env.PATH ?? '').split(delimiter).filter(Boolean), ...extra])];
}

function which(bin: string, dirs: string[]): string | null {
  for (const d of dirs) {
    try {
      accessSync(join(d, bin), constants.X_OK);
      return join(d, bin);
    } catch {}
  }
  return null;
}

/** The environment of a CLI at the agents' own home: its sign-in there is another one than the user's. */
export const atAgentHome = (env: NodeJS.ProcessEnv, agentHome: string): NodeJS.ProcessEnv => {
  const { CLAUDE_CONFIG_DIR: _c, CODEX_HOME: _x, XDG_CONFIG_HOME: _g, ...rest } = env;
  return { ...rest, HOME: agentHome };
};

async function scanOne(spec: Spec, dirs: string[], env: NodeJS.ProcessEnv, agentHome: string | null): Promise<CliAgent> {
  const base = { id: spec.id, name: spec.name, vendor: spec.vendor };
  const none: CliAgent = { ...base, installed: false, path: null, version: null, ...unknown };
  const path = spec.bins.map((b) => which(b, dirs)).find(Boolean) ?? null;
  if (!path) return none;
  // the CLI's folder goes first on PATH: a Node CLI finds its own node there
  const runEnv = { ...env, PATH: [dirname(path), ...dirs].join(delimiter) };
  const v = await run(path, ['--version'], runEnv);
  const version = v.code === 0 ? (v.out.match(VERSION)?.[0] ?? null) : null;
  // a stub that is not the CLI (VS Code's copilot asks to install it) has no version
  if (!version) return none;
  const forAgents = agentHome && existsSync(agentHome) ? await spec.status(path, atAgentHome(runEnv, agentHome)) : undefined;
  return { ...base, installed: true, path, version, ...(await spec.status(path, runEnv)), ...(forAgents ? { forAgents } : {}) };
}

/** Scans on demand and keeps the last result in ~/.drydock/clis.json. */
export class CliScanner {
  private file: string;
  private last: { clis: CliAgent[]; scannedAt: string | null };

  constructor(
    home: string,
    private env: NodeJS.ProcessEnv = process.env,
    private dirs: () => string[] = () => searchDirs(env),
    /** the agents' own home (agent-home.ts): each CLI is asked about its sign-in there too */
    private agentHome: string | null = null,
    /** does Drydock hold this CLI's token for agents (model-gate.ts)? Then that is its sign-in for agents */
    private hasToken: (id: CliAgent['id']) => boolean = () => false,
  ) {
    this.file = join(home, 'clis.json');
    try {
      this.last = JSON.parse(readFileSync(this.file, 'utf8'));
    } catch {
      this.last = { clis: [], scannedAt: null };
    }
  }

  list(): { clis: CliAgent[]; scannedAt: string | null } {
    return this.last;
  }

  async scan(now = new Date()): Promise<{ clis: CliAgent[]; scannedAt: string }> {
    const dirs = this.dirs();
    const clis = (await Promise.all(SPECS.map((s) => scanOne(s, dirs, this.env, this.agentHome)))).map((c) =>
      c.installed && this.hasToken(c.id) ? { ...c, forAgents: { signedIn: true, auth: 'subscription' as const, detail: 'Claude subscription, by a token Drydock keeps' } } : c,
    );
    const result = { clis, scannedAt: now.toISOString() };
    this.last = result;
    writeFileSync(this.file, JSON.stringify(result, null, 2) + '\n', { mode: 0o600 });
    return result;
  }
}
