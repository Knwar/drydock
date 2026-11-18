import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';
import { looksLikeKey } from './keys';

describe('keys pasted into a chat', () => {
  it('knows the shapes of keys', () => {
    assert.equal(looksLikeKey('use AKIAIOSFODNN7EXAMPLE for it'), 'an AWS access key');
    assert.equal(looksLikeKey(`dop_v1_${'a'.repeat(64)}`), 'a DigitalOcean token');
    assert.equal(looksLikeKey('-----BEGIN OPENSSH PRIVATE KEY-----\nb3Bl'), 'a private key');
    assert.equal(looksLikeKey('{"type": "service_account", "project_id": "p", "private_key": "x"}'), 'a Google service account key');
    assert.equal(looksLikeKey(`sk-ant-api03-${'x'.repeat(30)}`), 'an API key');
  });
  it('leaves ordinary messages alone', () => {
    assert.equal(looksLikeKey('deploy staging when the map page is done; the key is in Bitwarden'), null);
    assert.equal(looksLikeKey('see commit 7f3e10a1b9c2 and AKIA as a word'), null);
  });
});
