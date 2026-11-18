// Requests with a key, without handing it over (docs/deploy-plan.md 11.3 L2):
// a package asks for a request, names its keys as {{secret:<name>}} or an
// auth to apply (AWS signing, a Google service account), and the daemon
// fills them in, sends it, and shows the response with every value used as
// ••••. Only to the domains its manifest lists (capabilities.domains), and
// over https (plain http only to this machine).
import { createHash, createHmac, createSign, randomBytes } from 'node:crypto';
import { redact, redactions } from './processes.js';

export class NetError extends Error {
  constructor(
    readonly kind: 'forbidden' | 'invalid' | 'failed',
    message: string,
  ) {
    super(message);
  }
}

export interface NetRequest {
  method: string;
  url: string;
  headers: Record<string, string>;
  body?: string;
  auth?: { kind: 'aws4'; accessKey: string; secretKey: string; sessionToken?: string; region: string; service: string } | { kind: 'google'; key: string; scopes: string[] };
  timeoutMs: number;
  /** values in the answer (JSON Pointers) kept as short-lived secrets the package uses but never sees (a registry login) */
  capture?: Record<string, string>;
  /** secrets to show as •••• in the answer though the request doesn't use them (an app's logs) */
  redact?: string[];
}

/** {{secret:<name>}}; |base64 for an API that wants the value base64-encoded, |json inside a JSON string (escaped) */
export const SECRET_REF = /\{\{secret:([A-Za-z0-9][A-Za-z0-9_.:-]*)(\|base64|\|json)?\}\}/g;

/** A value at a JSON Pointer (RFC 6901) in an object, or undefined. */
export function pointer(obj: unknown, ptr: string): unknown {
  if (ptr === '') return obj;
  let cur: any = obj;
  for (const raw of ptr.split('/').slice(1)) {
    const key = raw.replace(/~1/g, '/').replace(/~0/g, '~');
    if (cur === null || typeof cur !== 'object' || !(key in cur)) return undefined;
    cur = cur[key];
  }
  return cur;
}
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);

/** Does a host match a domain pattern: exact, or *.suffix for any name under it? */
export const hostMatches = (host: string, pattern: string) => (pattern.startsWith('*.') ? host.endsWith(pattern.slice(1)) && host.length > pattern.length - 1 : host === pattern);

const sha256 = (s: string | Buffer) => createHash('sha256').update(s).digest('hex');
const hmac = (key: Buffer | string, s: string) => createHmac('sha256', key).update(s).digest();
const rfc3986 = (s: string) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

/** AWS Signature Version 4 headers for a request. */
export function aws4(r: { method: string; url: URL; headers: Record<string, string>; body: string }, k: { accessKey: string; secretKey: string; sessionToken?: string; region: string; service: string }, at = new Date()): Record<string, string> {
  const amzDate = at.toISOString().replace(/[:-]|\.\d{3}/g, '');
  const day = amzDate.slice(0, 8);
  const payload = sha256(r.body);
  // S3 wants the payload's hash as a header too; the other services don't
  const headers: Record<string, string> = { ...Object.fromEntries(Object.entries(r.headers).map(([h, v]) => [h.toLowerCase(), v.trim()])), host: r.url.host, 'x-amz-date': amzDate, ...(k.service === 's3' ? { 'x-amz-content-sha256': payload } : {}) };
  if (k.sessionToken) headers['x-amz-security-token'] = k.sessionToken;
  const names = Object.keys(headers).sort();
  const path = r.url.pathname.split('/').map((seg) => rfc3986(decodeURIComponent(seg))).join('/') || '/';
  const query = [...r.url.searchParams.entries()].map(([a, b]) => [rfc3986(a), rfc3986(b)]).sort(([a, x], [b, y]) => (a === b ? (x < y ? -1 : 1) : a < b ? -1 : 1)).map(([a, b]) => `${a}=${b}`).join('&');
  const canonical = [r.method.toUpperCase(), path, query, names.map((n) => `${n}:${headers[n]}\n`).join(''), names.join(';'), payload].join('\n');
  const scope = `${day}/${k.region}/${k.service}/aws4_request`;
  const toSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha256(canonical)].join('\n');
  const key = hmac(hmac(hmac(hmac(`AWS4${k.secretKey}`, day), k.region), k.service), 'aws4_request');
  const signature = createHmac('sha256', key).update(toSign).digest('hex');
  const out = { ...headers, authorization: `AWS4-HMAC-SHA256 Credential=${k.accessKey}/${scope}, SignedHeaders=${names.join(';')}, Signature=${signature}` };
  delete (out as Record<string, string>).host;
  return out;
}

const b64url = (b: Buffer | string) => Buffer.from(b).toString('base64url');

export interface NetDeps {
  /** a secret's value when `pkg` may use it (null when it may not; undefined when it isn't set) */
  secret(pkg: string, name: string): Promise<string | null | undefined>;
  /** the domains `pkg` may send keys to */
  domains(pkg: string): string[];
  fetch?: typeof fetch;
}

/** The broker: fills in keys, checks where they go, and redacts the answer. */
export class Net {
  /** Google access tokens minted from service account keys: key name + scopes → token */
  private tokens = new Map<string, { token: string; until: number }>();
  /** values captured from answers: tmp:<package>:<id> → the value, its package's only, for an hour */
  private kept = new Map<string, { pkg: string; value: string; until: number }>();

  /** A captured value, for the package that captured it. */
  captured(pkg: string, name: string): string | null | undefined {
    const k = this.kept.get(name);
    if (!k || k.until < Date.now()) return undefined;
    return k.pkg === pkg ? k.value : null;
  }

  /** A Google access token for a key's service account (cloud-platform), minted here. */
  async googleToken(pkg: string, keyName: string): Promise<string> {
    return this.google(pkg, keyName, ['https://www.googleapis.com/auth/cloud-platform'], []);
  }

  constructor(private d: NetDeps) {}

  private allowed(pkg: string, url: URL): void {
    if (url.protocol !== 'https:' && !(url.protocol === 'http:' && LOOPBACK.has(url.hostname))) throw new NetError('forbidden', 'requests go over https (plain http only to this machine)');
    const host = url.hostname.toLowerCase();
    if (!this.d.domains(pkg).some((p) => hostMatches(host, p.toLowerCase()))) throw new NetError('forbidden', `${host} is not one of the domains ${pkg} lists (capabilities.domains)`);
  }

  private async value(pkg: string, name: string, used: string[]): Promise<string> {
    const v = await this.d.secret(pkg, name);
    if (v === null) throw new NetError('forbidden', `${name} is not in a secret space of ${pkg}'s`);
    if (v === undefined) throw new NetError('invalid', `the secret ${name} is not set`);
    used.push(v);
    return v;
  }

  private async fill(pkg: string, text: string, used: string[]): Promise<string> {
    let out = text;
    for (const [whole, n, filter] of [...text.matchAll(SECRET_REF)]) {
      const v = await this.value(pkg, n, used);
      const put = filter === '|base64' ? Buffer.from(v).toString('base64') : filter === '|json' ? JSON.stringify(v).slice(1, -1) : v;
      if (put !== v) used.push(put);
      out = out.split(whole).join(put);
    }
    return out;
  }

  /** A Google access token for a service account key (a secret holding its JSON), minted here and kept until it nearly expires. */
  private async google(pkg: string, keyName: string, scopes: string[], used: string[]): Promise<string> {
    const cacheKey = `${keyName} ${scopes.join(' ')}`;
    const had = this.tokens.get(cacheKey);
    if (had && had.until > Date.now()) {
      used.push(had.token);
      return had.token;
    }
    const raw = await this.value(pkg, keyName, used);
    let key: { client_email: string; private_key: string; token_uri?: string };
    try {
      key = JSON.parse(raw);
    } catch {
      throw new NetError('invalid', `${keyName} is not a service account key (JSON)`);
    }
    const aud = key.token_uri ?? 'https://oauth2.googleapis.com/token';
    this.allowed(pkg, new URL(aud));
    const now = Math.floor(Date.now() / 1000);
    const unsigned = `${b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }))}.${b64url(JSON.stringify({ iss: key.client_email, scope: scopes.join(' '), aud, iat: now, exp: now + 3600 }))}`;
    const signature = createSign('RSA-SHA256').update(unsigned).sign(key.private_key);
    const res = await (this.d.fetch ?? fetch)(aud, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${unsigned}.${b64url(signature)}` }).toString() });
    const body = (await res.json().catch(() => ({}))) as { access_token?: string; expires_in?: number; error_description?: string };
    if (!res.ok || !body.access_token) throw new NetError('failed', `Google refused the service account key: ${body.error_description ?? res.status}`);
    this.tokens.set(cacheKey, { token: body.access_token, until: Date.now() + Math.max(60, (body.expires_in ?? 3600) - 120) * 1000 });
    used.push(body.access_token);
    return body.access_token;
  }

  async request(pkg: string, r: NetRequest): Promise<{ status: number; headers: Record<string, string>; body: string; captured?: Record<string, string> }> {
    let url: URL;
    try {
      url = new URL(r.url);
    } catch {
      throw new NetError('invalid', 'not a URL');
    }
    // keys never go in a URL: they end up in logs and histories
    if (r.url.includes('{{secret:')) throw new NetError('invalid', 'keys go in headers or the body, never the URL');
    this.allowed(pkg, url);
    const used: string[] = [];
    const headers: Record<string, string> = {};
    for (const [k, v] of Object.entries(r.headers)) headers[k] = await this.fill(pkg, v, used);
    const body = r.body === undefined ? '' : await this.fill(pkg, r.body, used);
    if (r.auth?.kind === 'aws4') {
      const a = r.auth;
      const k = { accessKey: await this.value(pkg, a.accessKey, used), secretKey: await this.value(pkg, a.secretKey, used), ...(a.sessionToken ? { sessionToken: await this.value(pkg, a.sessionToken, used) } : {}), region: a.region, service: a.service };
      Object.assign(headers, aws4({ method: r.method, url, headers, body }, k));
    } else if (r.auth?.kind === 'google') {
      headers.authorization = `Bearer ${await this.google(pkg, r.auth.key, r.auth.scopes, used)}`;
    }
    for (const name of r.redact ?? []) {
      const v = await this.d.secret(pkg, name).catch(() => undefined);
      if (typeof v === 'string') used.push(v);
    }
    const forms = [...new Set(used.flatMap(redactions))].sort((a, b) => b.length - a.length);
    let res: Response;
    try {
      res = await (this.d.fetch ?? fetch)(url, { method: r.method, headers, ...(r.body !== undefined && !['GET', 'HEAD'].includes(r.method.toUpperCase()) ? { body } : {}), redirect: 'manual', signal: AbortSignal.timeout(r.timeoutMs) });
    } catch (e) {
      throw new NetError('failed', redact(`${url.host} did not answer: ${(e as Error).cause ? String((e as any).cause?.code ?? (e as Error).message) : (e as Error).message}`, forms));
    }
    const text = await res.text();
    // values kept for the package without it seeing them (a registry login), hidden in the answer too
    let captured: Record<string, string> | undefined;
    if (r.capture && res.ok) {
      captured = {};
      let json: unknown;
      try {
        json = JSON.parse(text);
      } catch {
        throw new NetError('failed', 'the answer is not JSON, so nothing could be kept from it');
      }
      for (const [name, ptr] of Object.entries(r.capture)) {
        const v = pointer(json, ptr);
        if (typeof v !== 'string' || !v) throw new NetError('failed', `the answer has nothing at ${ptr}`);
        const id = `tmp:${pkg}:${randomBytes(8).toString('hex')}`;
        this.kept.set(id, { pkg, value: v, until: Date.now() + 3_600_000 });
        captured[name] = id;
        forms.push(...redactions(v));
      }
      forms.sort((a, b) => b.length - a.length);
    }
    const out: Record<string, string> = {};
    res.headers.forEach((v, k) => (out[k] = redact(v, forms)));
    return { status: res.status, headers: out, body: redact(text.slice(0, 10_000_000), forms), ...(captured ? { captured } : {}) };
  }
}
