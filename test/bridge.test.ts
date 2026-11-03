// The vendor hook bridge end to end: the hook script an agent CLI runs before
// a tool call, asking the daemon, where a package decides.
import { strict as assert } from 'node:assert';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { Sandbox, TOKEN, type Proc } from './helpers.js';

const box = new Sandbox();
const HOOK = join(import.meta.dirname, '..', 'bin', 'drydock-hook.mjs');
let d: Proc;

/** Run the hook as a CLI would: the call as JSON on stdin. */
function hook(agent: string, call: object, home = box.home) {
  const t = Date.now();
  const r = spawnSync(process.execPath, [HOOK, agent], { input: JSON.stringify(call), env: { ...process.env, DRYDOCK_HOME: home, DRYDOCK_TOKEN: TOKEN }, encoding: 'utf8' });
  return { code: r.status, stderr: r.stderr, ms: Date.now() - t };
}

before(async () => {
  d = await box.start();
  box.install('shellguard');
  await d.stop();
  d = await box.start();
});
after(async () => {
  await d?.kill();
  box.cleanup();
});

describe('the vendor hook bridge', () => {
  it('Claude Code: a package blocks a dangerous command, with its reason, and lets others through', () => {
    const blocked = hook('claude', { session_id: 'sess-1', hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'rm -rf /' } });
    assert.equal(blocked.code, 2);
    assert.equal(blocked.stderr.trim(), 'Blocked by Drydock (shellguard): no rm -rf (asked by claude-code:sess-1)');
    const fine = hook('claude', { session_id: 'sess-1', hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'ls' } });
    assert.equal(fine.code, 0);
    assert.equal(fine.stderr, '');
    assert.ok(fine.ms < 2000, `the hook is quick (${fine.ms} ms)`);
  });

  it('Codex and Gemini CLI: the same check, under their own names', () => {
    assert.equal(hook('codex', { session_id: 'c1', tool_name: 'shell', tool_input: { command: 'rm -rf build' } }).code, 2);
    const g = hook('gemini', { session_id: 'g1', hook_event_name: 'BeforeTool', tool_name: 'write_file', tool_input: { file_path: 'a.txt' } });
    assert.equal(g.code, 2);
    assert.match(g.stderr, /Gemini may not write files here/);
    assert.equal(hook('claude', { session_id: 'x', tool_name: 'write_file', tool_input: {} }).code, 0, 'that rule is for Gemini only');
  });

  it('the hook inspector counts the bridge’s checks', async () => {
    const info = (await d.client.call('hooks.registered')).find((s) => s.point === 'tool.call.before' && s.package === 'shellguard');
    assert.ok(info && info.calls >= 5, JSON.stringify(info));
  });

  it('when Drydock is not running, or the input is not a tool call, the call goes ahead', async () => {
    assert.equal(hook('claude', { tool_name: 'Bash', tool_input: { command: 'rm -rf /' } }, join(box.dir, 'nowhere')).code, 0);
    const r = spawnSync(process.execPath, [HOOK, 'claude'], { input: 'not json', encoding: 'utf8', env: { ...process.env, DRYDOCK_HOME: box.home } });
    assert.equal(r.status, 0);
    assert.equal(spawnSync(process.execPath, [HOOK, 'vim'], { input: '{}', encoding: 'utf8' }).status, 1);
  });
});
