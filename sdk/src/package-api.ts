// What a package's code sees. A package's main module default-exports a
// definition made with definePackage: its hook handlers and tools, keyed by
// the names its package.yaml declares.
import type { Entity, EntityInput } from './entities.js';
import type { FilterResult, HookEvent, HookPayload, HookPoint } from './hooks.js';
import type { Params, ProcessLine, Result } from './rpc.js';

/** Reads only. What a filter gets: filters must not write, and this has no way to. */
export interface ReadApi {
  get(collection: string, id: string): Promise<Entity | null>;
  list(collection: string, opts?: { limit?: number; offset?: number }): Promise<Entity[]>;
  query(collection: string, where: Record<string, unknown>, opts?: { limit?: number }): Promise<Entity[]>;
  search(q: string, opts?: { limit?: number }): Promise<Result<'search'>>;
  /** A workspace's Brief, with a hash of its text (a package that reads workspaces). */
  brief(workspace: string): Promise<Result<'workspaces.brief'>>;
  /** A secret's value, by a name its capabilities list (capabilities.secrets): a filter may need one to decide (a token to ask a service). */
  secret(name: string): Promise<string>;
}

/** Reads and writes, checked against the package's capabilities. What event handlers and tools get. */
export interface HostApi extends ReadApi {
  save(input: Params<'entities.save'> & EntityInput): Promise<Entity>;
  delete(collection: string, id: string): Promise<boolean>;
  /** Post in a workspace's or a card's thread (capability post): text, or a card of this package's kinds. `wake` also tells whoever leads that scope (its PM, team lead…) and wakes them. */
  post(input: { scope: string; text?: string; summary?: string; card?: { kind: string; data: unknown }; wake?: string }): Promise<{ post: string }>;
  /** Ask a model one question with no tools (capability ask): it reads only the prompt. `avoid`: an agent option (a caller's `option`) whose provider should not answer, when another can. */
  ask(input: { prompt: string; title: string; avoid?: string }): Promise<{ text: string; option: string; label: string }>;
  /** Push a branch of a workspace to its remote, with the machine's git sign-in (capability push; the workspace must allow pushing). Never forced. */
  push(input: { workspace: string; branch: string }): Promise<{ remote: string; commit: string }>;
  /**
   * Run commands in a workspace's folder (capability processes). Each one passes the command
   * guard first: what it refuses never runs, and what it would ask about runs only in a tool
   * call the user made. In a tool, `call` is filled in: the process stops when the call ends
   * or is cancelled, unless `keep` (a dev server).
   */
  processes: {
    start(input: Params<'processes.start'>): Promise<{ id: string }>;
    read(id: string, from?: number): Promise<Result<'processes.read'>>;
    stop(id: string): Promise<boolean>;
    list(): Promise<Result<'processes.list'>>;
    /** Start a command and wait for it to exit, handing each line to `onLine`. Throws if the call is cancelled. */
    run(input: Params<'processes.start'>, onLine?: (line: ProcessLine) => void): Promise<{ code: number | null; signal: string | null; lines: ProcessLine[] }>;
  };
  /** Call a tool of a package that fills one of this package's slots (a provider of deploy's), or of its own. In a tool, the call carries this one's caller (the user who clicked) and stops with it. */
  call(tool: string, args?: unknown, opts?: { timeoutMs?: number; standing?: boolean }): Promise<unknown>;
  /** Standing approvals (what the user turned on): recorded only in a call the user made, for this package's own tools. */
  standing: {
    grant(tool: string, match: Record<string, string | number | boolean>, label: string): Promise<void>;
    revoke(tool: string, match: Record<string, string | number | boolean>): Promise<boolean>;
  };
  /** What started packages placed in a slot, in order (a slot this package provides: its providers). */
  contributions(slot: string): Promise<(Result<'ui.contributions'>['items'][number])[]>;
  /** Cancel a call of this package's tools (one a user started, or one it made), and whether one is still running. */
  cancel(call: string): Promise<boolean>;
  running(call: string): Promise<boolean>;
  /** Secrets in this package's space (capability secretSpace): set and removed only for the user (in a call the user made), used as {{secret:<name>}} in commands' env and stdin and in requests; never read back. */
  secrets: {
    put(name: string, value: string): Promise<void>;
    remove(name: string): Promise<boolean>;
    names(prefix: string): Promise<{ name: string; updatedAt: string }[]>;
  };
  /** An HTTP request the daemon makes with this package's keys filled in ({{secret:<name>}}, or an auth it signs with), to the domains it lists. Keys show as •••• in the answer. */
  request(input: Params<'net.request'>): Promise<Result<'net.request'>>;
  /** A workspace's files, read-only (capability processes): never a file that holds keys. */
  files: {
    list(workspace: string, path?: string): Promise<Result<'workspaces.files'>>;
    read(workspace: string, path: string): Promise<Result<'workspaces.readFile'>>;
  };
  /** Its own files in a workspace's folder, <folder>/.drydock/files/<package>/ (capability files). A path is relative to that folder; `data` is bytes or base64. */
  own: {
    write(workspace: string, path: string, data: Uint8Array | string): Promise<Result<'packageFiles.write'>>;
    read(workspace: string, path: string): Promise<Uint8Array>;
    list(workspace: string, prefix?: string): Promise<Result<'packageFiles.list'>>;
    remove(workspace: string, path: string): Promise<boolean>;
    /** the folder, absolute and relative to the workspace's (a command's cwd) */
    path(workspace: string): Promise<Result<'packageFiles.path'>>;
  };
  /** Show what listens on a loopback port at http://<workspace>.localhost:<port>/ (capability processes). */
  previews: {
    set(workspace: string, port: number): Promise<{ url: string; host: string }>;
    remove(workspace: string): Promise<boolean>;
  };
  /** Fire the hook points this package provides (provides.hooks). */
  hooks: {
    /** Run the filters: the filtered payload, or the veto that stopped it. */
    filter<T>(point: string, payload: T): Promise<{ value: T } | { veto: { code: string; message: string; package: string } }>;
    /** Queue an event; handlers get it at least once. */
    emit(point: string, payload: unknown): Promise<void>;
    /** Push a live item to stream subscribers. */
    stream(point: string, payload: unknown): Promise<void>;
  };
}

export interface Context<A extends ReadApi = ReadApi> {
  host: A;
  /** this package's name */
  package: string;
  log(message: string, data?: object): void;
  /** For a tool: who called it. An agent comes with what it is where it works (its scope, role, and the workspace it is in, and whether it is that workspace's PM). */
  caller?: ToolCaller;
  /** For a tool: its call's id (the caller's, or one the daemon made). */
  call?: string;
  /** For a tool: aborts when the call is cancelled or runs out of time. */
  signal?: AbortSignal;
  /** For a tool: tell whoever follows the call how it is going (tool.progress). */
  progress(message: string, data?: unknown): void;
}

export interface ToolCaller {
  kind: 'user' | 'local' | 'package' | 'agent' | 'daemon';
  /** an agent: its profile, name, scope and role there */
  profile?: string;
  name?: string;
  scope?: string;
  role?: string | null;
  workspace?: string | null;
  pm?: boolean;
  /** an agent: the agent option its session runs on (an engine and sign-in) */
  option?: string;
  /** the user: whether they proved they are there with a passkey for this call (verified), didn't (none), or have none set up (not-set-up: fall back to the name typed) */
  presence?: 'verified' | 'none' | 'not-set-up';
  /** the user, through a standing approval: something they turned on acting for them (auto-deploy) */
  standing?: boolean;
}

type FilterPoint = { [P in HookPoint]: P extends `${string}.before` | 'agent.select' ? P : never }[HookPoint];
type EventPoint = { [P in HookPoint]: P extends `${string}.after` ? P : never }[HookPoint];
type StreamPoint = { [P in HookPoint]: P extends `${string}.stream` ? P : never }[HookPoint];

/** Handlers keyed by point. The core's points are typed; other packages' points take `any` payloads (their JSON Schema is checked at runtime). */
export type Hooks = {
  [P in FilterPoint]?: (payload: HookPayload<P>, ctx: Context<ReadApi>) => FilterResult<HookPayload<P>> | Promise<FilterResult<HookPayload<P>>>;
} & {
  [P in EventPoint]?: (event: HookEvent<P>, ctx: Context<HostApi>) => void | Promise<void>;
} & {
  [P in StreamPoint]?: (item: HookPayload<P>, ctx: Context<ReadApi>) => void | Promise<void>;
} & Record<string, (arg: any, ctx: any) => unknown>;

export interface PackageDefinition {
  hooks?: Hooks;
  tools?: Record<string, (args: unknown, ctx: Context<HostApi>) => unknown | Promise<unknown>>;
}

export const definePackage = (d: PackageDefinition): PackageDefinition => d;
