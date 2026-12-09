// The request gate: in front of every route and WebSocket, so that only
// requests that make sense reach the daemon.
//
// - Host must name this machine (localhost, 127.0.0.1, [::1]): a DNS-rebinding
//   page arrives with its own hostname. The daemon binds loopback only in v1.
// - A browser request (it carries Origin, or Sec-Fetch-Site) must come from
//   Drydock's own app: the daemon's port or the dev UI's. A page on any other
//   site, or an app an agent built (served on <slug>.localhost or another port),
//   is refused. Cross-site fetch metadata is refused, except a top-level
//   GET navigation (a link to the app from another page), which changes nothing.
// - A browser request with a body must send JSON, so a page can't slip in a
//   no-preflight text/plain "simple request".
// Local processes (the CLI, agents, the extension host) send no Origin and
// pass here; their token decides the rest (auth.ts).
//
// Remote hostnames (remote.ts; none unless the user adds one) name this
// machine through a tunnel the user runs. Such a request must not say it came
// over plain http (X-Forwarded-Proto), and the server lets it reach the API
// with a paired device's token only. A request under a loopback name that
// carries a forwarding proxy's headers came through a tunnel that rewrote the
// Host: refused, so a tunnel can never reach what loopback alone may do.

export interface GateRequest {
  method: string;
  host: string | undefined;
  origin: string | undefined;
  secFetchSite: string | undefined;
  /** Sec-Fetch-Mode: "navigate" for a top-level page load */
  secFetchMode?: string;
  contentType: string | undefined;
  /** content-length > 0, or a chunked body */
  hasBody: boolean;
  /** a WebSocket handshake */
  upgrade?: boolean;
  /** the URL's path, e.g. /pkg/plan/ui/common.js */
  path?: string;
  /** Sec-Fetch-Dest: what the page wants it for (script, style, image, font…) */
  secFetchDest?: string;
  /** X-Forwarded-Proto, from a tunnel */
  forwardedProto?: string;
  /** it carries a forwarding proxy's headers (X-Forwarded-For, Forwarded, …) */
  proxied?: boolean;
}

export interface GatePolicy {
  /** hostnames that name this machine */
  hosts: Set<string>;
  /** exact origins of Drydock's own app, e.g. http://localhost:7900 */
  origins: Set<string>;
  /** hostnames Drydock is reached at through a tunnel (also in hosts) */
  remote: Set<string>;
}

const LOOPBACK = ['localhost', '127.0.0.1', '[::1]'];

/** The hosts and app origins for a daemon on `port` (and the dev UI on `webPort`, when there is one). */
export function gatePolicy(port: number, webPort?: number, remote: string[] = []): GatePolicy {
  const hosts = new Set(LOOPBACK);
  const origins = new Set<string>();
  for (const h of hosts) for (const p of new Set([port, webPort ?? port])) origins.add(`http://${h}:${p}`);
  // a remote host may carry its tunnel's port: the Host header is matched by name, a browser's origin with the port
  const names = remote.map((h) => h.replace(/:\d+$/, ''));
  for (const n of names) hosts.add(n);
  for (const h of remote) origins.add(`https://${h}`);
  return { hosts, origins, remote: new Set(names) };
}

/** The headers a forwarding proxy or tunnel adds. */
export const PROXY_HEADERS = ['x-forwarded-for', 'x-forwarded-host', 'forwarded', 'x-real-ip', 'cf-connecting-ip', 'tailscale-user-login'];

/** Does this Host header name one of the remote hostnames? */
export const isRemote = (host: string | undefined, policy: GatePolicy) => Boolean(host && policy.remote.has(hostName(host)));

/** The hostname in a Host header ("localhost:7900" → "localhost", "[::1]:7900" → "[::1]"). */
export function hostName(host: string): string {
  const h = host.trim().toLowerCase();
  if (h.startsWith('[')) return h.slice(0, h.indexOf(']') + 1);
  return h.split(':')[0];
}

/** null when the request may go on; otherwise why it is refused. */
export function checkRequest(r: GateRequest, policy: GatePolicy): string | null {
  if (!r.host || !policy.hosts.has(hostName(r.host))) return 'unknown host';
  if (policy.remote.has(hostName(r.host))) {
    // the tunnel ends HTTPS; one that says it came over plain http is refused
    if (r.forwardedProto !== undefined && r.forwardedProto.split(',')[0].trim().toLowerCase() !== 'https') return 'remote access is over https only';
  } else if (r.proxied) return 'came through a proxy under this machine’s own name: add the name it is reached at in Settings › Phones and remote access';
  const browser = Boolean(r.origin) || Boolean(r.secFetchSite);
  if (!browser) return null;
  // opening the app from a link elsewhere is a plain page load: it changes nothing and reads nothing back to the other site
  if (r.secFetchSite === 'cross-site' && r.method === 'GET' && r.secFetchMode === 'navigate' && !r.upgrade) return null;
  // a package's sandboxed page has an opaque origin, so what it loads from its own ui/ folder (its script, styles, images, fonts) arrives cross-site; those are static files and read nothing back
  if (r.secFetchSite === 'cross-site' && r.method === 'GET' && !r.upgrade && /^\/pkg\/[a-z][a-z0-9-]*\/ui\//.test(r.path ?? '') && ['script', 'style', 'image', 'font'].includes(r.secFetchDest ?? '')) return null;
  if (r.secFetchSite === 'cross-site') return 'cross-site request';
  if (r.origin !== undefined && !policy.origins.has(r.origin.toLowerCase())) return 'request from another site';
  // same-origin page loads and navigations carry no Origin; anything that changes state needs one
  const write = !['GET', 'HEAD', 'OPTIONS'].includes(r.method);
  if ((write || r.upgrade) && !r.origin) return 'missing origin';
  if (write && r.hasBody && !/^application\/json\b/i.test(r.contentType ?? '')) return 'body must be JSON';
  return null;
}
