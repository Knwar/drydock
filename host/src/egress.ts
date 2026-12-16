// The way out for sandboxed agents (docs/agent-safety-plan.md, Phase B): a
// proxy on this machine, the only place a sandboxed session can connect to
// past localhost. Each session has its own name and password in the proxy's
// address, so the proxy knows whose request it is and lets through only the
// domains that session's workspace allows. It never looks inside: https goes
// through as a tunnel (CONNECT), end to end.
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer, request as httpRequest, type IncomingMessage, type Server } from 'node:http';
import { connect, type Socket } from 'node:net';
import { hostMatches } from './net.js';

/**
 * What every sandboxed session may reach: where packages and build tools come
 * from (npm, PyPI, GitHub, crates, Go, pub, RubyGems; Maven Central, Google's
 * Maven and Android SDK, Gradle, CocoaPods, Rust and Node downloads; the
 * browsers Playwright installs). Its own model provider and its workspace's
 * list are added per session.
 */
export const DEFAULT_DOMAINS = [
  ...['registry.npmjs.org', '*.npmjs.org', 'registry.yarnpkg.com', 'pypi.org', 'files.pythonhosted.org', 'github.com', '*.github.com', '*.githubusercontent.com', 'crates.io', '*.crates.io', 'proxy.golang.org', 'sum.golang.org', 'pub.dev', 'rubygems.org', '*.rubygems.org'],
  ...['repo.maven.apache.org', 'repo1.maven.org', 'maven.google.com', 'dl.google.com', 'plugins.gradle.org', 'plugins-artifacts.gradle.org', 'services.gradle.org', 'downloads.gradle.org', 'cdn.cocoapods.org', 'static.rust-lang.org', 'nodejs.org'],
  ...['cdn.playwright.dev', 'playwright.download.prss.microsoft.com'],
];

/** Where each agent's own service is: without these it cannot think. */
export const AGENT_DOMAINS: Record<string, string[]> = {
  claude: ['*.anthropic.com', 'anthropic.com', 'claude.ai', '*.claude.ai', 'claude.com', '*.claude.com'],
  codex: ['*.openai.com', 'openai.com', 'chatgpt.com', '*.chatgpt.com'],
  gemini: ['*.googleapis.com', 'accounts.google.com'],
};

interface Session {
  secret: Buffer;
  domains: () => string[];
  denied: (host: string) => void;
}

export class Egress {
  private server: Server | null = null;
  private port = 0;
  private sessions = new Map<string, Session>();

  /** Start listening (once), on this machine only. */
  async start(): Promise<void> {
    if (this.server) return;
    const server = createServer((req, res) => {
      req.on('error', () => res.destroy());
      res.on('error', () => req.destroy());
      // plain http: the address is whole in the request line
      let url: URL;
      try {
        url = new URL(req.url ?? '');
      } catch {
        return void res.writeHead(400).end();
      }
      const why = this.refuse(req.headers, url.hostname);
      if (why) return void res.writeHead(why.status, why.headers).end(why.text);
      const headers = { ...req.headers };
      delete headers['proxy-authorization'];
      delete headers['proxy-connection'];
      const up = httpRequest({ host: url.hostname, port: url.port || 80, method: req.method, path: url.pathname + url.search, headers }, (r) => {
        res.writeHead(r.statusCode ?? 502, r.headers);
        r.pipe(res);
      });
      up.on('error', () => (res.headersSent ? res.destroy() : res.writeHead(502).end()));
      req.pipe(up);
    });
    server.on('connect', (req: IncomingMessage, sock: Socket, head: Buffer) => {
      // a client that hangs up (a refused one often does) must not take Drydock down with it
      sock.on('error', () => sock.destroy());
      this.tunnel(sock, req.url ?? '', req.headers, head, true);
    });
    // a malformed request or a reset before one was read: drop that connection, nothing more
    server.on('clientError', (_e, sock) => sock.destroy());
    await new Promise<void>((done, fail) => server.once('error', fail).listen(0, '127.0.0.1', done));
    this.port = (server.address() as { port: number }).port;
    this.server = server;
  }

  stop(): void {
    this.server?.close();
    this.server?.closeAllConnections();
    this.server = null;
  }

  /**
   * A CONNECT: refused, or joined end to end. A client that asks first without its password (git, and anything on
   * libcurl's "anyauth") is told 407 on a connection kept open, and asks again on it with its password: closing it
   * there is what git reports as "Proxy CONNECT aborted".
   */
  private tunnel(sock: Socket, target: string, headers: IncomingMessage['headers'], head: Buffer, again: boolean): void {
    const [host, port] = splitHost(target);
    const why = this.refuse(headers, host);
    if (why?.status === 407 && again) {
      sock.write(`HTTP/1.1 407 ${why.text}\r\n${Object.entries(why.headers).map(([k, v]) => `${k}: ${v}\r\n`).join('')}Content-Length: 0\r\n\r\n`);
      return void nextConnect(sock, head, (t, h, rest) => this.tunnel(sock, t, h, rest, false));
    }
    if (why) return void sock.end(`HTTP/1.1 ${why.status} ${why.text}\r\n${Object.entries(why.headers).map(([k, v]) => `${k}: ${v}\r\n`).join('')}\r\n`);
    const up = connect(port, host, () => {
      sock.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      up.write(head);
      up.pipe(sock);
      sock.pipe(up);
    });
    up.on('error', () => sock.destroy());
    sock.on('error', () => up.destroy());
  }

  /** Whose request is this, and may it go there? null when it may. */
  private refuse(headers: IncomingMessage['headers'], host: string): { status: number; text: string; headers: Record<string, string> } | null {
    const given = /^Basic (.+)$/i.exec(String(headers['proxy-authorization'] ?? ''))?.[1];
    const [id, secret] = given ? Buffer.from(given, 'base64').toString().split(':') : [];
    const s = id ? this.sessions.get(id) : undefined;
    const right = s && secret && Buffer.byteLength(secret) === s.secret.length && timingSafeEqual(Buffer.from(secret), s.secret);
    if (!s || !right) return { status: 407, text: 'Proxy Authentication Required', headers: { 'Proxy-Authenticate': 'Basic realm="drydock"' } };
    const name = host.toLowerCase();
    if (!name || !s.domains().some((p) => hostMatches(name, p.toLowerCase()))) {
      s.denied(name);
      return { status: 403, text: 'Forbidden', headers: {} };
    }
    return null;
  }

  /** A session's way out: the proxy's address with its own name and password, for HTTPS_PROXY and the like. */
  open(id: string, domains: () => string[], denied: (host: string) => void): string {
    const secret = randomBytes(18).toString('hex');
    this.sessions.set(id, { secret: Buffer.from(secret), domains, denied });
    return `http://${id}:${secret}@127.0.0.1:${this.port}`;
  }

  close(id: string): void {
    this.sessions.delete(id);
  }
}

/** The next CONNECT on a kept connection: its target, headers and what came after them; a client that sends none in 10 s, or garbage, is dropped. */
function nextConnect(sock: Socket, already: Buffer, then: (target: string, headers: IncomingMessage['headers'], rest: Buffer) => void): void {
  let got = already;
  const timer = setTimeout(() => sock.destroy(), 10_000);
  const read = (d: Buffer) => {
    got = Buffer.concat([got, d]);
    const end = got.indexOf('\r\n\r\n');
    if (end < 0) return void (got.length > 16_384 && (clearTimeout(timer), sock.destroy()));
    sock.off('data', read);
    clearTimeout(timer);
    const [line, ...rest] = got.subarray(0, end).toString('latin1').split('\r\n');
    const m = /^CONNECT (\S+) HTTP\/1\.[01]$/.exec(line);
    if (!m) return void sock.destroy();
    const headers: IncomingMessage['headers'] = {};
    for (const h of rest) {
      const i = h.indexOf(':');
      if (i > 0) headers[h.slice(0, i).trim().toLowerCase()] = h.slice(i + 1).trim();
    }
    then(m[1], headers, got.subarray(end + 4));
  };
  sock.on('data', read);
  if (already.length) read(Buffer.alloc(0));
}

/** host:port of a CONNECT, with [::1]:443 too. */
function splitHost(target: string): [string, number] {
  const i = target.lastIndexOf(':');
  const host = (i < 0 ? target : target.slice(0, i)).replace(/^\[|\]$/g, '');
  return [host, i < 0 ? 443 : Number(target.slice(i + 1)) || 443];
}
