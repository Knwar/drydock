// drydock: set up, start, stop and find the daemon on this computer.
//   drydock init <folder>            make (or adopt) a library folder
//   drydock start [--port N]         start the daemon in the background
//   drydock status                   is it running, and where
//   drydock stop | restart           stop or restart it
//   drydock logs                     follow its log
//   drydock daemon [--port N]        run it in the foreground (debugging)
//   drydock service install|uninstall  start it with the computer and keep it running
//   drydock mcp add <name> [--read-only] | list | remove <name>   connect outside agents
//   drydock mcp [--connection <name>]  the MCP server an agent runs (stdio)
//   drydock remote add <host[:port]> | remove <host> | list | pair | devices | revoke <id>   reach it from your phone
//   drydock words                    how plain the chat reads: what fails the plain-words check, what is folded
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, openSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { createClient } from '@drydock/sdk';
import { auditWords } from './word-audit.js';
import { installBundled } from './bundled.js';
import { DEFAULT_PORT, runFile } from './daemon.js';
import { installService, serviceInstalled, uninstallService } from './service.js';
import { runMcp } from './mcp.js';
import { install as installBridge, status as bridgeStatus, uninstall as uninstallBridge, VENDORS, type Vendor } from './bridge.js';
import { drydockHome, readConfig, setupLibrary, writeConfig } from './library.js';

const MAIN = join(import.meta.dirname, 'main.ts');
const TSX = createRequire(import.meta.url).resolve('tsx');
const HOME = drydockHome();
const LOG_FILE = join(HOME, 'daemon.log');

const tty = process.stdout.isTTY;
const c = (code: string) => (s: string) => (tty ? `\x1b[${code}m${s}\x1b[0m` : s);
const bold = c('1');
const dim = c('2');
const green = c('32');
const red = c('31');
const yellow = c('33');
const short = (p: string) => (p.startsWith(homedir()) ? '~' + p.slice(homedir().length) : p);

function fail(msg: string): never {
  console.error(red(msg));
  process.exit(1);
}

/** The port: --port (remembered from then on), else the remembered one, else the default. */
function port(args: string[] = []): number {
  const i = args.indexOf('--port');
  if (i >= 0) {
    const p = Number(args[i + 1]);
    if (!Number.isInteger(p) || p < 1024 || p > 65535) fail('--port needs a number from 1024 to 65535');
    writeConfig({ port: p });
    return p;
  }
  return readConfig().port ?? DEFAULT_PORT;
}

interface Run {
  pid: number;
  port: number;
  url: string;
  library: string;
}

const running = (): Run | null => {
  try {
    const r = JSON.parse(readFileSync(runFile(), 'utf8')) as Run;
    process.kill(r.pid, 0); // throws when the process is gone
    return r;
  } catch {
    return null;
  }
};

const token = () => {
  try {
    return readFileSync(join(HOME, 'token'), 'utf8').trim();
  } catch {
    return '';
  }
};

/** Who holds a port, when it is not Drydock. */
function holder(p: number): string | null {
  try {
    const pid = execFileSync('lsof', ['-ti', `tcp:${p}`, '-sTCP:LISTEN']).toString().trim().split('\n')[0];
    if (!pid) return null;
    const name = execFileSync('ps', ['-o', 'comm=', '-p', pid]).toString().trim();
    return `${name.split('/').pop()} (pid ${pid})`;
  } catch {
    return null;
  }
}

function tail(n: number): string {
  try {
    return readFileSync(LOG_FILE, 'utf8').trim().split('\n').slice(-n).join('\n');
  } catch {
    return '(no log yet)';
  }
}

async function banner(r: Run): Promise<void> {
  let health = dim('checking…');
  try {
    const s = await createClient(r.url, token()).call('daemon.status');
    health = green(`up ${Math.round(s.uptimeMs / 1000)} s, host API ${s.hostApi}`);
  } catch (e) {
    health = red(`not answering: ${(e as Error).message}`);
  }
  console.log(`
  ${green('●')} ${bold('Drydock is running')}

  ${dim('API')}         ${bold(r.url)}
  ${dim('Health')}      ${health}
  ${dim('Library')}   ${short(r.library)}
  ${dim('Log')}         ${short(LOG_FILE)}

  ${dim('Stop it with')} drydock stop
`);
}

async function start(args: string[]): Promise<void> {
  const already = running();
  if (already) return banner(already);
  if (!readConfig().library) fail('No library yet. Make one first: drydock init ~/Documents/Drydock');
  const p = port(args);
  const other = holder(p);
  if (other) fail(`Port ${p} is used by another program: ${other}.\nStart Drydock on a different port (it is remembered): drydock start --port ${p + 50}`);
  mkdirSync(HOME, { recursive: true });
  const log = openSync(LOG_FILE, 'a');
  const child = spawn(process.execPath, ['--import', TSX, MAIN, '--port', String(p)], { detached: true, stdio: ['ignore', log, log] });
  child.unref();
  const end = Date.now() + 20_000;
  let r: Run | null = null;
  while (!(r = running())) {
    if (child.exitCode !== null || Date.now() > end) fail(`Drydock did not start. The last lines of its log:\n\n${tail(20)}\n\nFull log: ${LOG_FILE}`);
    await new Promise((res) => setTimeout(res, 100));
  }
  await banner(r);
}

async function stop(): Promise<boolean> {
  const r = running();
  if (!r) return false;
  process.kill(r.pid, 'SIGTERM');
  const end = Date.now() + 10_000;
  while (running()) {
    if (Date.now() > end) {
      process.kill(r.pid, 'SIGKILL');
      break;
    }
    await new Promise((res) => setTimeout(res, 100));
  }
  return true;
}

const MCP_DIR = join(HOME, 'mcp');
const tokenFile = (name: string) => join(MCP_DIR, `${name}.token`);

/** The address of the running daemon (or where it would run). */
const daemonUrl = () => process.env.DRYDOCK_MCP_URL ?? running()?.url ?? `http://127.0.0.1:${readConfig().port ?? DEFAULT_PORT}`;

async function mcp(args: string[]): Promise<void> {
  const [sub, name] = args;
  // the server an agent launches: nothing but MCP may go to stdout
  if (sub === undefined || sub.startsWith('--')) {
    const i = args.indexOf('--connection');
    let token = process.env.DRYDOCK_MCP_TOKEN ?? '';
    if (!token) {
      const names = existsSync(MCP_DIR) ? readdirSync(MCP_DIR).filter((f) => f.endsWith('.token')).map((f) => f.slice(0, -6)) : [];
      const pick = i >= 0 ? args[i + 1] : names.length === 1 ? names[0] : null;
      if (!pick) fail(names.length ? `Several connections exist (${names.join(', ')}): pass --connection <name>.` : 'No connection yet. Make one: drydock mcp add <name>');
      try {
        token = readFileSync(tokenFile(pick!), 'utf8').trim();
      } catch {
        fail(`No connection named ${pick}. Make it: drydock mcp add ${pick}`);
      }
    }
    return runMcp({ url: daemonUrl(), token });
  }
  const api = createClient(daemonUrl(), token());
  const reach = async <T,>(fn: () => Promise<T>): Promise<T> => {
    try {
      return await fn();
    } catch (e) {
      if (e instanceof TypeError) fail('Drydock is not running. Start it first: drydock start');
      throw e;
    }
  };
  if (sub === 'add') {
    if (!name) fail('Which agent? e.g. drydock mcp add claude-code');
    const c = await reach(() => api.call('connections.create', { name, readOnly: args.includes('--read-only') }));
    mkdirSync(MCP_DIR, { recursive: true, mode: 0o700 });
    writeFileSync(tokenFile(name), c.token + '\n', { mode: 0o600 });
    const run = [process.execPath, join(import.meta.dirname, '..', '..', 'bin', 'drydock.js'), 'mcp', '--connection', name];
    const q = (a: string) => (/[\s"]/.test(a) ? JSON.stringify(a) : a);
    // a home other than ~/.drydock must reach the agent's process too, or it cannot find the daemon
    const env = process.env.DRYDOCK_HOME ? `DRYDOCK_HOME=${HOME}` : '';
    console.log(`
  ${green('●')} Connection ${bold(name)} made${args.includes('--read-only') ? ` ${dim('(read-only)')}` : ''}. Its token is in ${short(tokenFile(name))} (only you can read it).

  Add Drydock to your agent:

  ${bold('Claude Code')}   claude mcp add --scope user drydock${env ? ` -e ${q(env)}` : ''} -- ${run.map(q).join(' ')}
  ${bold('Other agents')}  (Codex, Gemini CLI, Cursor…) add a stdio MCP server named drydock in their MCP settings:
                command  ${q(run[0])}
                args     ${JSON.stringify(run.slice(1))}${env ? `\n                env      ${env}` : ''}

  ${dim('Remove it with')} drydock mcp remove ${name}
`);
    return;
  }
  if (sub === 'list') {
    const list = await reach(() => api.call('connections.list'));
    if (!list.length) return console.log('No agents connected. Add one: drydock mcp add <name>');
    for (const c of list) console.log(`  ${bold(c.name)}  ${c.grant.collections.write.length ? 'read and write' : 'read-only'}  ${dim(`since ${c.createdAt.slice(0, 10)}`)}`);
    return;
  }
  if (sub === 'remove') {
    if (!name) fail('Which connection? drydock mcp list');
    const { revoked } = await reach(() => api.call('connections.revoke', { name }));
    rmSync(tokenFile(name), { force: true });
    return console.log(revoked ? `${name} is disconnected; its token no longer works.` : `There was no connection named ${name}.`);
  }
  fail('drydock mcp add <name> [--read-only] | list | remove <name>');
}

/** How plain Drydock's chat reads (docs/plain-language-plan.md, R6): Home and every workspace, from their history. */
async function words(): Promise<void> {
  const api = createClient(daemonUrl(), token());
  let list: { id: string; props: Record<string, unknown> }[];
  try {
    list = await api.call('entities.list', { collection: 'workspaces', limit: 500 }) as typeof list;
  } catch (e) {
    if (e instanceof TypeError) fail('Drydock is not running. Start it first: drydock start');
    throw e;
  }
  const scopes = [{ scope: 'home', name: 'Home' }, ...list.map((w) => ({ scope: `workspaces/${w.id}`, name: String(w.props.name ?? w.id) }))];
  const pct = (a: number, b: number) => (b ? `${Math.round((a / b) * 100)}%` : '–');
  for (const s of scopes) {
    const a = auditWords(await api.call('home.feed', { scope: s.scope, limit: 500 }));
    if (!a.posts) continue;
    console.log(`\n  ${bold(s.name)}  ${a.posts} messages: ${a.open} shown open, ${a.folded} folded (${pct(a.folded, a.posts)})`);
    console.log(`  Agents' open messages failing the plain-words check: ${a.failing} of ${a.agentOpen} (${pct(a.failing, a.agentOpen)})`);
    if (a.top.length) console.log(`  ${dim('Most often:')} ${a.top.map((t) => `${t.problem} ×${t.count}`).join(', ')}`);
    for (const x of a.examples) console.log(`  ${dim('·')} ${x}`);
  }
  console.log(`\n  ${dim('The rest of the check is with people: docs/plain-language-plan.md, R6.')}\n`);
}

/** Remote access (docs/remote-plan.md): the hostnames a tunnel reaches Drydock at, and the devices paired with it. */
async function remote(args: string[]): Promise<void> {
  const [sub, arg] = args;
  const api = createClient(daemonUrl(), token());
  const reach = async <T,>(fn: () => Promise<T>): Promise<T> => {
    try {
      return await fn();
    } catch (e) {
      if (e instanceof TypeError) fail('Drydock is not running. Start it first: drydock start');
      fail((e as Error).message);
    }
  };
  const hosts = (list: string[]) => console.log(list.length ? list.map((h) => `  ${bold(h)}  ${dim(`https://${h}/`)}`).join('\n') : 'No remote hostnames: Drydock answers on this computer only.');
  if (sub === 'list' || sub === undefined) return hosts((await reach(() => api.call('remote.hosts'))).hosts);
  if (sub === 'add') {
    if (!arg) fail('Which hostname? e.g. drydock remote add mac.tailnet.ts.net (or mac.tailnet.ts.net:8240 when the tunnel serves on a port)');
    hosts((await reach(() => api.call('remote.addHost', { host: arg }))).hosts);
    return console.log(`\n  ${dim('The tunnel in front must end HTTPS and pass the Host header on. Pair a phone with')} drydock remote pair`);
  }
  if (sub === 'remove') {
    if (!arg) fail('Which hostname? drydock remote list');
    return hosts((await reach(() => api.call('remote.removeHost', { host: arg }))).hosts);
  }
  if (sub === 'pair') {
    const p = await reach(() => api.call('devices.pairBegin'));
    return console.log(`
  Pairing code  ${bold(p.code)}  ${dim(`(once, until ${new Date(p.expiresAt).toLocaleTimeString()})`)}
${p.links.length ? p.links.map((l) => `  Link          ${l}`).join('\n') : `  ${yellow('No remote hostname yet:')} add one with drydock remote add <host>`}
`);
  }
  if (sub === 'devices') {
    const list = await reach(() => api.call('devices.list'));
    if (!list.length) return console.log('No devices paired. Pair one: drydock remote pair');
    for (const d of list) console.log(`  ${bold(d.name)}  ${dim(d.id)}  paired ${d.pairedAt.slice(0, 10)}${d.lastSeen ? `, last seen ${d.lastSeen.slice(0, 16).replace('T', ' ')}${d.lastAddress ? ` from ${d.lastAddress}` : ''}` : ''}`);
    return;
  }
  if (sub === 'revoke') {
    if (!arg) fail('Which device? drydock remote devices');
    const { revoked } = await reach(() => api.call('devices.revoke', { id: arg }));
    return console.log(revoked ? 'Unpaired: its token no longer works.' : `There is no device ${arg}.`);
  }
  fail('drydock remote add <host> | remove <host> | list | pair | devices | revoke <id>');
}

/** The vendor hook bridge: packages allow or block agent CLIs' tool calls, even in a plain terminal. */
function hooks(args: string[]): void {
  const [sub, which = 'all'] = args;
  if (which !== 'all' && !VENDORS.includes(which as Vendor)) fail(`Which agent? ${VENDORS.join(', ')} or all`);
  // "all": the CLIs that have been used on this machine (their settings folder exists)
  const home = homedir();
  const picked = which === 'all' ? VENDORS.filter((v) => bridgeStatus(v, home).present) : [which as Vendor];
  const line = (s: ReturnType<typeof bridgeStatus>) => `  ${s.installed ? green('●') : dim('○')} ${bold(s.name.padEnd(12))} ${s.installed ? 'Drydock checks its tool calls' : s.present ? 'not bridged' : dim('not used on this machine')}  ${dim(short(s.file))}`;
  if (sub === 'status' || sub === undefined) {
    console.log('');
    for (const v of VENDORS) console.log(line(bridgeStatus(v, home)));
    console.log(`
  ${dim('Bridge one with')} drydock hooks install <claude|codex|gemini|all>
`);
    return;
  }
  if (sub !== 'install' && sub !== 'uninstall') fail('drydock hooks status | install <agent|all> | uninstall <agent|all>');
  if (!picked.length) fail('No agent CLI has been used on this machine yet (no ~/.claude, ~/.codex or ~/.gemini).');
  console.log('');
  for (const v of picked) {
    try {
      const s = sub === 'install' ? installBridge(v, home, process.env.DRYDOCK_HOME ? HOME : undefined) : uninstallBridge(v, home);
      console.log(line(s));
      if (sub === 'install' && s.note) console.log(`    ${yellow('!')} ${s.note}`);
    } catch (e) {
      console.log(`  ${red('●')} ${bold(v)} ${(e as Error).message}`);
    }
  }
  if (sub === 'install') console.log(`
  Before each tool call, the CLI asks Drydock; a package can block it. When Drydock is not running, calls go ahead.
  ${dim('Undo with')} drydock hooks uninstall ${which}
`);
  else console.log('');
}

async function main(): Promise<void> {
  const [cmd = 'help', ...args] = process.argv.slice(2);
  if (cmd === 'init') {
    if (!args[0]) fail('Which folder? drydock init ~/Documents/Drydock');
    const lib = setupLibrary(resolve(args[0].replace(/^~(?=$|\/)/, homedir())));
    const added = installBundled(lib);
    console.log(`\n  ${green('●')} Library ready: ${bold(short(lib.root))}${added.length ? `\n  ${dim('Packages')}    ${added.join(', ')} (turn any off in Settings)` : ''}\n\n  Start Drydock with: ${bold('drydock start')}\n`);
    return;
  }
  if (cmd === 'start') return start(args);
  if (cmd === 'status') {
    const r = running();
    if (r) return banner(r);
    const p = port();
    const other = holder(p);
    console.log(`\n  ${red('●')} ${bold('Drydock is not running')} ${dim(`(it uses port ${p})`)}`);
    if (other) console.log(`  ${yellow('!')} Port ${p} is held by another program: ${other}`);
    console.log(`\n  Start it with: ${bold('drydock start')}\n`);
    return;
  }
  if (cmd === 'stop') return console.log((await stop()) ? 'Drydock stopped.' : 'Drydock was not running.');
  if (cmd === 'restart') {
    await stop();
    return start(args);
  }
  if (cmd === 'logs') {
    if (!existsSync(LOG_FILE)) fail('No log yet: Drydock has not been started in the background.');
    spawnSync('tail', ['-n', '40', '-f', LOG_FILE], { stdio: 'inherit' });
    return;
  }
  if (cmd === 'mcp') return mcp(args);
  if (cmd === 'remote') return remote(args);
  if (cmd === 'hooks') return hooks(args);
  if (cmd === 'words') return words();
  if (cmd === 'service') {
    if (args[0] === 'install') {
      if (!readConfig().library) fail('No library yet. Make one first: drydock init ~/Documents/Drydock');
      await stop(); // the service takes over from a daemon started by hand
      const file = installService({ node: process.execPath, tsx: TSX, main: MAIN, port: port(args.slice(1)), home: HOME, log: LOG_FILE });
      console.log(`\n  ${green('●')} Drydock now starts with your computer and restarts if it stops.\n  ${dim('Service file')} ${short(file)}\n  ${dim('Undo with')} drydock service uninstall\n`);
      return;
    }
    if (args[0] === 'uninstall') return console.log(uninstallService() ? 'The Drydock service is removed. Drydock is stopped.' : 'No Drydock service was installed.');
    return console.log(serviceInstalled() ? 'The Drydock service is installed.' : 'No Drydock service is installed. Install it with: drydock service install');
  }
  if (cmd === 'daemon') {
    const p = args.includes('--port') ? port(args) : undefined;
    const r = spawnSync(process.execPath, ['--import', TSX, MAIN, ...(p ? ['--port', String(p)] : [])], { stdio: 'inherit' });
    process.exit(r.status ?? 1);
  }
  console.log(`
  ${bold('drydock')} init <folder>          make (or adopt) a library folder
  ${bold('drydock')} start [--port N]       start Drydock in the background
  ${bold('drydock')} status                 is it running, and where
  ${bold('drydock')} stop | restart         stop or restart it
  ${bold('drydock')} logs                   follow its log (Ctrl+C to leave)
  ${bold('drydock')} daemon [--port N]      run it in the foreground
  ${bold('drydock')} service install        start it with your computer, keep it running
  ${bold('drydock')} service uninstall      stop doing that
  ${bold('drydock')} mcp add <name>         connect an outside agent (Claude Code, Codex, …)
  ${bold('drydock')} mcp list | remove <n>  see or disconnect them
  ${bold('drydock')} hooks install <agent>  let packages allow or block an agent CLI's tool calls (claude, codex, gemini, all)
  ${bold('drydock')} hooks status | uninstall <agent>
  ${bold('drydock')} remote add <host>      let your phone reach Drydock through a tunnel (Tailscale serve, …)
  ${bold('drydock')} remote pair | devices  pair a phone, see the paired ones (revoke <id> to unpair)
`);
  if (cmd !== 'help' && cmd !== '--help' && cmd !== '-h') process.exit(1);
}

await main();
