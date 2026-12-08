// What a sandboxed agent's tools need to work in the agents' own home rather
// than the user's (docs/agent-safety-plan.md, "Toolchains in the sandbox").
//
// Most tools keep their state where an environment variable says, or under
// HOME: an agent's HOME is the agents' home, so their caches land there. What
// breaks is the rest:
//   - a variable the user exported that names a folder in their own home
//     (GRADLE_USER_HOME, CARGO_HOME, GOPATH): it passes by its suffix, and that
//     folder is read only in the sandbox, so writes to it fail. Location
//     variables (JAVA_HOME, ANDROID_HOME, GOROOT) still pass: tools read there.
//   - tools that write next to themselves: npm's global prefix (Homebrew's),
//     and Flutter's bin/cache. npm gets a prefix of the agents'; Flutter gets a
//     copy per workspace (a clone: on APFS it shares the original's blocks).
//   - macOS frameworks, which find the home folder by the user's record, not
//     HOME (Xcode's DerivedData, Chrome's crash reporter): CFFIXED_USER_HOME.
//   - Xcode, which starts a sandbox of its own for Swift packages (macOS has
//     none inside another), and writes a few names in the per-user temp folder.
import { execFile, execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { delimiter, dirname, isAbsolute, join } from 'node:path';

/** Folders tools write their state to: left out, each falls back to one under HOME, the agents' home. */
const STATE_VARS = ['CARGO_HOME', 'PUB_CACHE', 'GOMODCACHE', 'GOCACHE', 'BUN_INSTALL', 'DENO_DIR', 'CP_HOME_DIR', 'ANDROID_USER_HOME', 'ANDROID_SDK_HOME', 'ANDROID_EMULATOR_HOME', 'ANDROID_AVD_HOME', 'PLAYWRIGHT_BROWSERS_PATH', 'PUPPETEER_CACHE_DIR', 'CYPRESS_CACHE_FOLDER', 'NPM_CONFIG_CACHE', 'npm_config_cache', 'YARN_CACHE_FOLDER', 'PIP_CACHE_DIR', 'UV_CACHE_DIR', 'POETRY_CACHE_DIR', 'GEM_HOME', 'GEM_SPEC_CACHE', 'NUGET_PACKAGES', 'COMPOSER_HOME', 'MAVEN_USER_HOME', 'SDKMAN_CANDIDATES_DIR', 'FLUTTER_ROOT'];

/** Wrappers on the agents' PATH (macOS): xcrun and xcodebuild, with Xcode's package sandbox off, since ours holds. */
export const AGENT_BIN = join(import.meta.dirname, '..', 'agent-bin');

/** The names Xcode and its tools make in macOS's per-user temp folder ($(getconf DARWIN_USER_TEMP_DIR)): written there whatever TMPDIR says. */
const XCODE_TEMP = ['TemporaryItems', 'TemporaryDirectory\\.', 'SchemeScriptAction-', 'Untitled-', 'xcrun_db', 'ibtoold-', '[^/]*-IBTOOLD-', 'ResultBundle_', '[0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12}(/|$)'];

let userTemp: string | null | undefined;
/** The per-user temp folder, as the kernel names it (macOS), or null. */
function darwinUserTemp(): string | null {
  if (userTemp !== undefined) return userTemp;
  userTemp = null;
  if (process.platform !== 'darwin') return userTemp;
  try {
    userTemp = realpathSync(execFileSync('/usr/bin/getconf', ['DARWIN_USER_TEMP_DIR'], { encoding: 'utf8', timeout: 5000 }).trim()).replace(/\/$/, '');
  } catch {}
  return userTemp;
}

/** The patterns a session may also write (Seatbelt): Xcode's names in the per-user temp folder. */
export function tempMatch(): string[] {
  const t = darwinUserTemp();
  if (!t) return [];
  const esc = t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return [`^${esc}/(${XCODE_TEMP.join('|')})`];
}

/**
 * The environment a sandboxed session's tools need, over the one it already
 * has (`base`, with HOME the agents' home): what to set, and null for what to
 * leave out. Makes the folders it names.
 */
export function toolEnv(base: NodeJS.ProcessEnv, agentHome: string, userHome: string): Record<string, string | null> {
  const out: Record<string, string | null> = {};
  for (const k of STATE_VARS) if (k in base) out[k] = null;
  const npm = join(agentHome, '.npm-global');
  const go = join(agentHome, 'go');
  const bins = [join(npm, 'bin'), join(go, 'bin'), join(agentHome, '.cargo', 'bin'), join(agentHome, '.pub-cache', 'bin'), join(agentHome, '.local', 'bin')];
  for (const d of [...bins, join(agentHome, 'Library', 'Application Support'), join(agentHome, 'Library', 'Caches'), join(agentHome, 'Library', 'Preferences'), join(agentHome, 'Library', 'pnpm')]) mkdirSync(d, { recursive: true });
  // npm's global installs go to its prefix, Homebrew's or the node install's: the agents' own instead
  out.NPM_CONFIG_PREFIX = npm;
  out.npm_config_prefix = null;
  out.PNPM_HOME = join(agentHome, 'Library', 'pnpm');
  out.GOPATH = go;
  // Java finds the home folder by the user's record, not HOME: Gradle, Maven and Android's tools would write in the user's
  out.GRADLE_USER_HOME = join(agentHome, '.gradle');
  out.JAVA_TOOL_OPTIONS = `-Duser.home=${agentHome}`;
  // rustup's toolchains are read where the user has them (read only): its proxies need them to run cargo
  const rustup = base.RUSTUP_HOME && isAbsolute(base.RUSTUP_HOME) ? base.RUSTUP_HOME : join(userHome, '.rustup');
  out.RUSTUP_HOME = existsSync(rustup) ? rustup : null;
  if (process.platform === 'darwin') {
    // Foundation, Xcode and Chrome find the home folder by the user's record, not HOME
    out.CFFIXED_USER_HOME = agentHome;
  }
  const pre = [...(process.platform === 'darwin' ? [AGENT_BIN] : []), ...bins, out.PNPM_HOME];
  out.PATH = [...pre, ...(base.PATH ?? '').split(delimiter).filter((p) => p && !pre.includes(p))].join(delimiter);
  return out;
}

// ── Flutter: a copy of the user's for each workspace ──

export interface FlutterSource {
  root: string;
  version: string;
}

/** The user's Flutter SDK: FLUTTER_ROOT, or the one on PATH, where it really is. */
export function flutterSource(env: NodeJS.ProcessEnv): FlutterSource | null {
  const roots: string[] = [];
  if (env.FLUTTER_ROOT && isAbsolute(env.FLUTTER_ROOT)) roots.push(env.FLUTTER_ROOT);
  for (const d of (env.PATH ?? '').split(delimiter)) {
    const bin = join(d, 'flutter');
    if (d && isAbsolute(d) && existsSync(bin)) {
      try {
        roots.push(dirname(dirname(realpathSync(bin))));
      } catch {}
    }
  }
  for (const r of roots) {
    let root: string;
    try {
      root = realpathSync(r);
    } catch {
      continue;
    }
    if (!existsSync(join(root, 'bin', 'flutter'))) continue;
    return { root, version: flutterVersion(root) };
  }
  return null;
}

function flutterVersion(root: string): string {
  for (const read of [() => readFileSync(join(root, 'version'), 'utf8').trim(), () => String(JSON.parse(readFileSync(join(root, 'bin', 'cache', 'flutter.version.json'), 'utf8')).frameworkVersion ?? '')]) {
    try {
      const v = read();
      if (v) return v;
    } catch {}
  }
  // a git checkout without a version file: what it was built from
  try {
    return `built ${statSync(join(root, 'bin', 'cache')).mtimeMs}`;
  } catch {
    return 'unknown';
  }
}

/** Is it a Flutter or Dart project: a pubspec.yaml in the folder, or a level or two down (app/, apps/mobile/)? */
export function isFlutterProject(folder: string, depth = 2): boolean {
  if (existsSync(join(folder, 'pubspec.yaml'))) return true;
  if (depth === 0) return false;
  let names: string[] = [];
  try {
    names = readdirSync(folder);
  } catch {
    return false;
  }
  return names.some((n) => !n.startsWith('.') && !['node_modules', 'build', 'Pods', 'vendor'].includes(n) && statSafe(join(folder, n)) && isFlutterProject(join(folder, n), depth - 1));
}
const statSafe = (p: string) => {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
};

const copyArgs = (from: string, to: string): [string, string[]] => (process.platform === 'darwin' ? ['/bin/cp', ['-cRp', from, to]] : ['cp', ['-a', '--reflink=auto', from, to]]);
const run = (cmd: string, args: string[], opts: { env?: NodeJS.ProcessEnv; timeout: number }) =>
  new Promise<void>((done, fail) => execFile(cmd, args, { ...opts, maxBuffer: 16 * 1024 * 1024 }, (err, _out, stderr) => (err ? fail(new Error(`${cmd} ${args[0]}: ${String(stderr || err.message).trim().split('\n').slice(-1)[0]}`)) : done())));

/** A Flutter version as a release tag names it (3.44.9, 3.45.0-0.1.pre): nothing else reaches git. */
export const FLUTTER_VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?$/;

/** The Flutter version a project pins, where version managers keep it: .fvmrc, .fvm/fvm_config.json, .tool-versions, mise. */
export function flutterPin(folder: string): string | null {
  const read = (f: string) => {
    try {
      return readFileSync(join(folder, f), 'utf8');
    } catch {
      return null;
    }
  };
  const found = [
    () => JSON.parse(read('.fvmrc') ?? 'null')?.flutter,
    () => JSON.parse(read('.fvm/fvm_config.json') ?? 'null')?.flutterSdkVersion,
    () => /^flutter\s+(\S+)/m.exec(read('.tool-versions') ?? '')?.[1],
    () => /^\s*flutter\s*=\s*["']([^"']+)["']/m.exec(read('.mise.toml') ?? read('mise.toml') ?? '')?.[1],
  ];
  for (const f of found) {
    try {
      const v = String(f() ?? '').replace(/-stable$/, '');
      if (FLUTTER_VERSION.test(v)) return v;
    } catch {}
  }
  return null;
}

/** The platforms a Flutter project has folders for: what its copy fetches ahead (flutter precache), outside the sandbox. */
const PLATFORMS = ['ios', 'android', 'macos', 'web', 'linux', 'windows'];

/**
 * Each workspace's own Flutter: a copy of the user's that its agents may write
 * (bin/cache, its stamps and the artifacts it fetches), made by the daemon
 * outside the sandbox. At the user's version, or at the one the workspace
 * pins (its setting, else the project's version-manager file): then the
 * copy's git checkout moves to that release and the daemon downloads its
 * engine. Either way the artifacts for the project's platforms are fetched
 * ahead, so agents never need Google's download host. Made again when what
 * it should be changes. One per workspace, so what one workspace's code does
 * to it reaches no other.
 */
export class FlutterCopies {
  private making = new Map<string, Promise<string | null>>();
  private started = new Map<string, { at: string; version: string; download: boolean }>();
  private failed = new Map<string, string>();

  /** A copy being made now: since when, at which release, and whether that release is downloaded (another than the user's). */
  busy(wsId: string): { at: string; version: string; download: boolean } | null {
    return this.started.get(wsId) ?? null;
  }

  constructor(
    private d: {
      /** where the copies live: <root>/<workspace>/flutter */
      root: string;
      env: NodeJS.ProcessEnv;
      agentHome: () => string;
      log: (msg: string, data?: Record<string, unknown>) => void;
      /** how long making one may take (downloads included) */
      timeoutMs?: number;
    },
  ) {}

  /** where every workspace's copy lives */
  get root(): string {
    return this.d.root;
  }

  dirOf(wsId: string): string {
    return join(this.d.root, wsId, 'flutter');
  }

  /** What a workspace's Flutter is and would be: the user's, the project's pin, the setting, the copy's, and why it could not be made. */
  state(wsId: string, folder: string | null | undefined, setting: string | null): { project: boolean; installed: string | null; pinned: string | null; setting: string | null; copy: string | null; error: string | null } {
    const src = flutterSource(this.d.env);
    let copy: string | null = null;
    try {
      copy = JSON.parse(readFileSync(join(this.d.root, wsId, 'flutter.json'), 'utf8')).version ?? null;
    } catch {}
    return { project: Boolean(folder && isFlutterProject(folder)), installed: src?.version ?? null, pinned: folder ? flutterPin(folder) : null, setting, copy, error: this.failed.get(wsId) ?? null };
  }

  /** The workspace's copy, made or remade first when it is not what it should be; null when it needs none (or it cannot be made). */
  async ready(wsId: string, folder: string | null | undefined, setting: string | null = null): Promise<string | null> {
    if (!folder || !isFlutterProject(folder)) return null;
    const src = flutterSource(this.d.env);
    if (!src) return null;
    const pinned = setting ?? flutterPin(folder);
    const version = pinned && FLUTTER_VERSION.test(pinned) ? pinned : src.version;
    const platforms = PLATFORMS.filter((p) => statSafe(join(folder, p)));
    const dir = this.dirOf(wsId);
    const stamp = join(this.d.root, wsId, 'flutter.json');
    // the user's own version follows their install; a pinned one stays put when they update
    const want = JSON.stringify({ version, ...(version === src.version && !pinned ? { source: src.root } : {}), platforms });
    try {
      if (readFileSync(stamp, 'utf8') === want && existsSync(join(dir, 'bin', 'flutter'))) return dir;
    } catch {}
    const going = this.making.get(wsId);
    if (going) return going;
    this.started.set(wsId, { at: new Date().toISOString(), version, download: version !== src.version });
    const make = this.make(wsId, src, version, platforms, dir, stamp, want).finally(() => (this.making.delete(wsId), this.started.delete(wsId)));
    this.making.set(wsId, make);
    return make;
  }

  private async make(wsId: string, src: FlutterSource, version: string, platforms: string[], dir: string, stamp: string, want: string): Promise<string | null> {
    const t0 = Date.now();
    const timeout = this.d.timeoutMs ?? 1_200_000;
    // made where it stays: Flutter writes its own path into what it builds
    const home = this.d.agentHome();
    const env: NodeJS.ProcessEnv = { ...this.d.env, HOME: home, FLUTTER_ROOT: dir, PATH: [join(dir, 'bin'), this.d.env.PATH ?? ''].join(delimiter) };
    delete env.PUB_CACHE;
    const flutter = (args: string[]) => run(join(dir, 'bin', 'flutter'), [...args, '--suppress-analytics'], { env, timeout });
    try {
      mkdirSync(dirname(dir), { recursive: true });
      rmSync(stamp, { force: true });
      rmSync(dir, { recursive: true, force: true });
      await run(...copyArgs(src.root, dir), { timeout });
      if (version !== src.version) {
        // another release: the copy's own checkout moves to its tag (fetched when the user's has not got it), and its cache goes, to be fetched for that release
        const tag = `refs/tags/${version}`;
        const has = await run('git', ['-C', dir, 'rev-parse', '-q', '--verify', tag], { timeout: 30_000 }).then(() => true, () => false);
        if (!has) await run('git', ['-C', dir, 'fetch', '--no-tags', 'origin', `+${tag}:${tag}`], { timeout });
        await run('git', ['-C', dir, 'checkout', '-q', '--force', '--detach', tag], { timeout });
        rmSync(join(dir, 'bin', 'cache'), { recursive: true, force: true });
      }
      // what a first run writes and downloads (its stamps, the tool, the engine for this release) is written now, outside the sandbox
      await flutter(['--version']);
      if (platforms.length) await flutter(['precache', ...platforms.map((p) => `--${p}`)]).catch((e) => this.d.log('a Flutter copy did not fetch every platform ahead', { workspace: wsId, error: String(e) }));
      writeFileSync(stamp, want);
      this.failed.delete(wsId);
      this.d.log('a workspace has its own Flutter', { workspace: wsId, version, platforms, ms: Date.now() - t0 });
      return dir;
    } catch (e) {
      rmSync(dir, { recursive: true, force: true });
      this.failed.set(wsId, `Flutter ${version}: ${(e as Error).message}`);
      this.d.log('could not make a Flutter for a workspace', { workspace: wsId, version, error: String(e) });
      return null;
    }
  }

  /** A removed workspace's copy goes with it. */
  forget(wsId: string): void {
    rmSync(join(this.d.root, wsId), { recursive: true, force: true });
    this.failed.delete(wsId);
  }
}
