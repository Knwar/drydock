// Passkeys for protected actions (docs/deploy-plan.md 11.3 L4): the browser's
// half of WebAuthn. The daemon makes the questions and checks the answers;
// packages' frames have no origin of their own, so the shell asks for them.
import { api } from './api';

const b64d = (s: string) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
const b64e = (b: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

/** Prove the user is here: a presence token for one protected action, or null when no passkey is set up. */
export async function provePresence(): Promise<string | null> {
  if (!(await api.call('presence.list')).length) return null;
  const o: any = await api.call('presence.verifyBegin', { origin: location.origin });
  const cred = (await navigator.credentials.get({
    publicKey: { challenge: b64d(o.challenge), rpId: o.rpId, allowCredentials: o.allowCredentials.map((c: any) => ({ type: 'public-key', id: b64d(c.id) })), userVerification: 'required', timeout: o.timeout },
  })) as PublicKeyCredential | null;
  if (!cred) throw new Error('no passkey was used');
  const r = cred.response as AuthenticatorAssertionResponse;
  const { token } = await api.call('presence.verifyFinish', { id: b64e(cred.rawId), clientDataJSON: b64e(r.clientDataJSON), authenticatorData: b64e(r.authenticatorData), signature: b64e(r.signature) });
  return token;
}

/** Add a passkey (Touch ID, Face ID, a security key, or one kept by a password manager). */
export async function addPasskey(name: string): Promise<void> {
  const o: any = await api.call('presence.registerBegin', { origin: location.origin });
  const cred = (await navigator.credentials.create({
    publicKey: { ...o, challenge: b64d(o.challenge), user: { ...o.user, id: b64d(o.user.id) }, excludeCredentials: o.excludeCredentials.map((c: any) => ({ type: 'public-key', id: b64d(c.id) })) },
  })) as PublicKeyCredential | null;
  if (!cred) throw new Error('no passkey was made');
  const r = cred.response as AuthenticatorAttestationResponse;
  await api.call('presence.registerFinish', { clientDataJSON: b64e(r.clientDataJSON), attestationObject: b64e(r.attestationObject), name });
}
