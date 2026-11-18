// Presence: proof that the user is at the keyboard, by a passkey (WebAuthn:
// Touch ID, Face ID, Windows Hello, a security key, or a passkey in a
// password manager), checked here (docs/deploy-plan.md 11.3 L4). A protected
// action needs a fresh one: a script holding the user's token can't make it.
//
// The shell (a real origin; packages' frames have none) runs the browser's
// side and sends what it got. A passkey works on localhost or https: browsers
// refuse one on a bare IP address such as 127.0.0.1.
import { createHash, randomBytes, verify } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

export class PresenceError extends Error {}

interface Credential {
  id: string;
  name: string;
  /** the public key, as a JWK */
  key: Record<string, string>;
  rpId: string;
  counter: number;
  createdAt: string;
}

const CHALLENGE_MS = 2 * 60_000;
/** how long a presence lasts once proven, for one action */
export const PRESENCE_MS = 5 * 60_000;

const b64url = (b: Buffer) => b.toString('base64url');
const sha256 = (b: Buffer | string) => createHash('sha256').update(b).digest();

/** A small CBOR reader: what WebAuthn's attestation objects and public keys hold. */
export function cbor(buf: Buffer): any {
  let i = 0;
  const read = (): any => {
    const head = buf[i++];
    const major = head >> 5;
    let n = head & 31;
    if (n === 24) n = buf[i++];
    else if (n === 25) (n = buf.readUInt16BE(i)), (i += 2);
    else if (n === 26) (n = buf.readUInt32BE(i)), (i += 4);
    else if (n === 27) (n = Number(buf.readBigUInt64BE(i))), (i += 8);
    else if (n > 27) throw new PresenceError('CBOR with indefinite lengths is not read here');
    switch (major) {
      case 0:
        return n;
      case 1:
        return -1 - n;
      case 2:
        return buf.subarray(i, (i += n));
      case 3:
        return buf.subarray(i, (i += n)).toString('utf8');
      case 4:
        return Array.from({ length: n }, read);
      case 5: {
        const m = new Map<any, any>();
        for (let k = 0; k < n; k++) m.set(read(), read());
        return m;
      }
      case 7:
        return n === 20 ? false : n === 21 ? true : null;
      default:
        throw new PresenceError(`CBOR major type ${major} is not read here`);
    }
  };
  return read();
}

/** A COSE public key (EC2 P-256 or RSA) as a JWK. */
function jwkOf(cose: Map<number, any>): Record<string, string> {
  const kty = cose.get(1);
  if (kty === 2 && cose.get(-1) === 1) return { kty: 'EC', crv: 'P-256', x: b64url(cose.get(-2)), y: b64url(cose.get(-3)) };
  if (kty === 3) return { kty: 'RSA', n: b64url(cose.get(-1)), e: b64url(cose.get(-2)) };
  throw new PresenceError('this passkey uses a kind of key Drydock does not check (it takes P-256 and RSA)');
}

/** Authenticator data: the hash of the site it is for, flags, a counter, and on registration the credential. */
function authData(b: Buffer) {
  const flags = b[32];
  const out: { rpIdHash: Buffer; up: boolean; uv: boolean; counter: number; credentialId?: Buffer; key?: Map<number, any> } = { rpIdHash: b.subarray(0, 32), up: Boolean(flags & 1), uv: Boolean(flags & 4), counter: b.readUInt32BE(33) };
  if (flags & 64) {
    const len = b.readUInt16BE(53);
    out.credentialId = b.subarray(55, 55 + len);
    out.key = cbor(b.subarray(55 + len));
  }
  return out;
}

export class Presence {
  private challenges = new Map<string, { kind: 'create' | 'get'; rpId: string; origin: string; until: number }>();
  private proofs = new Map<string, number>();

  /** `origins`: where Drydock's own app is (the shell asks from there). */
  constructor(
    private file: string,
    private origins: () => Set<string>,
  ) {}

  private load(): Credential[] {
    try {
      return existsSync(this.file) ? JSON.parse(readFileSync(this.file, 'utf8')) : [];
    } catch {
      return [];
    }
  }

  private save(list: Credential[]): void {
    mkdirSync(dirname(this.file), { recursive: true });
    writeFileSync(this.file, JSON.stringify(list, null, 2) + '\n', { mode: 0o600 });
  }

  list(): { id: string; name: string; createdAt: string; rpId: string }[] {
    return this.load().map(({ id, name, createdAt, rpId }) => ({ id, name, createdAt, rpId }));
  }

  /** Whether any passkey is set up: until then, protected actions fall back to the name typed. */
  get setUp(): boolean {
    return this.load().length > 0;
  }

  remove(id: string): boolean {
    const list = this.load();
    const next = list.filter((c) => c.id !== id);
    this.save(next);
    return next.length < list.length;
  }

  private challenge(kind: 'create' | 'get', origin: string): { challenge: string; rpId: string } {
    if (!this.origins().has(origin)) throw new PresenceError('passkeys are asked for from Drydock’s own app only');
    const rpId = new URL(origin).hostname;
    if (/^[\d.]+$|^\[/.test(rpId)) throw new PresenceError(`browsers don't allow passkeys on ${rpId}: open Drydock at http://localhost:${new URL(origin).port}/ instead`);
    const challenge = b64url(randomBytes(32));
    this.challenges.set(challenge, { kind, rpId, origin, until: Date.now() + CHALLENGE_MS });
    return { challenge, rpId };
  }

  /** The first half of adding a passkey: what the browser's navigator.credentials.create needs. */
  registerBegin(origin: string) {
    const { challenge, rpId } = this.challenge('create', origin);
    return { challenge, rp: { id: rpId, name: 'Drydock' }, user: { id: b64url(Buffer.from('drydock-user')), name: 'you', displayName: 'You' }, pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }], authenticatorSelection: { userVerification: 'required', residentKey: 'preferred' }, excludeCredentials: this.load().filter((c) => c.rpId === rpId).map((c) => ({ type: 'public-key', id: c.id })), timeout: CHALLENGE_MS };
  }

  private clientData(json: string, kind: 'create' | 'get') {
    const data = JSON.parse(Buffer.from(json, 'base64url').toString('utf8'));
    const c = this.challenges.get(data.challenge);
    this.challenges.delete(data.challenge);
    if (!c || c.until < Date.now() || c.kind !== kind || data.type !== `webauthn.${kind}`) throw new PresenceError('that passkey answer is not for a question Drydock asked, or it came too late');
    if (data.origin !== c.origin) throw new PresenceError('that passkey answer came from another site');
    return c;
  }

  registerFinish(input: { clientDataJSON: string; attestationObject: string; name: string }): { id: string } {
    const c = this.clientData(input.clientDataJSON, 'create');
    const att = cbor(Buffer.from(input.attestationObject, 'base64url')) as Map<string, any>;
    const ad = authData(att.get('authData'));
    if (!ad.rpIdHash.equals(sha256(c.rpId))) throw new PresenceError('that passkey is for another site');
    if (!ad.up || !ad.uv) throw new PresenceError('the passkey must check it is you (Touch ID, Face ID, a PIN)');
    if (!ad.credentialId || !ad.key) throw new PresenceError('the answer holds no passkey');
    const cred: Credential = { id: b64url(ad.credentialId), name: input.name.slice(0, 80) || 'Passkey', key: jwkOf(ad.key), rpId: c.rpId, counter: ad.counter, createdAt: new Date().toISOString() };
    this.save([...this.load().filter((x) => x.id !== cred.id), cred]);
    return { id: cred.id };
  }

  /** The first half of a presence check: what navigator.credentials.get needs. */
  verifyBegin(origin: string) {
    const { challenge, rpId } = this.challenge('get', origin);
    const allow = this.load().filter((c) => c.rpId === rpId);
    if (!allow.length) throw new PresenceError(this.setUp ? `your passkey is for ${this.load()[0].rpId}: open Drydock there` : 'no passkey is set up');
    return { challenge, rpId, allowCredentials: allow.map((c) => ({ type: 'public-key', id: c.id })), userVerification: 'required', timeout: CHALLENGE_MS };
  }

  /** The browser's answer: when it checks out, a presence token for one protected action in the next five minutes. */
  verifyFinish(input: { id: string; clientDataJSON: string; authenticatorData: string; signature: string }): { token: string; until: string } {
    const list = this.load();
    const cred = list.find((x) => x.id === input.id);
    if (!cred) throw new PresenceError('that passkey is not one set up here');
    const c = this.clientData(input.clientDataJSON, 'get');
    const raw = Buffer.from(input.authenticatorData, 'base64url');
    const ad = authData(raw);
    if (!ad.rpIdHash.equals(sha256(c.rpId)) || c.rpId !== cred.rpId) throw new PresenceError('that passkey is for another site');
    if (!ad.up || !ad.uv) throw new PresenceError('the passkey must check it is you (Touch ID, Face ID, a PIN)');
    const signed = Buffer.concat([raw, sha256(Buffer.from(input.clientDataJSON, 'base64url'))]);
    const ok = verify('sha256', signed, { key: cred.key, format: 'jwk' } as any, Buffer.from(input.signature, 'base64url'));
    if (!ok) throw new PresenceError('the passkey’s signature does not check out');
    // a counter that goes backwards is a copied key
    if (ad.counter !== 0 && ad.counter <= cred.counter) throw new PresenceError('this passkey’s counter went backwards: it may have been copied');
    cred.counter = ad.counter;
    this.save(list);
    const token = b64url(randomBytes(24));
    const until = Date.now() + PRESENCE_MS;
    this.proofs.set(token, until);
    return { token, until: new Date(until).toISOString() };
  }

  /** Use a presence token: true once, within its five minutes. */
  consume(token: string | undefined): boolean {
    if (!token) return false;
    const until = this.proofs.get(token);
    this.proofs.delete(token);
    return Boolean(until && until > Date.now());
  }
}
