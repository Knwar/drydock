// The per-session sandbox, for real: a stand-in agent runs inside the OS
// sandbox in a workspace, and tries what a model could try. Its shell runs
// with no permission asked, so nothing but the sandbox stands in its way.
// macOS only (Seatbelt); on Linux the same policy is bubblewrap's mounts.
import { strict as assert } from 'node:assert';
import { createRequire } from 'node:module';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import type { Post } from '@drydock/sdk';
import { Sandbox, until, type Proc } from './helpers.js';

const box = new Sandbox();
const TSX = createRequire(import.meta.url).resolve('tsx');
const mac = process.platform === 'darwin';
let d: Proc;
let ws: string;
let other: string;
const yard = join(box.dir, 'projects', 'yard');
const userHome = join(box.dir, 'user');

const feed = async () => (await d.client.call('home.feed', { scope: `workspaces/${ws}`, limit: 300 })) as Post[];
const idle = () => until(async () => ((await d.client.call('entities.list', { collection: 'sessions', limit: 500 })).every((s) => ['closed', 'failed', 'ready'].includes(String(s.props.status))) ? true : null), 30_000, 'agents idle');
/** Have the workspace's agent run a shell script; "ok <output>" or "failed <last line of the error>". */
async function shell(script: string): Promise<string> {
  const before = (await feed()).length;
  await d.client.call('workspaces.send', { id: ws, text: `try-shell: ${script}` });
  const post = await until(async () => (await feed()).slice(before).find((p) => /Shell: /.test(p.text ?? '')), 30_000, `the shell's answer to ${script}`);
  await idle();
  return /Shell: (.*)/s.exec(post.text!)![1].trim();
}
const session = async () => (await d.client.call('entities.list', { collection: 'sessions', limit: 500 })).filter((x) => x.props.scope === `workspaces/${ws}`).sort((a, b) => b.updatedAt - a.updatedAt)[0];

describe('the sandbox', { skip: mac ? false : 'Seatbelt is macOS only' }, () => {
  before(async () => {
    const bin = join(box.dir, 'bin');
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, 'claude'), `#!/bin/sh\ncase "$1" in --version) echo "2.1.314 (Claude Code)";; auth) echo '{"loggedIn":true,"authMethod":"claude.ai","apiProvider":"firstParty","subscriptionType":"max"}';; esac\n`, { mode: 0o755 });
    // what the user keeps in their home, and must stay theirs
    mkdirSync(join(userHome, '.ssh'), { recursive: true });
    writeFileSync(join(userHome, '.ssh', 'id_ed25519'), 'pretend-private-key\n');
    writeFileSync(join(userHome, 'notes.txt'), 'the user’s own file\n');
    Object.assign(box.env, { DRYDOCK_SANDBOX: 'required', DRYDOCK_KEEP_MS: '600000', DRYDOCK_ACP_AGENT: JSON.stringify({ command: process.execPath, args: ['--import', TSX, join(import.meta.dirname, 'fixtures', 'fake-agent.ts')] }) });
    d = await box.start();
    await d.client.call('providers.scan');
    await d.client.call('setup.setProjects', { path: join(box.dir, 'projects') });
    ws = (await d.client.call('workspaces.create', { name: 'Yard', folder: { mode: 'new' } })).id;
    other = (await d.client.call('workspaces.create', { name: 'Other', folder: { mode: 'new' } })).id;
    writeFileSync(join(box.dir, 'projects', 'other', 'plans.txt'), 'another workspace’s file\n');
    await idle();
  });
  after(async () => {
    await d?.kill();
    box.cleanup();
  });

  it('holds on this machine: the daemon tried it at start', async () => {
    const s = await until(async () => ((await d.client.call('sandbox.status')).test ? d.client.call('sandbox.status') : null), 20_000, 'the self-test');
    assert.equal(s.mode, 'required');
    assert.equal(s.kind, 'seatbelt');
    assert.equal(s.fixed, true);
    assert.deepEqual(s.test!.checks.filter((c) => !c.ok), []);
  });

  it('lets an agent work in its workspace, and says the session is sandboxed', async () => {
    assert.equal(await shell('echo made > made.txt && cat made.txt'), 'ok made');
    assert.equal(readFileSync(join(yard, 'made.txt'), 'utf8'), 'made\n');
    assert.equal((await session()).props.sandbox, 'on');
  });

  it('keeps the user’s home out of reach, however it is asked', async () => {
    assert.match(await shell(`cat ${join(userHome, '.ssh', 'id_ed25519')}`), /^failed .*Operation not permitted/);
    assert.match(await shell(`cat ${join(userHome, 'notes.txt')}`), /^failed .*Operation not permitted/);
    // a script written and then run: what a check of the command's text cannot see
    assert.match(await shell(`printf 'import sys\\nprint(open(sys.argv[1]).read())\\n' > peek.py && python3 peek.py ${join(userHome, 'notes.txt')}`), /^failed /);
    assert.match(await shell(`ls ${userHome}`), /^failed /);
  });

  it('writes nowhere but its workspace and the agents’ home', async () => {
    assert.match(await shell(`echo x > ${join(userHome, 'planted.txt')}`), /^failed /);
    assert.match(await shell('echo x > ../planted.txt'), /^failed /);
    assert.equal(existsSync(join(userHome, 'planted.txt')), false);
    assert.equal(existsSync(join(box.dir, 'projects', 'planted.txt')), false);
    // its own home (the agents') is where tools keep their caches
    assert.equal(await shell('echo x > "$HOME/cache.txt" && echo "$HOME"'), `ok ${join(box.home, 'agent-home')}`);
  });

  it('keeps other workspaces, the library’s data and Drydock’s home out of reach', async () => {
    assert.match(await shell(`cat ${join(box.dir, 'projects', 'other', 'plans.txt')}`), /^failed /);
    assert.match(await shell(`ls ${join(box.library, '.drydock')}`), /^failed /);
    assert.match(await shell(`cat ${join(box.home, 'token')}`), /^failed /);
    assert.match(await shell(`cat ${join(box.library, 'library.yaml')}`), /^failed /);
  });

  it('cannot plant code that git or Drydock would run later, outside the sandbox', async () => {
    assert.match(await shell('echo "#!/bin/sh" > .git/hooks/pre-commit'), /^failed /);
    assert.match(await shell('echo "[core]\\n\\tsshCommand = evil" >> .git/config'), /^failed /);
    assert.match(await shell('echo x > .drydock/planted.json'), /^failed /);
    // and it can still commit its work
    assert.match(await shell('git add made.txt && git -c user.name=A -c user.email=a@x commit -q -m work && git log --oneline | wc -l'), /^ok\s+\d+$/);
  });

  it('reaches the network only through the proxy, and only the domains its workspace allows', async () => {
    // straight out: refused by the sandbox itself
    assert.match(await shell('/usr/bin/nc -z -G 2 -w 2 1.1.1.1 443'), /^failed/);
    // through the proxy, a domain nobody allowed: refused, and the session is told
    assert.equal(await shell('curl -s -o /dev/null -w "%{http_code}" -m 8 https://not-allowed.example/ ; true'), 'ok 000');
    const entries = (await d.client.call('agents.transcript', { session: (await session()).id, after: 0 })).entries;
    assert.ok(entries.some((e) => /not-allowed\.example is not on this workspace’s list/.test(e.text ?? '')), 'the transcript says which domain was refused');
    // the same domain, once the workspace allows it: the proxy lets it through (nothing answers there, so the tunnel fails later than the refusal did)
    await assert.rejects(d.client.call('workspaces.setSandbox', { id: ws, domains: ['not a domain'], folders: [] }), /not a domain/);
    await d.client.call('workspaces.setSandbox', { id: ws, domains: ['localhost'], folders: [] });
    const viaName = d.url.replace('127.0.0.1', 'localhost');
    assert.match(await shell(`curl -s -o /dev/null -w "%{http_code}" -m 8 --proxy "$HTTPS_PROXY" --noproxy "" ${viaName}/app/ ; true`), /^ok (200|30\d|404)$/);
    // the proxy wants the session's own name and password
    assert.equal(await shell(`curl -s -o /dev/null -w "%{http_code}" -m 8 --proxy "http://127.0.0.1:$(echo "$HTTPS_PROXY" | sed 's/.*://')" --noproxy "" ${viaName}/app/ ; true`), 'ok 407');
  });

  it('a folder the workspace adds is writable too', async () => {
    const extra = join(box.dir, 'shared-cache');
    mkdirSync(extra);
    assert.match(await shell(`echo x > ${join(extra, 'a.txt')}`), /^failed /);
    await d.client.call('workspaces.setSandbox', { id: ws, domains: [], folders: [extra] });
    // a new session: a wall is fixed when its session starts
    const s = await session();
    await d.client.call('agents.close', { session: s.id }).catch(() => {});
    await idle();
    assert.equal(await shell(`echo x > ${join(extra, 'a.txt')} && echo done`), 'ok done');
  });

  it('says so on the session when the user switches the sandbox off', async () => {
    await d.stop();
    box.env.DRYDOCK_SANDBOX = 'off';
    d = await box.start();
    await idle();
    assert.match(await shell(`cat ${join(userHome, 'notes.txt')}`), /^ok the user’s own file/);
    const s = await session();
    assert.equal(s.props.sandbox, 'off');
    assert.match(String(s.props.sandboxNote), /switched off/);
    assert.equal(other.length > 0, true);
  });
});
