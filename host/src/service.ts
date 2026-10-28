// Running the daemon as a background service the OS keeps alive: a launchd
// agent on macOS, a systemd user unit on Linux. Headless and independent of
// any app or terminal. (Windows: Phase 1 ships the desktop app, which starts
// the daemon itself.)
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

export const LABEL = 'com.drydock.daemon';

export interface ServiceSpec {
  node: string;
  tsx: string;
  main: string;
  port: number;
  home: string;
  log: string;
}

const xml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export function launchdPlist(s: ServiceSpec): string {
  const args = [s.node, '--import', s.tsx, s.main, '--port', String(s.port)].map((a) => `    <string>${xml(a)}</string>`).join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${LABEL}</string>
  <key>ProgramArguments</key>
  <array>
${args}
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>DRYDOCK_HOME</key>
    <string>${xml(s.home)}</string>
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <dict>
    <key>SuccessfulExit</key>
    <false/>
  </dict>
  <key>StandardOutPath</key>
  <string>${xml(s.log)}</string>
  <key>StandardErrorPath</key>
  <string>${xml(s.log)}</string>
</dict>
</plist>
`;
}

export function systemdUnit(s: ServiceSpec): string {
  const q = (a: string) => `"${a.replace(/(["\\])/g, '\\$1')}"`;
  return `[Unit]
Description=Drydock daemon
After=network.target

[Service]
ExecStart=${[s.node, '--import', s.tsx, s.main, '--port', String(s.port)].map(q).join(' ')}
Environment=${q(`DRYDOCK_HOME=${s.home}`)}
Restart=on-failure
StandardOutput=append:${s.log}
StandardError=append:${s.log}

[Install]
WantedBy=default.target
`;
}

const plistPath = () => join(homedir(), 'Library', 'LaunchAgents', `${LABEL}.plist`);
const unitPath = () => join(homedir(), '.config', 'systemd', 'user', 'drydock.service');

export function installService(s: ServiceSpec): string {
  if (process.platform === 'darwin') {
    const file = plistPath();
    mkdirSync(dirname(file), { recursive: true });
    if (existsSync(file)) execFileSync('launchctl', ['bootout', `gui/${process.getuid!()}`, file], { stdio: 'ignore' });
    writeFileSync(file, launchdPlist(s));
    execFileSync('launchctl', ['bootstrap', `gui/${process.getuid!()}`, file]);
    return file;
  }
  if (process.platform === 'linux') {
    const file = unitPath();
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, systemdUnit(s));
    execFileSync('systemctl', ['--user', 'daemon-reload']);
    execFileSync('systemctl', ['--user', 'enable', '--now', 'drydock.service']);
    return file;
  }
  throw new Error('a background service is supported on macOS and Linux; on Windows, the desktop app starts Drydock');
}

export function uninstallService(): boolean {
  if (process.platform === 'darwin') {
    const file = plistPath();
    if (!existsSync(file)) return false;
    execFileSync('launchctl', ['bootout', `gui/${process.getuid!()}`, file], { stdio: 'ignore' });
    rmSync(file);
    return true;
  }
  if (process.platform === 'linux') {
    const file = unitPath();
    if (!existsSync(file)) return false;
    execFileSync('systemctl', ['--user', 'disable', '--now', 'drydock.service'], { stdio: 'ignore' });
    rmSync(file);
    execFileSync('systemctl', ['--user', 'daemon-reload']);
    return true;
  }
  return false;
}

export const serviceInstalled = () => (process.platform === 'darwin' ? existsSync(plistPath()) : process.platform === 'linux' ? existsSync(unitPath()) : false);
