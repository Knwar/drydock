import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';
import { launchdPlist, systemdUnit } from './service.js';

const spec = { node: '/usr/local/bin/node', tsx: '/opt/dry dock/tsx/index.mjs', main: '/opt/dry dock/host/src/main.ts', port: 7800, home: '/Users/a&b/.drydock', log: '/Users/a&b/.drydock/daemon.log' };

describe('service files', () => {
  it('launchd: runs the daemon at login, restarts it on a crash, escapes paths', () => {
    const p = launchdPlist(spec);
    assert.match(p, /<string>\/opt\/dry dock\/host\/src\/main.ts<\/string>/);
    assert.match(p, /<key>RunAtLoad<\/key>\s*<true\/>/);
    assert.match(p, /<key>SuccessfulExit<\/key>\s*<false\/>/);
    assert.match(p, /\/Users\/a&amp;b\/.drydock/);
    assert.doesNotMatch(p, /a&b/);
  });

  it('systemd: quotes every argument', () => {
    const u = systemdUnit(spec);
    assert.match(u, /^ExecStart="\/usr\/local\/bin\/node" "--import" "\/opt\/dry dock\/tsx\/index.mjs" "\/opt\/dry dock\/host\/src\/main.ts" "--port" "7800"$/m);
    assert.match(u, /^Restart=on-failure$/m);
  });
});
