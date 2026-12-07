import { strict as assert } from 'node:assert';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { CliScanner } from './clis.js';
import { policyOf } from './providers.js';

const root = mkdtempSync(join(tmpdir(), 'drydock-clis-'));
after(() => rmSync(root, { recursive: true, force: true }));

/** A fake CLI: a shell script answering by its arguments. */
function cli(dir: string, name: string, body: string) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, name), `#!/bin/sh\n${body}\n`);
  chmodSync(join(dir, name), 0o755);
}

function setup(name: string, claudeStatus: object) {
  const bin = join(root, name, 'bin');
  const home = join(root, name, 'home');
  cli(bin, 'claude', `case "$1" in --version) echo "2.1.314 (Claude Code)";; auth) echo '${JSON.stringify(claudeStatus)}';; esac`);
  cli(bin, 'codex', `case "$1" in --version) echo "codex-cli 0.58.0";; login) echo "Logged in using ChatGPT" >&2;; esac`);
  cli(bin, 'gemini', `echo "0.12.1"`);
  // like VS Code's copilot stub: not the CLI, it asks to install it
  cli(bin, 'copilot', `echo "Cannot find GitHub Copilot CLI"; echo "Install GitHub Copilot CLI? ['y/N']"; read answer; exit 1`);
  mkdirSync(join(home, '.gemini'), { recursive: true });
  writeFileSync(join(home, '.gemini', 'settings.json'), JSON.stringify({ security: { auth: { selectedType: 'oauth-personal' } } }));
  // the credentials are unreadable: the scanner may see they exist, never open them
  writeFileSync(join(home, '.gemini', 'oauth_creds.json'), '{}', { mode: 0o000 });
  return new CliScanner(join(root, name), { HOME: home, PATH: '/usr/bin:/bin', DRYDOCK_CLI_PATH: bin });
}

describe('the CLI scanner', () => {
  it('finds signed-in agent CLIs by asking them, and skips stubs that are not the CLI', async () => {
    const s = setup('signed-in', { loggedIn: true, authMethod: 'claude.ai', apiProvider: 'firstParty', subscriptionType: 'max' });
    const { clis } = await s.scan();
    const by = Object.fromEntries(clis.map((c) => [c.id, c]));
    assert.deepEqual(
      { installed: by.claude.installed, version: by.claude.version, signedIn: by.claude.signedIn, auth: by.claude.auth, detail: by.claude.detail },
      { installed: true, version: '2.1.314', signedIn: true, auth: 'subscription', detail: 'Claude Max subscription' },
    );
    assert.equal(by.codex.detail, 'ChatGPT subscription');
    assert.equal(by.gemini.detail, 'Google account');
    assert.equal(by.copilot.installed, false, 'the stub is not counted as installed');
    assert.equal(by.cursor.installed, false);
    assert.deepEqual(policyOf([], clis), { providers: ['anthropic', 'google', 'openai'], needed: 1, automated: true, requireTwo: false });
    assert.equal(new CliScanner(join(root, 'signed-in')).list().clis.length, 5, 'the last scan is kept');
  });

  it('a CLI that is signed out does not count', async () => {
    const s = setup('signed-out', { loggedIn: false });
    const { clis } = await s.scan();
    assert.equal(clis.find((c) => c.id === 'claude')!.signedIn, false);
    assert.deepEqual(policyOf([], clis.filter((c) => c.id === 'claude')).providers, []);
  });
});
