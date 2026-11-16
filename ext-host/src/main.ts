// The extension host: a child process of the daemon that runs package code.
// The daemon sends JSON-RPC requests over the IPC channel (activate a
// package, run a filter, deliver an event, push a stream item). Package code
// reaches the daemon only through its public API, with the token the daemon
// minted for that package: there is no other way in.
//
// One process for all local-tier packages in v0. If package code crashes it,
// the daemon restarts it; nothing a package does here can take the daemon down.
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createClient, type Client, type Context, type HostApi, type PackageDefinition, type ReadApi, type ToolCaller } from '@drydock/sdk';

interface Loaded {
  def: PackageDefinition;
  read: ReadApi;
  full: HostApi;
}

const loaded = new Map<string, Loaded>();

function apis(client: Client): { read: ReadApi; full: HostApi } {
  const read: ReadApi = {
    get: (collection, id) => client.call('entities.get', { collection, id }),
    list: (collection, opts = {}) => client.call('entities.list', { collection, ...opts }),
    query: (collection, where, opts = {}) => client.call('entities.query', { collection, where, ...opts }),
    search: (q, opts = {}) => client.call('search', { q, ...opts }),
    secret: async (name) => (await client.call('secrets.get', { name })).value,
  };
  // a separate object, not a spread of `read`: a filter's host has no write methods at all
  const full: HostApi = {
    ...read,
    save: (input) => client.call('entities.save', input),
    delete: async (collection, id) => (await client.call('entities.delete', { collection, id })).deleted,
    post: (input) => client.call('packages.post', input),
    ask: (input) => client.call('packages.ask', input),
    push: (input) => client.call('packages.push', input),
    hooks: {
      filter: (point, payload) => client.call('hooks.filter', { point, payload }) as never,
      emit: async (point, payload) => void (await client.call('hooks.emit', { point, payload })),
      stream: async (point, payload) => void (await client.call('hooks.stream', { point, payload })),
    },
  };
  return { read: Object.freeze(read), full: Object.freeze(full) };
}

const ctx = <A extends ReadApi>(pkg: string, host: A, caller?: ToolCaller): Context<A> => ({
  host,
  package: pkg,
  log: (message, data) => process.send?.({ log: { package: pkg, message, data } }),
  ...(caller ? { caller } : {}),
});

function need(pkg: string): Loaded {
  const l = loaded.get(pkg);
  if (!l) throw new Error(`${pkg} is not active`);
  return l;
}

const handlers: Record<string, (p: any) => Promise<unknown>> = {
  async activate(p: { package: string; dir: string; main: string; token: string; daemonUrl: string; rev: string }) {
    // `rev` changes with every upgrade, so the new code is loaded, not the cached old module
    const mod = await import(`${pathToFileURL(join(p.dir, p.main)).href}?rev=${p.rev}`);
    const def: PackageDefinition = mod.default ?? {};
    loaded.set(p.package, { def, ...apis(createClient(p.daemonUrl, p.token)) });
    return { hooks: Object.keys(def.hooks ?? {}), tools: Object.keys(def.tools ?? {}) };
  },

  async filter(p: { package: string; point: string; payload: unknown }) {
    const l = need(p.package);
    const fn = (l.def.hooks as Record<string, Function> | undefined)?.[p.point];
    if (!fn) throw new Error(`${p.package} has no handler for ${p.point}`);
    return (await fn(p.payload, ctx(p.package, l.read))) ?? null;
  },

  async event(p: { package: string; event: { point: string } }) {
    const l = need(p.package);
    const fn = (l.def.hooks as Record<string, Function> | undefined)?.[p.event.point];
    if (!fn) throw new Error(`${p.package} has no handler for ${p.event.point}`);
    await fn(p.event, ctx(p.package, l.full));
    return null;
  },

  async stream(p: { package: string; point: string; payload: unknown }) {
    const l = need(p.package);
    const fn = (l.def.hooks as Record<string, Function> | undefined)?.[p.point];
    if (!fn) throw new Error(`${p.package} has no handler for ${p.point}`);
    await fn(p.payload, ctx(p.package, l.read));
    return null;
  },

  async tool(p: { package: string; tool: string; args: unknown; caller?: ToolCaller }) {
    const l = need(p.package);
    const fn = l.def.tools?.[p.tool.slice(p.package.length + 1)] ?? l.def.tools?.[p.tool];
    if (!fn) throw new Error(`${p.package} has no code for ${p.tool}`);
    return (await fn(p.args, ctx(p.package, l.full, p.caller))) ?? null;
  },

  async migrationInfo(p: { dir: string; file: string }) {
    const m = (await import(pathToFileURL(join(p.dir, p.file)).href)).default ?? {};
    return { collection: m.collection, version: m.version };
  },

  /** Run one migration over records. Pure: it gets plain objects and returns them; it has no host. */
  async migrate(p: { dir: string; file: string; records: unknown[] }) {
    const m = (await import(pathToFileURL(join(p.dir, p.file)).href)).default ?? {};
    if (typeof m.up !== 'function') throw new Error(`${p.file} has no up(record)`);
    const out: unknown[] = [];
    for (const r of p.records) out.push(await m.up(structuredClone(r)));
    return out;
  },

  async deactivate(p: { package: string }) {
    loaded.delete(p.package);
    return null;
  },
};

process.on('message', async (msg: { id: number; method: string; params: unknown }) => {
  const fn = handlers[msg.method];
  try {
    if (!fn) throw new Error(`unknown method ${msg.method}`);
    process.send?.({ id: msg.id, result: await fn(msg.params) });
  } catch (e) {
    process.send?.({ id: msg.id, error: { message: e instanceof Error ? e.message : String(e) } });
  }
});

// the daemon going away means we go too
process.on('disconnect', () => process.exit(0));
process.send?.({ ready: true });
