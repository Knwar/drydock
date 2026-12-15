// Integration-test helpers: run the daemon as its own process and talk to it
// only over its socket, exactly as any other client would.
import { spawn, type ChildProcess } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createClient, type Client } from '@drydock/sdk';
import { parse, stringify } from 'yaml';

const ROOT = join(import.meta.dirname, '..');
const TSX = createRequire(import.meta.url).resolve('tsx');
export const TOKEN = 'test-token-'.padEnd(40, 'x');

export interface Proc {
  url: string;
  client: Client;
  child: ChildProcess;
  logs: string[];
  /** SIGTERM and wait for exit */
  stop(): Promise<void>;
  /** SIGKILL: no clean shutdown */
  kill(): Promise<void>;
}

export class Sandbox {
  readonly dir = realpathSync(mkdtempSync(join(tmpdir(), 'drydock-it-')));
  readonly home = join(this.dir, 'home');
  readonly library = join(this.dir, 'lib');
  readonly env = { ...process.env, DRYDOCK_HOME: this.home, DRYDOCK_TOKEN: TOKEN, DRYDOCK_SECRETS_KEY: 'ab'.repeat(32), DRYDOCK_CLI_PATH: join(this.dir, 'bin'), HOME: join(this.dir, 'user'), DRYDOCK_SANDBOX: 'off', DRYDOCK_SAFETY_CHECK: '0', DRYDOCK_RUNS_PER_WORKSPACE: '50', DRYDOCK_RUNS_TOTAL: '100', DRYDOCK_DIGEST_MS: '1000', DRYDOCK_DRAIN_MS: '500', DRYDOCK_PLAN_PERCENT: '0' };

  /** Copy a package from test-packages/ (or `from`, a folder under the repo such as packages/deploy) into the library and enable it. */
  install(name: string, from = join('test-packages', name)): void {
    cpSync(join(ROOT, from), join(this.library, 'packages', name), { recursive: true });
    const file = join(this.library, 'library.yaml');
    const lib = parse(readFileSync(file, 'utf8'));
    lib.packages = { ...lib.packages, [name]: { enabled: true, source: from } };
    writeFileSync(file, stringify(lib));
  }

  async start(): Promise<Proc> {
    const runFile = join(this.home, 'daemon.json');
    rmSync(runFile, { force: true });
    const child = spawn(process.execPath, ['--import', TSX, join(ROOT, 'host', 'src', 'main.ts'), '--library', this.library, '--port', '0'], { env: this.env, stdio: ['ignore', 'ignore', 'pipe'] });
    const logs: string[] = [];
    child.stderr!.on('data', (d) => logs.push(...d.toString().trim().split('\n')));
    const exited = new Promise<void>((r) => child.once('exit', () => r()));
    const end = Date.now() + 15_000;
    while (!existsSync(runFile)) {
      if (child.exitCode !== null) throw new Error(`daemon exited: ${logs.join('\n')}`);
      if (Date.now() > end) throw new Error(`daemon did not start: ${logs.join('\n')}`);
      await new Promise((r) => setTimeout(r, 50));
    }
    const { url } = JSON.parse(readFileSync(runFile, 'utf8'));
    return {
      url,
      client: createClient(url, TOKEN),
      child,
      logs,
      stop: async () => {
        child.kill('SIGTERM');
        await exited;
      },
      kill: async () => {
        child.kill('SIGKILL');
        await exited;
      },
    };
  }

  cleanup(): void {
    rmSync(this.dir, { recursive: true, force: true });
  }
}

/** Poll `fn` until it returns something truthy, or fail after `ms`. */
export async function until<T>(fn: () => Promise<T> | T, ms = 10_000, what = 'condition'): Promise<NonNullable<T>> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v as NonNullable<T>;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}
