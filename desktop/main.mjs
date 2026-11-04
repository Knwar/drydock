// The desktop app: a window onto the web shell, and nothing more. All logic is
// in the daemon, which runs on its own (headless) and keeps running when this
// window closes. This app attaches to a running daemon, or starts one.
//
// Kept to the plan's three rules: pages load from the daemon's loopback origin,
// never file://; contextIsolation and the renderer sandbox stay on and pages
// get no Electron or Node APIs (they talk to the daemon only); the extension
// host is a child of the daemon, not of this app.
import { app, BrowserWindow, dialog, session, shell } from 'electron';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const HOME = process.env.DRYDOCK_HOME ?? join(homedir(), '.drydock');
const CLI = join(ROOT, 'bin', 'drydock.js');
/** The Node that runs the daemon. The daemon is never run inside Electron's own runtime. */
const NODE = process.env.DRYDOCK_NODE ?? 'node';
const SMOKE = process.env.DRYDOCK_SMOKE === '1';

const readJson = (file) => {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
};

/** The running daemon's address, when it answers. */
async function running() {
  const run = readJson(join(HOME, 'daemon.json'));
  if (!run?.url) return null;
  try {
    const res = await fetch(`${run.url}/app/`, { signal: AbortSignal.timeout(1500) });
    return res.ok || res.status === 503 ? run.url : null;
  } catch {
    return null;
  }
}

const cli = (...args) => spawnSync(NODE, [CLI, ...args], { env: { ...process.env, DRYDOCK_HOME: HOME }, encoding: 'utf8' });

/** Find the daemon, or set up a library and start one. */
async function daemon() {
  const url = await running();
  if (url) return url;
  if (!readJson(join(HOME, 'config.json'))?.library && !readJson(join(HOME, 'config.json'))?.workspace) {
    const pick = await dialog.showOpenDialog({ title: 'Choose a folder for your Drydock library', buttonLabel: 'Use this folder', properties: ['openDirectory', 'createDirectory'] });
    if (pick.canceled || !pick.filePaths[0]) return null;
    const init = cli('init', pick.filePaths[0]);
    if (init.status !== 0) throw new Error(init.stderr || init.stdout || 'could not set up the library');
  }
  const start = cli('start');
  if (start.error) throw new Error(`Drydock needs Node.js to run its daemon (${start.error.message}). Install Node 22 or newer.`);
  if (start.status !== 0) throw new Error(start.stderr || start.stdout || 'the daemon did not start');
  const url2 = await running();
  if (!url2) throw new Error('the daemon started but does not answer');
  return url2;
}

function lockDown(origin) {
  // nothing a page asks for (camera, notifications, …) is granted
  session.defaultSession.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
  app.on('web-contents-created', (_e, wc) => {
    // links to anywhere else open in the user's browser, never in this app
    wc.setWindowOpenHandler(({ url }) => {
      if (/^https?:\/\//.test(url)) shell.openExternal(url);
      return { action: 'deny' };
    });
    wc.on('will-navigate', (e, url) => {
      if (new URL(url).origin === origin) return;
      e.preventDefault();
      if (/^https?:\/\//.test(url)) shell.openExternal(url);
    });
    wc.on('will-attach-webview', (e) => e.preventDefault());
  });
}

async function main() {
  await app.whenReady();
  let url;
  try {
    url = await daemon();
  } catch (e) {
    if (SMOKE) {
      console.error(`smoke: ${e.message}`);
      app.exit(1);
    }
    dialog.showErrorBox('Drydock could not start', String(e.message ?? e));
    return app.quit();
  }
  if (!url) return app.quit();
  lockDown(new URL(url).origin);

  const win = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 720,
    minHeight: 480,
    title: 'Drydock',
    backgroundColor: '#0a0a0a',
    show: !SMOKE,
    webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false, webSecurity: true, spellcheck: true },
  });
  win.webContents.on('did-finish-load', async () => {
    if (!SMOKE) return;
    // the shell renders once it has a session; give it a moment, then report what it shows
    await new Promise((r) => setTimeout(r, 1500));
    const text = await win.webContents.executeJavaScript('document.body.innerText.slice(0, 200)');
    console.log(`smoke: loaded ${win.webContents.getURL()} :: ${text.replace(/\s+/g, ' ')}`);
    app.exit(0);
  });
  await win.loadURL(`${url}/app/`);
}

// one window per app; a second launch focuses the first
if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => BrowserWindow.getAllWindows()[0]?.focus());
  // closing the window quits the app; the daemon keeps running (it is a service, not part of this window)
  app.on('window-all-closed', () => app.quit());
  main();
}
