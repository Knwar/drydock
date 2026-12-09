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
import { createClient, type Client, type Context, type HostApi, type PackageDefinition, type Params, type ProcessLine, type ReadApi, type ToolCaller } from '@drydock/sdk';

interface Loaded {
  def: PackageDefinition;
  read: ReadApi;
  full: HostApi;
  client: Client;
}

const loaded = new Map<string, Loaded>();
/** tool calls in flight, by call id: their abort controllers */
const calls = new Map<string, AbortController>();
const POLL_MS = 200;

/** Tool calls to other packages and the secret space: in a tool, tied to its call (its caller carries over). */
function callApis(client: Client, call?: string): Pick<HostApi, 'call' | 'secrets' | 'cancel' | 'running' | 'contributions' | 'standing'> {
  const c = call ? { call } : {};
  let n = 0;
  return {
    async call(tool, args = {}, opts = {}) {
      // a call made in a tool has an id of its own under this one's, so it can be given up on when it runs too long
      // (one under a standing approval stands on its own: it outlives the call that started it, a check)
      const id = call && !opts.standing ? `${call.slice(0, 40)}-${++n}` : undefined;
      const req = client.call('tools.call', { tool, args, ...(id ? { parent: call, call: id } : {}), ...(opts.standing ? { standing: true } : {}) });
      if (!opts.timeoutMs || !id) return (await req).result;
      let timer: NodeJS.Timeout | undefined;
      const late = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          void client.call('tools.cancel', { call: id }).catch(() => {});
          reject(new Error(`${tool} took longer than ${Math.round(opts.timeoutMs! / 1000)} s`));
        }, opts.timeoutMs);
      });
      try {
        return (await Promise.race([req, late])).result;
      } finally {
        clearTimeout(timer);
        req.catch(() => {});
      }
    },
    standing: {
      grant: async (tool, match, label) => {
        if (!call) throw new Error('a standing approval is recorded only in a tool call the user made');
        await client.call('standing.grant', { tool, match, label, call });
      },
      revoke: async (tool, match) => (await client.call('standing.revoke', { tool, match })).revoked,
    },
    contributions: async (slot) => (await client.call('ui.contributions', {})).items.filter((x: any) => x.slot === slot),
    cancel: async (id) => (await client.call('tools.cancel', { call: id })).cancelled,
    running: async (id) => (await client.call('tools.running', { call: id })).running,
    secrets: {
      put: async (name, value) => void (await client.call('secrets.put', { name, value, ...c })),
      remove: async (name) => (await client.call('secrets.remove', { name, ...c })).removed,
      names: (prefix) => client.call('secrets.names', { prefix }),
    },
  };
}

/** The processes API, with tool calls' processes tied to their call. */
function processesApi(client: Client, call?: string, signal?: AbortSignal): HostApi['processes'] {
  const start = (input: Params<'processes.start'>) => client.call('processes.start', { ...(call ? { call } : {}), ...input });
  const read = (id: string, from = 0) => client.call('processes.read', { id, from });
  const stop = async (id: string) => (await client.call('processes.stop', { id })).stopped;
  return {
    start,
    read,
    stop,
    list: () => client.call('processes.list', {}),
    async run(input, onLine) {
      signal?.throwIfAborted();
      const { id } = await start(input);
      const lines: ProcessLine[] = [];
      let from = 0;
      for (;;) {
        if (signal?.aborted) {
          await stop(id).catch(() => {});
          signal.throwIfAborted();
        }
        const r = await read(id, from);
        for (const l of r.lines) {
          lines.push(l);
          onLine?.(l);
        }
        from = r.next;
        if (!r.running) return { code: r.exit?.code ?? null, signal: r.exit?.signal ?? null, lines };
        await new Promise((ok) => setTimeout(ok, POLL_MS));
      }
    },
  };
}

function apis(client: Client): { read: ReadApi; full: HostApi; client: Client } {
  const read: ReadApi = {
    get: (collection, id) => client.call('entities.get', { collection, id }),
    list: (collection, opts = {}) => client.call('entities.list', { collection, ...opts }),
    query: (collection, where, opts = {}) => client.call('entities.query', { collection, where, ...opts }),
    search: (q, opts = {}) => client.call('search', { q, ...opts }),
    brief: (workspace) => client.call('workspaces.brief', { id: workspace }),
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
    processes: processesApi(client),
    ...callApis(client),
    request: (input) => client.call('net.request', input),
    files: {
      list: (workspace, path = '') => client.call('workspaces.files', { id: workspace, path }),
      read: (workspace, path) => client.call('workspaces.readFile', { id: workspace, path }),
    },
    own: {
      write: (workspace, path, data) => client.call('packageFiles.write', { workspace, path, data: typeof data === 'string' ? data : Buffer.from(data).toString('base64') }),
      read: async (workspace, path) => Buffer.from((await client.call('packageFiles.read', { workspace, path })).data, 'base64'),
      list: (workspace, prefix = '') => client.call('packageFiles.list', { workspace, prefix }),
      remove: async (workspace, path) => (await client.call('packageFiles.remove', { workspace, path })).removed,
      path: (workspace) => client.call('packageFiles.path', { workspace }),
    },
    previews: {
      set: (workspace, port) => client.call('previews.set', { workspace, port }),
      remove: async (workspace) => (await client.call('previews.remove', { workspace })).removed,
    },
    hooks: {
      filter: (point, payload) => client.call('hooks.filter', { point, payload }) as never,
      emit: async (point, payload) => void (await client.call('hooks.emit', { point, payload })),
      stream: async (point, payload) => void (await client.call('hooks.stream', { point, payload })),
    },
  };
  return { read: Object.freeze(read), full: Object.freeze(full), client };
}

const ctx = <A extends ReadApi>(pkg: string, host: A, tool?: { name: string; call: string; signal: AbortSignal; caller?: ToolCaller }): Context<A> => ({
  host,
  package: pkg,
  log: (message, data) => process.send?.({ log: { package: pkg, message, data } }),
  progress: (message, data) => {
    if (tool) process.send?.({ progress: { call: tool.call, tool: tool.name, message: String(message), ...(data === undefined ? {} : { data }) } });
  },
  ...(tool ? { call: tool.call, signal: tool.signal, ...(tool.caller ? { caller: tool.caller } : {}) } : {}),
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

  async tool(p: { package: string; tool: string; args: unknown; call: string; caller?: ToolCaller }) {
    const l = need(p.package);
    const fn = l.def.tools?.[p.tool.slice(p.package.length + 1)] ?? l.def.tools?.[p.tool];
    if (!fn) throw new Error(`${p.package} has no code for ${p.tool}`);
    const abort = new AbortController();
    calls.set(p.call, abort);
    // the call's own host: the processes it starts belong to the call
    const host: HostApi = Object.freeze({ ...l.full, processes: processesApi(l.client, p.call, abort.signal), ...callApis(l.client, p.call) });
    try {
      return (await fn(p.args, ctx(p.package, host, { name: p.tool, call: p.call, signal: abort.signal, caller: p.caller }))) ?? null;
    } finally {
      calls.delete(p.call);
    }
  },

  /** Abort a tool call's signal. The daemon stops its processes and, if the tool does not end soon, gives up on it. */
  async cancel(p: { call: string }) {
    calls.get(p.call)?.abort(new Error('cancelled'));
    return null;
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
