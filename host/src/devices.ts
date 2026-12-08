// Running a workspace's app on a phone or simulator (docs/agent-safety-plan.md,
// "Toolchains in the sandbox"). Agents build and test inside the sandbox; a
// phone needs what the sandbox keeps from them: the USB and Wi-Fi link to the
// device, and the signing certificate and profiles in the user's keychain. So
// the daemon runs it, outside the sandbox, as the user, and only when the user
// presses Run (in the shell or from their phone). The command is the user's,
// kept on the workspace, which only Drydock writes: an agent can neither set
// it nor start it.
import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Entity } from '@drydock/sdk';
import type { Store } from './store.js';
import { isFlutterProject } from './toolchains.js';

const KEEP_LINES = 400;
const KILL_AFTER_MS = 5000;

export class DeviceError extends Error {
  constructor(
    message: string,
    readonly kind: 'invalid' | 'not-found' | 'conflict' = 'invalid',
  ) {
    super(message);
  }
}

export interface Device {
  id: string;
  name: string;
  platform: string;
  /** a simulator or emulator, not a real device */
  emulator: boolean;
}

export interface DeviceRun {
  running: boolean;
  command: string | null;
  device: string | null;
  startedAt: number | null;
  endedAt: number | null;
  exitCode: number | null;
  lines: string[];
}

export class DeviceRuns {
  private runs = new Map<string, { child: ChildProcess | null; run: DeviceRun }>();

  constructor(
    private d: {
      store: Store;
      /** the user's own environment: their PATH, their home, their keychain */
      env: NodeJS.ProcessEnv;
      log: (msg: string, data?: Record<string, unknown>) => void;
    },
  ) {}

  private ws(id: string): Entity {
    const w = this.d.store.index.get('workspaces', id);
    if (!w) throw new DeviceError(`there is no workspace ${id}`, 'not-found');
    return w;
  }

  private folderOf(w: Entity): string {
    if (typeof w.props.folder !== 'string' || !w.props.folder) throw new DeviceError('the workspace has no folder');
    return w.props.folder;
  }

  /** The command the user set, and the one Drydock suggests from the project. */
  settings(id: string): { command: string | null; suggested: string | null } {
    const w = this.ws(id);
    const folder = typeof w.props.folder === 'string' ? w.props.folder : null;
    return { command: typeof w.props.deviceCommand === 'string' ? w.props.deviceCommand : null, suggested: folder && isFlutterProject(folder, 0) ? 'flutter run --release -d {device}' : null };
  }

  /** The user's own: what runs on Run, in the workspace's folder. {device} is the device chosen. */
  setCommand(id: string, command: string | null): { command: string | null; suggested: string | null } {
    const w = this.ws(id);
    const c = command?.trim() || null;
    this.d.store.write('workspaces', w.id, { ...w.props, deviceCommand: c }, w.body ?? null, { kind: 'user' });
    return this.settings(id);
  }

  /** The phones and simulators this computer sees: Flutter's list in a Flutter project, else Xcode's. */
  async devices(id: string): Promise<Device[]> {
    const folder = this.folderOf(this.ws(id));
    if (isFlutterProject(folder, 0)) {
      const out = await this.exec('flutter', ['devices', '--machine'], folder, 60_000);
      const start = out.indexOf('[');
      const list = start >= 0 ? (JSON.parse(out.slice(start)) as { id: string; name: string; targetPlatform?: string; emulator?: boolean; isSupported?: boolean }[]) : [];
      return list.filter((x) => x.isSupported !== false).map((x) => ({ id: x.id, name: x.name, platform: x.targetPlatform ?? '', emulator: Boolean(x.emulator) }));
    }
    if (process.platform !== 'darwin') return [];
    const dir = mkdtempSync(join(tmpdir(), 'drydock-devices-'));
    try {
      await this.exec('xcrun', ['devicectl', 'list', 'devices', '--json-output', join(dir, 'out.json')], folder, 60_000);
      const json = JSON.parse(readFileSync(join(dir, 'out.json'), 'utf8')) as { result?: { devices?: { identifier: string; deviceProperties?: { name?: string }; hardwareProperties?: { platform?: string; udid?: string } }[] } };
      return (json.result?.devices ?? []).map((x) => ({ id: x.hardwareProperties?.udid ?? x.identifier, name: x.deviceProperties?.name ?? x.identifier, platform: x.hardwareProperties?.platform ?? '', emulator: false }));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  private exec(cmd: string, args: string[], cwd: string, timeout: number): Promise<string> {
    return new Promise((done, fail) =>
      execFile(cmd, args, { cwd, env: this.d.env, timeout, maxBuffer: 8 * 1024 * 1024 }, (err, out, stderr) => (err ? fail(new DeviceError(`${cmd} ${args[0]} failed: ${String(stderr || err.message).trim().split('\n').slice(-1)[0]}`)) : done(out))),
    );
  }

  status(id: string): DeviceRun {
    this.ws(id);
    return this.runs.get(id)?.run ?? { running: false, command: null, device: null, startedAt: null, endedAt: null, exitCode: null, lines: [] };
  }

  /** Run the workspace's command for a device, as the user, outside the sandbox. One at a time per workspace. */
  run(id: string, device: string | null): DeviceRun {
    const w = this.ws(id);
    const folder = this.folderOf(w);
    const { command } = this.settings(id);
    if (!command) throw new DeviceError('set the command first, in Workspace settings › Run on a device');
    if (this.runs.get(id)?.run.running) throw new DeviceError('it is running already: stop it first', 'conflict');
    if (command.includes('{device}') && !device) throw new DeviceError('choose a device');
    // the device goes in as a variable, never as text in the command: a name like "Ann's iPhone" stays one word
    const line = command.replaceAll('{device}', '"$DRYDOCK_DEVICE"');
    const run: DeviceRun = { running: true, command: device ? command.replaceAll('{device}', device) : command, device, startedAt: Date.now(), endedAt: null, exitCode: null, lines: [] };
    const child = spawn('/bin/sh', ['-c', line], { cwd: folder, env: { ...this.d.env, DRYDOCK_DEVICE: device ?? '' }, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    const entry = { child: child as ChildProcess | null, run };
    this.runs.set(id, entry);
    const keep = (chunk: Buffer) => {
      for (const l of chunk.toString('utf8').split(/\r?\n/)) if (l.trim()) run.lines.push(l.slice(0, 2000));
      if (run.lines.length > KEEP_LINES) run.lines.splice(0, run.lines.length - KEEP_LINES);
    };
    child.stdout?.on('data', keep);
    child.stderr?.on('data', keep);
    const end = (code: number | null) => {
      if (!run.running) return;
      Object.assign(run, { running: false, endedAt: Date.now(), exitCode: code });
      entry.child = null;
      this.d.log('a device run ended', { workspace: id, code });
    };
    child.on('error', (e) => (run.lines.push(String(e.message)), end(-1)));
    child.on('exit', (code, signal) => end(code ?? (signal ? -1 : null)));
    this.d.log('a device run started', { workspace: id, device });
    return run;
  }

  /** Stop the workspace's run, and what it started. */
  stop(id: string): DeviceRun {
    const entry = this.runs.get(id);
    const child = entry?.child;
    if (child?.pid) {
      const kill = (sig: NodeJS.Signals) => {
        try {
          process.kill(-child.pid!, sig);
        } catch {}
      };
      kill('SIGTERM');
      setTimeout(() => entry?.run.running && kill('SIGKILL'), KILL_AFTER_MS).unref();
    }
    return this.status(id);
  }

  /** At shutdown: nothing is left running. */
  stopAll(): void {
    for (const id of this.runs.keys()) this.stop(id);
  }
}
