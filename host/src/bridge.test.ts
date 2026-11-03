import { strict as assert } from 'node:assert';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { hookCommand, install, status, uninstall } from './bridge.js';

const root = mkdtempSync(join(tmpdir(), 'drydock-bridge-'));
after(() => rmSync(root, { recursive: true, force: true }));

describe('installing the hook bridge', () => {
  it('adds one entry to Claude Code’s settings, keeps everything else, and takes only its own out', () => {
    const home = join(root, 'a');
    mkdirSync(join(home, '.claude'), { recursive: true });
    const theirs = { model: 'opus', hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'my-own-check' }] }], Stop: [{ hooks: [{ type: 'command', command: 'say done' }] }] } };
    const file = join(home, '.claude', 'settings.json');
    writeFileSync(file, JSON.stringify(theirs, null, 2));
    assert.equal(status('claude', home).installed, false);
    install('claude', home, undefined);
    install('claude', home, undefined); // twice is once
    const s = JSON.parse(readFileSync(file, 'utf8'));
    assert.equal(s.model, 'opus');
    assert.equal(s.hooks.PreToolUse.length, 2);
    assert.deepEqual(s.hooks.PreToolUse[1], { matcher: '*', hooks: [{ type: 'command', command: hookCommand('claude', undefined), timeout: 10 }] });
    assert.equal(status('claude', home).installed, true);
    uninstall('claude', home);
    assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), theirs);
  });

  it('Gemini CLI: BeforeTool, in milliseconds; Codex: its own hooks.json, with the feature flag noted', () => {
    const home = join(root, 'b');
    const g = install('gemini', home, '/custom/home');
    assert.ok(g.installed);
    const gs = JSON.parse(readFileSync(join(home, '.gemini', 'settings.json'), 'utf8'));
    assert.equal(gs.hooks.BeforeTool[0].hooks[0].timeout, 10000);
    assert.match(gs.hooks.BeforeTool[0].hooks[0].command, /^DRYDOCK_HOME=\/custom\/home .*drydock-hook\.mjs gemini$/);
    const c = install('codex', home, undefined);
    assert.match(c.note!, /codex_hooks = true/);
    uninstall('gemini', home);
    assert.deepEqual(JSON.parse(readFileSync(join(home, '.gemini', 'settings.json'), 'utf8')), {}, 'nothing of Drydock’s is left');
  });

  it('leaves a settings file that is not valid JSON alone', () => {
    const home = join(root, 'c');
    mkdirSync(join(home, '.claude'), { recursive: true });
    writeFileSync(join(home, '.claude', 'settings.json'), '{ "model": "opus", // a comment\n}');
    assert.throws(() => install('claude', home, undefined), /not valid JSON/);
    assert.equal(readFileSync(join(home, '.claude', 'settings.json'), 'utf8'), '{ "model": "opus", // a comment\n}');
  });
});
