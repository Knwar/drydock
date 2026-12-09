// package.yaml: everything the daemon needs before loading any package code.
import { z } from 'zod';
import { CollectionName } from './entities.js';
import { SecretName } from './providers.js';

export const PackageId = z.string().regex(/^[a-z][a-z0-9-]{0,63}$/);

export const ToolName = z.string().regex(/^[a-z][a-z0-9-]*\.[a-z][a-z0-9_]*$/, 'tools are named <package>.<tool>');

export const HookDecl = z.object({
  point: z.string(),
  /** lower runs first; package id breaks ties */
  priority: z.number().int().default(100),
  /** filters only: 200 ms by default, at most 2000 */
  timeout_ms: z.number().int().positive().max(2000).optional(),
});

/** A hook point or UI slot a package offers: <package>.<name>, lowercase words joined by dots, - or _. */
export const PackagePoint = z.string().regex(/^[a-z][a-z0-9-]*(?:\.[a-z][a-z0-9_-]*)+$/);

/** How a package draws something. No package code runs in the browser for catalog and collection views. */
export const ViewSpec = z.discriminatedUnion('kind', [
  /** a JSON tree of the shell's components (catalog.ts), from a file in the package */
  z.object({ kind: z.literal('catalog'), source: z.string() }),
  /** the package's own HTML, sandboxed, behind the message bridge */
  z.object({ kind: z.literal('iframe'), source: z.string() }),
  /** the generic table and form of a collection */
  z.object({ kind: z.literal('collection'), collection: CollectionName }),
]);
export type ViewSpec = z.infer<typeof ViewSpec>;

/** What a button, command or form does. */
export const Action = z.discriminatedUnion('type', [
  /** open a page: "<id>" of this package, or "<package>/<id>" */
  z.object({ type: z.literal('navigate'), page: z.string(), params: z.array(z.string()).default([]) }),
  /** call a tool of this package (or of one it requires) */
  z.object({ type: z.literal('tool'), tool: z.string(), args: z.record(z.string(), z.unknown()).default({}) }),
]);
export type Action = z.infer<typeof Action>;

/** A read a view or sidebar list binds to. Only reads: writes go through actions. Runs with the package's own grant. */
export const Query = z.object({
  method: z.enum(['entities.get', 'entities.list', 'entities.query', 'entities.backlinks', 'search', 'collections.list']),
  params: z.record(z.string(), z.unknown()).default({}),
});
export type Query = z.infer<typeof Query>;

/** Items listed under a sidebar link: one per result of `data`, each opening `page` (templates over {{item}}). */
export const SidebarList = z.object({
  data: Query,
  label: z.string(),
  page: z.string(),
  params: z.array(z.string()).default([]),
});

/** One thing a package places into a slot. Which fields a slot needs depends on what it accepts. */
export const Contribution = z.object({
  slot: z.string(),
  /** unique within the package */
  id: z.string().regex(/^[a-z][a-z0-9-]*$/),
  label: z.string().optional(),
  icon: z.string().optional(),
  /** lower comes first */
  order: z.number().default(100),
  /** a link's target page: "<id>" of this package, or "<package>/<id>" */
  page: z.string().optional(),
  view: ViewSpec.optional(),
  /** on a link: a + button beside it; on a command: what it does */
  action: Action.optional(),
  /** on a sidebar link: items listed under it; on a workspace section: shown only while it lists something ({{workspace}} is the workspace) */
  list: SidebarList.optional(),
  /** on a page: the scope whose conversation shows beside it (a template over {{params.0}}…); the page then fills the window */
  chat: z.string().optional(),
  /**
   * on a workspace.tabs view: the workspace place it belongs to instead of a page of its own (a view of Board, a document in Docs, a panel in Code),
   * or `main`: a place of its own among the workspace's main ones, after Code. On a shell.sidebar link: `top`, beside Home, instead of under Apps.
   */
  place: z.enum(['board', 'docs', 'code', 'main', 'top']).optional(),
});
export type Contribution = z.infer<typeof Contribution>;

export const SlotAccepts = z.enum(['link', 'view', 'command']);

export const Activation = z.union([
  z.object({ onHook: z.string() }),
  z.object({ onView: z.string() }),
  z.object({ onTool: z.string() }),
  z.object({ onCommand: z.string() }),
]);

export const Manifest = z.object({
  name: PackageId,
  version: z.string().regex(/^\d+\.\d+\.\d+(?:-[\w.]+)?$/),
  description: z.string().optional(),
  /** the host API versions it works with, e.g. ">=0.1 <1" */
  hostApi: z.string(),
  trust: z.enum(['local', 'registry']).default('local'),
  /** the module the extension host loads, relative to the package folder */
  main: z.string().default('src/index.ts'),
  /** schema files of the collections it owns */
  collections: z.array(z.string()).default([]),
  /** packages it needs enabled, with version ranges */
  requires: z.record(PackageId, z.string()).default({}),
  /** handlers on hook points: the core's or a required package's */
  hooks: z.array(HookDecl).default([]),
  /** hook points and UI slots it offers to other packages */
  provides: z
    .object({
      hooks: z.array(z.object({ point: PackagePoint, kind: z.enum(['filter', 'event', 'stream']), description: z.string(), payload: z.string().optional() })).default([]),
      slots: z.array(z.object({ id: PackagePoint, description: z.string(), accepts: SlotAccepts })).default([]),
      /** records that are scopes: where agents work and post. parent: the field naming the record of the scope above */
      scopes: z.array(z.object({ collection: CollectionName, title: z.string(), parent: z.object({ field: z.string(), collection: CollectionName }).optional() })).default([]),
      /**
       * How agents' changes to its collections are treated (default: done at once), and how its
       * scopes are approved: phaseField groups cards into a phase the user approves together.
       */
      review: z.array(z.object({ collection: CollectionName, create: z.enum(['auto', 'review']).default('auto'), edit: z.enum(['auto', 'review']).default('auto'), delete: z.enum(['auto', 'review']).default('review'), phaseField: z.string().optional() })).default([]),
      /** card kinds it draws in feeds: a compact view inline, an expanded one in the sheet; their data checked against the schema */
      cards: z
        .array(
          z.object({
            kind: z.string().regex(/^[a-z][a-z0-9-]*$/),
            description: z.string().optional(),
            /** JSON Schema of the card's data */
            schema: z.string().optional(),
            compact: ViewSpec,
            expanded: ViewSpec.optional(),
          }),
        )
        .default([]),
      /**
       * a section on Settings › AI accounts where the user enters the secrets
       * it reads (each named in capabilities.secrets): drawn by the shell, so a value goes
       * straight to the encrypted store, never through the package's own code
       */
      credentials: z
        .array(
          z.object({
            id: z.string().regex(/^[a-z][a-z0-9-]*$/),
            title: z.string().min(1).max(80),
            description: z.string().max(1000).optional(),
            /** the choices: each a secret it reads, by what the user knows it as (GitHub, Gitea…) */
            secrets: z.array(z.object({ name: SecretName, label: z.string().min(1).max(60), hint: z.string().max(300).optional() })).min(1),
          }),
        )
        .default([]),
      /**
       * repositories the user can clone a new workspace from: \`sources\` (a tool) lists where
       * (an account on a server: { id, label, ready, reason? }), \`list\` (a tool, given
       * { source, query }) lists the repositories there: { name, fullName, description,
       * private, httpUrl, sshUrl, updatedAt }
       */
      repositories: z.array(z.object({ sources: z.string(), list: z.string() })).default([]),
    })
    .default({ hooks: [], slots: [], scopes: [], review: [], cards: [], credentials: [], repositories: [] }),
  /** what it places into slots: the core's or a required package's */
  ui: z.array(Contribution).default([]),
  tools: z
    .array(
      z.object({
        name: ToolName,
        description: z.string().optional(),
        /** a JSON Schema file for its arguments, shown to agents */
        schema: z.string().optional(),
        /**
         * false: agents use it without asking the user each time. Only for a tool that reads, or that only proposes what the user then approves; the user approves this list with the package.
         * "outside": an agent on a workspace uses it without asking when the call is about that workspace (its `workspace` argument, left out or naming it, and the records `records` names are in it); outside it, and for an agent on no workspace, it asks. Never for a decision that is the user's.
         */
        ask: z.union([z.boolean(), z.literal('outside')]).default(true),
        /** with ask "outside": the arguments that name a record, and its collection ({ card: cards }); the record must be in the agent's workspace */
        records: z.record(z.string(), CollectionName).default({}),
        /** how long a call may run, in seconds: 30 by default, up to an hour (a build, a deploy). It reports progress with ctx.progress and stops when ctx.signal aborts. */
        timeout_s: z.number().int().positive().max(3600).default(30),
      }),
    )
    .default([]),
  capabilities: z
    .object({
      collections: z.object({ read: z.array(CollectionName.or(z.literal('*'))).default([]), write: z.array(CollectionName.or(z.literal('*'))).default([]) }).default({ read: [], write: [] }),
      /** what it reaches over the network, shown when the user approves it: none, the connectors it names, or the internet */
      network: z.enum(['none', 'connectors', 'internet']).default('none'),
      connectors: z.array(z.string()).default([]),
      spawnAgents: z.boolean().default(false),
      /** secrets its code may read, by name (the user sets their values in Settings) */
      secrets: z.array(SecretName).default([]),
      /** post in the threads of workspaces and cards (its own card kinds, or text), and wake whoever leads there */
      post: z.boolean().default(false),
      /** ask a model one question with no tools (ctx.host.ask): it reads only what the prompt holds, and each run shows under Agents */
      ask: z.boolean().default(false),
      /** push a workspace's branches to its remote (ctx.host.push), with the machine's own git sign-in, only where the workspace allows pushing */
      push: z.boolean().default(false),
      /** run commands in a workspace's folder (ctx.host.processes), each one checked by the command guard, and show a running app at <workspace>.localhost (ctx.host.previews) */
      processes: z.boolean().default(false),
      /** keep its own files in each workspace's folder, <folder>/.drydock/files/<package>/ (ctx.host.own): what it makes there and what the user gives it */
      files: z.boolean().default(false),
      /**
       * secrets it keeps without reading them: names under <space>: that the user sets in its views
       * (secrets.put) and that its commands and requests use ({{secret:<name>}}), as do the packages
       * that require it. No one reads a value back, not even this package.
       */
      secretSpace: z.string().regex(/^[a-z][a-z0-9-]{0,31}$/).optional(),
      /** where its requests through Drydock (ctx.host.request) may go with keys: hosts, or *.suffix for any under it */
      domains: z.array(z.string().regex(/^(\*\.)?[a-z0-9.-]+$/)).default([]),
    })
    .default({ collections: { read: [], write: [] }, network: 'none', connectors: [], spawnAgents: false, secrets: [], post: false, ask: false, push: false, processes: false, files: false, domains: [] }),
  activation: z.array(Activation).default([]),
  /** its tools the daemon runs on a schedule (watching what it keeps): each every `every_s` seconds, at least 15, called by the daemon itself, never as the user */
  schedule: z.array(z.object({ tool: ToolName, every_s: z.number().int().min(15).max(86_400) })).default([]),
  /**
   * Agent skills it ships: folders in the package, each holding a SKILL.md (the
   * Agent Skills spec). Checked before the package is turned on (a skill that
   * breaks the spec or is flagged high risk keeps it off), then listed in
   * Settings › Skills while it is on, and served to agents by the skill tool.
   */
  skills: z.array(z.string()).default([]),
});
export type Manifest = z.infer<typeof Manifest>;
