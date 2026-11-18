// Previews: an app a package runs in a workspace, shown at
// http://<workspace>.localhost:<daemon port>/. The daemon passes requests and
// WebSockets (hot reload) through to the app's loopback port as they are.
//
// A preview host is another origin than Drydock's own app: its pages get no
// session cookie (that is host-only, on localhost) and the request gate
// refuses their requests to the API. Proxied requests never reach the API.
import { request, type IncomingMessage, type ServerResponse } from 'node:http';
import { connect } from 'node:net';
import type { Duplex } from 'node:stream';
import { hostName } from './request-gate.js';

interface Preview {
  workspace: string;
  pkg: string;
  port: number;
  label: string;
}

/** A host label from a workspace's name: lower case letters, digits and dashes. */
export const labelOf = (name: string) =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/, '') || 'workspace';

export class PreviewError extends Error {}

export class Previews {
  private byLabel = new Map<string, Preview>();

  /** `ports`: the daemon's own (where previews are served) and the dev UI's, neither of which is an app. */
  constructor(
    private ports: () => { daemon: number; web?: number },
    private log: (msg: string, data?: object) => void = () => {},
  ) {}

  private ofWorkspace(workspace: string): Preview | null {
    for (const p of this.byLabel.values()) if (p.workspace === workspace) return p;
    return null;
  }

  /** Show `port` for a workspace; it keeps its label if it had one. Returns where it is. */
  set(pkg: string, workspace: string, name: string, port: number): { host: string; url: string } {
    const { daemon, web } = this.ports();
    if (port === daemon || port === web) throw new PreviewError(`port ${port} is Drydock's own`);
    const had = this.ofWorkspace(workspace);
    let label = had?.label;
    if (!label) {
      const base = labelOf(name);
      label = base;
      for (let n = 2; this.byLabel.has(label); n++) label = `${base}-${n}`;
    }
    this.byLabel.set(label, { workspace, pkg, port, label });
    this.log('preview set', { workspace, package: pkg, port, label });
    return { host: `${label}.localhost`, url: `http://${label}.localhost:${daemon}/` };
  }

  remove(pkg: string, workspace: string): boolean {
    const p = this.ofWorkspace(workspace);
    if (!p || p.pkg !== pkg) return false;
    this.byLabel.delete(p.label);
    return true;
  }

  /** The preview a request's Host names, or null when it is not a preview host. */
  target(host: string | undefined): Preview | null {
    const name = host ? hostName(host) : '';
    if (!name.endsWith('.localhost')) return null;
    return this.byLabel.get(name.slice(0, -'.localhost'.length)) ?? null;
  }

  /** Whether a Host header is under .localhost at all (a preview that isn't there gets a 404 page, not the API). */
  isPreviewHost(host: string | undefined): boolean {
    return Boolean(host && hostName(host).endsWith('.localhost'));
  }

  proxy(p: Preview, req: IncomingMessage, res: ServerResponse): void {
    const headers = { ...req.headers, 'x-forwarded-host': req.headers.host ?? '', 'x-forwarded-proto': 'http', 'x-forwarded-for': req.socket.remoteAddress ?? '' };
    const up = request({ host: '127.0.0.1', port: p.port, method: req.method, path: req.url, headers }, (r) => {
      res.writeHead(r.statusCode ?? 502, r.headers);
      r.pipe(res);
    });
    up.on('error', () => {
      if (res.headersSent) return void res.destroy();
      res.writeHead(502, { 'content-type': 'text/plain; charset=utf-8' }).end(`Nothing answers on port ${p.port} for this preview yet.`);
    });
    req.pipe(up);
  }

  /** A WebSocket (or any upgrade): the handshake goes through as it came, then bytes both ways. */
  upgrade(p: Preview, req: IncomingMessage, socket: Duplex, head: Buffer): void {
    const up = connect(p.port, '127.0.0.1', () => {
      const lines = [`${req.method} ${req.url} HTTP/1.1`];
      for (let i = 0; i < req.rawHeaders.length; i += 2) lines.push(`${req.rawHeaders[i]}: ${req.rawHeaders[i + 1]}`);
      up.write(lines.join('\r\n') + '\r\n\r\n');
      if (head.length) up.write(head);
      up.pipe(socket);
      socket.pipe(up);
    });
    up.on('error', () => socket.end('HTTP/1.1 502 Bad Gateway\r\n\r\n'));
    socket.on('error', () => up.destroy());
    socket.on('close', () => up.destroy());
    up.on('close', () => socket.destroy());
  }
}
