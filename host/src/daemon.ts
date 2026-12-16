// The daemon: one process that owns the library. It opens the index, catches
// up with whatever changed on disk while it was down, loads packages, watches
// the folder, serves the API on loopback and delivers queued events.
import { rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { spacesOf, type Services } from './api.js';
import { Agents, agentHomeOf } from './agents.js';
import { Meter } from './budget.js';
import { Egress } from './egress.js';
import { FlutterCopies } from './toolchains.js';
import { DeviceRuns } from './devices.js';
import { anthropicBase, CLAUDE_TOKEN, ModelGate } from './model-gate.js';
import { sandboxHere, sandboxMode, selfTest } from './sandbox.js';
import { AgentSignIn } from './agent-signin.js';
import { DEFAULT_DOMAINS } from './egress.js';
import type { SandboxStatus } from '@drydock/sdk';
import { Auth } from './auth.js';
import { Live } from './live.js';
import { Remote } from './remote.js';
import { CliScanner } from './clis.js';
import { Dispatcher } from './dispatcher.js';
import { ExtensionHost } from './ext-host.js';
import { HookBus } from './hook-bus.js';
import { Index } from './index-db.js';
import { PackageManager } from './package-manager.js';
import { Packages } from './packages.js';
import { Providers } from './providers.js';
import { Secrets } from './secrets.js';
import { Skills } from './skills.js';
import { Profiles } from './profiles.js';
import { Home } from './home.js';
import { Scopes } from './scopes.js';
import { Backup } from './backup.js';
import { Changes } from './changes.js';
import { automatedRefusal } from './providers.js';
import { ApiServer } from './server.js';
import { Store } from './store.js';
import { Watcher } from './watcher.js';
import { Workspaces } from './workspaces.js';
import { Pm } from './pm.js';
import { Learning } from './learning.js';
import { Processes } from './processes.js';
import { PackageFiles } from './package-files.js';
import { Previews } from './previews.js';
import { Net } from './net.js';
import { Passwords } from './passwords.js';
import { Presence } from './presence.js';
import { StandingApprovals } from './standing.js';
import { currentLibrary, drydockHome, readConfig, setupLibrary, writeConfig } from './library.js';

export const DEFAULT_PORT = 7800;
const TICK_MS = 250;
const CLI_SCAN_MS = 15 * 60_000;

export interface DaemonOptions {
  /** a library folder to use (created if needed); else the configured one */
  library?: string;
  /** 0 picks a free port */
  port?: number;
  /** the dev UI's port, whose origin the gate also lets in */
  webPort?: number;
  env?: NodeJS.ProcessEnv;
  log?: (msg: string, data?: object) => void;
}

export interface RunningDaemon {
  url: string;
  port: number;
  library: string;
  auth: Auth;
  ext: ExtensionHost;
  dispatcher: Dispatcher;
  stop(): Promise<void>;
}

/** The record `drydock status` reads: where the running daemon is. */
export const runFile = (env: NodeJS.ProcessEnv = process.env) => join(drydockHome(env), 'daemon.json');

export async function startDaemon(opts: DaemonOptions = {}): Promise<RunningDaemon> {
  const env = opts.env ?? process.env;
  const log = opts.log ?? ((msg, data) => process.stderr.write(JSON.stringify({ at: new Date().toISOString(), msg, ...data }) + '\n'));
  const lib = opts.library ? setupLibrary(opts.library, env) : currentLibrary(env);
  if (!lib) throw new Error('no library yet: run `drydock init <folder>` first');

  const auth = new Auth(drydockHome(env), env);
  const secrets = new Secrets(drydockHome(env), env);
  const providers = new Providers(drydockHome(env), secrets, env);
  const clis = new CliScanner(drydockHome(env), env, undefined, agentHomeOf(drydockHome(env)), (id) => id === 'claude' && secrets.has(CLAUDE_TOKEN));
  const egress = new Egress();
  const flutter = new FlutterCopies({ root: join(drydockHome(env), 'toolchains'), env, agentHome: () => agentHomeOf(drydockHome(env)), log });
  const gate = new ModelGate(() => anthropicBase(env));
  const index = new Index(lib.index);
  const store = new Store(lib, index);
  const devices = new DeviceRuns({ store, env, log });
  let url = '';
  let packages: Packages;
  const ext = new ExtensionHost((p) => packages.active(p), auth, () => url, log);
  const bus = new HookBus(ext, log);
  packages = new Packages(lib, bus, store, log);
  const dispatcher = new Dispatcher(index.db, bus, ext, log);

  let kicked = false;
  const kick = () => {
    if (kicked) return;
    kicked = true;
    setImmediate(() => {
      kicked = false;
      dispatcher.runOnce().catch((e) => log('dispatcher failed', { error: String(e) }));
    });
  };
  const agents = new Agents({
    store,
    bus,
    auth,
    secrets,
    profiles: () => providers.list(),
    clis: () => clis.list().clis,
    getDefault: () => readConfig(env).defaultAgent ?? null,
    levels: () => readConfig(env).levels ?? {},
    setLevels: (levels) => void writeConfig({ levels }, env),
    cardModels: () => readConfig(env).cardModels ?? {},
    setCardModels: (cardModels) => void writeConfig({ cardModels }, env),
    home: drydockHome(env),
    env,
    sandbox: () => sandboxMode(env, readConfig(env).sandbox),
    safetyCheck: () => env.DRYDOCK_SAFETY_CHECK !== '0' && readConfig(env).safetyCheck !== false,
    egress,
    gate,
    flutter,
    keep: () => [readConfig(env).projects, ...store.index.list('workspaces', 1000, 0).map((w) => w.props.folder)].filter((f): f is string => typeof f === 'string' && f.length > 0),
    url: () => `http://127.0.0.1:${port}`,
    kick,
    log,
    profile: (id, fresh, scope) => profiles.forRun(id, fresh, scope),
    unaskedTools: () => packages.list().flatMap((p) => packages.active(p.name)?.manifest.tools.filter((t) => !t.ask).map((t) => t.name) ?? []),
    insideTools: () => packages.list().flatMap((p) => packages.active(p.name)?.manifest.tools.filter((t) => t.ask === 'outside').map((t) => ({ name: t.name, records: t.records })) ?? []),
    // the workspace a run works in (its scope or one above it): its auto mode and the commands its guard lets through
    workspaceOf: (scope) => {
      let ref: string | undefined;
      try {
        ref = scope.startsWith('workspaces/') ? scope : scopes.chain(scope).find((x) => x.startsWith('workspaces/'));
      } catch {
        return null;
      }
      const w = ref ? store.index.get('workspaces', ref.slice('workspaces/'.length)) : null;
      const list = (v: unknown) => (Array.isArray(v) ? v.map(String) : []);
      return w ? { id: w.id, name: String(w.props.name ?? ''), folder: typeof w.props.folder === 'string' ? w.props.folder : null, auto: w.props.auto === true, allow: list(w.props.guardAllow), domains: list(w.props.sandboxDomains), folders: list(w.props.sandboxFolders), flutter: typeof w.props.flutterVersion === 'string' ? w.props.flutterVersion : null } : null;
    },
  });
  const profiles: Profiles = new Profiles({
    store,
    agents: () => agents,
    skills: () => skills,
    log,
    workspaceOf: (scope) => {
      try {
        return scopes.workspaceOf(scope);
      } catch {
        return null;
      }
    },
    onProposed: (id) => home.proposed(id),
  });
  const automated = () => automatedRefusal(providers.policy(clis.list().clis));
  const home: Home = new Home({ store, agents, profiles, packages, automated, log, scopes: () => scopes });
  // the agents' sessions and the user's own share one plan: both are counted
  const meter = new Meter([join(agentHomeOf(drydockHome(env)), '.claude', 'projects'), join(env.CLAUDE_CONFIG_DIR ?? join(homedir(), '.claude'), 'projects')]);
  const scopes: Scopes = new Scopes({ background: () => readConfig(env).background !== false, store, packages, agents, home: () => home, automated, env, log, changes: () => changes, context: (ws, profile) => pm.context(ws, profile), since: (ws, profile, since) => pm.since(ws, profile, since), waitsOnUser: (ws) => pm.waitsOnUser(ws),
    runs: () => readConfig(env).runs ?? {},
    // the 5-hour window of the default option's plan (Claude Code reports it); DRYDOCK_PLAN_PERCENT stands in for it in tests
    planUsage: async () => {
      if (env.DRYDOCK_PLAN_PERCENT) return { usedPercent: Number(env.DRYDOCK_PLAN_PERCENT), resetsAt: null, source: 'plan' as const };
      const u = await agents.usage(undefined, false).catch(() => null);
      const w = u?.windows.find((x) => /5-hour/i.test(x.label));
      if (w) return { usedPercent: w.usedPercent, resetsAt: w.resetsAt, source: 'plan' as const };
      // the plan reports nothing (a Max sign-in): measured from the transcripts, against the budget set in Settings › Background work
      const budget = scopes.limits().budget;
      if (!budget) return null;
      const m = meter.measure();
      return { usedPercent: (100 * m.used) / (budget * 1e6), resetsAt: m.resetsAt, source: 'measured' as const, used: m.used };
    },
  });
  const changes: Changes = new Changes({ store, packages, scopes: () => scopes, home: () => home, log, suggestChecks: (id) => workspaces.suggestChecks(id) });
  const skills = new Skills({
    store,
    paths: { home: env.HOME ?? homedir(), drydock: drydockHome(env) },
    env,
    kick,
    log,
    packageSkills: () => packages.list().filter((p) => packages.active(p.name)).flatMap((p) => p.manifest!.skills.map((rel) => ({ package: p.name, dir: join(p.dir, rel) }))),
  });
  const manager = new PackageManager(lib, store, packages, bus, ext, kick, skills);
  let watcher: Watcher | null = null;
  const pm = new Pm({ store, profiles: () => profiles, scopes: () => scopes, home: () => home, agents: () => agents, packages, bus, kick, log, stallMs: Number(env.DRYDOCK_STALL_MS ?? 2 * 60_000), nudgeGapMs: Number(env.DRYDOCK_NUDGE_MS ?? 60 * 60_000), background: () => readConfig(env).background !== false });
  const workspaces = new Workspaces({ store, bus, scopes: () => scopes, watcher: () => watcher, manager: () => manager, pm: () => pm, kick, log, githubToken: () => {
    try {
      return secrets.get('github-token');
    } catch {
      return null;
    }
  }, projects: () => readConfig(env).projects ?? null, setProjects: (path) => void writeConfig({ projects: path }, env) });
  // the library backed up to the user's remote, daily when they ask
  const backup = new Backup(lib, log);
  // commands packages run, and the apps they show at <workspace>.localhost
  const processes = new Processes({
    folderOf: (id) => {
      const f = store.index.get('workspaces', id)?.props.folder;
      return typeof f === 'string' ? f : null;
    },
    allowOf: (id) => {
      const a = store.index.get('workspaces', id)?.props.guardAllow;
      return Array.isArray(a) ? a.map(String) : [];
    },
    callOf: (call) => {
      const c = ext.callOf(call);
      return c ? { pkg: c.pkg, user: c.caller?.kind === 'user' || c.caller?.kind === 'local' } : null;
    },
    secret: (pkg, name) => keyFor(pkg, name),
    googleToken: (pkg, name) => net.googleToken(pkg, name),
    home: env.HOME ?? homedir(),
    env,
    log,
  });
  ext.onCallEnd = (call) => processes.endCall(call);
  // where keys come from: the store, or a password manager the stored reference names
  const passwords = new Passwords({ secrets, env, log });
  async function keyFor(pkg: string, name: string): Promise<string | null | undefined> {
    // a value kept from an answer (a registry login): its package's only
    if (name.startsWith('tmp:')) return net.captured(pkg, name);
    if (name.startsWith('agent-token:')) return null; // an agent's sign-in: the model gate's alone
    if (!spacesOf(pkg, services).some((sp) => name.startsWith(`${sp}:`))) return null;
    const v = secrets.get(name);
    if (v === null) return undefined;
    return v.startsWith('ref:') ? passwords.resolve(v.slice(4)) : v;
  }
  // passkeys: the user's own app is where they are asked for
  const presence = new Presence(join(drydockHome(env), 'passkeys.json'), () => new Set([port, opts.webPort].filter(Boolean).flatMap((p) => [`http://localhost:${p}`, `http://127.0.0.1:${p}`])));
  const net = new Net({ secret: keyFor, domains: (pkg) => packages.active(pkg)?.manifest.capabilities.domains ?? [] });
  let port = 0;
  const previews = new Previews(() => ({ daemon: port, web: opts.webPort }), log);
  const signIn = new AgentSignIn({ agentHome: () => agents.agentHome(), env, clis: () => clis.list().clis, rescan: () => clis.scan(), log });
  // the sandbox on this machine, and the last time its wall was tried for real
  let lastTest: SandboxStatus['test'] = null;
  const sandbox = {
    status(): SandboxStatus {
      const here = sandboxHere(env);
      return { mode: sandboxMode(env, readConfig(env).sandbox), fixed: env.DRYDOCK_SANDBOX !== undefined, kind: here.kind, reason: here.kind ? null : here.reason, network: here.kind === 'seatbelt', test: lastTest, domains: DEFAULT_DOMAINS };
    },
    setMode(mode: SandboxStatus['mode']): SandboxStatus {
      writeConfig({ sandbox: mode }, env);
      log('sandbox mode', { mode });
      return sandbox.status();
    },
    async test(): Promise<SandboxStatus> {
      const here = sandboxHere(env);
      if (here.kind) lastTest = { ...(await selfTest(here, join(agents.agentHome(), 'tmp', 'self-test'))), at: new Date().toISOString() };
      return sandbox.status();
    },
  };
  // what agents learned: scored, kept or dropped without the user (learning.ts), every half hour
  // scoring what agents learned is background work: paused with the rest (Settings › Background work)
  const learning = new Learning({ store, profiles: () => profiles, agents: () => agents, automated: () => (readConfig(env).background === false ? 'background work is paused' : automated()), log });
  const services: Services = { store, bus, dispatcher, packages, ext, manager, auth, secrets, providers, clis, signIn, sandbox, agents, skills, profiles, home, scopes, changes, workspaces, pm, learning, backup, processes, packageFiles: new PackageFiles((id) => { const f = store.index.get('workspaces', id)?.props.folder; return typeof f === 'string' ? f : null; }), previews, net, passwords, presence, standing: new StandingApprovals(join(drydockHome(env), 'standing.json')), remote: new Remote(auth, env), flutter, devices, live: new Live(Number(env.DRYDOCK_EVENTS_KEPT ?? 1000)), startedAt: Date.now(), kick };

  packages.load();
  // after packages: a task's or spec's project is known only from its package's scopes
  profiles.backfillProjects();
  const caughtUp = store.reconcileAll();
  store.onChange(kick);
  watcher = new Watcher(store, 75, (e) => log('watcher error', { error: String(e) }));
  watcher.start();
  workspaces.mountAll();
  scopes.prune();
  // worktrees and branches that closed work left behind
  backup.start();
  // each workspace's default branch, learnt now so the command guard knows it before any push; hourly after,
  // a fetch too, which brings the main branch here up to what was merged on the server (fast-forward only)
  let first = true;
  const learnDefaults = () => {
    for (const w of store.index.list('workspaces', 500)) void (first ? workspaces.learnDefault(w.id) : workspaces.gitFetch(w.id)).catch(() => {});
    first = false;
  };
  learnDefaults();
  const defaultsTimer = setInterval(learnDefaults, 60 * 60_000);
  defaultsTimer.unref();
  try {
    changes.housekeep();
  } catch (e) {
    log('git housekeeping failed', { error: String(e) });
  }
  // the keeper: work an agent has and nobody is on wakes the PM, so workspaces move on by themselves
  const scorer = setInterval(() => void learning.score().catch((e) => log('scoring what agents learned failed', { error: String(e) })), Number(env.DRYDOCK_LEARN_MS ?? 30 * 60_000));
  const keeper = setInterval(() => void pm.keep().catch((e) => log('keeper failed', { error: String(e) })), Number(env.DRYDOCK_KEEP_MS ?? 60_000));
  keeper.unref();
  // scratch folders agents left untouched for days are cleared, now and every few hours
  const sweep = () => {
    try {
      agents.sweepScratch();
    } catch (e) {
      log('clearing old scratch folders failed', { error: String(e) });
    }
  };
  sweep();
  const sweeper = setInterval(sweep, 6 * 3600_000);
  sweeper.unref();

  const server = new ApiServer(auth, services, join(lib.data, 'log'), log, opts.webPort);
  await egress.start();
  await gate.start();
  port = await server.listen(opts.port ?? readConfig(env).port ?? DEFAULT_PORT);
  url = `http://127.0.0.1:${port}`;
  writeFileSync(runFile(env), JSON.stringify({ pid: process.pid, port, url, library: lib.root, startedAt: new Date().toISOString() }, null, 2) + '\n');

  // before 5 Nov 2026: projects become workspaces
  await workspaces.migrateProjects().catch((e) => log('moving projects to workspaces failed', { error: String(e) }));
  // before 4 Dec 2026: each workspace's own agents of one role become one shared agent
  try {
    pm.shareAgents();
  } catch (e) {
    log('sharing agents across workspaces failed', { error: String(e) });
  }
  // before 4 Dec 2026: agents get a level; those the PM made run by it
  try {
    pm.giveLevels();
  } catch (e) {
    log('giving agents their levels failed', { error: String(e) });
  }
  // every workspace has its PM
  pm.ensureAll();

  const tick = setInterval(() => dispatcher.runOnce().catch((e) => log('dispatcher failed', { error: String(e) })), TICK_MS);
  // packages' scheduled tools (watching what they keep): run by the daemon, never two of one at once
  const lastRun = new Map<string, number>();
  const running = new Set<string>();
  const scheduled = setInterval(() => {
    for (const p of packages.list()) {
      const m = packages.active(p.name)?.manifest;
      for (const s of m?.schedule ?? []) {
        const key = `${p.name} ${s.tool}`;
        if (running.has(key) || Date.now() - (lastRun.get(key) ?? 0) < s.every_s * 1000) continue;
        lastRun.set(key, Date.now());
        running.add(key);
        const decl = m!.tools.find((t) => t.name === s.tool);
        void ext
          .tool(p.name, s.tool, {}, { kind: 'daemon' }, { owner: 'daemon', timeoutMs: (decl?.timeout_s ?? 30) * 1000 })
          .catch((e) => log('scheduled tool failed', { package: p.name, tool: s.tool, error: String(e) }))
          .finally(() => running.delete(key));
      }
    }
  }, Number(env.DRYDOCK_SCHEDULE_TICK_MS ?? 5000));
  scheduled.unref();
  kick();
  // agent CLIs signed in here count as providers: look now, and again now and then
  const scanClis = () => {
    void clis.scan().catch((e) => log('CLI scan failed', { error: String(e) }));
    void skills.scan().catch((e) => log('skills scan failed', { error: String(e) }));
  };
  scanClis();
  // the wall, tried for real at every start: what Settings shows is what was seen to hold
  if (sandboxMode(env, readConfig(env).sandbox) !== 'off') void sandbox.test().catch((e) => log('sandbox self-test failed', { error: String(e) }));
  const rescan = setInterval(scanClis, CLI_SCAN_MS);
  log('daemon started', { url, library: lib.root, caughtUp, packages: packages.list().length });

  let stopping: Promise<void> | null = null;
  return {
    url,
    port,
    library: lib.root,
    auth,
    ext,
    dispatcher,
    stop() {
      stopping ??= (async () => {
        clearInterval(tick);
        clearInterval(defaultsTimer);
        clearInterval(scheduled);
        clearInterval(rescan);
        clearInterval(keeper);
        clearInterval(sweeper);
        clearInterval(scorer);
        backup.stop();
        agents.stopAll();
        devices.stopAll();
        egress.stop();
        gate.stop();
        signIn.stop();
        await processes.stopAll();
        passwords.lock();
        watcher?.stop();
        ext.stop();
        await server.close();
        index.close();
        secrets.close();
        rmSync(runFile(env), { force: true });
        log('daemon stopped');
      })();
      return stopping;
    },
  };
}
