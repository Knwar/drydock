// The daemon's front door, on loopback only: JSON-RPC over HTTP (POST /rpc)
// and over a WebSocket (/ws), which also carries live entity.changed (and
// tool.progress) notifications. Requests for <workspace>.localhost go to that
// workspace's preview instead (previews.ts), and never reach the API. Every request passes the request gate, then the caller is
// resolved from its token or session cookie, then the method's access level
// and the caller's grant decide. Every call is written to the audit log.
import { appendFileSync, existsSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { extname, join, normalize, sep } from 'node:path';
import { ErrorCode, RpcRequest, type EntityChanged } from '@drydock/sdk';
import { WebSocketServer, type WebSocket } from 'ws';
import { dispatch, Fault, principalKey, type Services } from './api.js';
import { canRead, type Auth, type Principal } from './auth.js';
import { grantOf } from './packages.js';
import { checkRequest, gatePolicy, type GatePolicy } from './request-gate.js';

const MAX_BODY = 10 * 1024 * 1024;

/** The built web shell (npm run build). */
export const SHELL_DIR = join(import.meta.dirname, '..', '..', 'shell', 'dist');

const TYPES: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.json': 'application/json', '.map': 'application/json' };

/** Pages may load and talk to this origin only. */
const CSP = "default-src 'self'; connect-src 'self'; img-src 'self' data: https:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";

const who = (p: Principal) => (p.kind === 'package' || p.kind === 'agent' ? `${p.kind}:${p.id}` : p.kind);

export class ApiServer {
  private http: Server;
  private wss = new WebSocketServer({ noServer: true });
  private policy: GatePolicy = gatePolicy(0);
  private subs = new Map<WebSocket, { p: Principal; collections: Set<string> | null }>();

  constructor(
    private auth: Auth,
    private services: Services,
    private logDir: string,
    private log: (msg: string, data?: object) => void = () => {},
    private webPort?: number,
  ) {
    this.http = createServer((req, res) => void this.handle(req, res));
    this.http.on('upgrade', (req, socket, head) => {
      const preview = services.previews.target(req.headers.host);
      if (preview) return services.previews.upgrade(preview, req, socket, head);
      const why = this.gate(req, true);
      if (why || new URL(req.url ?? '/', 'http://x').pathname !== '/ws') {
        socket.end(`HTTP/1.1 ${why ? 403 : 404} ${why ?? 'Not Found'}\r\n\r\n`);
        return;
      }
      const p = this.auth.resolve({ authorization: req.headers.authorization, cookie: req.headers.cookie });
      if (p.kind === 'none') {
        socket.end('HTTP/1.1 401 Unauthorized\r\n\r\n');
        return;
      }
      this.wss.handleUpgrade(req, socket, head, (ws) => this.socket(ws, p));
    });
    services.store.onChange((c) => this.notify(c));
    services.agents.onUpdate((session) => {
      for (const [ws, sub] of this.subs) if (canRead(sub.p, 'sessions')) ws.send(JSON.stringify({ jsonrpc: '2.0', method: 'agent.update', params: { session } }));
    });
    // a tool call's progress: to the one who made it, and to the user's app
    services.ext.onProgress = (progress) => {
      const owner = services.ext.callOf(progress.call)?.owner;
      for (const [ws, sub] of this.subs) if (principalKey(sub.p) === owner || sub.p.kind === 'user' || sub.p.kind === 'local') ws.send(JSON.stringify({ jsonrpc: '2.0', method: 'tool.progress', params: progress }));
    };
    services.store.onLibrary(() => {
      for (const ws of this.subs.keys()) ws.send(JSON.stringify({ jsonrpc: '2.0', method: 'library.changed', params: {} }));
    });
  }

  listen(port: number): Promise<number> {
    return new Promise((resolve, reject) => {
      this.http.once('error', reject);
      this.http.listen(port, '127.0.0.1', () => {
        const actual = (this.http.address() as AddressInfo).port;
        this.policy = gatePolicy(actual, this.webPort);
        resolve(actual);
      });
    });
  }

  close(): Promise<void> {
    for (const ws of this.wss.clients) ws.terminate();
    return new Promise((resolve) => this.http.close(() => resolve()));
  }

  private gate(req: IncomingMessage, upgrade = false): string | null {
    const h = req.headers;
    return checkRequest(
      { method: req.method ?? 'GET', host: h.host, origin: h.origin, secFetchSite: h['sec-fetch-site'] as string | undefined, secFetchMode: h['sec-fetch-mode'] as string | undefined, contentType: h['content-type'], hasBody: Number(h['content-length'] ?? 0) > 0 || Boolean(h['transfer-encoding']), upgrade, path: (req.url ?? '/').split('?')[0], secFetchDest: h['sec-fetch-dest'] as string | undefined },
      this.policy,
    );
  }

  private audit(p: Principal, method: string, params: unknown, error: Fault | null): void {
    const target = params && typeof params === 'object' && 'collection' in params ? `${(params as any).collection}${'id' in params ? `/${(params as any).id}` : ''}` : undefined;
    const at = new Date();
    try {
      mkdirSync(this.logDir, { recursive: true });
      appendFileSync(join(this.logDir, `audit-${at.toISOString().slice(0, 10)}.jsonl`), JSON.stringify({ at: at.toISOString(), caller: who(p), method, target, ok: !error, ...(error ? { code: error.code } : {}) }) + '\n');
    } catch (e) {
      this.log('audit log write failed', { error: String(e) });
    }
  }

  /** One JSON-RPC message → its response (null for a notification). */
  private async rpc(raw: unknown, p: Principal): Promise<object | null> {
    const parsed = RpcRequest.safeParse(raw);
    if (!parsed.success) return { jsonrpc: '2.0', id: null, error: { code: ErrorCode.InvalidRequest, message: 'not a JSON-RPC 2.0 request' } };
    const req = parsed.data;
    try {
      const result = await dispatch(req, p, this.services);
      this.audit(p, req.method, req.params, null);
      return req.id === undefined ? null : { jsonrpc: '2.0', id: req.id, result };
    } catch (e) {
      const fault = e instanceof Fault ? e : new Fault(ErrorCode.Internal, 'internal error');
      if (!(e instanceof Fault)) this.log('method failed', { method: req.method, error: e instanceof Error ? e.stack : String(e) });
      this.audit(p, req.method, req.params, fault);
      return req.id === undefined ? null : { jsonrpc: '2.0', id: req.id, error: { code: fault.code, message: fault.message, ...(fault.data === undefined ? {} : { data: fault.data }) } };
    }
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const send = (status: number, body: unknown, headers: Record<string, string> = {}) => {
      res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', ...headers });
      res.end(JSON.stringify(body));
    };
    const preview = this.services.previews.target(req.headers.host);
    if (preview) return this.services.previews.proxy(preview, req, res);
    if (this.services.previews.isPreviewHost(req.headers.host)) {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }).end('No preview is running at this address.');
      return;
    }
    const why = this.gate(req);
    if (why) return send(403, { error: why });
    const path = new URL(req.url ?? '/', 'http://x').pathname;

    // the web app's handshake: a same-origin page gets the session cookie
    if (path === '/session' && req.method === 'GET') {
      if (!req.headers.origin && req.headers['sec-fetch-site'] !== 'same-origin') return send(403, { error: 'only Drydock’s own app gets a session' });
      return send(200, { ok: true }, { 'set-cookie': this.auth.sessionCookie() });
    }

    if (req.method === 'GET' && (path === '/' || path === '/app')) {
      res.writeHead(302, { location: '/app/' }).end();
      return;
    }
    if (req.method === 'GET' && path.startsWith('/app/')) return this.shell(path.slice('/app/'.length), res);
    const pkgFile = req.method === 'GET' ? /^\/pkg\/([a-z][a-z0-9-]*)\/ui\/(.+)$/.exec(path) : null;
    if (pkgFile) return this.packageFile(pkgFile[1], pkgFile[2], res, String(req.headers.host ?? ''));

    if (path !== '/rpc') return send(404, { error: 'not found' });
    if (req.method !== 'POST') return send(405, { error: 'POST only' });
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const c of req) {
      size += (c as Buffer).length;
      if (size > MAX_BODY) return send(413, { jsonrpc: '2.0', id: null, error: { code: ErrorCode.InvalidRequest, message: 'request too large' } });
      chunks.push(c as Buffer);
    }
    let raw: unknown;
    try {
      raw = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    } catch {
      return send(400, { jsonrpc: '2.0', id: null, error: { code: ErrorCode.ParseError, message: 'body is not JSON' } });
    }
    const p = this.asPackage(this.auth.resolve({ authorization: req.headers.authorization, cookie: req.headers.cookie }), req.headers['x-drydock-package']);
    if (!p) return send(403, { jsonrpc: '2.0', id: null, error: { code: ErrorCode.Forbidden, message: 'no such started package to act as' } });
    const out = await this.rpc(raw, p);
    if (!out) {
      res.writeHead(204).end();
      return;
    }
    send(200, out);
  }

  /**
   * The shell acting for a package's view (a catalog or an iframe) sends
   * x-drydock-package: the call then runs with that package's grant, never
   * more than it. Only the owner may ask; it only ever lowers privileges.
   */
  private asPackage(p: Principal, header: string | string[] | undefined): Principal | null {
    if (header === undefined) return p;
    const name = Array.isArray(header) ? header[0] : header;
    if (p.kind !== 'user' && p.kind !== 'local') return null;
    const pkg = this.services.packages.active(name);
    return pkg ? { kind: 'package', id: name, grant: grantOf(pkg.manifest), user: true } : null;
  }

  /**
   * A file from a started package's ui/ folder, for its iframe views. Served
   * with a sandbox policy: the page gets an opaque origin, so it can reach
   * neither the API nor the shell except through the shell's message bridge.
   */
  private packageFile(name: string, rel: string, res: ServerResponse, host: string): void {
    const pkg = this.services.packages.active(name);
    const root = pkg ? join(pkg.dir, 'ui') : null;
    const file = root ? normalize(join(root, decodeURIComponent(rel))) : null;
    if (!root || !file || !file.startsWith(root + sep) || !existsSync(file) || !statSync(file).isFile()) {
      res.writeHead(404, { 'content-type': 'text/plain' }).end('not found');
      return;
    }
    const own = `http://${host}/pkg/${name}/ui/`;
    res.writeHead(200, {
      'content-type': TYPES[extname(file)] ?? 'application/octet-stream',
      'cache-control': 'no-cache',
      // a sandboxed page has an opaque origin, so 'self' names nothing for it in Chrome: its own ui/ folder is named outright (the gate checked the host)
      'content-security-policy': `sandbox allow-scripts allow-forms; default-src 'self'; script-src 'self' 'unsafe-inline' ${own}; style-src 'self' 'unsafe-inline' ${own}; img-src 'self' ${own} data: blob:; font-src ${own} data:; connect-src 'none'; frame-ancestors 'self'`,
      'x-content-type-options': 'nosniff',
      // fonts and module scripts are fetched with CORS, and the sandboxed page's origin is opaque: a package's own ui/ files are public to it (the gate let only script, style, image and font requests through)
      ...(['.woff2', '.js', '.css'].includes(extname(file)) ? { 'access-control-allow-origin': '*' } : {}),
    });
    res.end(readFileSync(file));
  }

  /** A file of the built shell; any path that is not a file is the app itself (client-side routes). */
  private shell(rel: string, res: ServerResponse): void {
    const file = normalize(join(SHELL_DIR, decodeURIComponent(rel)));
    const inside = file.startsWith(SHELL_DIR + sep);
    const target = inside && existsSync(file) && statSync(file).isFile() ? file : join(SHELL_DIR, 'index.html');
    if (!existsSync(target)) {
      res.writeHead(503, { 'content-type': 'text/plain' }).end('The web shell is not built yet: run `npm run build`.');
      return;
    }
    const immutable = target.includes(`${sep}assets${sep}`);
    res.writeHead(200, { 'content-type': TYPES[extname(target)] ?? 'application/octet-stream', 'cache-control': immutable ? 'public, max-age=31536000, immutable' : 'no-cache', 'content-security-policy': CSP, 'x-content-type-options': 'nosniff' });
    res.end(readFileSync(target));
  }

  private socket(ws: WebSocket, p: Principal): void {
    ws.on('message', async (data) => {
      let raw: unknown;
      try {
        raw = JSON.parse(data.toString());
      } catch {
        ws.send(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: ErrorCode.ParseError, message: 'not JSON' } }));
        return;
      }
      const req = raw as { id?: unknown; method?: string; params?: { collections?: string[] } };
      if (req?.method === 'subscribe') {
        this.subs.set(ws, { p, collections: req.params?.collections ? new Set(req.params.collections) : null });
        this.audit(p, 'subscribe', req.params, null);
        ws.send(JSON.stringify({ jsonrpc: '2.0', id: req.id ?? null, result: { ok: true } }));
        return;
      }
      const out = await this.rpc(raw, p);
      if (out) ws.send(JSON.stringify(out));
    });
    ws.on('close', () => this.subs.delete(ws));
  }

  private notify(c: EntityChanged): void {
    for (const [ws, sub] of this.subs) {
      if (sub.collections && !sub.collections.has(c.collection)) continue;
      if (!canRead(sub.p, c.collection)) continue;
      ws.send(JSON.stringify({ jsonrpc: '2.0', method: 'entity.changed', params: c }));
    }
  }
}
