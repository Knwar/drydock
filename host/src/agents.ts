// Agents Drydock runs itself, over the Agent Client Protocol (ACP). An option
// is an agent plus a sign-in: the agent's own CLI login (a subscription, found
// by the CLI scanner) or an API-key profile. A run:
//   1. picks an option: the one asked for, else the default, then agent.select
//      filters may choose another;
//   2. writes a session record (collection `sessions`, written by the daemon only);
//   3. starts the agent's ACP adapter in the session's folder (or a fresh git
//      worktree), with Drydock's MCP server injected under a token minted for
//      this session alone;
//   4. per prompt: agent.run.before filters add context (capped per package and
//      in total, the sizes kept on the record), the agent's progress goes to the
//      transcript and agent.run.stream, and agent.run.after follows.
// A subscription is used only by running the vendor's own CLI or SDK, which
// signs in by itself; Drydock never touches its credentials.
import { spawn, type ChildProcess } from 'node:child_process';
import { attempt, run } from './git.js';
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, isAbsolute, join, resolve, sep } from 'node:path';
import { readOnlyCommand, staysInside } from './command-check.js';
import { guard, keyReadRules } from './command-guard.js';
import { homedir } from 'node:os';
import { Readable, Writable } from 'node:stream';
import { client, methods, ndJsonStream, PROTOCOL_VERSION, type ClientConnection, type ContentBlock, type NewSessionResponse, type PromptResponse, type RequestPermissionRequest, type RequestPermissionResponse, type SessionUpdate } from '@agentclientprotocol/sdk/unstable';
import { SESSIONS_SCHEMA, type AgentKind, type Entity, type AgentOption, type AgentUsage, type Caller, type CliAgent, type HookPayload, type PendingPermission, type ProviderKind, type ProviderProfile, type TranscriptEntry } from '@drydock/sdk';
import type { Auth } from './auth.js';
import { claudePlanUsage, type PlanUsage } from './claude-usage.js';
import { codexPlanUsage } from './codex-usage.js';
import { searchDirs } from './clis.js';
import { AGENT_DOMAINS, DEFAULT_DOMAINS, type Egress } from './egress.js';
import { real, sandboxHere, sessionPolicy, toolchainDirs, wrap, type SandboxMode } from './sandbox.js';
import { newId } from './files.js';
import type { HookBus } from './hook-bus.js';
import { keyName, openrouterBase } from './providers.js';
import type { Secrets } from './secrets.js';

/**
 * What an agent's environment may hold from the daemon's (docs/deploy-plan.md
 * 11.3 L5): a list of what tools need, not a list of what to drop, so a key
 * exported in the user's shell (AWS_ACCESS_KEY_ID, GITHUB_TOKEN, DATABASE_URL),
 * the ssh-agent and the password managers' sessions never reach a model.
 * Toolchains' folders (JAVA_HOME, FLUTTER_ROOT, NVM_DIR) pass by their suffix.
 */
const AGENT_ENV = new Set(['PATH', 'HOME', 'USER', 'LOGNAME', 'SHELL', 'TMPDIR', 'TMP', 'TEMP', 'TERM', 'COLORTERM', 'TERM_PROGRAM', 'LANG', 'TZ', 'EDITOR', 'VISUAL', 'PAGER', 'HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'ALL_PROXY', 'http_proxy', 'https_proxy', 'no_proxy', 'all_proxy', 'NODE_EXTRA_CA_CERTS', 'SSL_CERT_FILE', 'SSL_CERT_DIR', 'REQUESTS_CA_BUNDLE', 'CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'ANTHROPIC_BASE_URL', 'OPENAI_BASE_URL', 'VIRTUAL_ENV', 'CONDA_PREFIX', 'GOPATH', 'GOROOT']);
const agentMay = (k: string) => AGENT_ENV.has(k) || /^(LC_|XDG_|CLAUDE_CODE_)/.test(k) || /_(HOME|ROOT|DIR)$/.test(k);

/** An agent's environment: the daemon's, kept to AGENT_ENV, then its launch's own (a value, or null to leave it out). */
export function agentEnv(base: NodeJS.ProcessEnv, launch: Record<string, string | null> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(base)) if (v !== undefined && agentMay(k)) env[k] = v;
  for (const [k, v] of Object.entries(launch)) v === null ? delete env[k] : (env[k] = v);
  return env;
}
import type { Store } from './store.js';

const INSTALL = join(import.meta.dirname, '..', '..');
/** Where the agents' own home is, in Drydock's. */
export const agentHomeOf = (drydockHome: string) => join(drydockHome, 'agent-home');
const BIN = join(INSTALL, 'bin', 'drydock.js');
const CLAUDE_ADAPTER = join(createRequire(import.meta.url).resolve('@agentclientprotocol/claude-agent-acp/package.json'), '..', 'dist', 'index.js');

/** agent.run.before: at most this many characters from one package, and in all. */
export const CONTEXT_PER_SOURCE = 4000;
export const CONTEXT_TOTAL = 12000;
const TOKEN_TTL_MS = 24 * 3600_000;
const INTERRUPTED = 'Drydock stopped while it was working';
/** Runs that may be run again after they were cut off: a conversation's, or a wake's (a delegated task follows its own run). */
const RETRYABLE = ['home', 'wake'];
/** Plan usage is read again after this long, or after a run on that plan. */
const PLAN_USAGE_TTL_MS = 5 * 60_000;

const CLAUDE_PLAN_NOTICE = 'Runs use your Claude plan’s usage limits, the same as using Claude Code yourself (Anthropic help center, 7 Oct 2026).';

export class AgentError extends Error {
  constructor(
    message: string,
    readonly kind: 'invalid' | 'forbidden' | 'not-found' | 'vetoed' = 'invalid',
  ) {
    super(message);
  }
}

interface Launch {
  command: string;
  args: string[];
  /** variables to set, and (null) to remove so a subscription is not overridden by a stray key */
  env: Record<string, string | null>;
}

interface Spec {
  agent: AgentKind;
  name: string;
  vendor: string;
  keyKind: ProviderKind;
  keyEnv: string;
  /** how to start its ACP adapter; a string says why it cannot */
  launch(cli: CliAgent | undefined, dirs: string[]): Omit<Launch, 'env'> | string;
  /** how to point it at OpenRouter instead of its own vendor: the environment for a key, a model and OpenRouter's API root. Without it, the engine cannot be */
  gateway?(key: string, model: string, base: string): Record<string, string | null>;
}

const find = (bin: string, dirs: string[]) => dirs.map((d) => join(d, bin)).find((p) => existsSync(p)) ?? null;

const SPECS: Spec[] = [
  {
    agent: 'claude',
    name: 'Claude Code',
    vendor: 'anthropic',
    keyKind: 'anthropic',
    keyEnv: 'ANTHROPIC_API_KEY',
    // the adapter runs the Claude Agent SDK, which ships Claude Code itself
    launch: () => ({ command: process.execPath, args: [CLAUDE_ADAPTER] }),
    // OpenRouter speaks Anthropic's API at <base>/v1/messages; every model name Claude Code may ask for is the one chosen
    gateway: (key, model, base) => ({ ANTHROPIC_BASE_URL: base, ANTHROPIC_AUTH_TOKEN: key, ANTHROPIC_API_KEY: '', ANTHROPIC_MODEL: model, ANTHROPIC_DEFAULT_OPUS_MODEL: model, ANTHROPIC_DEFAULT_SONNET_MODEL: model, ANTHROPIC_DEFAULT_HAIKU_MODEL: model, CLAUDE_CODE_SUBAGENT_MODEL: model, CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' }),
  },
  {
    agent: 'codex',
    name: 'Codex',
    vendor: 'openai',
    keyKind: 'openai',
    keyEnv: 'OPENAI_API_KEY',
    launch: (_cli, dirs) => {
      const acp = find('codex-acp', dirs);
      return acp ? { command: acp, args: [] } : 'needs the Codex ACP adapter: npm install -g @agentclientprotocol/codex-acp';
    },
    // the adapter's own "custom model gateway" sign-in, given at its start; Codex speaks the Responses API, at <base>/v1/responses
    gateway: (key, model, base) => ({ OPENAI_API_KEY: null, CODEX_API_KEY: null, CODEX_CONFIG: JSON.stringify({ model }), DEFAULT_AUTH_REQUEST: JSON.stringify({ methodId: 'gateway', _meta: { gateway: { baseUrl: `${base}/v1`, headers: { Authorization: `Bearer ${key}` }, providerName: 'OpenRouter' } } }) }),
  },
  {
    agent: 'gemini',
    name: 'Gemini CLI',
    vendor: 'google',
    keyKind: 'google',
    keyEnv: 'GEMINI_API_KEY',
    launch: (cli) => (cli?.installed && cli.path ? { command: cli.path, args: ['--experimental-acp'] } : 'needs Gemini CLI: npm install -g @google/gemini-cli'),
  },
];
const specOf = (agent: AgentKind) => SPECS.find((s) => s.agent === agent)!;

/** The model a session runs on: the current value of its "model" config option, by name. */
function modelName(options: { category?: string | null; type: string; currentValue?: unknown; options?: unknown }[] | null | undefined): string | null {
  const o = options?.find((x) => x.category === 'model' && x.type === 'select');
  if (!o) return null;
  type Choice = { value?: string; name?: string; description?: string };
  const flat = ((o.options ?? []) as (Choice & { options?: Choice[] })[]).flatMap((x) => x.options ?? [x]);
  const hit = flat.find((x) => x.value === o.currentValue);
  // "Default (recommended)" names no model; its description does ("Opus 5.5 · Best for…")
  if (hit?.name?.startsWith('Default') && hit.description) return hit.description.split(' · ')[0];
  return hit?.name ?? (typeof o.currentValue === 'string' ? o.currentValue : null);
}

/** Who started a session, as the record keeps it. */
const who = (c: Caller) => (c.kind === 'package' || c.kind === 'agent' ? `${c.kind}:${c.id}` : c.kind);

interface Live {
  id: string;
  /** takes its sandbox's way out and its temp folder away */
  unbox?: () => void;
  option: AgentOption;
  proc: ChildProcess;
  conn: ClientConnection;
  acpSession: string;
  token: string;
  entries: TranscriptEntry[];
  pending: Map<string, PendingPermission & { answer: (optionId: string | null) => void }>;
  busy: boolean;
  startedBy: string;
  usage: { contextTokens?: number; cost?: number };
  /** the agent profile it runs as */
  profile: RunProfile | null;
  /** the profile's instructions, still to go into the first prompt (engines that take no system prompt) */
  preamble: string | null;
  /** what went wrong this turn (errors, refusals, corrections): a profile reflects on them after */
  signals: Set<string>;
  reflecting: boolean;
  /** where in the transcript the current user turn began */
  turnStart: number;
}

/** What a session needs of an agent profile. */
export interface RunProfile {
  id: string;
  name: string;
  engine: string | null;
  model: string | null;
  autonomy: 'read-only' | 'ask' | 'edits';
  folder: string | null;
  /** soul, skill, memory, learnings and how to keep them, as one text */
  instructions: string;
  /** it may start other agents (the main agent, leads) */
  delegates: boolean;
  /** skills whose instructions are in `instructions` */
  skills?: string[];
}

/** A turn's outcome, for whoever started it: what the agent said, and a one-line headline of it. */
export interface TurnEnd {
  text: string;
  headline: string | null;
  ok: boolean;
}

/** The first sentence of an answer, at most 160 characters: what goes up as a headline. */
export function headlineOf(text: string): string | null {
  const t = text.replace(/[#*_`>]/g, '').replace(/\s+/g, ' ').trim();
  if (!t) return null;
  const first = /^(.{12,}?[.!?])(\s|$)/.exec(t)?.[1] ?? t;
  return first.length > 160 ? `${first.slice(0, 157)}…` : first;
}

/** A tool call's input in a line or two: a command as it is, else its fields. */
/** What a permission asks about, for people: a command as it is; other arguments one per line, lists and objects summed up rather than dumped. */
function detailOf(input: unknown): string | null {
  if (input === undefined || input === null) return null;
  if (typeof input === 'string') return input.slice(0, 600);
  if (typeof input !== 'object') return String(input);
  const o = input as Record<string, unknown>;
  if (typeof o.command === 'string') return o.command.slice(0, 600);
  const label = (x: unknown) => (x && typeof x === 'object' ? ['name', 'title', 'key'].map((k) => (x as Record<string, unknown>)[k]).find((v) => typeof v === 'string') : typeof x === 'string' ? x : undefined) as string | undefined;
  const show = (v: unknown): string => {
    if (typeof v === 'string') return v.length > 200 ? `${v.slice(0, 200)}…` : v;
    if (Array.isArray(v)) {
      const names = v.map(label).filter(Boolean);
      return `${v.length} item${v.length === 1 ? '' : 's'}${names.length ? `: ${names.slice(0, 8).join(', ')}${names.length > 8 ? '…' : ''}` : ''}`;
    }
    if (v && typeof v === 'object') return label(v) ?? `{ ${Object.keys(v).slice(0, 8).join(', ')} }`;
    return String(v);
  };
  return Object.entries(o)
    .filter(([, v]) => v !== undefined && v !== null && v !== '')
    .map(([k, v]) => `${k}: ${show(v)}`)
    .join('\n')
    .slice(0, 600);
}

/** Asked at the end of a turn on which something went wrong, of an agent with a profile. */
export const REFLECT = 'Before you finish: something in this task went wrong (an error, a refusal, or a correction). If it taught you a lesson that will help next time, record it with the `learn` tool: one sentence each ("When X, do Y, because Z"), at most two. If there is nothing worth keeping, reply only: Nothing to learn.';

/**
 * Drydock's own tools an agent may use without asking: reading the library,
 * posting in its own scope, and proposing memories (the user approves those).
 * As Claude Code (mcp__drydock__read_note) and Codex (mcp.drydock.read_note) name them.
 * Handing work to other agents (delegate) is bounded by scopes and budgets.
 * Writing still asks, but in a worktree held for review (see `unattended`).
 */
const SAFE_DRYDOCK_TOOL = /\b(mcp__drydock__|mcp\.drydock\.|drydock[.:/])(learn|remember|post|show_card|catalog|read_brief|report_of|report|submit|changes_of|review_changes|search|list_collections|list_records|query_records|get_record|note_tree|read_note|notes_with_tag|backlinks|hook_points|package_guide|skill|write_brief|submit_brief|propose_members|propose_vertical|propose_team|propose_workspace|delegate)\b/;

/** A user's prompt that corrects the agent. */
const CORRECTION = /^(no\b|nope\b|wrong\b|that'?s (not|wrong)|not (what|like)|you (forgot|missed|broke)|don'?t\b|stop\b|undo\b|actually\b|instead\b)|\b(that'?s incorrect|that is wrong|you were wrong|i said|i told you)\b/i;

/** Which permission requests an autonomy level answers by itself: allow, refuse, or ask the user. */
function decide(autonomy: RunProfile['autonomy'], kind: string | null | undefined): 'allow' | 'refuse' | 'ask' {
  // reading (files, the web) changes nothing: no autonomy asks for it
  if (['read', 'search', 'think', 'fetch'].includes(kind ?? '')) return 'allow';
  if (autonomy === 'read-only') return 'refuse';
  if (autonomy === 'edits') return kind === 'edit' ? 'allow' : 'ask';
  return 'ask';
}

/** The engine's own mode for an autonomy level, when it offers one. */
const MODES: Record<RunProfile['autonomy'], string[]> = { 'read-only': ['plan', 'read-only', 'readonly'], ask: ['default', 'ask'], edits: ['acceptEdits', 'accept-edits', 'auto'] };

export interface AgentDeps {
  store: Store;
  bus: HookBus;
  auth: Auth;
  secrets: Secrets;
  profiles: () => ProviderProfile[];
  clis: () => CliAgent[];
  /** the default option, from ~/.drydock/config.json */
  getDefault: () => string | null;
  home: string;
  env: NodeJS.ProcessEnv;
  /** must agents be sandboxed? (config.json; DRYDOCK_SANDBOX overrides it) */
  sandbox: () => SandboxMode;
  egress: Egress;
  /** what no session reads unless it is its own: every workspace's folder, and where new ones are made */
  keep: () => string[];
  /** the daemon's address, for a session's MCP server (it cannot read ~/.drydock from inside the sandbox) */
  url: () => string;
  kick: () => void;
  log: (msg: string, data?: object) => void;
  /** an agent profile by id, ready to run */
  /** fresh: its soul and skill, without its memory and learnings */
  profile: (id: string, fresh?: boolean) => RunProfile | null;
  /** the started packages' tools that agents use without asking (ask: false in their manifests, approved with them) */
  unaskedTools?: () => string[];
  /** the workspace a scope is in, with its auto mode and the commands its guard lets run without asking */
  workspaceOf?: (scope: string) => { id: string; auto: boolean; allow: string[]; domains?: string[]; folders?: string[] } | null;
}

export class Agents {
  /** Is this permission for a package tool that agents use without asking? As Claude Code (mcp__drydock__plan_propose) and Codex (mcp.drydock.plan.propose) name it. */
  /**
   * What an agent does without asking whatever its autonomy: a shell command
   * that only reads, and, inside a worktree Drydock made for its work (a
   * card's, a spec's), which is held for the user's review before it lands,
   * an edit there and a command that stays there (builds, tests, commits).
   */
  private unattended(call: { kind?: string | null; title?: string | null; rawInput?: unknown }, cwd: string): boolean {
    const input = (call.rawInput ?? {}) as { command?: unknown; file_path?: unknown; path?: unknown; notebook_path?: unknown };
    const inTree = (cwd + sep).startsWith(join(this.d.store.lib.data, 'worktrees') + sep);
    if (call.kind === 'execute') {
      const command = typeof input.command === 'string' ? input.command : Array.isArray(input.command) ? input.command.join(' ') : call.title;
      return !!command && (readOnlyCommand(command) || (inTree && staysInside(command, cwd)));
    }
    if (call.kind === 'edit' || call.kind === 'delete' || call.kind === 'move') {
      const file = [input.file_path, input.path, input.notebook_path].find((x) => typeof x === 'string') as string | undefined;
      if (!file || !inTree) return false;
      const at = resolve(cwd, file);
      return at === cwd || at.startsWith(cwd + sep);
    }
    return false;
  }

/**
   * An engine asks to use a tool. Packages answer first (tool.call.before: a
   * veto refuses); then the command guard (a refusal is final; a risky call
   * always comes to the user, with its reason); then what answers without the
   * user: Drydock's own tools, packages' unasked tools, the read-only and
   * worktree rules, the agent's autonomy, and the workspace's auto mode.
   * Anything left comes to the user.
   */
  private async permission(l: Live, params: RequestPermissionRequest, run: { tools: boolean; profile: RunProfile | null; cwd: string }): Promise<RequestPermissionResponse> {
    const call = params.toolCall;
    const title = call.title ?? 'permission';
    const answer = (verdict: 'allow' | 'refuse', why: string): RequestPermissionResponse => {
      const pick = params.options.find((o) => o.kind === (verdict === 'allow' ? 'allow_once' : 'reject_once')) ?? params.options.find((o) => o.kind.startsWith(verdict === 'allow' ? 'allow' : 'reject'));
      this.add(l, { kind: 'permission', text: `${title}: ${verdict === 'allow' ? 'allowed' : 'refused'} (${why})` });
      if (verdict === 'refuse') l.signals.add('refused');
      return { outcome: pick ? { outcome: 'selected', optionId: pick.optionId } : { outcome: 'cancelled' } };
    };
    if (!run.tools) {
      this.add(l, { kind: 'permission', text: `${title}: refused (this run has no tools)` });
      return { outcome: { outcome: 'cancelled' } };
    }
    // packages first: what a package refuses is refused
    const tool = call.kind === 'execute' ? 'Bash' : call.kind === 'edit' ? 'Edit' : call.kind === 'delete' ? 'Delete' : call.kind === 'move' ? 'Move' : title;
    const vetoed = await this.d.bus.filter('tool.call.before', { tool, args: call.rawInput ?? {}, caller: { kind: 'agent', id: `session:${l.id}` } }).catch(() => null);
    if (vetoed && 'veto' in vetoed) return answer('refuse', `refused by ${vetoed.veto.package}: ${vetoed.veto.message}`);
    // then the command guard
    const scope = String(this.d.store.index.get('sessions', l.id)?.props.scope ?? 'home');
    const ws = this.d.workspaceOf?.(scope) ?? null;
    const inTree = (run.cwd + sep).startsWith(join(this.d.store.lib.data, 'worktrees') + sep);
    const verdict = guard(call, { cwd: run.cwd, home: homedir(), worktree: inTree, allow: ws?.allow });
    if (verdict) this.d.log('command guard', { session: l.id, scope, level: verdict.level, rule: verdict.rule, title });
    if (verdict?.level === 'refuse') return answer('refuse', `the command guard: ${verdict.reason}`);
    // what answers without the user (never what the guard marks risky); keeping its memory is only ever a proposal to the user, so it is always allowed
    const { profile } = run;
    let auto: 'allow' | 'refuse' | 'ask' = 'ask';
    let why: string = profile?.autonomy ?? '';
    if (!verdict) {
      auto = profile && (SAFE_DRYDOCK_TOOL.test(title) || this.unasked(title) || this.unattended(call, run.cwd)) ? 'allow' : profile ? decide(profile.autonomy, call.kind) : 'ask';
      // auto mode answers what would have come to the user; a read-only agent stays read-only
      if (auto === 'ask' && ws?.auto) (auto = 'allow'), (why = 'auto mode');
    }
    if (auto !== 'ask') return answer(auto, why);
    return new Promise((resolve) => {
      const pid = newId();
      l.pending.set(pid, {
        id: pid,
        title: call.title ?? 'The agent asks to go on',
        detail: detailOf(call.rawInput),
        options: params.options.map((o) => ({ optionId: o.optionId, name: o.name, kind: o.kind })),
        guard: verdict?.reason ?? null,
        answer: (optionId) => {
          l.pending.delete(pid);
          if (!optionId || params.options.find((o) => o.optionId === optionId)?.kind.startsWith('reject')) l.signals.add('refused');
          this.add(l, { kind: 'permission', text: optionId ? `${title}: ${params.options.find((o) => o.optionId === optionId)?.name ?? optionId}` : `${title}: refused` });
          if (l.pending.size === 0 && l.busy) this.record(l.id, { status: 'running' });
          resolve({ outcome: optionId ? { outcome: 'selected', optionId } : { outcome: 'cancelled' } });
        },
      });
      this.record(l.id, { status: 'waiting' });
      this.updated(l.id);
      const waiting = l.pending.get(pid)!;
      for (const fn of this.waitListeners) fn(l.id, { id: waiting.id, title: waiting.title, detail: waiting.detail, options: waiting.options, guard: waiting.guard });
    });
  }

  private unasked(title: string): boolean {
    const m = /^(?:mcp__drydock__|mcp\.drydock\.|drydock[.:/])(\S+)/.exec(title);
    if (!m) return false;
    return (this.d.unaskedTools?.() ?? []).some((t) => t === m[1] || t.replace(/\./g, '_') === m[1]);
  }

  private live = new Map<string, Live>();
  private listeners = new Set<(session: string) => void>();
  private turnListeners = new Set<(session: string, end: TurnEnd) => void>();
  private waitListeners = new Set<(session: string, pending: PendingPermission) => void>();
  private interruptListeners = new Set<(session: string) => void>();

  /** After every turn (and its reflection): what the agent said. */
  onTurnEnd(fn: (session: string, end: TurnEnd) => void): () => void {
    this.turnListeners.add(fn);
    return () => this.turnListeners.delete(fn);
  }

  /** When a run stops before its turn ended (Drydock stopped, or the agent quit): it is marked interrupted. */
  onInterrupted(fn: (session: string) => void): () => void {
    this.interruptListeners.add(fn);
    return () => this.interruptListeners.delete(fn);
  }

  /** When a session starts waiting for the user on a permission. */
  onWaiting(fn: (session: string, pending: PendingPermission) => void): () => void {
    this.waitListeners.add(fn);
    return () => this.waitListeners.delete(fn);
  }
  private plans = new Map<string, { at: number; value: PlanUsage | { error: string } }>();

  constructor(private d: AgentDeps) {
    if ((d.store.schema('sessions')?.version ?? 0) < SESSIONS_SCHEMA.version) d.store.defineCollection(SESSIONS_SCHEMA);
    // sessions that were running when the daemon stopped have no process any more; one mid-turn was cut off
    for (const s of d.store.index.list('sessions', 1000, 0)) {
      if (['starting', 'running', 'waiting'].includes(String(s.props.status))) this.record(s.id, { status: 'failed', error: INTERRUPTED, interrupted: true, endedAt: new Date().toISOString() });
      else if (s.props.status !== 'closed' && s.props.status !== 'failed') this.record(s.id, { status: 'closed' });
    }
  }

  onUpdate(fn: (session: string) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private updated(id: string): void {
    for (const fn of this.listeners) fn(id);
  }

  /** Every agent × sign-in, and whether it can run now. */
  options(): AgentOption[] {
    const clis = this.d.clis();
    const dirs = searchDirs(this.d.env);
    const out: AgentOption[] = [];
    for (const spec of SPECS) {
      const cli = clis.find((c) => c.id === spec.agent);
      const launch = this.d.env.DRYDOCK_ACP_AGENT ? null : spec.launch(cli, dirs);
      const cannot = typeof launch === 'string' ? launch : null;
      if (cli?.installed) {
        // its sign-in for agents (their own home) counts as much as the user's own
        const signedIn = cli.signedIn === true || cli.forAgents?.signedIn === true;
        out.push({
          id: `${spec.agent}:cli`,
          agent: spec.agent,
          label: `${spec.name} · ${(cli.signedIn ? cli.detail : cli.forAgents?.detail) ?? cli.detail ?? 'its own sign-in'}`,
          vendor: spec.vendor,
          via: (cli.signedIn ? cli.auth : cli.forAgents?.auth) ?? cli.auth ?? 'subscription',
          profile: null,
          available: signedIn && !cannot,
          reason: !signedIn ? (cli.detail ?? `not signed in to ${spec.name}`) : cannot,
          notice: spec.agent === 'claude' && cli.auth === 'subscription' ? CLAUDE_PLAN_NOTICE : null,
        });
      }
      for (const p of this.d.profiles().filter((x) => x.kind === spec.keyKind)) {
        out.push({ id: `${spec.agent}:key:${p.name}`, agent: spec.agent, label: `${spec.name} · API key (${p.name})`, vendor: spec.vendor, via: 'api-key', profile: p.name, available: !cannot, reason: cannot, notice: null });
      }
      // an OpenRouter key runs on each engine that can be pointed at it: its models, that engine's tools
      if (spec.gateway) {
        for (const p of this.d.profiles().filter((x) => x.kind === 'openrouter')) {
          out.push({ id: `${spec.agent}:key:${p.name}`, agent: spec.agent, label: `OpenRouter (${p.name}) · ${spec.name} engine`, vendor: 'openrouter', via: 'api-key', profile: p.name, available: !cannot, reason: cannot, notice: null });
        }
      }
    }
    return out;
  }

  /** The default if it can run, else the first option that can. */
  defaultOption(): AgentOption | null {
    const all = this.options().filter((o) => o.available);
    return all.find((o) => o.id === this.d.getDefault()) ?? all[0] ?? null;
  }

  /** The agents' own home: their sign-ins and caches, apart from the user's. Made on first use, with the user's git name so their commits are signed the same. */
  agentHome(): string {
    const dir = agentHomeOf(this.d.home);
    if (!existsSync(join(dir, '.gitconfig'))) {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      const get = (k: string) => attempt(this.d.store.lib.root, ['config', '--global', '--get', k]);
      const [name, email] = [get('user.name'), get('user.email')];
      writeFileSync(join(dir, '.gitconfig'), `[user]\n${name.ok && name.out ? `\tname = ${name.out}\n` : ''}${email.ok && email.out ? `\temail = ${email.out}\n` : ''}`);
    }
    return dir;
  }

  /** The home a CLI is asked from when Drydock asks it something itself (its models, its plan's usage): the agents', once it is signed in there. */
  private askEnv(agent: AgentKind): Record<string, string | null> {
    return this.d.clis().find((c) => c.id === agent)?.forAgents?.signedIn === true ? { HOME: this.agentHome(), CLAUDE_CONFIG_DIR: null, CODEX_HOME: null } : {};
  }

  /** Is this option's own CLI signed in at the agents' home? An API key, and a stand-in agent (tests), need no sign-in. */
  private signedInForAgents(option: AgentOption): boolean {
    return Boolean(option.profile || this.d.env.DRYDOCK_ACP_AGENT) || this.d.clis().find((c) => c.id === option.agent)?.forAgents?.signedIn === true;
  }

  /**
   * A session's wall (sandbox.ts): its launch wrapped in the OS sandbox, in the
   * agents' home, with the proxy as its only way out. When there can be no
   * wall, the session is refused, or (when the user lets agents run without
   * one) runs as before and says so.
   */
  private box(id: string, option: AgentOption, cwd: string, scope: string, launch: Launch): { launch: Launch; state: 'on' | 'partial' | 'off'; note: string | null; undo: () => void; onDenied: (fn: (host: string) => void) => void } {
    const mode = this.d.sandbox();
    const none = (note: string) => ({ launch, state: 'off' as const, note, undo: () => {}, onDenied: () => {} });
    if (mode === 'off') return none('The sandbox is switched off (Settings › Providers and secrets).');
    const here = sandboxHere(this.d.env);
    const name = specOf(option.agent).name;
    const why = !here.kind ? here.reason : !this.signedInForAgents(option) ? `${name} is not signed in for agents yet (Settings › Providers and secrets): sandboxed agents use a sign-in of their own, kept apart from yours` : null;
    if (why || !here.kind) {
      if (mode === 'required') throw new AgentError(`${option.label} cannot run: agents run sandboxed, and ${why}. To let agents run without a sandbox, change it in Settings › Providers and secrets.`);
      return none(`Not sandboxed: ${why}.`);
    }
    const home = this.d.env.HOME ?? homedir();
    const agentHome = this.agentHome();
    const tmp = join(agentHome, 'tmp', id);
    mkdirSync(tmp, { recursive: true });
    const lib = this.d.store.lib;
    const inLibrary = cwd === lib.root || (cwd + sep).startsWith(lib.root + sep);
    const worktree = (cwd + sep).startsWith(join(lib.data, 'worktrees') + sep);
    const common = attempt(cwd, ['rev-parse', '--git-common-dir']);
    const ws = this.d.workspaceOf?.(scope) ?? null;
    // what the launch itself runs from: node, the adapter, the CLI (each where it really is)
    const runs = [launch.command, launch.env.CLAUDE_CODE_EXECUTABLE, process.execPath].filter((p): p is string => !!p && isAbsolute(p)).map((p) => dirname(real(p)));
    const policy = sessionPolicy({
      home,
      folder: cwd,
      // a session in the library reads it, and changes it through Drydock's tools
      writable: !inLibrary || worktree,
      agentHome,
      libraryData: lib.data,
      gitDir: common.ok ? resolve(cwd, common.out) : null,
      toolchains: [...toolchainDirs(this.d.env, home), ...runs],
      install: INSTALL,
      keep: [lib.root, this.d.home, ...this.d.keep()],
      extraWrite: ws?.folders ?? [],
    });
    const wrapped = wrap(here, policy, launch, tmp);
    const listeners: ((host: string) => void)[] = [];
    const told = new Set<string>();
    // the network is closed only where the sandbox can close it (Seatbelt): there the proxy is the one way out
    const proxy =
      here.kind === 'seatbelt'
        ? this.d.egress.open(
            id,
            () => [...DEFAULT_DOMAINS, ...(option.vendor === 'openrouter' ? [new URL(openrouterBase(this.d.env)).hostname] : (AGENT_DOMAINS[option.agent] ?? [])), ...(this.d.workspaceOf?.(scope)?.domains ?? [])],
            (host) => {
              if (told.has(host)) return;
              told.add(host);
              this.d.log('sandbox: domain refused', { session: id, host });
              for (const fn of listeners) fn(host);
            },
          )
        : null;
    const env: Record<string, string | null> = {
      ...launch.env,
      HOME: agentHome,
      TMPDIR: tmp,
      CLAUDE_CODE_TMPDIR: tmp,
      // these would point the agent back at the user's own home
      CLAUDE_CONFIG_DIR: null,
      CODEX_HOME: null,
      XDG_CONFIG_HOME: null,
      XDG_DATA_HOME: null,
      XDG_CACHE_HOME: null,
      XDG_STATE_HOME: null,
      ...(proxy ? { HTTP_PROXY: proxy, HTTPS_PROXY: proxy, ALL_PROXY: null, http_proxy: proxy, https_proxy: proxy, all_proxy: null, NO_PROXY: 'localhost,127.0.0.1,::1', no_proxy: 'localhost,127.0.0.1,::1' } : {}),
    };
    return {
      launch: { ...wrapped, env },
      state: proxy ? 'on' : 'partial',
      note: proxy ? null : 'Files are walled in; the network is not (on Linux the sandbox cannot yet limit it to a list of domains).',
      undo: () => {
        this.d.egress.close(id);
        rmSync(tmp, { recursive: true, force: true });
      },
      onDenied: (fn) => void listeners.push(fn),
    };
  }

  /** The OpenRouter profile an option runs on, when it does. */
  private gatewayOf(option: AgentOption): ProviderProfile | null {
    return option.vendor === 'openrouter' ? (this.d.profiles().find((p) => p.name === option.profile && p.kind === 'openrouter') ?? null) : null;
  }

  /** `model`: the one its agent names; an OpenRouter option runs on it, else on its provider's default. */
  private launchFor(option: AgentOption, model?: string | null): Launch {
    const override = this.d.env.DRYDOCK_ACP_AGENT;
    const spec = specOf(option.agent);
    const cli = this.d.clis().find((c) => c.id === option.agent);
    const base = override ? (JSON.parse(override) as Omit<Launch, 'env'>) : spec.launch(cli, searchDirs(this.d.env));
    if (typeof base === 'string') throw new AgentError(base);
    const env: Record<string, string | null> = {};
    if (option.profile) {
      const key = this.d.secrets.get(keyName(option.profile));
      if (!key) throw new AgentError(`the API key of ${option.profile} is not set`);
      const gateway = this.gatewayOf(option);
      if (gateway) {
        const m = model || gateway.model;
        if (!m) throw new AgentError(`${option.label} has no model yet: choose the default model of ${gateway.name} in Settings › Providers and secrets, or the agent's own in Settings › Agents`);
        Object.assign(env, spec.gateway!(key, m, openrouterBase(this.d.env)), { DRYDOCK_MODEL: m });
      } else env[spec.keyEnv] = key;
    } else {
      // the CLI's own sign-in: a key in the daemon's environment must not take over
      env[spec.keyEnv] = null;
      if (option.agent === 'claude') {
        env.ANTHROPIC_AUTH_TOKEN = null;
        if (cli?.path) env.CLAUDE_CODE_EXECUTABLE = cli.path;
      }
    }
    return { ...base, env };
  }

  /** An option's model, and its plan usage when the agent reports it. The default option when none is named. */
  async usage(option: string | undefined, fresh: boolean): Promise<AgentUsage> {
    const o = option ? this.options().find((x) => x.id === option) : this.defaultOption();
    if (option && !o) throw new AgentError(`no agent option ${option}`, 'not-found');
    if (!o) return { option: null, label: null, via: null, model: null, modelFrom: null, plan: null, windows: [], checkedAt: null, notice: null, note: 'No agent can run yet.' };
    const last = this.d.store.index.list('sessions', 1000, 0).find((s) => s.props.option === o.id && typeof s.props.model === 'string');
    const base = { option: o.id, label: o.label, via: o.via, model: last ? String(last.props.model) : null, modelFrom: last ? ('last-session' as const) : null, plan: null, windows: [], checkedAt: null, notice: o.notice };

    const name = specOf(o.agent).name;
    const cliPath = this.d.clis().find((c) => c.id === o.agent)?.path ?? undefined;
    // plan usage: Claude Code and Codex report theirs
    if (o.id !== 'claude:cli' && !(o.id === 'codex:cli' && cliPath)) {
      const vendor = { anthropic: 'Anthropic', openai: 'OpenAI', google: 'Google', openrouter: 'OpenRouter' }[o.vendor] ?? o.vendor;
      return { ...base, note: o.via === 'api-key' ? `${vendor} does not tell an API key how much it has left.` : `Drydock cannot read ${name}'s plan usage yet.` };
    }
    let cached = this.plans.get(o.id);
    if (fresh || !cached || Date.now() - cached.at > PLAN_USAGE_TTL_MS) {
      const env = agentEnv(this.d.env, this.askEnv(o.agent));
      cached = { at: Date.now(), value: o.agent === 'codex' ? await codexPlanUsage(cliPath!, env) : await claudePlanUsage(cliPath, env) };
      this.plans.set(o.id, cached);
    }
    const v = cached.value;
    if ('error' in v) return { ...base, note: `${name} did not report its plan usage: ${v.error}` };
    return {
      ...base,
      model: base.model ?? v.model,
      modelFrom: base.modelFrom ?? (v.model ? 'agent-default' : null),
      plan: v.plan,
      windows: v.windows,
      checkedAt: new Date(cached.at).toISOString(),
      note: v.windows.length ? null : `${name} reported no plan limits for this sign-in.`,
    };
  }

  /** A session opened a skill with the skill tool: noted on its record. */
  usedSkill(sessionId: string, name: string): void {
    const now = this.d.store.index.get('sessions', sessionId);
    const had = Array.isArray(now?.props.skills) ? (now!.props.skills as string[]) : [];
    if (now && !had.includes(name)) this.record(sessionId, { skills: [...had, name] });
  }

  private record(id: string, patch: Record<string, unknown>): void {
    const now = this.d.store.index.get('sessions', id);
    this.d.store.write('sessions', id, { ...(now?.props ?? {}), ...patch }, null, { kind: 'daemon' });
    this.d.kick();
  }

  private transcriptFile(id: string): string {
    return join(this.d.store.lib.data, 'sessions', `${id}.jsonl`);
  }

  private add(l: Live, entry: Omit<TranscriptEntry, 'at'>): void {
    const last = l.entries.at(-1);
    // stream chunks of text join the entry before them
    if (last && (entry.kind === 'text' || entry.kind === 'thought') && last.kind === entry.kind) last.text = (last.text ?? '') + (entry.text ?? '');
    else {
      const e = { at: new Date().toISOString(), ...entry };
      l.entries.push(e);
      if (entry.kind !== 'text' && entry.kind !== 'thought') this.flush(l);
    }
    this.updated(l.id);
  }

  /** Write the transcript out whole: chunks of text change its last line. */
  private flush(l: Live): void {
    const file = this.transcriptFile(l.id);
    mkdirSync(join(file, '..'), { recursive: true });
    writeFileSync(file, l.entries.map((e) => JSON.stringify(e)).join('\n') + '\n');
  }

  /**
   * `tools: false` runs the agent with no Drydock MCP server and refuses every
   * permission it asks for: for reading untrusted text (a skill under review)
   * without letting it act on anything.
   */
  async run(
    input: { prompt: string; option?: string; profile?: string; cwd?: string; worktree: boolean },
    caller: Caller,
    owner: boolean,
    automatedAllowed: boolean,
    opts: { tools?: boolean; title?: string; props?: Record<string, unknown>; delegates?: boolean } = {},
  ): Promise<{ session: string; option: string }> {
    const tools = opts.tools ?? true;
    if (!owner && !automatedAllowed) throw new AgentError('automated runs need two separate providers (Settings › Providers and secrets); with one, Drydock is interactive only', 'forbidden');
    const profile = input.profile ? this.d.profile(input.profile, opts.props?.fresh === true) : null;
    if (input.profile && !profile) throw new AgentError(`no agent ${input.profile}`, 'not-found');
    const options = this.options();
    const pick = input.option ?? profile?.engine ?? undefined;
    const wanted = pick ? options.find((o) => o.id === pick) : this.defaultOption();
    if (!wanted) throw new AgentError(pick ? `no agent option ${pick}` : 'no agent can run: sign in to Claude Code, Codex or Gemini CLI, or add an API key in Settings › Providers and secrets', 'not-found');
    if (!wanted.available) throw new AgentError(`${wanted.label} cannot run: ${wanted.reason}`);
    const candidates = options.filter((o) => o.available).map((o) => ({ id: o.id, provider: o.vendor }));
    const sel = await this.d.bus.filter('agent.select', { task: { kind: 'prompt', text: input.prompt, meta: {} }, candidates, chosen: wanted.id });
    if ('veto' in sel) throw new AgentError(sel.veto.message, 'vetoed');
    const option = options.find((o) => o.id === sel.value.chosen && o.available) ?? wanted;

    const id = newId();
    let cwd = input.cwd ?? profile?.folder ?? this.d.store.lib.root;
    if (!isAbsolute(cwd) || !existsSync(cwd) || !statSync(cwd).isDirectory()) throw new AgentError(`${cwd} is not a folder (give an absolute path)`);
    let branch: string | null = null;
    if (input.worktree) {
      const top = attempt(cwd, ['rev-parse', '--show-toplevel']);
      if (!top.ok) throw new AgentError(`${cwd} is not in a git repository, so it cannot have a worktree`);
      branch = `drydock/${id}`;
      const path = join(this.d.store.lib.data, 'worktrees', id);
      run(top.out, ['worktree', 'add', '-b', branch, path]);
      cwd = path;
    }

    const scope = typeof opts.props?.scope === 'string' ? opts.props.scope : 'home';
    let box: ReturnType<Agents['box']>;
    try {
      box = this.box(id, option, cwd, scope, this.launchFor(option, profile?.model));
    } catch (e) {
      if (branch) attempt(input.cwd ?? cwd, ['worktree', 'remove', '--force', cwd]);
      throw e;
    }
    const launch = box.launch;
    this.record(id, {
      title: opts.title ?? input.prompt.replace(/\s+/g, ' ').slice(0, 80),
      option: option.id,
      agent: option.agent,
      label: profile ? `${profile.name} · ${option.label}` : option.label,
      ...(profile ? { profile: profile.id } : {}),
      ...(profile?.skills?.length ? { skills: profile.skills } : {}),
      status: 'starting',
      startedAt: new Date().toISOString(),
      cwd,
      ...(branch ? { worktree: branch } : {}),
      sandbox: box.state,
      ...(box.note ? { sandboxNote: box.note } : {}),
      startedBy: who(caller),
      turns: 0,
      contextChars: 0,
      ...(opts.props ?? {}),
    });

    // the session's own token: it may read and write the library and call package tools, nothing more
    const token = this.d.auth.mint({ kind: 'agent', id: `session:${id}`, grant: { collections: { read: ['*'], write: ['*'] }, tools: ['*'], spawnAgents: Boolean(profile?.delegates || opts.delegates), secrets: [], post: false, ask: false, push: false, processes: false } }, { ttlMs: TOKEN_TTL_MS });
    const env = agentEnv(this.d.env, launch.env);
    const proc = spawn(launch.command, launch.args, { cwd, env, stdio: ['pipe', 'pipe', 'pipe'] });
    let stderr = '';
    proc.stderr!.on('data', (b) => (stderr = (stderr + b).slice(-4000)));

    const l = { id, option, proc, token, entries: [], pending: new Map(), busy: false, startedBy: who(caller), usage: {}, profile, preamble: null, signals: new Set(), reflecting: false, turnStart: 0, unbox: box.undo } as unknown as Live;
    box.onDenied((host) => this.add(l, { kind: 'status', text: `Network: ${host} is not on this workspace’s list of allowed domains, so the sandbox refused it.` }));
    const app = client({ name: 'drydock' })
      .onNotification(methods.client.session.update, ({ params }) => this.onUpdate_(l, params.update))
      .onRequest(methods.client.session.requestPermission, ({ params }) => this.permission(l, params, { tools, profile, cwd }));
    l.conn = app.connect(ndJsonStream(Writable.toWeb(proc.stdin!) as WritableStream<Uint8Array>, Readable.toWeb(proc.stdout!) as ReadableStream<Uint8Array>));
    this.live.set(id, l);
    proc.on('exit', (code) => {
      if (!this.live.has(id)) return;
      if (code === 0 && l.busy) this.end(l, 'failed', 'the agent quit before it finished', true);
      else this.end(l, code === 0 ? 'closed' : 'failed', code === 0 ? undefined : `the agent stopped (exit ${code}): ${stderr.trim().split('\n').slice(-3).join(' ')}`, l.busy);
    });

    try {
      const init = await l.conn.agent.request(methods.agent.initialize, { protocolVersion: PROTOCOL_VERSION, clientCapabilities: {} });
      // an agent's instructions: added to the engine's system prompt where it takes one (ACP's systemPrompt, unstable), else to the first prompt
      const systemPrompt = Boolean(init.agentCapabilities?.sessionCapabilities?.systemPrompt);
      if (profile && !systemPrompt) l.preamble = profile.instructions;
      const created: NewSessionResponse = await l.conn.agent.request(methods.agent.session.new, {
        cwd,
        mcpServers: tools ? [{ name: 'drydock', command: process.execPath, args: [BIN, 'mcp'], env: [{ name: 'DRYDOCK_MCP_TOKEN', value: token }, { name: 'DRYDOCK_HOME', value: this.d.home }, { name: 'DRYDOCK_MCP_URL', value: this.d.url() }] }] : [],
        ...(profile && systemPrompt ? { systemPrompt: { mode: 'append', content: [{ type: 'text', text: profile.instructions }] } } : {}),
        // Claude Code reads without asking: its own deny rules keep files with keys out of the model's context
        _meta: { claudeCode: { options: { settings: { permissions: { deny: keyReadRules() } } } } },
      });
      l.acpSession = created.sessionId;
      const model = modelName(created.configOptions);
      if (model) this.record(id, { model });
      // after the engine's own model: the agent's choice replaces it on the record
      // (an OpenRouter option's model was set when it started: the engine's own list does not have it)
      const routed = launch.env.DRYDOCK_MODEL;
      if (profile) await this.applyProfile(l, routed ? { ...profile, model: null } : profile, created);
      if (routed) this.record(id, { model: routed });
    } catch (e) {
      this.end(l, 'failed', `the agent did not start: ${(e as Error).message}${stderr ? ` (${stderr.trim().split('\n').slice(-2).join(' ')})` : ''}`);
      throw new AgentError(`${option.label} did not start: ${(e as Error).message}`);
    }
    void this.turn(l, input.prompt);
    return { session: id, option: option.id };
  }

  /** An agent's model and autonomy, set through the engine's own options where it has them. */
  private async applyProfile(l: Live, profile: RunProfile, created: { configOptions?: { id: string; category?: string | null; type: string; currentValue?: unknown; options?: unknown }[] | null; modes?: { currentModeId: string; availableModes: { id: string }[] } | null }): Promise<void> {
    // the mode first: an engine may pick its own model for a mode (Claude Code does for plan), and the agent's choice must win
    const mode = created.modes?.availableModes.find((m) => MODES[profile.autonomy].includes(m.id));
    if (mode && mode.id !== created.modes!.currentModeId) await l.conn.agent.request(methods.agent.session.setMode, { sessionId: l.acpSession, modeId: mode.id }).catch(() => {});
    const modelOpt = created.configOptions?.find((o) => o.category === 'model' && o.type === 'select');
    if (profile.model && modelOpt) {
      const offered = ((modelOpt.options ?? []) as { value?: string; options?: { value: string }[] }[]).flatMap((x) => x.options ?? [x]).some((x) => x.value === profile.model);
      if (offered) {
        const res = await l.conn.agent.request(methods.agent.session.setConfigOption, { sessionId: l.acpSession, configId: modelOpt.id, value: profile.model } as never).catch((e: Error) => (this.add(l, { kind: 'error', text: `could not choose the model ${profile.model}: ${e.message}` }), null));
        const model = res ? modelName((res as { configOptions?: Parameters<typeof modelName>[0] }).configOptions) : null;
        if (model) this.record(l.id, { model });
      } else this.add(l, { kind: 'status', text: `${l.option.label} does not offer the model ${profile.model}; it uses its default.` });
    }
  }

  private onUpdate_(l: Live, u: SessionUpdate): void {
    const text = (c: { type: string; text?: string }) => (c.type === 'text' ? (c.text ?? '') : `[${c.type}]`);
    switch (u.sessionUpdate) {
      case 'agent_message_chunk':
        this.add(l, { kind: 'text', text: text(u.content) });
        break;
      case 'agent_thought_chunk':
        this.add(l, { kind: 'thought', text: text(u.content) });
        break;
      case 'tool_call':
        this.add(l, { kind: 'tool', text: u.title, data: { id: u.toolCallId, status: u.status ?? 'pending', kind: u.kind } });
        break;
      case 'tool_call_update': {
        const t = [...l.entries].reverse().find((e) => e.kind === 'tool' && (e.data as { id?: string })?.id === u.toolCallId);
        if (u.status === 'failed') l.signals.add('tool failed');
        if (t) {
          t.data = { ...(t.data as object), ...(u.status ? { status: u.status } : {}) };
          if (u.title) t.text = u.title;
          this.flush(l);
          this.updated(l.id);
        }
        break;
      }
      case 'plan':
        this.add(l, { kind: 'plan', data: u.entries.map((e) => ({ content: e.content, status: e.status })) });
        break;
      case 'config_option_update': {
        const model = modelName(u.configOptions);
        if (model) this.record(l.id, { model });
        return;
      }
      case 'usage_update':
        l.usage = { contextTokens: u.used, ...(u.cost ? { cost: u.cost.amount } : {}) };
        break;
      default:
        return;
    }
    this.d.bus.publish('agent.run.stream', { session: l.id, kind: u.sessionUpdate.startsWith('tool') ? 'tool_call' : u.sessionUpdate === 'plan' ? 'status' : 'text', data: u });
  }

  private async turn(l: Live, prompt: string): Promise<void> {
    l.busy = true;
    const rec = this.d.store.index.get('sessions', l.id)!;
    const before = await this.d.bus.filter<HookPayload<'agent.run.before'>>('agent.run.before', { session: { id: l.id, agent: l.option.id }, prompt, context: [] });
    if ('veto' in before) {
      l.busy = false;
      this.add(l, { kind: 'error', text: `Refused by ${before.veto.package}: ${before.veto.message}` });
      this.record(l.id, { status: 'ready' });
      return;
    }
    // packages' context: labeled, capped per package and in all, its size kept on the record
    let room = CONTEXT_TOTAL;
    const context = before.value.context
      .map((c) => {
        const text = c.text.slice(0, Math.min(CONTEXT_PER_SOURCE, room));
        room -= text.length;
        return { source: c.source, text };
      })
      .filter((c) => c.text);
    if (l.preamble) {
      // the agent's instructions, for an engine that takes no system prompt: first, once
      context.unshift({ source: `agent ${l.profile!.name}`, text: l.preamble });
      l.preamble = null;
    }
    const chars = context.reduce((n, c) => n + c.text.length, 0);
    if (!l.reflecting) l.turnStart = l.entries.length;
    this.add(l, { kind: 'user', text: before.value.prompt });
    for (const c of context) this.add(l, { kind: 'context', text: c.text, data: { source: c.source } });
    const sources = [...new Set([...((rec.props.contextSources as string[]) ?? []), ...context.map((c) => c.source)])];
    this.record(l.id, { status: 'running', turns: Number(rec.props.turns ?? 0) + 1, contextChars: Number(rec.props.contextChars ?? 0) + chars, ...(sources.length ? { contextSources: sources } : {}) });

    let ok = false;
    try {
      const blocks: ContentBlock[] = [...context.map((c) => ({ type: 'text' as const, text: `<context source="${c.source}">\n${c.text}\n</context>` })), { type: 'text' as const, text: before.value.prompt }];
      const res: PromptResponse = await l.conn.agent.request(methods.agent.session.prompt, { sessionId: l.acpSession, prompt: blocks });
      ok = res.stopReason === 'end_turn';
      if (res.stopReason !== 'end_turn') this.add(l, { kind: 'status', text: res.stopReason === 'cancelled' ? 'Stopped.' : `Stopped: ${res.stopReason}` });
    } catch (e) {
      if (!this.live.has(l.id)) return;
      this.add(l, { kind: 'error', text: (e as Error).message });
      l.signals.add('error');
    }
    l.busy = false;
    if (!this.live.has(l.id)) return;
    this.flush(l);
    this.record(l.id, { status: 'ready', ...(l.usage.contextTokens !== undefined ? { contextTokens: l.usage.contextTokens } : {}), ...(l.usage.cost !== undefined ? { cost: l.usage.cost } : {}) });
    this.d.store.index.appendEvent('agent.run.after', { session: l.id, agent: l.option.id, ok });
    this.d.kick();
    this.plans.delete(l.option.id);
    // an agent that met trouble reflects once, before the turn counts as done
    if (l.profile && l.signals.size && !l.reflecting && this.live.has(l.id)) {
      this.add(l, { kind: 'status', text: `Reflecting on what went wrong (${[...l.signals].join(', ')}).` });
      l.signals.clear();
      l.reflecting = true;
      await this.turn(l, REFLECT);
      l.reflecting = false;
      return;
    }
    l.signals.clear();
    // what the agent said this turn, up to any reflection
    const turn = l.entries.slice(l.turnStart);
    const reflect = turn.findIndex((e, i) => i > 0 && e.kind === 'user');
    // the answer is what it said after its last tool call; what it said before ("let me check…") is narration
    const own = reflect < 0 ? turn : turn.slice(0, reflect);
    const lastTool = own.map((e) => e.kind === 'tool' || e.kind === 'permission' || e.kind === 'plan').lastIndexOf(true);
    const tail = own.slice(lastTool + 1).filter((e) => e.kind === 'text');
    const said = (tail.length ? tail : own.filter((e) => e.kind === 'text')).map((e) => e.text).join('').trim();
    const end = { text: said, headline: headlineOf(said), ok };
    if (end.headline) this.record(l.id, { headline: end.headline });
    for (const fn of this.turnListeners) fn(l.id, end);
    this.turnEnded.get(l.id)?.();
  }

  private turnEnded = new Map<string, () => void>();

  /** One prompt, no tools: the agent's answer as text. The session is closed after; its record stays. */
  async ask(option: string | undefined, prompt: string, title: string, cwd: string, timeoutMs = 5 * 60_000): Promise<{ text: string; option: AgentOption }> {
    const { session, option: used } = await this.run({ prompt, option, cwd, worktree: false }, { kind: 'daemon' }, true, true, { tools: false, title });
    const l = this.live.get(session);
    try {
      if (l?.busy) {
        await new Promise<void>((done, fail) => {
          const t = setTimeout(() => fail(new AgentError(`the agent took more than ${Math.round(timeoutMs / 60_000)} minutes`)), timeoutMs);
          this.turnEnded.set(session, () => (clearTimeout(t), done()));
        });
      }
      const entries = l?.entries ?? [];
      const from = entries.findIndex((e) => e.kind === 'user');
      const err = entries.find((e) => e.kind === 'error');
      const text = entries.slice(from + 1).filter((e) => e.kind === 'text').map((e) => e.text).join('');
      if (!text && err) throw new AgentError(err.text ?? 'the agent failed');
      return { text, option: this.options().find((o) => o.id === used)! };
    } finally {
      this.turnEnded.delete(session);
      if (this.live.has(session)) this.end(this.live.get(session)!, 'closed');
    }
  }

  private modelCache = new Map<string, { at: number; models: { value: string; name: string }[]; current: string | null }>();

  /** The models an engine offers: its adapter is started and asked for a session's options; no prompt is sent. Cached for a day. */
  async models(optionId: string | null): Promise<{ models: { value: string; name: string }[]; current: string | null }> {
    const option = optionId ? this.options().find((o) => o.id === optionId) : this.defaultOption();
    if (!option) throw new AgentError(optionId ? `no agent option ${optionId}` : 'no agent can run', 'not-found');
    if (!option.available) throw new AgentError(`${option.label} cannot run: ${option.reason}`);
    const hit = this.modelCache.get(option.id);
    const gateway = this.gatewayOf(option);
    if (hit && Date.now() - hit.at < 86_400_000) return gateway ? { ...hit, current: gateway.model ?? null } : hit;
    // OpenRouter's own list: the models that can call tools (an agent is of no use without), by name
    if (gateway) {
      let list: { id: string; name?: string; supported_parameters?: string[] }[];
      try {
        const res = await fetch(`${openrouterBase(this.d.env)}/v1/models`, { signal: AbortSignal.timeout(20_000) });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        list = ((await res.json()) as { data: typeof list }).data;
      } catch (e) {
        throw new AgentError(`OpenRouter did not list its models: ${(e as Error).message}`);
      }
      const models = list.filter((m) => m.supported_parameters?.includes('tools')).map((m) => ({ value: m.id, name: m.name ?? m.id })).sort((a, b) => a.name.localeCompare(b.name));
      this.modelCache.set(option.id, { at: Date.now(), models, current: null });
      return { models, current: gateway.model ?? null };
    }
    const launch = this.launchFor(option);
    const env = agentEnv(this.d.env, { ...launch.env, ...(option.profile ? {} : this.askEnv(option.agent)) });
    const cwd = join(this.d.store.lib.data, 'probe');
    mkdirSync(cwd, { recursive: true });
    const proc = spawn(launch.command, launch.args, { cwd, env, stdio: ['pipe', 'pipe', 'ignore'] });
    const conn = client({ name: 'drydock' }).connect(ndJsonStream(Writable.toWeb(proc.stdin!) as WritableStream<Uint8Array>, Readable.toWeb(proc.stdout!) as ReadableStream<Uint8Array>));
    const timer = setTimeout(() => proc.kill(), 60_000);
    try {
      await conn.agent.request(methods.agent.initialize, { protocolVersion: PROTOCOL_VERSION, clientCapabilities: {} });
      const created = await conn.agent.request(methods.agent.session.new, { cwd, mcpServers: [] });
      const opt = created.configOptions?.find((o) => o.category === 'model' && o.type === 'select');
      type Choice = { value?: string; name?: string; description?: string | null };
      const flat = ((opt as { options?: (Choice & { options?: Choice[] })[] } | undefined)?.options ?? []).flatMap((x) => x.options ?? [x]);
      const models = flat.filter((x) => x.value).map((x) => ({ value: x.value!, name: x.name?.startsWith('Default') && x.description ? `Default (${x.description.split(' · ')[0]})` : (x.name ?? x.value!) }));
      const out = { at: Date.now(), models, current: typeof opt?.currentValue === 'string' ? opt.currentValue : null };
      this.modelCache.set(option.id, out);
      return out;
    } catch (e) {
      throw new AgentError(`${option.label} did not list its models: ${(e as Error).message}`);
    } finally {
      clearTimeout(timer);
      conn.close();
      proc.kill();
    }
  }

  private get(id: string, caller: Caller, owner: boolean): Live {
    const l = this.live.get(id);
    if (!l) throw new AgentError(`session ${id} is not open`, 'not-found');
    if (!owner && l.startedBy !== who(caller)) throw new AgentError(`session ${id} was started by someone else`, 'forbidden');
    return l;
  }

  prompt(id: string, prompt: string, caller: Caller, owner: boolean): void {
    const l = this.get(id, caller, owner);
    if (l.busy) throw new AgentError('the agent is still on the last prompt: wait, or stop it');
    if (CORRECTION.test(prompt.trim())) l.signals.add('corrected');
    // running from now: a client waiting for "ready" must not see the last turn's
    l.busy = true;
    this.record(l.id, { status: 'running' });
    void this.turn(l, prompt);
  }

  permit(id: string, request: string, optionId: string | null): void {
    const l = this.get(id, { kind: 'user' }, true);
    const p = l.pending.get(request);
    if (!p) throw new AgentError('that permission was already answered', 'not-found');
    if (optionId !== null && !p.options.some((o) => o.optionId === optionId)) throw new AgentError(`no option ${optionId}`);
    p.answer(optionId);
  }

  cancel(id: string, caller: Caller, owner: boolean): void {
    const l = this.get(id, caller, owner);
    l.signals.add('stopped');
    for (const p of [...l.pending.values()]) p.answer(null);
    void l.conn.agent.notify(methods.agent.session.cancel, { sessionId: l.acpSession });
  }

  /** End a session if it is still open: for runs that are done once their turn is. */
  closeQuietly(id: string): void {
    const l = this.live.get(id);
    if (l && !l.busy) this.end(l, 'closed');
  }

  close(id: string, caller: Caller, owner: boolean): void {
    this.end(this.get(id, caller, owner), 'closed');
  }

  private end(l: Live, status: 'closed' | 'failed', error?: string, interrupted = false): void {
    this.live.delete(l.id);
    for (const p of [...l.pending.values()]) p.answer(null);
    if (error) l.entries.push({ at: new Date().toISOString(), kind: 'error', text: error });
    l.entries.push({ at: new Date().toISOString(), kind: 'status', text: status === 'closed' ? 'Session closed.' : 'Session failed.' });
    this.flush(l);
    this.d.auth.revoke(l.token);
    l.conn?.close();
    l.proc.kill();
    l.unbox?.();
    this.record(l.id, { status, endedAt: new Date().toISOString(), ...(error ? { error: error.slice(0, 2000) } : {}), ...(interrupted ? { interrupted: true } : {}) });
    if (l.busy) this.d.store.index.appendEvent('agent.run.after', { session: l.id, agent: l.option.id, ok: false });
    this.updated(l.id);
    if (interrupted) for (const fn of this.interruptListeners) fn(l.id);
  }

  transcript(id: string, after: number): { entries: TranscriptEntry[]; next: number; pending: PendingPermission[] } {
    const l = this.live.get(id);
    let entries: TranscriptEntry[];
    if (l) entries = l.entries;
    else {
      const file = this.transcriptFile(id);
      if (!this.d.store.index.get('sessions', id)) throw new AgentError(`no session ${id}`, 'not-found');
      entries = existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean).map((x) => JSON.parse(x)) : [];
    }
    return { entries: entries.slice(after), next: entries.length, pending: l ? [...l.pending.values()].map(({ answer: _, ...p }) => p) : [] };
  }

  /** Whether a run that was cut off can be run again from its first prompt. */
  retryable(s: Entity): boolean {
    return s.props.interrupted === true && RETRYABLE.includes(String(s.props.origin)) && !s.props.worktree && !s.props.retried;
  }

  /** Run again a run that was cut off: the same agent, scope, folder and first prompt, as a new session. */
  async retry(id: string, caller: Caller): Promise<string> {
    const s = this.d.store.index.get('sessions', id);
    if (!s) throw new AgentError(`no session ${id}`, 'not-found');
    if (!this.retryable(s)) throw new AgentError(s.props.retried ? 'that run was run again already' : 'only a conversation’s or a wake’s run that was cut off can be run again');
    const first = this.transcript(id, 0).entries.find((e) => e.kind === 'user');
    if (!first?.text) throw new AgentError('that run has no prompt to run again');
    const props: Record<string, unknown> = {};
    for (const k of ['scope', 'origin', 'role', 'delegatedBy']) if (s.props[k] !== undefined) props[k] = s.props[k];
    const out = await this.run({ prompt: first.text, ...(s.props.profile ? { profile: String(s.props.profile) } : { option: String(s.props.option) }), cwd: String(s.props.cwd), worktree: false }, caller, true, true, { title: String(s.props.title), props, ...(s.props.role === 'lead' ? { delegates: true } : {}) });
    this.record(id, { retried: out.session });
    return out.session;
  }

  stopAll(): void {
    for (const l of [...this.live.values()]) l.busy ? this.end(l, 'failed', INTERRUPTED, true) : this.end(l, 'closed');
  }
}
