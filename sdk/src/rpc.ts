// The JSON-RPC 2.0 API. Every method declares its access level and the
// schemas of its params and result; the daemon validates both ways.
import { z } from 'zod';
import { CollectionName, CollectionSchema, Entity, EntityId, EntityInput } from './entities.js';
import { HookKind } from './hooks.js';
import { Grant } from './grants.js';
import { Contribution, ViewSpec } from './manifest.js';
import { AgentOption, AgentUsage, CardModels, LevelTable, PendingPermission, PlanUse, RunLimits, SandboxStatus, TranscriptEntry, WaitingPermission } from './agents.js';
import { AiReview, StagedSkill } from './skills.js';
import { MemoryLine, ProfileContext, ProfileInput } from './profiles.js';
import { Catalog, Post, Question, QuestionAnswer } from './home.js';
import { Issue, Role, ScopeInfo } from './scopes.js';
import { Appearance, AppearancePatch, ThemeInfo, ThemeTokens } from './themes.js';
import { ChangeItem, ChangeProgress, ChecksSettings } from './changes.js';
import { BackupInfo } from './library.js';
import { CodeInfo, CommitDetail, CommitLine, DirEntry, FileContent, FileEntry, FolderChoice, RepoStatus, FolderInfo, PlannedFolder, SetupStatus, FolderSuggestion, ProposedMember, Process, WorkingNow, WorkspaceActivity, WorkspaceTasks, WorkspaceState } from './workspaces.js';
import { CliAgent, ProviderKind, ProviderPolicy, ProviderProfile, SecretName } from './providers.js';
import { Device, HomeItem, HomeSummary, LiveEvent, RemoteHost } from './remote.js';

export const RpcRequest = z.object({
  jsonrpc: z.literal('2.0'),
  id: z.union([z.string(), z.number(), z.null()]).optional(),
  method: z.string(),
  params: z.unknown().optional(),
});
export type RpcRequest = z.infer<typeof RpcRequest>;

export const RpcError = z.object({ code: z.number().int(), message: z.string(), data: z.unknown().optional() });
export type RpcError = z.infer<typeof RpcError>;

export const ErrorCode = {
  ParseError: -32700,
  InvalidRequest: -32600,
  MethodNotFound: -32601,
  InvalidParams: -32602,
  Internal: -32603,
  Unauthorized: -32001,
  Forbidden: -32002,
  NotFound: -32003,
  Vetoed: -32004,
  SchemaViolation: -32005,
  Conflict: -32006,
} as const;

export type Access = 'public' | 'granted' | 'owner';

interface MethodSpec {
  access: Access;
  description: string;
  params: z.ZodType;
  result: z.ZodType;
}

const m = <P extends z.ZodType, R extends z.ZodType>(access: Access, description: string, params: P, result: R) => ({ access, description, params, result });

const Ref = z.object({ collection: CollectionName, id: EntityId });

/** A tool call's id, picked by its caller. */
export const CallId = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);

/** One line a package's process wrote. `n` counts from 0 over the process's whole output. */
export const ProcessLine = z.object({ n: z.number().int(), at: z.string(), stream: z.enum(['stdout', 'stderr']), text: z.string() });
export type ProcessLine = z.infer<typeof ProcessLine>;

export const ProcessInfo = z.object({
  id: z.string(),
  workspace: z.string(),
  command: z.array(z.string()),
  cwd: z.string(),
  pid: z.number().int().nullable(),
  call: z.string().nullable(),
  keep: z.boolean(),
  startedAt: z.string(),
  running: z.boolean(),
  exit: z.object({ code: z.number().int().nullable(), signal: z.string().nullable() }).nullable(),
});
export type ProcessInfo = z.infer<typeof ProcessInfo>;

/** A tool call's progress, sent to the caller's WebSockets as tool.progress. */
/** A workspace's app running on a device (workspaces.runOnDevice): the command as run, and its last output lines. */
export const DeviceRunSchema = z.object({ running: z.boolean(), command: z.string().nullable(), device: z.string().nullable(), startedAt: z.number().nullable(), endedAt: z.number().nullable(), exitCode: z.number().nullable(), lines: z.array(z.string()) });
export const ToolProgress = z.object({ call: z.string(), tool: z.string(), message: z.string(), data: z.unknown().optional(), at: z.string() });
export type ToolProgress = z.infer<typeof ToolProgress>;

export const HookInfo = z.object({ point: z.string(), kind: HookKind, since: z.string(), description: z.string(), payload: z.unknown(), provider: z.string().nullable() });


export const PackageInfo = z.object({
  name: z.string(),
  version: z.string(),
  description: z.string().nullable(),
  enabled: z.boolean(),
  active: z.boolean(),
  /** the capabilities it asks for */
  capabilities: z.unknown(),
  /** it asks for more than the user approved: enabling it again approves the new set */
  needsApproval: z.boolean(),
  source: z.string().nullable(),
  error: z.string().nullable(),
  /** packages it needs, with version ranges */
  requires: z.record(z.string(), z.string()),
  /** installed packages that need it (directly or through others) */
  dependents: z.array(z.string()),
  /** it draws its own UI (pages, tabs, links), so its collections need no generic listing */
  hasUi: z.boolean(),
  /** the skills it ships, with their checks (dir: its folder in the package) */
  skills: z.array(StagedSkill.extend({ blocked: z.string().nullable().describe('why it keeps the package off') })).default([]),
});
export type PackageInfo = z.infer<typeof PackageInfo>;

/** A file a package keeps in a workspace (packageFiles.*): its path in the package's folder. */
export const PackageFileInfo = z.object({ path: z.string(), size: z.number(), modifiedAt: z.string() });
export type PackageFileInfo = z.infer<typeof PackageFileInfo>;

export const METHODS = {
  'daemon.status': m('granted', 'The daemon’s version, library and uptime.', z.object({}).default({}), z.object({ version: z.string(), hostApi: z.string(), library: z.string(), pid: z.number(), uptimeMs: z.number() })),

  'entities.get': m('granted', 'One entity, or null.', Ref, Entity.nullable()),
  'entities.list': m('granted', 'Entities of a collection, newest first.', z.object({ collection: CollectionName, limit: z.number().int().positive().max(1000).default(100), offset: z.number().int().nonnegative().default(0) }), z.array(Entity)),
  'entities.query': m(
    'granted',
    'Entities of a collection whose props equal every given value.',
    z.object({ collection: CollectionName, where: z.record(z.string(), z.unknown()).default({}), limit: z.number().int().positive().max(1000).default(100) }),
    z.array(Entity),
  ),
  'entities.backlinks': m('granted', 'Entities that link to this one (wiki-links and relations), among those the caller may read.', Ref, z.array(z.object({ collection: z.string(), id: z.string(), kind: z.enum(['wiki', 'relation', 'tag']), field: z.string().nullable() }))),
  'entities.save': m('granted', 'Create or change an entity. Runs entity.save.before filters.', EntityInput, Entity),
  'entities.delete': m('granted', 'Delete an entity. Runs entity.delete.before filters.', Ref, z.object({ deleted: z.boolean() })),

  'notes.tree': m('granted', 'Every folder and note under notes/, for a file tree.', z.object({}).default({}), z.object({ folders: z.array(z.string()), notes: z.array(z.object({ id: z.string(), updatedAt: z.number() })) })),
  'notes.resolve': m('granted', 'The note a [[Name]] link means (exact path, else the shortest path with that name), or null.', z.object({ name: z.string() }), z.object({ id: z.string().nullable() })),
  'notes.move': m('granted', 'Rename or move a note. Links to it in other notes are updated.', z.object({ from: EntityId, to: EntityId }), z.object({ id: z.string(), linksUpdated: z.number() })),
  'notes.mkdir': m('granted', 'Make a folder under notes/.', z.object({ path: EntityId }), z.object({ path: z.string() })),
  'notes.rmdir': m('granted', 'Remove an empty folder under notes/.', z.object({ path: EntityId }), z.object({ removed: z.boolean() })),
  'notes.graph': m('granted', 'Every note and the [[links]] between them (links to notes not made yet are nodes marked missing).', z.object({}).default({}), z.object({ nodes: z.array(z.object({ id: z.string(), missing: z.boolean() })), edges: z.array(z.object({ from: z.string(), to: z.string() })) })),
  'notes.tags': m('granted', 'Every tag in the notes, with how many notes carry it.', z.object({}).default({}), z.array(z.object({ tag: z.string(), count: z.number() }))),
  'notes.tagged': m('granted', 'Notes with a tag (nested tags included: #a finds #a/b).', z.object({ tag: z.string() }), z.array(z.string())),

  'collections.list': m('granted', 'Collections the caller may read, with their schemas.', z.object({}).default({}), z.array(z.object({ name: CollectionName, schema: CollectionSchema.nullable(), archived: z.boolean() }))),
  'collections.define': m('owner', 'Create or replace a collection’s schema.', CollectionSchema, CollectionSchema),

  search: m('granted', 'Full-text search across entities the caller may read.', z.object({ q: z.string().min(1), limit: z.number().int().positive().max(200).default(20) }), z.array(z.object({ collection: z.string(), id: z.string(), snippet: z.string() }))),

  'hooks.list': m('granted', 'The hook catalog: every point, its kind, since version and payload schema.', z.object({}).default({}), z.array(HookInfo)),
  'hooks.registered': m('owner', 'Every registered handler with its call stats.', z.object({}).default({}), z.array(z.object({ point: z.string(), package: z.string(), priority: z.number(), calls: z.number(), timeouts: z.number(), vetoes: z.number(), errors: z.number(), p50Ms: z.number().nullable(), p95Ms: z.number().nullable() }))),
  'quarantine.list': m('owner', 'Files edited outside Drydock that were set aside, with why.', z.object({}).default({}), z.array(z.object({ path: z.string(), moved: z.string(), error: z.string(), at: z.number() }))),
  'events.deadLetters': m('owner', 'Events parked after their last failed delivery.', z.object({}).default({}), z.array(z.object({ id: z.number(), event: z.number(), point: z.string(), package: z.string(), attempts: z.number(), lastError: z.string().nullable() }))),
  'events.retry': m('owner', 'Put a dead-lettered delivery back in the queue.', z.object({ id: z.number().int() }), z.object({ ok: z.boolean() })),

  'packages.list': m('granted', 'Installed packages and whether each is enabled and active.', z.object({}).default({}), z.array(PackageInfo)),
  'packages.available': m('owner', 'Packages that ship with Drydock and are not in this library yet (bundled:<name> installs one): their name, version and what they are.', z.object({}).default({}), z.array(z.object({ name: z.string(), version: z.string(), description: z.string() }))),
  'packages.check': m(
    'granted',
    'Check a package folder without installing it: everything that would stop it installing or starting (its code is not run). For agents building packages.',
    z.object({ source: z.string().min(1) }),
    z.object({
      ok: z.boolean(),
      problems: z.array(z.string()),
      name: z.string().nullable(),
      version: z.string().nullable(),
      hooks: z.array(z.string()),
      provides: z.object({ hooks: z.array(z.string()), slots: z.array(z.string()) }),
      tools: z.array(z.string()),
      ui: z.array(z.object({ slot: z.string(), id: z.string() })),
      capabilities: z.unknown(),
    }),
  ),
  'packages.install': m('owner', 'Install a package from a folder path or a git URL. It starts disabled.', z.object({ source: z.string().min(1) }), PackageInfo),
  'packages.enable': m('owner', 'Enable a package, approving the capabilities it asks for. Refused (Conflict, data.needs) while a package it requires is off.', z.object({ name: z.string() }), PackageInfo),
  'packages.disable': m('owner', 'Disable a package. Its data stays live. Refused (Conflict, data.dependents) while enabled packages need it, unless cascade turns those off first.', z.object({ name: z.string(), cascade: z.boolean().default(false) }), z.object({ disabled: z.array(z.string()) })),
  'packages.upgrade': m('owner', 'Upgrade a package from its source (or a new one), running its migrations.', z.object({ name: z.string(), source: z.string().optional() }), PackageInfo),
  'packages.uninstall': m('owner', 'Remove a package. Its collections are archived, never deleted.', z.object({ name: z.string() }), z.object({ archived: z.array(z.string()) })),

  'hooks.filter': m('granted', 'Run the filters on a point your package provides. Returns the filtered value or the veto.', z.object({ point: z.string(), payload: z.unknown() }), z.union([z.object({ value: z.unknown() }), z.object({ veto: z.object({ code: z.string(), message: z.string(), package: z.string() }) })])),
  'hooks.emit': m('granted', 'Queue an event on a point your package provides.', z.object({ point: z.string(), payload: z.unknown() }), z.object({ id: z.number() })),
  'hooks.stream': m('granted', 'Push one item to the subscribers of a stream point your package provides.', z.object({ point: z.string(), payload: z.unknown() }), z.object({ ok: z.literal(true) })),

  'tools.list': m('granted', 'Tools of started packages that the caller may call, with their input schemas.', z.object({}).default({}), z.array(z.object({ name: z.string(), package: z.string(), description: z.string().nullable(), inputSchema: z.record(z.string(), z.unknown()) }))),
  'tools.check': m(
    'owner',
    'The vendor hook bridge: run tool.call.before for a tool call an agent CLI is about to make (Claude Code, Codex, Gemini CLI), so packages can allow or block it.',
    z.object({ agent: z.enum(['claude', 'codex', 'gemini']), session: z.string().max(200).nullable().default(null), tool: z.string().min(1).max(200), args: z.unknown().default({}) }),
    z.object({ allow: z.boolean(), reason: z.string().nullable(), package: z.string().nullable() }),
  ),
  'tools.call': m(
    'granted',
    'Call a package tool. Runs tool.call.before filters. `call`: an id the caller picks, to follow the call’s tool.progress notifications (WebSocket) and to cancel it.',
    z.object({ tool: z.string(), args: z.unknown().default({}), call: CallId.optional(), parent: CallId.optional(), presence: z.string().max(200).optional(), standing: z.boolean().optional() }),
    z.object({ result: z.unknown() }),
  ),
  'net.request': m(
    'granted',
    'For a package: an HTTP request the daemon makes for it, filling in its keys ({{secret:<name>}} in headers or body, or auth: aws4 signing, a google service account) without the package reading them, only to the domains its manifest lists (capabilities.domains), over https (http only to this machine). Every key used shows as •••• in the answer.',
    z.object({
      method: z.string().regex(/^[A-Z]+$/).default('GET'),
      url: z.string().url().max(8000),
      headers: z.record(z.string(), z.string().max(100_000)).default({}),
      body: z.string().max(20_000_000).optional(),
      auth: z
        .discriminatedUnion('kind', [
          z.object({ kind: z.literal('aws4'), accessKey: SecretName, secretKey: SecretName, sessionToken: SecretName.optional(), region: z.string().regex(/^[a-z0-9-]+$/), service: z.string().regex(/^[a-z0-9-]+$/) }),
          z.object({ kind: z.literal('google'), key: SecretName, scopes: z.array(z.string().url()).min(1) }),
        ])
        .optional(),
      timeoutMs: z.number().int().min(1000).max(600_000).default(60_000),
      redact: z.array(SecretName).max(500).optional(),
      capture: z.record(z.string().regex(/^[a-z][a-zA-Z0-9]*$/), z.string().max(500)).optional(),
    }),
    z.object({ status: z.number().int(), headers: z.record(z.string(), z.string()), body: z.string(), captured: z.record(z.string(), z.string()).optional() }),
  ),
  'passwords.status': m('granted', 'The user (in the shell or a package’s view): which password managers are installed, connected, and whether Bitwarden is unlocked.', z.object({}).default({}), z.object({ bitwarden: z.object({ installed: z.boolean(), unlocked: z.boolean(), locksAt: z.string().nullable() }), bws: z.object({ installed: z.boolean(), connected: z.boolean() }), onepassword: z.object({ installed: z.boolean(), connected: z.boolean() }) })),
  'passwords.unlock': m('granted', 'The user: unlock Bitwarden with the master password (passed to bw only, never stored or logged), or a session key from `bw unlock --raw` run in their own terminal. It locks again after 15 idle minutes and when the daemon stops.', z.object({ password: z.string().max(1000).optional(), session: z.string().max(1000).optional() }), z.object({ unlocked: z.literal(true) })),
  'passwords.lock': m('granted', 'The user: lock Bitwarden now.', z.object({}).default({}), z.object({ locked: z.literal(true) })),
  'passwords.connect': m('granted', 'The user: set (or with null, remove) the access token of a Bitwarden Secrets Manager machine account, or of a 1Password service account. Stored encrypted, write-only.', z.object({ manager: z.enum(['bws', 'onepassword']), token: z.string().max(10_000).nullable() }), z.object({ connected: z.boolean() })),
  'passwords.check': m('granted', 'The user: whether a reference (bw://, bws://, op://) can be read now, and what it names, never its value.', z.object({ reference: z.string().max(1000) }), z.object({ found: z.boolean(), name: z.string().optional(), problem: z.string().optional() })),
  'presence.list': m('granted', 'The user: the passkeys set up for protected actions (names and when, never keys).', z.object({}).default({}), z.array(z.object({ id: z.string(), name: z.string(), createdAt: z.string(), rpId: z.string() }))),
  'presence.registerBegin': m('granted', 'The user, in Drydock’s own app: start adding a passkey (the options for navigator.credentials.create).', z.object({ origin: z.string().url() }), z.record(z.string(), z.unknown())),
  'presence.registerFinish': m('granted', 'The user: the browser’s answer to registerBegin, checked and kept (the public key only).', z.object({ clientDataJSON: z.string().max(20_000), attestationObject: z.string().max(100_000), name: z.string().max(80).default('Passkey') }), z.object({ id: z.string() })),
  'presence.remove': m('granted', 'The user: remove a passkey.', z.object({ id: z.string() }), z.object({ removed: z.boolean() })),
  'presence.verifyBegin': m('granted', 'The user, in Drydock’s own app: start a presence check (the options for navigator.credentials.get).', z.object({ origin: z.string().url() }), z.record(z.string(), z.unknown())),
  'presence.verifyFinish': m('granted', 'The user: the browser’s answer to verifyBegin. When it checks out, a token that lets one protected action through in the next five minutes (tools.call presence).', z.object({ id: z.string().max(2000), clientDataJSON: z.string().max(20_000), authenticatorData: z.string().max(20_000), signature: z.string().max(20_000) }), z.object({ token: z.string(), until: z.string() })),
  'standing.grant': m('granted', 'For a package, in a tool call the user made: record a standing approval for one of its own tools with the arguments a later call must match (what the user turned on, e.g. auto-deploy). Such a call, made with `standing`, counts as the user’s.', z.object({ tool: z.string(), match: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])), label: z.string().max(200), call: CallId }), z.object({ id: z.string() })),
  'standing.revoke': m('granted', 'For a package: remove its standing approval for a tool and those arguments (the user turned it off).', z.object({ tool: z.string(), match: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])) }), z.object({ revoked: z.boolean() })),
  'standing.list': m('granted', 'The user: every standing approval packages hold, in words.', z.object({}).default({}), z.array(z.object({ id: z.string(), pkg: z.string(), tool: z.string(), match: z.record(z.string(), z.unknown()), label: z.string(), createdAt: z.string() }))),
  'standing.remove': m('granted', 'The user: remove a standing approval.', z.object({ id: z.string() }), z.object({ removed: z.boolean() })),
  'tools.running': m('granted', 'Whether a tool call is still running (for a package: one of its own tools’ calls), e.g. to tell a deploy that was cut off by a restart from one under way.', z.object({ call: CallId }), z.object({ running: z.boolean() })),
  'secrets.put': m(
    'granted',
    'For a package with a secret space: set a secret under <space>: from one of its views (the user is there), or in a tool call the user made (`call`). Write-only: nobody reads it back, the package included; its commands and requests use it as {{secret:<name>}}.',
    z.object({ name: SecretName, value: z.string().min(1).max(100_000), call: CallId.optional() }),
    z.object({ name: z.string() }),
  ),
  'secrets.remove': m('granted', 'For a package with a secret space: remove one of its secrets, as secrets.put.', z.object({ name: SecretName, call: CallId.optional() }), z.object({ removed: z.boolean() })),
  'secrets.names': m('granted', 'For a package: the names of the secrets set under a prefix of its space (or of a package it requires), with when each was set. Never a value.', z.object({ prefix: z.string().min(1).max(160) }), z.array(z.object({ name: z.string(), updatedAt: z.string() }))),
  'tools.cancel': m('granted', 'Cancel a tool call in flight that you started (by its `call` id): its signal aborts and the commands it started stop.', z.object({ call: CallId }), z.object({ cancelled: z.boolean() })),

  'packageFiles.write': m('granted', 'For a package with the files capability: write a file in its own folder in a workspace (<folder>/.drydock/files/<package>/), from base64. A relative path of plain names (no `..`, nothing hidden); up to 7 MB.', z.object({ workspace: EntityId, path: z.string().min(1).max(1000), data: z.string().max(9_800_000) }), PackageFileInfo),
  'packageFiles.read': m('granted', 'For a package with the files capability: a file of its own folder in a workspace, as base64.', z.object({ workspace: EntityId, path: z.string().min(1).max(1000) }), PackageFileInfo.extend({ data: z.string() })),
  'packageFiles.list': m('granted', 'For a package with the files capability: the files in its own folder in a workspace (under `prefix` when given), sorted by path.', z.object({ workspace: EntityId, prefix: z.string().max(1000).default('') }), z.array(PackageFileInfo)),
  'packageFiles.remove': m('granted', 'For a package with the files capability: remove a file or a folder of its own folder in a workspace.', z.object({ workspace: EntityId, path: z.string().min(1).max(1000) }), z.object({ removed: z.boolean() })),
  'packageFiles.path': m('granted', 'For a package with the files capability: its own folder in a workspace, as an absolute path and relative to the workspace’s folder (a command’s working folder, a file a command writes).', z.object({ workspace: EntityId }), z.object({ path: z.string(), relative: z.string() })),
  'processes.start': m(
    'granted',
    'For a package with the processes capability: run a command (argv, no shell) in a workspace’s folder or a folder inside it (with no workspace, in an empty folder of its own), after the command guard: what it refuses never runs; what it would ask about runs only inside a tool call the user made. `call`: the tool call it belongs to (it stops when the call ends, unless `keep`). The environment is a minimal one plus `env`.',
    z.object({
      workspace: EntityId.optional(),
      command: z.array(z.string().min(1).max(10_000)).min(1).max(200),
      cwd: z.string().max(1000).default('.'),
      env: z.record(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/), z.string().max(100_000)).default({}),
      stdin: z.string().max(10_000_000).optional(),
      stdinFile: z.string().max(1000).optional(),
      redact: z.array(SecretName).max(500).optional(),
      call: CallId.optional(),
      keep: z.boolean().default(false),
      remote: z.object({ host: z.string().max(255), port: z.number().int().default(22), user: z.string().max(64), knownHost: z.string().max(4000), key: SecretName.optional() }).optional(),
    }),
    z.object({ id: z.string() }),
  ),
  'processes.read': m(
    'granted',
    'For a package: a process’s output lines from line `from` on (its last 2000 are kept), and whether it has exited.',
    z.object({ id: z.string(), from: z.number().int().min(0).default(0) }),
    z.object({ lines: z.array(ProcessLine), next: z.number().int(), running: z.boolean(), exit: z.object({ code: z.number().int().nullable(), signal: z.string().nullable() }).nullable() }),
  ),
  'processes.stop': m('granted', 'For a package: stop one of its processes (SIGTERM to its group, SIGKILL after 5 s).', z.object({ id: z.string() }), z.object({ stopped: z.boolean() })),
  'processes.list': m('granted', 'For a package: its processes, running and recently exited.', z.object({}).default({}), z.array(ProcessInfo)),

  'previews.set': m(
    'granted',
    'For a package with the processes capability: show what listens on a loopback port at http://<workspace>.localhost:<daemon port>/ (websockets too). Returns the address.',
    z.object({ workspace: EntityId, port: z.number().int().min(1024).max(65_535) }),
    z.object({ url: z.string(), host: z.string() }),
  ),
  'previews.remove': m('granted', 'For a package: stop showing a workspace’s preview.', z.object({ workspace: EntityId }), z.object({ removed: z.boolean() })),

  'ui.contributions': m(
    'granted',
    'Every UI slot that exists now and what started packages placed in them, in order.',
    z.object({}).default({}),
    z.object({
      slots: z.array(z.object({ id: z.string(), accepts: z.enum(['link', 'view', 'command']), description: z.string(), provider: z.string().nullable() })),
      items: z.array(Contribution.extend({ package: z.string() })),
      /** card kinds started packages draw in feeds */
      cards: z.array(z.object({ package: z.string(), kind: z.string(), description: z.string().optional(), schema: z.string().optional(), compact: ViewSpec, expanded: ViewSpec.optional() })),
      /** sections started packages add to Settings › AI accounts, for the secrets they read */
      credentials: z.array(z.object({ package: z.string(), id: z.string(), title: z.string(), description: z.string().optional(), secrets: z.array(z.object({ name: z.string(), label: z.string(), hint: z.string().optional() })) })).default([]),
      /** where started packages offer repositories to clone a new workspace from (tools: sources, list) */
      repositories: z.array(z.object({ package: z.string(), sources: z.string(), list: z.string() })).default([]),
    }),
  ),
  'ui.catalog': m('granted', 'The JSON of a started package’s catalog view.', z.object({ package: z.string(), source: z.string() }), z.unknown()),

  'connections.list': m('owner', 'Outside agents connected over MCP, with what each may do.', z.object({}).default({}), z.array(z.object({ name: z.string(), grant: Grant, createdAt: z.string() }))),
  'connections.create': m(
    'owner',
    'Connect an outside agent (an MCP client). Returns its token, once; replaces an existing connection of that name.',
    z.object({ name: z.string(), readOnly: z.boolean().default(false) }),
    z.object({ name: z.string(), token: z.string(), grant: Grant }),
  ),
  'connections.revoke': m('owner', 'Disconnect an outside agent: its token stops working at once.', z.object({ name: z.string() }), z.object({ revoked: z.boolean() })),

  'secrets.list': m('owner', 'The secrets that are set, by name (never their values).', z.object({}).default({}), z.array(z.object({ name: z.string(), updatedAt: z.string() }))),
  'secrets.set': m('owner', 'Set a secret, encrypted at rest. Provider keys (provider:…) are set with providers.save.', z.object({ name: SecretName, value: z.string().min(1).max(16384) }), z.object({ name: z.string() })),
  'secrets.delete': m('owner', 'Remove a secret.', z.object({ name: SecretName }), z.object({ deleted: z.boolean() })),
  'secrets.get': m('granted', 'A secret’s value, for a package or agent whose grant names it. Nobody else, the owner included, can read a value back.', z.object({ name: SecretName }), z.object({ value: z.string() })),

  'providers.list': m(
    'owner',
    'The model providers set up (API keys, and agent CLIs found signed in on this machine), and whether the two-provider rule allows automated runs.',
    z.object({}).default({}),
    z.object({ profiles: z.array(ProviderProfile), clis: z.array(CliAgent), scannedAt: z.string().nullable(), policy: ProviderPolicy }),
  ),
  'background.get': m('owner', 'Whether Drydock moves work on by itself (the keeper, reports that wake an agent), whether the safety check reads permissions first, and how many agents run at once.', z.object({}).default({}), z.object({ background: z.boolean(), safetyCheck: z.boolean(), runs: RunLimits, usage: PlanUse.nullable() })),
  'background.set': m('owner', 'Pause or resume background work (paused: Drydock starts no run by itself; what it would have woken an agent for waits until the user writes there), turn the safety check off or on, or set how many agents run at once (in a workspace, in all) and at what share of the 5-hour limit new cards wait.', z.object({ background: z.boolean().optional(), safetyCheck: z.boolean().optional(), runs: RunLimits.partial().optional() }), z.object({ background: z.boolean(), safetyCheck: z.boolean(), runs: RunLimits, usage: PlanUse.nullable() })),
  'background.runs': m('owner', 'Agent runs of the last days (newest first), counted by kind: yours (you asked), work (agents handing work to agents: cards, reviews), woken (Drydock woke an agent: reports, the keeper), safety (safety checks), specs (spec readings), learning, other.', z.object({ days: z.number().int().min(1).max(31).default(7) }).default({ days: 7 }), z.array(z.object({ date: z.string(), total: z.number(), minutes: z.number(), kinds: z.record(z.string(), z.number()) }))),
  'sandbox.status': m('owner', 'The sandbox agents run in on this machine: whether they must, whether it can start, and its last self-test.', z.object({}).default({}), SandboxStatus),
  'sandbox.setMode': m('owner', 'Must agents run sandboxed? required: a session that cannot be is refused; preferred: it runs and says it is not sandboxed; off.', z.object({ mode: z.enum(['required', 'preferred', 'off']) }), SandboxStatus),
  'sandbox.test': m('owner', 'Try the wall for real: a write inside works; a hidden read, a write outside and a direct connection are refused.', z.object({}).default({}), SandboxStatus),
  'agents.signIn': m(
    'owner',
    'Start signing an agent CLI (Codex) in at the agents’ own home (sandboxed agents never use your own sign-in). Returns the page to open in your browser; nothing is opened on the computer Drydock runs on. Claude Code signs in with agents.setToken.',
    z.object({ agent: z.enum(['codex']) }),
    z.object({ url: z.string(), code: z.string().nullable() }),
  ),
  'agents.signInCheck': m('owner', 'Has a sign-in (Codex) finished?', z.object({ agent: z.enum(['codex']) }), z.object({ signedIn: z.boolean(), message: z.string(), waiting: z.boolean() })),
  'agents.setToken': m(
    'owner',
    'Sign Claude Code in for agents with a token from `claude setup-token`. Drydock keeps it in its secrets; sandboxed sessions get a stand-in, and Drydock adds the token on the way to Anthropic, so no agent ever holds it. Replaces any token kept before.',
    z.object({ agent: z.enum(['claude']), token: z.string().min(1).max(4000) }),
    z.object({ signedIn: z.boolean(), message: z.string() }),
  ),
  'agents.clearToken': m('owner', 'Forget the Claude Code token kept for agents. Sandboxed Claude sessions cannot run until another is set.', z.object({ agent: z.enum(['claude']) }), z.object({ deleted: z.boolean() })),
  'providers.setPolicy': m('owner', 'Require two separate providers for automated runs (an agent or package starting another), or not (the default: they run on whatever provider there is, and use a second when there is one).', z.object({ requireTwo: z.boolean() }), ProviderPolicy),
  'providers.scan': m('owner', 'Look for agent CLIs again now (Drydock also does on start and every 15 minutes).', z.object({}).default({}), z.object({ clis: z.array(CliAgent), scannedAt: z.string() })),
  'providers.save': m(
    'owner',
    'Add or change a provider. Leave out key to keep the one it has (and model, for OpenRouter, to keep its default model). Every kind but compatible needs a key.',
    z.object({ name: ProviderProfile.shape.name, kind: ProviderKind, baseUrl: z.string().url().nullable().default(null), key: z.string().min(8).max(4096).optional(), model: z.string().max(200).nullable().optional() }),
    ProviderProfile,
  ),
  'providers.delete': m('owner', 'Remove a provider and its key.', z.object({ name: z.string() }), z.object({ deleted: z.boolean() })),
  'providers.check': m('owner', 'Ask the provider to list its models with the stored key: does the key work?', z.object({ name: z.string() }), z.object({ ok: z.boolean(), message: z.string(), models: z.number().int().nullable() })),

  'agents.options': m(
    'owner',
    'Every way to run an agent here (agent × sign-in; an OpenRouter key once), which can run, the default (the provider agents run on unless they name one), and each option’s model for each level.',
    z.object({}).default({}),
    z.object({ options: z.array(AgentOption), default: z.string().nullable(), levels: z.record(z.string(), LevelTable), cardModels: z.record(z.string(), CardModels) }),
  ),
  'agents.setCardModels': m('owner', 'One option’s model for card work, by the card’s size (XS, S, M, L) and who works on it (developer, reviewer); null: the default for that size, from the level table.', z.object({ option: z.string(), models: CardModels }), CardModels),
  'agents.setLevels': m('owner', 'One option’s model for each level (high, moderate, light), from its own model list; null: none chosen.', z.object({ option: z.string(), levels: LevelTable }), LevelTable),
  'agents.setDefault': m('owner', 'The agent Drydock uses unless a run or an agent.select filter picks another (null: the first available).', z.object({ option: z.string().nullable() }), z.object({ default: z.string().nullable() })),
  'agents.usage': m(
    'owner',
    'An agent option’s model and plan usage, as the agent reports it (read again at most every 5 minutes, or now with fresh). The default option when none is named.',
    z.object({ option: z.string().optional(), fresh: z.boolean().default(false) }),
    AgentUsage,
  ),
  'agents.run': m(
    'granted',
    'Start an agent session on a prompt. The owner may; a package or agent only with spawnAgents, and only when the two-provider rule allows automated runs.',
    z.object({ prompt: z.string().min(1).max(100_000), option: z.string().optional(), profile: z.string().optional(), cwd: z.string().optional(), worktree: z.boolean().default(false) }),
    z.object({ session: z.string(), option: z.string() }),
  ),
  'agents.prompt': m('granted', 'Send the next prompt to a session that is ready.', z.object({ session: z.string(), prompt: z.string().min(1).max(100_000) }), z.object({ ok: z.literal(true) })),
  'agents.permit': m('owner', 'Answer a permission the agent asked for: one of its options, or null to refuse.', z.object({ session: z.string(), request: z.string(), optionId: z.string().nullable() }), z.object({ ok: z.literal(true) })),
  'agents.cancel': m('granted', 'Stop the turn a session is on; it stays open for the next prompt.', z.object({ session: z.string() }), z.object({ ok: z.literal(true) })),
  'agents.close': m('granted', 'End a session: the agent process stops and its token dies.', z.object({ session: z.string() }), z.object({ ok: z.literal(true) })),
  'agents.transcript': m(
    'granted',
    'A session’s transcript from entry `after` on, and the permissions it waits on. Needs read access to sessions.',
    z.object({ session: z.string(), after: z.number().int().nonnegative().default(0) }),
    z.object({ entries: z.array(TranscriptEntry), next: z.number().int(), pending: z.array(PendingPermission) }),
  ),
  'agents.waiting': m('owner', 'Every permission an agent waits on the user for, in any session, oldest first: who asks, where, since when, and its options (answered with agents.permit).', z.object({}).default({}), z.array(WaitingPermission)),

  'skills.status': m('owner', 'Where skills are looked for, when they were last scanned, and whether Cisco’s skill-scanner is installed.', z.object({}).default({}), z.object({ scannedAt: z.string().nullable(), cisco: z.object({ path: z.string() }).nullable(), locations: z.array(z.object({ label: z.string(), path: z.string(), exists: z.boolean() })) })),
  'skills.scan': m('owner', 'Find and check every skill on this machine now (also on start and every 15 minutes). The records are in the skills collection.', z.object({}).default({}), z.object({ count: z.number().int() })),
  'skills.approve': m('owner', 'The user has looked at this skill: remember its fingerprint, so a later change is flagged.', z.object({ id: z.string() }), z.object({ ok: z.literal(true) })),
  'skills.setEnabled': m('owner', 'Turn one of the user’s own skills off (moved aside, never deleted) or back on.', z.object({ id: z.string(), enabled: z.boolean() }), z.object({ ok: z.literal(true) })),
  'skills.file': m('owner', 'A file of a skill, as text.', z.object({ id: z.string(), path: z.string() }), z.object({ text: z.string().nullable(), size: z.number(), binary: z.boolean() })),
  'skills.deepScan': m('owner', 'Run Cisco’s skill-scanner on a skill; its findings join Drydock’s until the skill changes.', z.object({ id: z.string() }), z.object({ findings: z.number().int() })),
  'skills.review': m('owner', 'Ask an agent (the default, or the option named) to read the skill and say what it does and what risk it carries. Runs without tools; the skill’s content is passed as data.', z.object({ id: z.string(), option: z.string().optional() }), AiReview),
  'skills.improve': m(
    'owner',
    'Ask an agent (the default, or the option named) to write a new, better version of the skill from its files and its quality findings. Runs without tools; the skill’s content is passed as data. The original is not changed: the new skill is staged and checked like any other, for skills.install or skills.discard.',
    z.object({ id: z.string(), option: z.string().optional() }),
    z.object({ stage: z.string(), source: z.string(), skills: z.array(StagedSkill) }),
  ),
  'skills.stage': m(
    'owner',
    'Fetch a skill (a folder, a git URL, owner/repo, or a GitHub folder URL) into a staging area and check every skill in it. Nothing is installed.',
    z.object({ source: z.string().min(1) }),
    z.object({ stage: z.string(), source: z.string(), skills: z.array(StagedSkill) }),
  ),
  'skills.install': m('owner', 'Install staged skills into an agent’s skills folder, approved as they were checked.', z.object({ stage: z.string(), dirs: z.array(z.string()).min(1), target: z.enum(['claude', 'codex', 'gemini', 'shared']) }), z.object({ installed: z.array(z.string()) })),
  'skills.discard': m('owner', 'Throw a staging away.', z.object({ stage: z.string() }), z.object({ ok: z.literal(true) })),
  'skills.load': m(
    'granted',
    'A skill to follow, by name: its instructions (SKILL.md) and the names of its other files; with `file`, one of those files. Refused when the skill is off, changed since it was checked, or flagged high risk and not approved by the user.',
    z.object({ name: z.string().min(1), file: z.string().optional() }),
    z.object({ name: z.string(), text: z.string(), files: z.array(z.string()) }),
  ),

  'profiles.save': m('owner', 'Create or change an agent: its soul (written to Agents/<Name>/SOUL.md), engine, model, autonomy, skill, folder, budget and approval.', ProfileInput, Entity),
  'profiles.get': m(
    'owner',
    'An agent with its soul, memory, learnings, and what its instructions cost in every session; the workspaces it works on, with its roles and what it remembers about each.',
    z.object({ id: z.string() }),
    z.object({ profile: Entity, soul: z.string(), memory: z.array(MemoryLine), learnings: z.array(MemoryLine), context: ProfileContext, workspaces: z.array(z.object({ id: z.string(), name: z.string(), roles: z.array(z.string()), memory: z.array(MemoryLine) })) }),
  ),
  'profiles.delete': m('owner', 'Remove an agent. Its notes stay in the vault.', z.object({ id: z.string() }), z.object({ deleted: z.boolean() })),
  'profiles.models': m('owner', 'The models an engine offers (asked of the engine, no prompt sent; cached for a day).', z.object({ engine: z.string().nullable() }), z.object({ models: z.array(z.object({ value: z.string(), name: z.string() })), current: z.string().nullable() })),
  'profiles.decide': m('owner', 'Keep or turn down what an agent proposed to remember or learn (optionally reworded).', z.object({ proposal: z.string(), approve: z.boolean(), text: z.string().min(1).max(1000).optional() }), z.object({ status: z.enum(['approved', 'rejected']) })),
  'profiles.pin': m('owner', 'Pin a learning (it survives compaction) or unpin it.', z.object({ id: z.string(), text: z.string(), pinned: z.boolean() }), z.object({ ok: z.literal(true) })),
  'profiles.forget': m('owner', 'Remove a line an agent keeps: a learning, or a fact it remembers (on a workspace, or everywhere).', z.object({ id: z.string(), kind: z.enum(['memory', 'learning']), text: z.string(), workspace: z.string().nullable().optional() }), z.object({ ok: z.literal(true) })),
  'profiles.scoreLearning': m('owner', 'Score what agents proposed to keep now (it runs by itself every half hour): kept, held or dropped.', z.object({}), z.object({ kept: z.number().int(), held: z.number().int(), dropped: z.number().int() })),
  'profiles.learned': m('owner', 'What agents kept by themselves (scored), newest first, and what is held: one agent, or all.', z.object({ id: z.string().nullable().optional() }), z.array(z.object({ proposal: z.string(), profile: z.string(), agent: z.string(), kind: z.enum(['memory', 'learning']), text: z.string(), workspace: z.string().nullable(), status: z.enum(['kept', 'held', 'dropped']), score: z.number().nullable(), reason: z.string().nullable(), at: z.string(), session: z.string().nullable(), kept: z.boolean() }))),
  'profiles.compact': m('owner', 'Compact an agent’s memory and learnings now (it also happens when they go over budget). The previous version is kept.', z.object({ id: z.string() }), z.object({ before: z.number().int(), after: z.number().int() })),
  'profiles.undoCompact': m('owner', 'Put back the memory and learnings from before the last compaction.', z.object({ id: z.string() }), z.object({ restored: z.boolean() })),
  'profiles.me': m('granted', 'For an agent session: the agent profile it runs as, if any, and whether it may hand work to others.', z.object({}).default({}), z.object({ profile: z.object({ id: z.string(), name: z.string(), delegates: z.boolean(), scope: z.string(), pm: z.string().nullable().default(null).describe('the workspace it is the PM of'), main: z.boolean().default(false) }).nullable() })),
  'profiles.propose': m(
    'granted',
    'For an agent session with a profile: propose a fact to remember or a lesson learned. It waits for the user unless the profile approves at once. One that says the same as a kept or waiting one is not proposed again: `duplicate`, with `like` the one it repeats (and `id` that one when it waits).',
    z.object({ kind: z.enum(['memory', 'learning']), text: z.string().min(3).max(500), why: z.string().max(1000).optional() }),
    z.object({ id: z.string().nullable(), status: z.enum(['proposed', 'approved', 'duplicate']), like: z.string().optional() }),
  ),

  'home.feed': m('granted', 'The posts of a scope (home, or workspaces/<id>…), oldest first: the last `limit`; with `before` (a post id) the last `limit` before it, for loading older pages; with `from`, every post from that one on. Needs read access to posts.', z.object({ scope: z.string().default('home'), limit: z.number().int().positive().max(500).default(100), before: z.string().optional(), from: z.string().optional() }), z.array(Post)),
  'home.send': m(
    'owner',
    'Send a message on Home, to the main agent or the agent named. It runs fresh on it, with a digest of what is going on, and its answer is posted back.',
    z.object({ text: z.string().min(1).max(20_000), to: z.string().optional(), attachments: z.array(z.string()).max(20).default([]) }),
    z.object({ post: z.string(), session: z.string() }),
  ),
  'chat.send': m(
    'owner',
    'Say something in a scope that has a conversation beside it (a package page with a chat, such as an idea): to the PM of the workspace it is in, or the main agent when it is in none, unless `to` names another agent. Answered there by a fresh run.',
    z.object({ scope: z.string().min(1), text: z.string().min(1).max(20_000), to: z.string().optional(), attachments: z.array(z.string()).max(20).default([]) }),
    z.object({ post: z.string(), session: z.string() }),
  ),
  'chat.agent': m('owner', 'Who answers in a scope’s conversation by default: the PM of the workspace it is in, or the main agent.', z.object({ scope: z.string().min(1) }), z.object({ profile: z.string(), name: z.string() })),
  'home.attach': m('owner', 'Keep a file attached to a message (in the library’s attachments folder); returns its path.', z.object({ name: z.string().min(1).max(200), data: z.string().max(28_000_000) }), z.object({ path: z.string() })),
  'home.digest': m('owner', 'What the main agent is told is going on, as it is told it.', z.object({}).default({}), z.object({ text: z.string() })),
  'packages.push': m('granted', 'For a package with the push capability: push a branch of a workspace to its remote (origin), with the machine’s own git sign-in, where the workspace allows pushing. Never forced.', z.object({ workspace: EntityId, branch: z.string().min(1).max(250) }), z.object({ remote: z.string(), commit: z.string() })),
  'packages.post': m('granted', 'For a package with the post capability: post in a workspace’s, team’s or card’s thread (text, or a card of its own kinds); `wake` also wakes whoever leads there; in a conversation beside a page (a scope no one is assigned to, such as an idea), whoever answers in it runs with it.', z.object({ scope: z.string().min(1), text: z.string().max(20_000).optional(), summary: z.string().max(2000).optional(), card: z.object({ kind: z.string(), data: z.unknown() }).optional(), wake: z.string().max(4000).optional() }), z.object({ post: z.string() })),
  'packages.ask': m(
    'granted',
    'For a package with the ask capability: ask a model one question, with no tools, and get its answer. It runs as a session shown under Agents; `avoid` names an agent option (as a tool caller’s `option`) whose provider should not answer, and another provider answers when one can. Needs automated runs (two providers); at most 4 minutes.',
    z.object({ prompt: z.string().min(1).max(200_000), title: z.string().min(1).max(200), avoid: z.string().optional() }),
    z.object({ text: z.string(), option: z.string(), label: z.string() }),
  ),
  'home.post': m(
    'granted',
    'For an agent session: post a message or a one-line update in the session’s own scope. It is an update, folded with the others in the user’s chat; `fyi` marks something ready to read when they like. `detail` keeps the technical record (commands, paths, errors) behind the plain text.',
    z.object({ text: z.string().min(1).max(20_000), line: z.boolean().default(false), fyi: z.boolean().default(false), detail: z.string().max(20_000).optional() }),
    z.object({ post: z.string() }),
  ),
  'home.showCard': m('granted', 'For an agent session: show a card in the session’s scope. A core kind (text…) or a package’s kind; the summary is what it says in plain words.', z.object({ kind: z.string(), package: z.string().nullable().default(null), data: z.unknown().default({}), summary: z.string().min(1).max(2000), follows: z.string().optional() }), z.object({ post: z.string() })),
  'home.ask': m('granted', 'For an agent session: ask whoever is above it on its scope one or more questions, each with the answers to pick from. An agent above is woken to answer them (`home.reply`) or pass them up; with nobody above but the user (a PM, the main agent), they are a card for the user, who can always add their own words. The exchange is posted in the workspace’s chat (else the session’s scope); the answer comes back to the first asker on its scope. Called by an agent woken with a question, it passes that question up.', z.object({ questions: z.array(Question).min(1).max(6), summary: z.string().max(500).optional() }), z.object({ post: z.string() })),
  'home.reply': m('granted', 'For an agent session woken with a question from an agent below: answer it. The answer is posted, and the agent that first asked runs on with it.', z.object({ text: z.string().min(1).max(20_000) }), z.object({ post: z.string() })),
  'home.answer': m('owner', 'Answer a question card: for each question, the options picked and any words of your own. Sent to the agent that asked, as your message, where it asked.', z.object({ post: EntityId, answers: z.array(QuestionAnswer).min(1).max(6) }), z.object({ post: z.string(), session: z.string() })),
  'home.catalog': m('granted', 'What exists: packages with their tools and card kinds, and the agents with their roles.', z.object({}).default({}), Catalog),
  'home.delegate': m(
    'granted',
    'For an agent that may start others: give an agent a task, in the delegator’s scope or one below it (assigning it there as a worker). It runs, its progress shows as a task card in the delegator’s scope, and it reports back. `fresh`: it runs with its soul and skill but without its memory and learnings (a review that should not lean on what it remembers). In a project the work is always on a card: the one `scope` or the task names (cards/<id>), else a new one Drydock makes, in progress, sized by `size` (S when not given). Drydock runs a few agents at a time: a task with no room yet is queued and starts by itself (`queued` says why), as does one for an agent still at work on that card.',
    z.object({ agent: z.string(), task: z.string().min(1).max(20_000), scope: z.string().optional(), fresh: z.boolean().default(false), size: z.enum(['XS', 'S', 'M', 'L']).optional() }),
    z.object({ session: z.string().nullable().describe('null when the task is queued'), post: z.string(), queued: z.string().optional().describe('why it has not started yet: Drydock runs a few agents at a time and starts it when there is room') }),
  ),
  'scopes.get': m('granted', 'A scope: its title, the scopes above it, its agents with their roles, whom each reports to and their last reports, and the budget over it.', z.object({ scope: z.string() }), ScopeInfo),
  'scopes.assign': m('owner', 'Put an agent on a scope with a role (one lead per scope). A lead may carry a budget: agent runs a day for its scope and below.', z.object({ scope: z.string(), profile: z.string(), role: Role, budget: z.number().int().min(1).max(1000).optional() }), z.object({ id: z.string() })),
  'scopes.unassign': m('owner', 'Take an agent off a scope.', z.object({ scope: z.string(), profile: z.string() }), z.object({ removed: z.boolean() })),
  'scopes.say': m('owner', 'Post in a scope as the user; the agent at the top of it (or the one named) is woken to answer there.', z.object({ scope: z.string(), text: z.string().min(1).max(20_000), to: z.string().optional() }), z.object({ post: z.string() })),
  'scopes.report': m(
    'granted',
    'For an agent session on a scope: report up. The headline goes to whom you report to (woken soon; at once if something blocks); the summary stays on your scope; blocking issues also go straight to Home.',
    z.object({ headline: z.string().min(3).max(300), summary: z.string().max(4000).optional(), issues: z.array(Issue).max(20).default([]) }),
    z.object({ post: z.string(), to: z.string() }),
  ),
  'home.reportOf': m(
    'granted',
    'A session’s report at a depth: headline (one line), summary (what it said at the end, and what it did), or full (the transcript, capped).',
    z.object({ session: z.string(), depth: z.enum(['headline', 'summary', 'full']).default('summary') }),
    z.object({ status: z.string(), headline: z.string().nullable(), text: z.string() }),
  ),

  'workspaces.create': m(
    'owner',
    'Start a workspace: its name, what it is, and its folder (an existing one, a new one, or a git repository cloned into one). Git is set up in the folder unless `git` is false. Runs workspace.create.before, then emits workspace.create.after.',
    z.object({ name: z.string().min(1).max(200), description: z.string().max(4000).optional(), folder: FolderChoice.optional(), git: z.boolean().default(true), pm: z.boolean().default(true).describe('give it a PM, who opens its first phase (Kickoff, or Discovery for a folder with things in it)'), context: z.string().max(20_000).optional().describe('what is already known (from a conversation), handed to its PM') }),
    Entity,
  ),
  'setup.status': m('owner', 'Where new workspaces go on this machine (null until chosen at onboarding), and a suggestion.', z.object({}).default({}), SetupStatus),
  'setup.setProjects': m('owner', 'Choose this machine’s workspaces folder: new workspaces get a folder there, and repositories are cloned there. Made if it is not there; not /, your home folder, inside the library, or inside a git repository.', z.object({ path: z.string().min(1).max(4000) }), SetupStatus),
  'workspaces.planFolder': m('owner', 'Where a new workspace’s folder would be made: in the workspaces folder, named after it (or after the repository, or folderName), with -2, -3 when the name is taken.', z.object({ name: z.string().max(200).default(''), folderName: z.string().max(120).optional(), url: z.string().max(2000).optional() }), PlannedFolder),
  'workspaces.update': m('owner', 'Rename a workspace or change what it is.', z.object({ id: EntityId, name: z.string().min(1).max(200).optional(), description: z.string().max(4000).optional() }), Entity),
  'workspaces.archive': m('owner', 'Archive a workspace. Runs workspace.archive.before (a package may veto), then emits workspace.archive.after.', z.object({ id: EntityId }), Entity),
  'workspaces.remove': m('owner', 'Remove an archived workspace from Drydock: its record, its PM and its places on teams go (the agents on its team stay: they are shared with other workspaces); its folder (and what is in it) stays on disk, so it can be opened again. Agents never remove workspaces.', z.object({ id: EntityId }), z.object({ removed: z.literal(true), folder: z.string().nullable() })),
  'workspaces.folder': m('owner', 'A workspace’s folder: whether it is there, and its git branch and remote.', z.object({ id: EntityId }), FolderInfo),
  'workspaces.setFolder': m('owner', 'Give a workspace a folder, or point it at where its folder moved. What it holds moves with it.', z.object({ id: EntityId, path: z.string().min(1), create: z.boolean().default(false) }), Entity),
  'workspaces.setAuto': m('owner', 'Auto mode for a workspace: while on, the agents working there run what they ask permission for without asking the user, except what the command guard refuses or marks risky (that still comes to the user). An agent whose autonomy is read-only stays read-only.', z.object({ id: EntityId, on: z.boolean() }), Entity),
  'workspaces.setSandbox': m(
    'owner',
    'What the sandbox adds for a workspace’s agents: domains they may reach (exact, or *.example.com) beyond the usual ones, and folders outside the workspace they may write.',
    z.object({ id: EntityId, domains: z.array(z.string().min(1).max(253)).max(100), folders: z.array(z.string().min(1).max(1000)).max(20) }),
    Entity,
  ),
  'workspaces.setGuardAllow': m('owner', 'Commands the command guard lets run in a workspace without asking (each the start of a command, e.g. "rm -rf ./dist"). Nothing on it skips what the guard refuses.', z.object({ id: EntityId, allow: z.array(z.string().min(1).max(300)).max(50) }), Entity),
  'workspaces.setGit': m('owner', 'A workspace’s git settings: the branch its cards land on (target), how (landing: squash, one commit per card; merge, a merge commit), whether a package you approved with the push capability may push its branches (push), and who approves agents’ reviewed work (approver: reviewer, the card’s reviewer agent, whose approval lands it; you, the user); phaseBranches: each phase on a branch of its own (phases/<name>), with one pull request into the main branch (on by default where there is a remote).', z.object({ id: EntityId, target: z.string().min(1).max(250).optional(), landing: z.enum(['squash', 'merge']).optional(), push: z.boolean().optional(), approver: z.enum(['reviewer', 'you']).optional(), phaseBranches: z.boolean().optional() }), FolderInfo),
  'library.backup': m('owner', 'Where the library is backed up (a git remote of yours), whether daily, and how the last backup went.', z.object({}).default({}), BackupInfo),
  'library.setBackup': m('owner', 'Back the library up to a git remote of yours (null: nowhere), on demand and, with daily, every day. Your notes and records go there: use a private repository.', z.object({ remote: z.string().max(2000).nullable(), daily: z.boolean().default(false) }), BackupInfo),
  'library.backupNow': m('owner', 'Commit the library’s history and push it to the backup remote now (the machine’s git sign-in; never forced).', z.object({}).default({}), BackupInfo),
  'workspaces.code': m('owner', 'A workspace’s code, for its Code tab: the target and landing, your folder’s branch and uncommitted files, every branch (its card or pull request, ahead/behind, conflicts), and the target’s last 40 commits with the cards they came from.', z.object({ id: EntityId }), CodeInfo),
  'workspaces.checks': m('owner', 'The checks a workspace runs on each version of a card (setup once per worktree, then each check), and whether a failure blocks approval.', z.object({ id: EntityId }), ChecksSettings),
  'workspaces.setChecks': m('owner', 'Save a workspace’s checks. Only saved checks ever run.', z.object({ id: EntityId }).merge(ChecksSettings), ChecksSettings),
  'workspaces.decideChecks': m(
    'owner',
    'Settle how a workspace’s changes are tested, in one step: use the checks Drydock suggests from the project (as suggestChecks gives them, a failure sending a version back), or none. Edit them later in Workspace settings. A paired phone may call it: it saves only what Drydock suggests, never a command of its own.',
    z.object({ id: EntityId, use: z.boolean() }),
    ChecksSettings,
  ),
  'workspaces.suggestChecks': m('owner', 'Checks the project suggests (package.json scripts, a Makefile, Python, Rust, Go): only suggested, nothing runs until saved.', z.object({ id: EntityId }), ChecksSettings),
  'workspaces.setRemote': m('owner', 'Set up git in a workspace’s folder if needed, and set its remote (origin). Drydock never pushes on its own.', z.object({ id: EntityId, url: z.string().min(1).max(2000) }), FolderInfo),
  'workspaces.files': m('granted', 'What is in a folder of a workspace (its top folder when `path` is empty): folders first, then files, each marked when git ignores it. Read-only. The user, or a package with the processes capability.', z.object({ id: EntityId, path: z.string().max(4000).default('') }), z.object({ path: z.string(), entries: z.array(FileEntry) })),
  'workspaces.readFile': m('granted', 'A file in a workspace’s folder, as text (nothing for a binary file or one over 1 MB). Read-only; changes to a workspace’s files go through review. The user, or a package with the processes capability (never a file that holds keys: .env, *.pem, id_*, credentials).', z.object({ id: EntityId, path: z.string().min(1).max(4000) }), FileContent),
  'workspaces.findFiles': m('owner', 'Every file in a workspace’s folder, for going to one by name: what git tracks plus new files it does not ignore (in a folder without git, a walk that skips node_modules, .git and build folders). At most 20,000.', z.object({ id: EntityId }), z.object({ files: z.array(z.string()), truncated: z.boolean(), git: z.boolean() })),
  'workspaces.search': m(
    'owner',
    'Search the text of a workspace’s files (git grep: tracked files and new ones git does not ignore; binary files skipped): a plain string unless `regex`, any case unless `matchCase`. Grouped by file, with each matching line; capped.',
    z.object({ id: EntityId, query: z.string().min(1).max(500), matchCase: z.boolean().default(false), regex: z.boolean().default(false) }),
    z.object({ git: z.boolean(), results: z.array(z.object({ path: z.string(), lines: z.array(z.object({ line: z.number().int(), text: z.string() })) })), truncated: z.boolean() }),
  ),
  'workspaces.gitStatus': m('owner', 'Your folder as git sees it: its branch and upstream (ahead, behind), whether git is in the middle of a merge or rebase, the staged, changed, untracked and conflicted files, and the local branches.', z.object({ id: EntityId }), RepoStatus),
  'workspaces.gitDiff': m(
    'owner',
    'A file’s diff in your folder: staged (index against the last commit), unstaged (working tree against the index), untracked (all of it, as added), head (working tree against the last commit), or commit (what `sha` changed in it).',
    z.object({ id: EntityId, path: z.string().min(1).max(4000), mode: z.enum(['staged', 'unstaged', 'untracked', 'head', 'commit']), sha: z.string().regex(/^[0-9a-f]{4,64}$/).optional() }),
    z.object({ diff: z.string(), truncated: z.boolean() }),
  ),
  'workspaces.gitStage': m('owner', 'Stage files in your folder (git add), for the next commit.', z.object({ id: EntityId, paths: z.array(z.string().min(1).max(4000)).min(1).max(2000) }), RepoStatus),
  'workspaces.gitUnstage': m('owner', 'Unstage files in your folder: their changes stay in the working tree.', z.object({ id: EntityId, paths: z.array(z.string().min(1).max(4000)).min(1).max(2000) }), RepoStatus),
  'workspaces.gitDiscard': m('owner', 'Throw away the unstaged changes to files in your folder: each goes back to what is staged (or last committed). It cannot be undone. New files git does not track are never removed.', z.object({ id: EntityId, paths: z.array(z.string().min(1).max(4000)).min(1).max(2000) }), RepoStatus),
  'workspaces.gitCommit': m(
    'owner',
    'Commit what is staged in your folder, with your own git identity and hooks. With `all`, everything changed is staged first (new files included). Git’s own words when it refuses.',
    z.object({ id: EntityId, message: z.string().trim().min(1).max(20_000), all: z.boolean().default(false), amend: z.boolean().default(false) }),
    z.object({ commit: z.string(), status: RepoStatus }),
  ),
  'workspaces.gitSwitch': m(
    'owner',
    'Switch your folder to a branch: a local one, or a remote one (origin/x) as a new local branch that tracks it. With create, a new branch from `from` (any branch, local or remote; else the commit checked out), which never tracks it, so it publishes under its own name. Git refuses when it would lose your changes; nothing is forced.',
    z.object({ id: EntityId, branch: z.string().min(1).max(250), create: z.boolean().default(false), from: z.string().min(1).max(250).optional() }),
    RepoStatus,
  ),
  'workspaces.gitRenameBranch': m('owner', 'Rename a local branch (not an agent’s work in progress).', z.object({ id: EntityId, from: z.string().min(1).max(250), to: z.string().min(1).max(250) }), RepoStatus),
  'workspaces.gitDeleteBranch': m('owner', 'Delete a local branch, never the remote’s: not the one checked out, nor an agent’s work in progress. One with commits on no other branch is deleted only with force.', z.object({ id: EntityId, branch: z.string().min(1).max(250), force: z.boolean().default(false) }), RepoStatus),
  'workspaces.gitMerge': m('owner', 'Merge a branch (local or remote) into the one checked out. Conflicts are listed and git is left merging: resolve each file, stage it, and continue (or abort).', z.object({ id: EntityId, from: z.string().min(1).max(250) }), z.object({ conflicts: z.array(z.string()), status: RepoStatus })),
  'workspaces.gitAbort': m('owner', 'Abort what git is in the middle of in your folder (a merge, rebase, cherry-pick or revert): it goes back to where it was.', z.object({ id: EntityId }), RepoStatus),
  'workspaces.gitContinue': m('owner', 'Carry on with what git is in the middle of, once every conflict is resolved and staged: a merge is committed with its own message, a rebase continues.', z.object({ id: EntityId }), RepoStatus),
  'workspaces.gitUndoCommit': m('owner', 'Undo the last commit: its changes stay, staged. Refused once the commit is pushed.', z.object({ id: EntityId }), RepoStatus),
  'workspaces.gitStashes': m('owner', 'The stashes kept in your folder, newest first.', z.object({ id: EntityId }), z.array(z.object({ index: z.number().int(), message: z.string(), at: z.string() }))),
  'workspaces.gitStash': m('owner', 'Stash your changes, new files too: the folder goes back to the last commit.', z.object({ id: EntityId, message: z.string().max(500).default('') }), RepoStatus),
  'workspaces.gitUnstash': m('owner', 'Bring a stash’s changes back (pop: and drop it). Git refuses over changes it would lose.', z.object({ id: EntityId, index: z.number().int().min(0), pop: z.boolean().default(false) }), RepoStatus),
  'workspaces.gitDropStash': m('owner', 'Throw a stash away. It cannot be undone.', z.object({ id: EntityId, index: z.number().int().min(0) }), RepoStatus),
  'workspaces.gitFetch': m('owner', 'Fetch from the remote (branches it deleted go too), and bring the main branch here up to date, fast-forward only. With ifStale, only when the last fetch was over 3 minutes ago.', z.object({ id: EntityId, ifStale: z.boolean().default(false) }), RepoStatus),
  'workspaces.gitPull': m('owner', 'Pull the current branch from its upstream, with this computer’s git sign-in: fast-forward only (ff), or with a merge or a rebase when both sides moved. Conflicts leave git in the middle of it, to resolve and continue.', z.object({ id: EntityId, how: z.enum(['ff', 'merge', 'rebase']).default('ff') }), RepoStatus),
  'workspaces.gitSync': m('owner', 'Pull (as gitPull), then push the current branch; on the main branch, pull only, as Drydock never pushes to it.', z.object({ id: EntityId, how: z.enum(['ff', 'merge', 'rebase']).default('ff') }), RepoStatus),
  'workspaces.gitPush': m('owner', 'Push the current branch to its upstream (to origin, setting it as the upstream, when it has none), with this computer’s git sign-in. Never forced.', z.object({ id: EntityId }), RepoStatus),
  'workspaces.gitLog': m('owner', 'The commits of your folder’s current branch (or `ref`), newest first, with the cards and pull requests they landed from.', z.object({ id: EntityId, ref: z.string().min(1).max(250).optional(), limit: z.number().int().min(1).max(500).default(100), skip: z.number().int().min(0).default(0) }), z.object({ commits: z.array(CommitLine), more: z.boolean() })),
  'workspaces.gitShow': m('owner', 'One commit of your folder: its message, author, when, and the files it changed (read each one’s diff with gitDiff, mode commit).', z.object({ id: EntityId, sha: z.string().regex(/^[0-9a-f]{4,64}$/) }), CommitDetail),
  'workspaces.brief': m(
    'granted',
    'A workspace’s Brief (Markdown; empty before the PM writes one), with the phase it is in, a hash of the text (to tell whether it changed) and when it last changed. Without `id`, an agent gets the Brief of the workspace it works in. Needs read access to workspaces.',
    z.object({ id: EntityId.optional() }).default({}),
    z.object({ workspace: z.string(), name: z.string(), phase: z.string(), text: z.string(), hash: z.string(), changedAt: z.string().nullable() }),
  ),
  'workspaces.state': m('owner', 'A workspace’s phase, Brief, PM and verticals.', z.object({ id: EntityId }), WorkspaceState),
  'workspaces.activity': m('owner', 'What is going on in a workspace now: the agents at work (and their last step), what waits on you or on an agent (from the core and the workspace.status hook; an agent’s item with no run on it is stalled), and the runs that just ended.', z.object({ id: EntityId }), WorkspaceActivity),
  'home.working': m('owner', 'What is being worked on across every project now, for Home: the tasks agents are doing (with their checklist and latest update), and other work running or waiting on the user. No history and no queue: those are each workspace\'s (workspaces.tasks).', z.object({}), WorkingNow),
  'workspaces.tasks': m('owner', 'A workspace\'s tasks in one call, for its overview and a phone\'s widget: what agents do now, the next tasks in the queue in order (`next`, at most that many), and finished tasks newest first (`done` of them; `before`, the last `finished` seen, for the page after).', z.object({ id: EntityId, next: z.number().int().min(0).max(50).default(4), done: z.number().int().min(0).max(100).default(12), before: z.string().optional() }), WorkspaceTasks),
  'workspaces.processes': m('owner', 'Everything Drydock is doing for a workspace that is not a task on its board: agents at other work (the PM, reviews), tests running on a change, its Flutter being made ready, a run on a device, requests waiting on the user. Each in plain words, with its technical detail.', z.object({ id: EntityId }), z.array(Process)),
  'workspaces.nudge': m('owner', 'Ask a workspace’s PM to pick up something that stalled: posted in its chat, and the PM runs on it.', z.object({ id: EntityId, text: z.string().min(1).max(600) }), z.object({ session: z.string() })),
  'agents.retry': m('owner', 'Run again, from the start, a run that stopped before it finished (Drydock stopped, or the agent quit): same agent, scope and prompt.', z.object({ session: EntityId }), z.object({ session: z.string() })),
  'workspaces.send': m('owner', 'Say something in a workspace: to its PM unless `to` names another agent. A fresh run with what the workspace says about itself; the answer is posted in the workspace.', z.object({ id: EntityId, text: z.string().min(1).max(20_000), to: z.string().optional(), attachments: z.array(z.string()).max(10).default([]) }), z.object({ post: z.string(), session: z.string() })),
  'workspaces.setBrief': m('owner', 'Change a workspace’s Brief (Markdown).', z.object({ id: EntityId, text: z.string().max(100_000) }), z.object({ ok: z.literal(true) })),
  'workspaces.approveBrief': m('owner', 'Approve the Brief: the first phase ends and the PM is told to propose the team.', z.object({ id: EntityId }), WorkspaceState),
  'workspaces.decideMember': m('owner', 'Add a proposed member to the team (made as an agent, or the one it reuses, and assigned its role), or turn it down. Without `index`, every member still proposed on the card (Add all).', z.object({ post: EntityId, index: z.number().int().min(0).optional(), add: z.boolean() }), z.object({ members: z.array(z.object({ name: z.string(), status: z.string(), agent: z.string().optional() })) })),
  'workspaces.requestAccess': m(
    'granted',
    'As an agent working in a workspace: ask the user for what the sandbox refused, a folder to write outside your own or a domain to reach. It waits on a card in the workspace’s Chat until the user allows or refuses it.',
    z.object({ folder: z.string().min(1).max(1000).optional(), domain: z.string().min(1).max(300).optional(), why: z.string().min(1).max(1000), say: z.string().min(1).max(300).optional() }),
    z.object({ post: EntityId.nullable(), note: z.string() }),
  ),
  'workspaces.decideAccess': m('owner', 'Allow what an agent asked for (it joins the workspace’s sandbox list), or refuse it.', z.object({ post: EntityId, allow: z.boolean() }), z.object({ status: z.string() })),
  'workspaces.flutter': m('owner', 'The Flutter a Flutter workspace’s agents run: the version installed on this computer, the one the project pins (.fvmrc, .tool-versions…), the workspace’s own setting, the version of its copy, and why it could not be made.', z.object({ id: EntityId }), z.object({ project: z.boolean(), installed: z.string().nullable(), pinned: z.string().nullable(), setting: z.string().nullable(), copy: z.string().nullable(), error: z.string().nullable() })),
  'workspaces.setFlutter': m('owner', 'The Flutter version this workspace’s agents run (a release, such as 3.44.9), over the project’s pin and the one installed; null to follow those. Its copy is made at that version, with the engine downloaded, when an agent next starts there.', z.object({ id: EntityId, version: z.string().max(40).nullable() }), z.object({ setting: z.string().nullable() })),
  'workspaces.device': m('owner', 'Running the workspace’s app on a phone or simulator: the command (set by the user; {device} is the device chosen), the one Drydock suggests, and the last run with its output.', z.object({ id: EntityId }), z.object({ command: z.string().nullable(), suggested: z.string().nullable(), run: DeviceRunSchema })),
  'workspaces.setDeviceCommand': m('owner', 'Set the command that runs the workspace’s app on a device, in its folder, as you and outside the sandbox (it can sign and install). {device} is the device chosen. null removes it.', z.object({ id: EntityId, command: z.string().max(2000).nullable() }), z.object({ command: z.string().nullable(), suggested: z.string().nullable() })),
  'workspaces.devices': m('owner', 'The phones and simulators this computer sees (Flutter’s list in a Flutter project, else Xcode’s).', z.object({ id: EntityId }), z.array(z.object({ id: z.string(), name: z.string(), platform: z.string(), emulator: z.boolean() }))),
  'workspaces.runOnDevice': m('owner', 'Run the workspace’s device command for a device, as you, outside the sandbox. One run at a time per workspace.', z.object({ id: EntityId, device: z.string().max(300).nullable() }), DeviceRunSchema),
  'workspaces.stopDevice': m('owner', 'Stop the workspace’s device run.', z.object({ id: EntityId }), DeviceRunSchema),
  'workspaces.decideVertical': m('owner', 'Add a proposed vertical to the workspace, or turn it down.', z.object({ post: EntityId, add: z.boolean() }), z.object({ verticals: z.array(z.string()) })),
  'workspaces.setVerticals': m('owner', 'Set a workspace’s verticals.', z.object({ id: EntityId, verticals: z.array(z.string().min(1).max(60)).max(50) }), z.object({ verticals: z.array(z.string()) })),
  'workspaces.startProposed': m('owner', 'Start the workspace the main agent proposed on a card, as the user filled it in. The conversation’s context goes to its PM.', z.object({ post: EntityId, name: z.string().min(1).max(200), description: z.string().max(4000).optional(), folder: FolderChoice, git: z.boolean().default(true) }), Entity),
  'workspaces.declineProposed': m('owner', 'Turn down a proposed workspace.', z.object({ post: EntityId }), z.object({ ok: z.literal(true) })),
  'home.proposeWorkspace': m('granted', 'As the main agent: propose a new workspace on a card in the conversation. Nothing is made until the user starts it there.', z.object({ name: z.string().min(1).max(200), description: z.string().max(4000).default(''), folder: FolderSuggestion.optional(), context: z.string().max(20_000).default('') }), z.object({ post: z.string() })),
  'pm.proposeTeam': m('granted', 'As a workspace’s PM: propose a team of its own for a vertical, with a team lead (role lead) who reports to you; that vertical’s cards sit under it.', z.object({ vertical: z.string().min(1).max(60), name: z.string().max(60).optional(), members: z.array(ProposedMember).min(1).max(12), why: z.string().max(2000).default('') }), z.object({ post: z.string() })),
  'pm.writeBrief': m('granted', 'As a workspace’s PM: replace its Brief (Markdown) with this whole text.', z.object({ text: z.string().min(1).max(100_000) }), z.object({ ok: z.literal(true) })),
  'pm.submitBrief': m('granted', 'As a workspace’s PM: ask the user to approve the Brief (ends Kickoff or Discovery).', z.object({ summary: z.string().max(2000).default('') }), z.object({ post: z.string() })),
  'pm.proposeMembers': m('granted', 'As a workspace’s PM: propose members for its team, on one card the user decides from.', z.object({ members: z.array(ProposedMember).min(1).max(12), why: z.string().max(2000).default('') }), z.object({ post: z.string() })),
  'pm.proposeVertical': m('granted', 'As a workspace’s PM: propose a new vertical (a line of work its cards belong to).', z.object({ name: z.string().min(1).max(60), why: z.string().max(1000).default('') }), z.object({ post: z.string() })),
  'fs.list': m('owner', 'The folders in a folder (the home folder when none is given), for picking a workspace’s folder. Hidden folders are left out.', z.object({ path: z.string().optional() }), z.object({ path: z.string(), parent: z.string().nullable(), home: z.string(), dirs: z.array(DirEntry), repo: z.string().nullable().describe('the git repository this folder is, or is inside'), empty: z.boolean().describe('nothing in it but git’s and Drydock’s own') })),
  'fs.pick': m('owner', 'Open this computer’s own folder dialog (Finder on a Mac) and give back the folder the user chose, or null when they cancelled. `supported: false` where there is no such dialog (then use fs.list).', z.object({ prompt: z.string().max(200).default('Choose a folder'), start: z.string().optional() }), z.object({ supported: z.boolean(), path: z.string().nullable() })),
  'fs.mkdir': m('owner', 'Make a folder (and the ones above it).', z.object({ path: z.string().min(1) }), z.object({ path: z.string() })),

  'changes.get': m(
    'granted',
    'A change set: its card, status, versions, what changed, and the comments on it. Needs read access to changesets.',
    z.object({ id: z.string() }),
    z.object({
      changeset: Entity,
      items: z.array(ChangeItem),
      versions: z.array(z.object({ version: z.number(), commit: z.string().nullable(), summary: z.string(), at: z.string() })),
      comments: z.array(z.object({ at: z.string(), text: z.string(), anchor: z.string().nullable(), version: z.number() })),
      title: z.string(),
      /** where its work is, to open in an editor: a card's worktree, or the folder of a pull request you started */
      worktree: z.string().nullable().default(null),
      /** the agent doing the work, by name */
      worker: z.string().nullable().default(null),
      /** a run working on its card now (a session id), if any */
      run: z.string().nullable().default(null),
      /** since when the work has been going (ISO), when known */
      since: z.string().nullable().default(null),
    }),
  ),
  'changes.progress': m(
    'granted',
    'What a card’s agent has in its worktree and has not submitted: commits since the last version (or since its branch started) and the files changed, committed or not, with their diffs. Read-only, and it can still change. Needs read access to changesets.',
    z.object({ id: z.string() }),
    ChangeProgress,
  ),
  'changes.diff': m(
    'granted',
    'One item of a change set: a code file’s unified diff (all of it, or only what changed since the user’s last comment), or a note’s or record’s text before and after.',
    z.object({ id: z.string(), path: z.string(), since: z.enum(['base', 'comment']).default('base') }),
    z.object({ kind: z.string(), diff: z.string().nullable(), before: z.string().nullable(), after: z.string().nullable() }),
  ),
  'changes.file': m('granted', 'A media file of a change set, as base64 (images up to 8 MB).', z.object({ id: z.string(), path: z.string() }), z.object({ data: z.string(), mime: z.string() })),
  'changes.open': m('owner', 'Start a pull request from a branch of a workspace into its target branch: reviewed and landed like a card’s work. The branch stays yours; new commits on it are new versions.', z.object({ workspace: EntityId, branch: z.string().min(1).max(250), title: z.string().min(1).max(200), description: z.string().max(20_000).default('') }), Entity),
  'changes.comment': m('owner', 'Comment on a change set (on an item, or on all of it): it goes back to the same worker, with the lead told; the next version shows what changed since.', z.object({ id: z.string(), text: z.string().min(1).max(10_000), anchor: z.string().optional() }), z.object({ ok: z.literal(true) })),
  'changes.approve': m('owner', 'Approve change sets: code landed on the workspace’s target branch (squashed or merged, without touching your working tree; a checkout of the target is fast-forwarded), held notes and records applied. Runs changeset.approve.before (a package may veto). Each can be undone.', z.object({ ids: z.array(z.string()).min(1) }), z.object({ applied: z.array(z.string()) })),
  'changes.reject': m('owner', 'Turn change sets down: held edits dropped, the worktree removed, the branch kept for a week.', z.object({ ids: z.array(z.string()).min(1) }), z.object({ rejected: z.array(z.string()) })),
  'changes.undo': m('owner', 'Undo an applied change set: a commit reversing it landed on the target the same way, the records put back as they were.', z.object({ id: z.string() }), z.object({ ok: z.literal(true) })),
  'changes.undoAuto': m('owner', 'Undo something an agent created without review (a new note): it is removed.', z.object({ post: z.string() }), z.object({ ok: z.literal(true) })),
  'changes.submit': m('granted', 'For a worker on a card: submit the work for review. Code is committed on the card’s branch; held edits are gathered; the reviewer is woken, or it is ready for the user.', z.object({ summary: z.string().min(3).max(4000) }), z.object({ id: z.string(), version: z.number(), status: z.string() })),
  'changes.review': m('granted', 'For the reviewer of a card: approve the submitted version for the user, or send it back to the worker with comments.', z.object({ verdict: z.enum(['approve', 'changes']), comments: z.string().max(10_000).default('') }), z.object({ status: z.string() })),

  'themes.list': m('granted', 'Enabled packages that carry a theme, and which one is in use.', z.object({}).default({}), z.object({ active: z.string().nullable(), themes: z.array(z.object({ package: z.string(), tokens: ThemeTokens.nullable(), error: z.string().nullable() })) })),
  'themes.use': m('owner', 'Use a theme package (null for the built-in look).', z.object({ package: z.string().nullable() }), z.object({ active: z.string().nullable() })),
  'appearance.get': m('granted', 'How Drydock looks (docs/themes.md): the user\u2019s choices (theme, light or dark, accent, font, corners) and every theme to pick from, built in and from enabled theme packages, with their tokens. A client applies them with resolveAppearance.', z.object({}).default({}), z.object({ appearance: Appearance, themes: z.array(ThemeInfo) })),
  'appearance.set': m('owner', 'Change how Drydock looks: any of theme, mode, accent (null for the theme\u2019s), font, corners. Kept in the library, for every device.', AppearancePatch, z.object({ appearance: Appearance })),

  'home.summary': m('owner', 'Home in one call, for any client (a phone): every project as one line (how it stands, its cards per lane, what waits on you with a kind and id for home.item, who works now, the PM’s last words, what comes next), what waits on you outside any project, every agent at work, the counts, and the cursor to hear changes from (events.since).', z.object({}).default({}), HomeSummary),
  'home.item': m('owner', 'The detail behind one thing on Home, by the kind and id home.summary gave it (permission, question, change, plan, spec; agent: a run at work, by its session), with the calls that answer it.', z.object({ kind: z.string().min(1).max(40), id: z.string().min(1).max(2000) }), HomeItem),
  'events.since': m('owner', 'The live updates sent since a cursor (from home.summary, subscribe, or a WebSocket message), from a short buffer. reset: the cursor is from before the buffer or before Drydock restarted: read home.summary again.', z.object({ cursor: z.string().max(100) }), z.object({ cursor: z.string(), reset: z.boolean(), events: z.array(LiveEvent) })),
  'remote.hosts': m('owner', 'The hostnames Drydock may be reached at through a tunnel you run (none by default: loopback only).', z.object({}).default({}), z.object({ hosts: z.array(z.string()) })),
  'remote.addHost': m('owner', 'Let Drydock be reached at a hostname, through a tunnel that ends HTTPS (Tailscale serve, Cloudflare Tunnel, a reverse proxy). Only paired devices can use it.', z.object({ host: RemoteHost }), z.object({ hosts: z.array(z.string()) })),
  'remote.removeHost': m('owner', 'Stop answering at a hostname.', z.object({ host: z.string().max(253) }), z.object({ hosts: z.array(z.string()) })),
  'devices.list': m('owner', 'The paired devices: name, when paired, when last seen and from where.', z.object({}).default({}), z.array(Device)),
  'devices.pairBegin': m('owner', 'Start pairing a device: a one-time code (five minutes, used once) and the link to show as a QR code for each remote hostname. A new code replaces the last.', z.object({}).default({}), z.object({ code: z.string(), expiresAt: z.string(), links: z.array(z.string()) })),
  'devices.pair': m('public', 'For a device: trade the one-time code for its own token, given once. Wrong codes are counted: a few in a row end the code and stop pairing for a while.', z.object({ code: z.string().min(1).max(100), name: z.string().trim().min(1).max(60) }), z.object({ device: z.string(), token: z.string() })),
  'devices.revoke': m('owner', 'Unpair a device: its token stops working and its open connections close.', z.object({ id: z.string() }), z.object({ revoked: z.boolean() })),
  'devices.rename': m('owner', 'Rename a paired device.', z.object({ id: z.string(), name: z.string().trim().min(1).max(60) }), z.object({ ok: z.literal(true) })),

  'subscribe': m('granted', 'WebSocket only: receive entity.changed notifications for collections the caller may read. Every notification carries a cursor; the answer gives the current one (for events.since).', z.object({ collections: z.array(CollectionName).optional() }).default({}), z.object({ ok: z.literal(true), cursor: z.string().optional() })),
} satisfies Record<string, MethodSpec>;

export type Method = keyof typeof METHODS;
export type Params<M extends Method> = z.input<(typeof METHODS)[M]['params']>;
export type Result<M extends Method> = z.infer<(typeof METHODS)[M]['result']>;

/** Notification the daemon pushes to WebSocket subscribers who may read sessions: a session's transcript grew, or what it waits on changed. */
export const AgentUpdate = z.object({ session: z.string() });

/** Notification the daemon pushes to WebSocket subscribers when an entity changes. */
export const EntityChanged = z.object({ op: z.enum(['save', 'delete']), collection: z.string(), id: z.string(), hash: z.string().nullable() });
export type EntityChanged = z.infer<typeof EntityChanged>;
