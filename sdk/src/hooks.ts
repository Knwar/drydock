// The hook catalog. Every host operation is a named pipeline with up to three
// hook points, and each point's kind fixes its semantics:
//
//   filter (.before, agent.select): sync, ordered by priority, may return a
//            new value or a typed veto; a timeout or throw skips the handler.
//   stream (.stream): a read-only live feed; a slow subscriber is dropped.
//   event  (.after): delivered from the outbox, at least once, with retries
//            and a dead-letter list; handlers dedupe on the event id.
//
// A point that is not here cannot be hooked. Adding one is a minor host
// release; removing one is a major release.
import { z } from 'zod';
import { Entity, EntityInput } from './entities.js';
import { Caller } from './grants.js';
import { StatusItem, WorkspaceDraft } from './workspaces.js';

export const HOST_API_VERSION = '0.1.0';

export const HookKind = z.enum(['filter', 'stream', 'event']);
export type HookKind = z.infer<typeof HookKind>;

export const FILTER_TIMEOUT_MS = 200;
export const FILTER_TIMEOUT_MAX_MS = 2000;
export const EVENT_MAX_ATTEMPTS = 5;

/** What a filter handler returns: nothing (pass through), a new value, or a veto. */
export const Veto = z.object({ code: z.string(), message: z.string() });
export type Veto = z.infer<typeof Veto>;
export const FilterResult = z.union([z.undefined(), z.object({ value: z.unknown() }), z.object({ veto: Veto })]);
export type FilterResult<T = unknown> = undefined | { value: T } | { veto: Veto };

const SaveInput = EntityInput.extend({ id: EntityInput.shape.id.unwrap() });

interface PointSpec {
  kind: HookKind;
  since: string;
  description: string;
  payload: z.ZodType;
}

const point = <P extends z.ZodType>(kind: HookKind, description: string, payload: P) => ({ kind, since: '0.1.0', description, payload });

export const HOOK_POINTS = {
  'entity.save.before': point('filter', 'Before an entity is written. Return a changed input or veto the save.', z.object({ input: SaveInput, previous: Entity.nullable(), caller: Caller })),
  'entity.save.after': point('event', 'An entity was written, by anyone, including edits made on disk outside Drydock.', z.object({ entity: Entity, previous: Entity.nullable(), caller: Caller })),
  'entity.delete.before': point('filter', 'Before an entity is deleted. Veto to keep it.', z.object({ entity: Entity, caller: Caller })),
  'entity.delete.after': point('event', 'An entity was deleted.', z.object({ entity: Entity, caller: Caller })),

  'workspace.create.before': point('filter', 'Before a workspace is created. Change its fields, or veto.', z.object({ workspace: WorkspaceDraft, caller: Caller })),
  'workspace.create.after': point('event', 'A workspace was created.', z.object({ workspace: WorkspaceDraft, caller: Caller })),
  'workspace.archive.before': point('filter', 'Before a workspace is archived. Veto to keep it open.', z.object({ workspace: WorkspaceDraft, caller: Caller })),
  'workspace.archive.after': point('event', 'A workspace was archived.', z.object({ workspace: WorkspaceDraft, caller: Caller })),
  'workspace.brief.after': point(
    'event',
    'A workspace’s Brief changed: written (by its PM or the user), submitted for the user’s approval, or approved. Read it with workspaces.brief.',
    z.object({ workspace: z.string(), change: z.enum(['written', 'submitted', 'approved']), caller: Caller }),
  ),
  'workspace.status': point('filter', 'What is under way in a workspace, for its live panel. Add items of your own (a spec with its architect, a plan waiting for approval): what it is, who it waits on, where to open it.', z.object({ workspace: z.string(), items: z.array(StatusItem) })),

  'view.render.before': point('filter', 'Before a view renders. Return changed params or veto.', z.object({ view: z.string(), package: z.string(), params: z.record(z.string(), z.unknown()), caller: Caller })),
  'view.render.after': point('event', 'A view rendered.', z.object({ view: z.string(), package: z.string(), caller: Caller })),

  'command.run.before': point('filter', 'Before a command runs. Return changed args or veto.', z.object({ command: z.string(), args: z.unknown(), caller: Caller })),
  'command.run.after': point('event', 'A command ran.', z.object({ command: z.string(), args: z.unknown(), ok: z.boolean(), error: z.string().optional(), caller: Caller })),

  'agent.select': point(
    'filter',
    'Choose which agent takes a task. Return the payload with "chosen" set.',
    z.object({ task: z.object({ kind: z.string(), text: z.string(), meta: z.record(z.string(), z.unknown()).default({}) }), candidates: z.array(z.object({ id: z.string(), provider: z.string() })), chosen: z.string().nullable() }),
  ),
  'agent.run.before': point(
    'filter',
    'Before an agent run starts. Add context (labeled with its source) or veto.',
    z.object({ session: z.object({ id: z.string(), agent: z.string() }), prompt: z.string(), context: z.array(z.object({ source: z.string(), text: z.string() })) }),
  ),
  'agent.run.stream': point('stream', 'Live progress of an agent run: text, tool calls, status.', z.object({ session: z.string(), kind: z.enum(['text', 'tool_call', 'status']), data: z.unknown() })),
  'agent.run.after': point(
    'event',
    'An agent run ended.',
    z.object({ session: z.string(), agent: z.string(), ok: z.boolean(), usage: z.object({ inputTokens: z.number(), outputTokens: z.number() }).optional() }),
  ),

  'changeset.approve.before': point('filter', 'Before a change set the user approved is applied (its code landed, its held records written). Veto to keep it waiting, saying why (a check still running, a pull request still open).', z.object({ changeset: Entity, caller: Caller })),

  'tool.call.before': point('filter', 'Before a tool is called, by a package or an agent. Return changed args or veto.', z.object({ tool: z.string(), args: z.unknown(), caller: Caller })),
  'tool.call.after': point('event', 'A tool was called.', z.object({ tool: z.string(), args: z.unknown(), ok: z.boolean(), error: z.string().optional(), caller: Caller })),

  'package.install.after': point('event', 'A package was installed.', z.object({ package: z.string(), version: z.string(), source: z.string() })),
  'package.upgrade.before': point('filter', 'Before a package upgrades. Veto to stop it.', z.object({ package: z.string(), from: z.string(), to: z.string() })),
} satisfies Record<string, PointSpec>;

export type HookPoint = keyof typeof HOOK_POINTS;
export type HookPayload<P extends HookPoint> = z.infer<(typeof HOOK_POINTS)[P]['payload']>;

export const isHookPoint = (p: string): p is HookPoint => Object.hasOwn(HOOK_POINTS, p);

/** One event as a handler receives it. */
export interface HookEvent<P extends HookPoint = HookPoint> {
  /** the outbox id: the same event delivered twice carries the same id */
  id: number;
  point: P;
  payload: HookPayload<P>;
  attempt: number;
}

/** The catalog as hooks.list() returns it: each point with its payload as JSON Schema. */
export function hookCatalog() {
  return Object.entries(HOOK_POINTS).map(([p, s]) => ({ point: p, kind: s.kind, since: s.since, description: s.description, payload: z.toJSONSchema(s.payload, { io: 'input', unrepresentable: 'any' }) }));
}
