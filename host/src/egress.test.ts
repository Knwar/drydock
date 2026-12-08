// The agents' proxy: a client that hangs up mid-answer (a refused one often
// does: npm's postinstall downloads, a browser) must not take Drydock down.
import { strict as assert } from 'node:assert';
import { connect } from 'node:net';
import { describe, it } from 'node:test';
import { Egress } from './egress.js';

/** Send a CONNECT through the proxy and reset the connection at once, without waiting for the answer. */
function rudely(proxy: URL, host: string): Promise<void> {
  return new Promise((done) => {
    const auth = Buffer.from(`${decodeURIComponent(proxy.username)}:${decodeURIComponent(proxy.password)}`).toString('base64');
    const s = connect(Number(proxy.port), proxy.hostname, () => {
      s.write(`CONNECT ${host}:443 HTTP/1.1\r\nHost: ${host}:443\r\nProxy-Authorization: Basic ${auth}\r\n\r\n`);
      setImmediate(() => s.resetAndDestroy());
    });
    s.on('error', () => {});
    s.on('close', () => done());
  });
}

describe('the egress proxy', () => {
  it('outlives clients that reset as they are refused', async () => {
    const egress = new Egress();
    await egress.start();
    const refused: string[] = [];
    const proxy = new URL(egress.open('s1', () => ['allowed.example'], (h) => refused.push(h)));
    let crashed: unknown = null;
    const onError = (e: unknown) => (crashed = e);
    process.on('uncaughtException', onError);
    try {
      for (let i = 0; i < 60; i++) await rudely(proxy, 'refused.example');
      await new Promise((r) => setTimeout(r, 200));
      assert.equal(crashed, null, `the proxy threw: ${crashed}`);
      assert.ok(refused.includes('refused.example'));
      // and it still answers
      const answer = await new Promise<string>((done) => {
        const s = connect(Number(proxy.port), proxy.hostname, () => s.write('CONNECT refused.example:443 HTTP/1.1\r\n\r\n'));
        s.once('data', (d) => (done(d.toString().split('\r\n')[0]), s.destroy()));
      });
      assert.equal(answer, 'HTTP/1.1 407 Proxy Authentication Required');
    } finally {
      process.off('uncaughtException', onError);
      egress.stop();
    }
  });
});
