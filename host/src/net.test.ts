// The request broker's signing: AWS Signature Version 4 against AWS's own
// example, and a Google service account's token minted from its key.
import { strict as assert } from 'node:assert';
import { generateKeyPairSync, verify } from 'node:crypto';
import { describe, it } from 'node:test';
import { aws4, hostMatches, Net } from './net.js';

describe('net', () => {
  it('signs as AWS’s documented example does (IAM ListUsers, 2015-08-30)', () => {
    const h = aws4(
      { method: 'GET', url: new URL('https://iam.amazonaws.com/?Action=ListUsers&Version=2010-05-08'), headers: { 'content-type': 'application/x-www-form-urlencoded; charset=utf-8' }, body: '' },
      { accessKey: 'AKIDEXAMPLE', secretKey: 'wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY', region: 'us-east-1', service: 'iam' },
      new Date('2015-08-30T12:36:00Z'),
    );
    assert.equal(h.authorization, 'AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE/20150830/us-east-1/iam/aws4_request, SignedHeaders=content-type;host;x-amz-date, Signature=5d672d79c15b13162d9279b0855cfba6789a8edb4c82c400e06b5924a6f2b5d7');
    assert.equal(h['x-amz-date'], '20150830T123600Z');
  });

  it('matches domains: exact, or any name under *.', () => {
    assert.ok(hostMatches('apprunner.eu-west-2.amazonaws.com', '*.amazonaws.com'));
    assert.ok(!hostMatches('amazonaws.com.evil.example', '*.amazonaws.com'));
    assert.ok(!hostMatches('evilamazonaws.com', '*.amazonaws.com'));
    assert.ok(hostMatches('api.digitalocean.com', 'api.digitalocean.com'));
  });

  it('mints a Google token from a service account key, keeps it, and never shows it', async () => {
    const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const key = JSON.stringify({ client_email: 'drydock@proj.iam.gserviceaccount.com', private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }), token_uri: 'https://oauth2.googleapis.com/token' });
    let mints = 0;
    const fake = (async (url: any, init: any) => {
      if (String(url) === 'https://oauth2.googleapis.com/token') {
        mints++;
        const jwt = new URLSearchParams(init.body).get('assertion')!;
        const [h, c, s] = jwt.split('.');
        assert.ok(verify('RSA-SHA256', Buffer.from(`${h}.${c}`), publicKey, Buffer.from(s, 'base64url')), 'signed with the key');
        assert.equal(JSON.parse(Buffer.from(c, 'base64url').toString()).scope, 'https://www.googleapis.com/auth/cloud-platform');
        return new Response(JSON.stringify({ access_token: 'ya29.minted-token', expires_in: 3600 }));
      }
      return new Response(JSON.stringify({ auth: init.headers.authorization }));
    }) as typeof fetch;
    const net = new Net({ secret: async (_p, n) => (n === 'deploy:conn:g:key' ? key : undefined), domains: () => ['*.googleapis.com'], fetch: fake });
    const req = { method: 'GET', url: 'https://run.googleapis.com/v2/projects/p/locations/europe-west2/services', headers: {}, auth: { kind: 'google' as const, key: 'deploy:conn:g:key', scopes: ['https://www.googleapis.com/auth/cloud-platform'] }, timeoutMs: 5000 };
    const r = await net.request('deploy-gcp', req);
    assert.equal(r.body, JSON.stringify({ auth: 'Bearer ••••' }));
    await net.request('deploy-gcp', req);
    assert.equal(mints, 1, 'the token is kept until it nearly expires');
  });
});
