// The model gate (docs/agent-safety-plan.md, "Claude Code's sign-in for
// agents"): how a sandboxed Claude Code reaches Anthropic without holding the
// token it signs in with. The user's `claude setup-token` token is kept in
// Drydock's secrets. A session gets a placeholder of its own as
// CLAUDE_CODE_OAUTH_TOKEN and this gate's address as ANTHROPIC_BASE_URL; Claude
// Code sends the placeholder as its bearer token, and the gate swaps in the real
// one on the way to Anthropic. The agent never sees the token, so it cannot
// print it, write it down or send it anywhere. A placeholder is good only while
// its session runs, and only here.
// Plain http on this machine (the sandbox may reach localhost); https from here on.
import { randomBytes } from 'node:crypto';
import { createServer, request as httpRequest, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { request as httpsRequest } from 'node:https';

/** Where Anthropic's API is (DRYDOCK_ANTHROPIC_URL points tests at a stand-in). */
export const anthropicBase = (env: NodeJS.ProcessEnv) => (env.DRYDOCK_ANTHROPIC_URL ?? 'https://api.anthropic.com').replace(/\/+$/, '');

/** The secret the Claude token is kept under. */
export const CLAUDE_TOKEN = 'agent-token:claude';

/** A `claude setup-token` token: an OAuth token, never an API key (that is a provider). */
export function checkClaudeToken(token: string): string | null {
  if (/^sk-ant-api/.test(token)) return 'that is an Anthropic API key: add it as a provider (Settings › Providers and secrets) instead';
  if (!/^sk-ant-oat\d{2}-[A-Za-z0-9_-]{20,}$/.test(token)) return 'that is not a token from claude setup-token (it starts sk-ant-oat)';
  return null;
}

// what never goes on to Anthropic: the placeholder, and whatever a proxy in between added
const DROP = new Set(['authorization', 'x-api-key', 'host', 'connection', 'proxy-authorization', 'proxy-connection', 'keep-alive', 'transfer-encoding', 'upgrade']);

export class ModelGate {
  private server: Server | null = null;
  private port = 0;
  /** placeholder → the token, read from the secrets when a request goes out */
  private sessions = new Map<string, () => string | null>();

  constructor(private upstream: () => string) {}

  async start(): Promise<void> {
    if (this.server) return;
    const server = createServer((req, res) => {
      // a client or Anthropic hanging up must not take Drydock down with it
      req.on('error', () => res.destroy());
      res.on('error', () => req.destroy());
      this.pass(req, res);
    });
    server.on('clientError', (_e, sock) => sock.destroy());
    await new Promise<void>((done, fail) => server.once('error', fail).listen(0, '127.0.0.1', done));
    this.port = (server.address() as { port: number }).port;
    this.server = server;
  }

  stop(): void {
    this.server?.close();
    this.server?.closeAllConnections();
    this.server = null;
    this.sessions.clear();
  }

  /** A placeholder of its own and the address to send it to; close() ends it. */
  open(token: () => string | null): { placeholder: string; base: string; close: () => void } {
    if (!this.server) throw new Error('the model gate is not running');
    const placeholder = `drydock-gate-${randomBytes(24).toString('hex')}`;
    this.sessions.set(placeholder, token);
    return { placeholder, base: `http://127.0.0.1:${this.port}`, close: () => void this.sessions.delete(placeholder) };
  }

  private pass(req: IncomingMessage, res: ServerResponse): void {
    const say = (status: number, message: string): void => void res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify({ type: 'error', error: { type: status === 401 ? 'authentication_error' : 'not_found_error', message } }));
    // the API itself, and nothing else of Anthropic's
    if (!(req.url ?? '').startsWith('/v1/')) return say(404, 'Drydock’s model gate passes on /v1/ only');
    const given = /^Bearer (.+)$/i.exec(String(req.headers.authorization ?? ''))?.[1] ?? String(req.headers['x-api-key'] ?? '');
    const lookup = given ? this.sessions.get(given) : undefined;
    if (!lookup) return say(401, 'not a placeholder Drydock gave out, or its session is over');
    const token = lookup();
    if (!token) return say(401, 'Claude Code is not signed in for agents any more (Settings › Providers and secrets)');

    const headers: Record<string, string | string[]> = {};
    for (const [k, v] of Object.entries(req.headers)) if (v !== undefined && !DROP.has(k)) headers[k] = v;
    headers.authorization = `Bearer ${token}`;
    const target = new URL(this.upstream() + req.url);
    const send = target.protocol === 'https:' ? httpsRequest : httpRequest;
    const up = send(target, { method: req.method, headers }, (r) => {
      res.writeHead(r.statusCode ?? 502, r.headers);
      r.pipe(res);
    });
    up.on('error', () => (res.headersSent ? res.destroy() : say(502, 'could not reach Anthropic')));
    req.pipe(up);
    res.on('close', () => up.destroy());
  }
}
