// Installs the vendor hook bridge (bin/drydock-hook.mjs) into agent CLIs'
// settings, and takes it out again. Only Drydock's own entry is touched,
// found by its command; everything else in the file stays as it was. A file
// that is not valid JSON is left alone.
//   Claude Code  ~/.claude/settings.json   hooks.PreToolUse  (timeout in seconds)
//   Codex        ~/.codex/hooks.json       hooks.PreToolUse  (needs codex_hooks = true under [features] in config.toml)
//   Gemini CLI   ~/.gemini/settings.json   hooks.BeforeTool  (timeout in milliseconds)
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

export type Vendor = 'claude' | 'codex' | 'gemini';
export const VENDORS: Vendor[] = ['claude', 'codex', 'gemini'];

const SCRIPT = join(import.meta.dirname, '..', '..', 'bin', 'drydock-hook.mjs');
const MARK = 'drydock-hook.mjs';

interface Target {
  name: string;
  dir: string;
  file: string;
  event: string;
  entry: (command: string) => object;
  note?: string;
}

const target = (v: Vendor, home: string): Target =>
  ({
    claude: { name: 'Claude Code', dir: join(home, '.claude'), file: join(home, '.claude', 'settings.json'), event: 'PreToolUse', entry: (command: string) => ({ matcher: '*', hooks: [{ type: 'command', command, timeout: 10 }] }) },
    codex: {
      name: 'Codex',
      dir: join(home, '.codex'),
      file: join(home, '.codex', 'hooks.json'),
      event: 'PreToolUse',
      entry: (command: string) => ({ hooks: [{ type: 'command', command, timeout: 10 }] }),
      note: 'Codex runs hooks only with codex_hooks = true under [features] in ~/.codex/config.toml.',
    },
    gemini: { name: 'Gemini CLI', dir: join(home, '.gemini'), file: join(home, '.gemini', 'settings.json'), event: 'BeforeTool', entry: (command: string) => ({ matcher: '.*', hooks: [{ type: 'command', name: 'drydock', command, timeout: 10000 }] }) },
  })[v];

const q = (a: string) => (/[^\w@%+=:,./-]/.test(a) ? `'${a.replace(/'/g, `'\\''`)}'` : a);

/** The command a CLI runs: node and the hook script, with DRYDOCK_HOME when it is not the default. */
export function hookCommand(v: Vendor, drydockHome: string | undefined): string {
  return `${drydockHome ? `DRYDOCK_HOME=${q(drydockHome)} ` : ''}${q(process.execPath)} ${q(SCRIPT)} ${v}`;
}

type Settings = { hooks?: Record<string, { hooks?: { command?: string }[] }[]> } & Record<string, unknown>;

function read(file: string): Settings {
  if (!existsSync(file)) return {};
  const text = readFileSync(file, 'utf8');
  if (!text.trim()) return {};
  try {
    const parsed = JSON.parse(text);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
  } catch {}
  throw new Error(`${file} is not valid JSON, so Drydock leaves it alone. Fix it, then run this again.`);
}

function write(file: string, s: Settings): void {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.drydock-tmp`;
  writeFileSync(tmp, JSON.stringify(s, null, 2) + '\n');
  renameSync(tmp, file);
}

const ours = (e: { hooks?: { command?: string }[] }) => (e.hooks ?? []).some((h) => h.command?.includes(MARK));

/** Drydock's entry taken out; empty lists and an empty hooks object it leaves behind go too. */
function without(s: Settings, event: string): Settings {
  const list = s.hooks?.[event];
  if (!list) return s;
  const kept = list.filter((e) => !ours(e));
  if (kept.length === list.length) return s;
  const hooks = { ...s.hooks };
  if (kept.length) hooks[event] = kept;
  else delete hooks[event];
  const { hooks: _, ...rest } = s;
  return Object.keys(hooks).length ? { ...rest, hooks } : rest;
}

export interface BridgeStatus {
  vendor: Vendor;
  name: string;
  file: string;
  /** the CLI's settings folder exists: it has been used on this machine */
  present: boolean;
  installed: boolean;
  note: string | null;
}

export function status(v: Vendor, home: string): BridgeStatus {
  const t = target(v, home);
  let installed = false;
  try {
    installed = (read(t.file).hooks?.[t.event] ?? []).some(ours);
  } catch {}
  return { vendor: v, name: t.name, file: t.file, present: existsSync(t.dir), installed, note: t.note ?? null };
}

export function install(v: Vendor, home: string, drydockHome: string | undefined): BridgeStatus {
  const t = target(v, home);
  const s = without(read(t.file), t.event);
  write(t.file, { ...s, hooks: { ...s.hooks, [t.event]: [...(s.hooks?.[t.event] ?? []), t.entry(hookCommand(v, drydockHome))] } });
  return status(v, home);
}

export function uninstall(v: Vendor, home: string): BridgeStatus {
  const t = target(v, home);
  if (existsSync(t.file)) {
    const before = read(t.file);
    const after = without(before, t.event);
    if (after !== before) write(t.file, after);
  }
  return status(v, home);
}
