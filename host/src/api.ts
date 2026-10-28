// The API's methods. Each one is declared in the SDK (access level, params and
// result schemas); this is the daemon's implementation. dispatch() checks the
// caller's access, validates the params, runs the method and validates the
// result, so nothing the schemas do not allow leaves the daemon.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ErrorCode, hookCatalog, HOST_API_VERSION, METHODS, ThemeTokens, type Caller, type Entity, type Method, type RpcRequest } from '@drydock/sdk';
import { allowed, canRead, canWrite, type Principal } from './auth.js';
import type { Dispatcher } from './dispatcher.js';
import type { ExtensionHost } from './ext-host.js';
import { newId, noteIdFromTitle } from './files.js';
import type { HookBus } from './hook-bus.js';
import type { PackageManager } from './package-manager.js';
import type { Packages } from './packages.js';
import { SchemaError, type Store } from './store.js';
import { readWorkspaceFile, writeWorkspaceFile } from './workspace.js';

export interface Services {
  store: Store;
  bus: HookBus;
  dispatcher: Dispatcher;
  packages: Packages;
  ext: ExtensionHost;
  manager: PackageManager;
  startedAt: number;
  /** the dispatcher should run soon (something was queued) */
  kick: () => void;
}

export class Fault extends Error {
  constructor(
    readonly code: number,
    message: string,
    readonly data?: unknown,
  ) {
    super(message);
  }
}

export function callerOf(p: Principal): Caller {
  if (p.kind === 'package' || p.kind === 'agent') return { kind: p.kind, id: p.id };
  if (p.kind === 'user' || p.kind === 'local') return { kind: p.kind };
  throw new Fault(ErrorCode.Unauthorized, 'no caller');
}

const readable = (p: Principal, collection: string) => {
  if (!canRead(p, collection)) throw new Fault(ErrorCode.Forbidden, `may not read ${collection}`);
};
const writable = (p: Principal, collection: string) => {
  if (!canWrite(p, collection)) throw new Fault(ErrorCode.Forbidden, `may not write ${collection}`);
};

/** A free id for a new entity: from the note's title, else time-ordered. */
function freshId(s: Services, collection: string, props: Record<string, unknown>): string {
  if (collection !== 'notes') return newId();
  const base = noteIdFromTitle(typeof props.title === 'string' ? props.title : 'Untitled');
  let id = base;
  for (let n = 2; s.store.index.get('notes', id); n++) id = `${base} ${n}`;
  return id;
}

type Handlers = { [M in Method]: (params: any, p: Principal, s: Services) => unknown };

const HANDLERS: Handlers = {
  'daemon.status': (_params, _p, s) => ({ version: HOST_API_VERSION, hostApi: HOST_API_VERSION, workspace: s.store.ws.root, pid: process.pid, uptimeMs: Date.now() - s.startedAt }),

  'entities.get': ({ collection, id }, p, s) => {
    readable(p, collection);
    return s.store.index.get(collection, id);
  },

  'entities.list': ({ collection, limit, offset }, p, s) => {
    readable(p, collection);
    return s.store.index.list(collection, limit, offset);
  },

  'entities.query': ({ collection, where, limit }, p, s) => {
    readable(p, collection);
    return s.store.index.query(collection, where, limit);
  },

  'entities.backlinks': ({ collection, id }, p, s) => {
    readable(p, collection);
    return s.store.index
      .backlinks(collection, id)
      .map((b) => ({ collection: b.src.slice(0, b.src.indexOf('/')), id: b.src.slice(b.src.indexOf('/') + 1), kind: b.kind, field: b.field }))
      .filter((b) => canRead(p, b.collection));
  },

  'entities.save': async (input, p, s) => {
    writable(p, input.collection);
    const id: string = input.id ?? freshId(s, input.collection, input.props);
    const previous = s.store.index.get(input.collection, id);
    if (input.ifHash === null && previous) throw new Fault(ErrorCode.Conflict, `${input.collection}/${id} already exists`);
    if (typeof input.ifHash === 'string' && previous?.hash !== input.ifHash) throw new Fault(ErrorCode.Conflict, `${input.collection}/${id} changed since it was read`);
    const caller = callerOf(p);
    const out = await s.bus.filter('entity.save.before', { input: { collection: input.collection, id, props: input.props, body: input.body }, previous, caller });
    if ('veto' in out) throw new Fault(ErrorCode.Vetoed, out.veto.message, out.veto);
    // a filter may change props and body, never which entity is saved
    const { props, body } = out.value.input;
    try {
      const saved = s.store.write(input.collection, id, props, body, caller);
      s.kick();
      return saved;
    } catch (e) {
      if (e instanceof SchemaError) throw new Fault(ErrorCode.SchemaViolation, e.message, { errors: e.errors });
      throw e;
    }
  },

  'entities.delete': async ({ collection, id }, p, s) => {
    writable(p, collection);
    const entity: Entity | null = s.store.index.get(collection, id);
    if (!entity) return { deleted: false };
    const out = await s.bus.filter('entity.delete.before', { entity, caller: callerOf(p) });
    if ('veto' in out) throw new Fault(ErrorCode.Vetoed, out.veto.message, out.veto);
    s.store.delete(entity, callerOf(p));
    s.kick();
    return { deleted: true };
  },

  'collections.list': (_params, p, s) => s.store.index.collections().filter((c) => canRead(p, c.name)),

  'collections.define': (schema, _p, s) => s.store.defineCollection(schema),

  search: ({ q, limit }, p, s) => s.store.index.search(q, (c) => canRead(p, c), limit),

  'hooks.list': () => hookCatalog(),

  'hooks.registered': (_params, _p, s) => s.bus.registered(),

  'quarantine.list': (_params, _p, s) => s.store.index.quarantined(),

  'events.deadLetters': (_params, _p, s) => s.dispatcher.deadLetters(),

  'events.retry': ({ id }, _p, s) => {
    const ok = s.dispatcher.retry(id);
    if (ok) s.kick();
    return { ok };
  },

  'packages.list': (_params, _p, s) => s.manager.list(),
  'packages.install': ({ source }, _p, s) => s.manager.install(source),
  'packages.enable': ({ name }, _p, s) => s.manager.enable(name),
  'packages.disable': ({ name }, _p, s) => s.manager.disable(name),
  'packages.upgrade': ({ name, source }, _p, s) => s.manager.upgrade(name, source),
  'packages.uninstall': ({ name }, _p, s) => s.manager.uninstall(name),

  'themes.list': (_params, _p, s) => {
    const themes = s.packages
      .list()
      .filter((x) => x.enabled && !x.error && existsSync(join(x.dir, 'theme', 'tokens.json')))
      .map((x) => {
        try {
          const parsed = ThemeTokens.safeParse(JSON.parse(readFileSync(join(x.dir, 'theme', 'tokens.json'), 'utf8')));
          return parsed.success ? { package: x.name, tokens: parsed.data, error: null } : { package: x.name, tokens: null, error: parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ') };
        } catch (e) {
          return { package: x.name, tokens: null, error: (e as Error).message };
        }
      });
    const active = readWorkspaceFile(s.store.ws).theme;
    return { active: themes.some((t) => t.package === active && t.tokens) ? active : null, themes };
  },

  'themes.use': ({ package: pkg }, _p, s) => {
    const file = readWorkspaceFile(s.store.ws);
    if (pkg !== null && !s.packages.active(pkg)) throw new Fault(ErrorCode.NotFound, `no enabled package ${pkg}`);
    writeWorkspaceFile(s.store.ws, { ...file, theme: pkg });
    s.store.collectionsChanged(); // tells clients to reload what they show
    return { active: pkg };
  },

  subscribe: () => {
    throw new Fault(ErrorCode.InvalidRequest, 'subscribe works over the WebSocket only');
  },
};

/** Run one request for one caller. Throws Fault for anything the caller should see. */
export async function dispatch(req: RpcRequest, p: Principal, s: Services): Promise<unknown> {
  if (!Object.hasOwn(METHODS, req.method)) throw new Fault(ErrorCode.MethodNotFound, `no method ${req.method}`);
  const method = req.method as Method;
  const spec = METHODS[method];
  if (!allowed(spec.access, p)) throw new Fault(p.kind === 'none' ? ErrorCode.Unauthorized : ErrorCode.Forbidden, p.kind === 'none' ? 'a token is required' : `${method} is for the owner only`);
  const params = spec.params.safeParse(req.params ?? {});
  if (!params.success) throw new Fault(ErrorCode.InvalidParams, params.error.issues.map((i) => `${i.path.join('.') || 'params'}: ${i.message}`).join('; '));
  const result = await HANDLERS[method](params.data, p, s);
  const checked = spec.result.safeParse(result);
  if (!checked.success) throw new Fault(ErrorCode.Internal, `${method} produced a result its schema rejects`, checked.error.issues);
  return checked.data;
}
