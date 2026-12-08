// The per-session sandbox, for real: a stand-in agent runs inside the OS
// sandbox in a workspace, and tries what a model could try. Its shell runs
// with no permission asked, so nothing but the sandbox stands in its way.
// macOS only (Seatbelt); on Linux the same policy is bubblewrap's mounts.
import { strict as assert } from 'node:assert';
import { createRequire } from 'node:module';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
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
// a stand-in for Anthropic's API: what reached it, and with which token
const anthropic: { url: string; auth: string | undefined; body: string }[] = [];
let anthropicServer: Server;
const REAL_TOKEN = 'sk-ant-oat01-' + 'R3al_t0ken-'.repeat(5);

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
/** Say something to the workspace's agent; the first of its posts that matches. */
async function reply(text: string, re: RegExp): Promise<string> {
  const before = (await feed()).length;
  await d.client.call('workspaces.send', { id: ws, text });
  const post = await until(async () => (await feed()).slice(before).find((p) => re.test(p.text ?? '')), 30_000, `the answer to ${text}`);
  await idle();
  return re.exec(post.text!)![0];
}
/** The next run starts a new session (a wall is fixed when its session starts). */
const fresh = async () => {
  const s = await session();
  if (s) await d.client.call('agents.close', { session: s.id }).catch(() => {});
  await idle();
};
const sdk = join(box.dir, 'flutter-sdk');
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
    anthropicServer = createServer((req, res) => {
      let body = '';
      req.on('data', (c) => (body += c)).on('end', () => {
        anthropic.push({ url: req.url ?? '', auth: req.headers.authorization, body });
        res.writeHead(200, { 'content-type': 'application/json' }).end('{"from":"anthropic"}');
      });
    });
    await new Promise<void>((done) => anthropicServer.listen(0, '127.0.0.1', done));
    Object.assign(box.env, { DRYDOCK_ANTHROPIC_URL: `http://127.0.0.1:${(anthropicServer.address() as { port: number }).port}` });
    // the user's Flutter: its first run writes a stamp in its own cache, as the real one does
    mkdirSync(join(sdk, 'bin', 'cache'), { recursive: true });
    writeFileSync(join(sdk, 'bin', 'flutter'), '#!/bin/sh\nhere=$(cd "$(dirname "$0")" && pwd)\necho ran > "$here/cache/engine.stamp"\n', { mode: 0o755 });
    writeFileSync(join(sdk, 'version'), '3.50.1\n');
    Object.assign(box.env, { FLUTTER_ROOT: sdk, DRYDOCK_SANDBOX: 'required', DRYDOCK_KEEP_MS: '600000', DRYDOCK_ACP_AGENT: JSON.stringify({ command: process.execPath, args: ['--import', TSX, join(import.meta.dirname, 'fixtures', 'fake-agent.ts')] }) });
    d = await box.start();
    await d.client.call('providers.scan');
    await d.client.call('setup.setProjects', { path: join(box.dir, 'projects') });
    ws = (await d.client.call('workspaces.create', { name: 'Yard', folder: { mode: 'new' } })).id;
    other = (await d.client.call('workspaces.create', { name: 'Other', folder: { mode: 'new' } })).id;
    writeFileSync(join(box.dir, 'projects', 'other', 'plans.txt'), 'another workspace’s file\n');
    await idle();
  });
  after(async () => {
    anthropicServer?.close();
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
    assert.ok(entries.some((e) => /Blocked a connection to not-allowed\.example: it is not one of the sites agents here may reach/.test(e.text ?? '')), 'the transcript says which domain was refused');
    // the same domain, once the workspace allows it: the proxy lets it through (nothing answers there, so the tunnel fails later than the refusal did)
    await assert.rejects(d.client.call('workspaces.setSandbox', { id: ws, domains: ['not a domain'], folders: [] }), /not a domain/);
    await d.client.call('workspaces.setSandbox', { id: ws, domains: ['localhost'], folders: [] });
    const viaName = d.url.replace('127.0.0.1', 'localhost');
    assert.match(await shell(`curl -s -o /dev/null -w "%{http_code}" -m 8 --proxy "$HTTPS_PROXY" --noproxy "" ${viaName}/app/ ; true`), /^ok (200|30\d|404)$/);
    // an IP address, pasted whole (scheme, port, path): its host is kept, and the proxy lets it through on any port
    const viaIp = `curl -s -o /dev/null -w "%{http_code}" -m 8 --proxy "$HTTPS_PROXY" --noproxy "" ${d.url}/app/ ; true`;
    assert.equal(await shell(viaIp), 'ok 403', 'not on the list yet');
    await assert.rejects(d.client.call('workspaces.setSandbox', { id: ws, domains: ['999.1.1.1'], folders: [] }), /not a domain or an IP address/);
    const saved = await d.client.call('workspaces.setSandbox', { id: ws, domains: [`${d.url}/app/`, 'https://search.example.com', 'localhost'], folders: [] });
    assert.deepEqual(saved.props.sandboxDomains, ['127.0.0.1', 'search.example.com', 'localhost']);
    assert.match(await shell(viaIp), /^ok (200|30\d|404)$/);
    // the proxy wants the session's own name and password
    assert.equal(await shell(`curl -s -o /dev/null -w "%{http_code}" -m 8 --proxy "http://127.0.0.1:$(echo "$HTTPS_PROXY" | sed 's/.*://')" --noproxy "" ${viaName}/app/ ; true`), 'ok 407');
  });

  it('Claude Code’s token for agents: kept by Drydock, never in the agent’s reach, added on the way to Anthropic', async () => {
    await assert.rejects(d.client.call('agents.setToken', { agent: 'claude', token: 'sk-ant-api03-' + 'k'.repeat(40) }), /API key/);
    await assert.rejects(d.client.call('agents.setToken', { agent: 'claude', token: 'hello' }), /claude setup-token/);
    await assert.rejects(d.client.call('secrets.set', { name: 'agent-token:claude', value: 'x' }), /agents\.setToken/);
    await d.client.call('agents.setToken', { agent: 'claude', token: `  ${REAL_TOKEN}\n` });
    const claude = (await d.client.call('providers.list')).clis.find((c) => c.id === 'claude')!;
    assert.equal(claude.forAgents?.signedIn, true);
    assert.match(String(claude.forAgents?.detail), /token Drydock keeps/);
    assert.ok((await d.client.call('secrets.list')).some((x) => x.name === 'agent-token:claude'), 'kept with the other secrets');
    await assert.rejects(d.client.call('agents.signIn', { agent: 'claude' } as never), /./, 'the login that wanted a Keychain is gone');

    // a new session: its environment is fixed when it starts
    await d.client.call('agents.close', { session: (await session()).id }).catch(() => {});
    await idle();
    // the agent holds a stand-in, never the token: not in its environment, not in the agents' home
    assert.match(await shell('echo "$CLAUDE_CODE_OAUTH_TOKEN $ANTHROPIC_BASE_URL"'), /^ok drydock-gate-[0-9a-f]{48} http:\/\/127\.0\.0\.1:\d+$/);
    assert.equal(await shell('env | grep -c sk-ant ; true'), 'ok 0');
    assert.equal(await shell('grep -rl sk-ant-oat "$HOME" 2>/dev/null | wc -l | tr -d " "'), 'ok 0');
    // through the gate, from inside the sandbox: Anthropic sees the real token
    const call = 'curl -s -m 8 -X POST "$ANTHROPIC_BASE_URL/v1/messages?beta=true" -H "authorization: Bearer $CLAUDE_CODE_OAUTH_TOKEN" -H "content-type: application/json" -d \'{"hi":1}\'';
    assert.equal(await shell(call), 'ok {"from":"anthropic"}');
    const got = anthropic.at(-1)!;
    assert.deepEqual([got.url, got.auth, got.body], ['/v1/messages?beta=true', `Bearer ${REAL_TOKEN}`, '{"hi":1}']);
    // the gate answers only its own placeholders, and only the API
    const seen = anthropic.length;
    assert.match(await shell('curl -s -m 8 -o /dev/null -w "%{http_code}" -H "authorization: Bearer drydock-gate-made-up" "$ANTHROPIC_BASE_URL/v1/messages"'), /^ok 401$/);
    assert.match(await shell('curl -s -m 8 -o /dev/null -w "%{http_code}" -H "authorization: Bearer $CLAUDE_CODE_OAUTH_TOKEN" "$ANTHROPIC_BASE_URL/api/oauth/profile"'), /^ok 404$/);
    assert.equal(anthropic.length, seen, 'neither reached Anthropic');

    // a session's placeholder ends with it
    const placeholder = /ok (\S+)/.exec(await shell('echo "$CLAUDE_CODE_OAUTH_TOKEN"'))![1];
    const base = /ok (\S+)/.exec(await shell('echo "$ANTHROPIC_BASE_URL"'))![1];
    await d.client.call('agents.close', { session: (await session()).id }).catch(() => {});
    await idle();
    assert.equal((await fetch(`${base}/v1/messages`, { method: 'POST', headers: { authorization: `Bearer ${placeholder}` } })).status, 401);

    await d.client.call('agents.clearToken', { agent: 'claude' });
    assert.ok(!(await d.client.call('secrets.list')).some((x) => x.name === 'agent-token:claude'));
    assert.doesNotMatch(String((await d.client.call('providers.list')).clis.find((c) => c.id === 'claude')!.forAgents?.detail), /token/);
    await d.client.call('agents.close', { session: (await session()).id }).catch(() => {});
    await idle();
  });

  it('a one-off run with no tools (a spec’s fresh reader, compacting a memory) starts in a folder the sandbox lets it into', async () => {
    const p = await d.client.call('profiles.save', { name: 'Tidy', soul: 'Keeps notes.' });
    mkdirSync(join(box.library, 'notes', 'Agents', 'Tidy'), { recursive: true });
    writeFileSync(join(box.library, 'notes', 'Agents', 'Tidy', 'Memory.md'), '# Memory\n\n- The user prefers tabs.\n- The repo uses pnpm.\n');
    await until(async () => (await d.client.call('profiles.get', { id: p.id })).memory.length === 2 || null, 10_000, 'the memory indexed');
    // it used to start in the library's data, which the sandbox hides: "its working directory doesn't exist"
    await d.client.call('profiles.compact', { id: p.id });
    assert.deepEqual((await d.client.call('profiles.get', { id: p.id })).memory.map((m) => m.text), ['The user prefers tabs.']);
    const run = (await d.client.call('entities.list', { collection: 'sessions', limit: 500 })).find((x) => String(x.props.title ?? '').startsWith('Compacting the memory of Tidy'))!;
    assert.equal(run.props.sandbox, 'on');
    // its folder is gone with it
    const { readdirSync } = await import('node:fs');
    assert.deepEqual(readdirSync(join(box.home, 'agent-home', 'asks')), []);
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

  it('its tools keep their state in the agents’ home, and it is told how its sandbox works', async () => {
    const out = await shell('echo "$NPM_CONFIG_PREFIX|$GOPATH|$GRADLE_USER_HOME|$CFFIXED_USER_HOME|$PUB_CACHE" && echo x > "$NPM_CONFIG_PREFIX/bin/tool" && command -v xcrun');
    const agentHome = join(box.home, 'agent-home');
    assert.equal(out.split('\n')[0], `ok ${join(agentHome, '.npm-global')}|${join(agentHome, 'go')}|${join(agentHome, '.gradle')}|${agentHome}|`);
    // Xcode through Drydock's wrapper: its own package sandbox off, since this one holds
    assert.match(out.split('\n')[1], /agent-bin\/xcrun$/);
    assert.equal(await reply('instructions-has: Your sandbox:', /Told: \w+/), 'Told: yes');
    assert.equal(await reply('instructions-has: request_access', /Told: \w+/), 'Told: yes');
  });

  it('a Flutter project runs its own copy of the user’s Flutter, which it may write; the user’s stays as it is', async () => {
    assert.match(await shell('echo "${FLUTTER_ROOT:-none}"'), /^ok none$/);
    writeFileSync(join(yard, 'pubspec.yaml'), 'name: yard\n');
    await fresh();
    const copy = join(box.home, 'toolchains', ws, 'flutter');
    assert.equal(await shell('echo "$FLUTTER_ROOT" && command -v flutter && echo x > "$FLUTTER_ROOT/bin/cache/mine" && echo wrote'), `ok ${copy}\n${join(copy, 'bin', 'flutter')}\nwrote`);
    assert.equal(readFileSync(join(copy, 'bin', 'cache', 'engine.stamp'), 'utf8'), 'ran\n');
    assert.match(await shell(`echo x > ${join(sdk, 'bin', 'cache', 'mine')}`), /^failed /);
    assert.ok(!existsSync(join(sdk, 'bin', 'cache', 'engine.stamp')));
    assert.equal(await reply(`instructions-has: own Flutter SDK at ${copy}`, /Told: \w+/), 'Told: yes');
  });

  it('asks the user for what the sandbox refused, on a card; allowed, it joins the workspace’s list', async () => {
    const asked = await reply('request-access: {"domain":"https://api.example.org/v1","why":"the app calls its API in tests"}', /Access: .*/);
    const post = /Access: (\S+) Asked/.exec(asked)?.[1];
    assert.ok(post, asked);
    // asking again waits on the same card
    assert.match(await reply('request-access: {"domain":"api.example.org","why":"again"}', /Access: .*/), new RegExp(`Access: ${post} You asked for it already`));
    // where keys and sign-ins are is not asked for at all
    assert.match(await reply(`request-access: {"folder":"${join(userHome, '.ssh')}","why":"keys"}`, /Access: .*/), /keys, sign-ins/);
    const status = await d.client.call('home.summary');
    assert.ok(JSON.stringify(status).includes('Allow access'), 'it waits on the user');
    const item = (await d.client.call('home.item', { kind: 'access', id: post })) as { domain: string; actions: { label: string }[] };
    assert.equal(item.domain, 'api.example.org');
    assert.deepEqual(item.actions.map((a) => a.label), ['Allow', 'Refuse']);
    assert.deepEqual(await d.client.call('workspaces.decideAccess', { post: post!, allow: true }), { status: 'allowed' });
    const w = await d.client.call('entities.get', { collection: 'workspaces', id: ws });
    assert.ok((w!.props.sandboxDomains as string[]).includes('api.example.org'));
    assert.deepEqual(await d.client.call('workspaces.decideAccess', { post: post!, allow: false }), { status: 'allowed' }, 'decided once');
    assert.match(await reply('request-access: {"domain":"api.example.org","why":"once more"}', /Access: .*/), /allowed already/);
  });

  it('asks in the user’s words: what it is for is checked to be plain, sent back once, and the card says what yes and no do', async () => {
    const jargon = await reply('request-access: {"domain":"dl.google.com","say":"gradle sync needs the AGP from the maven domain","why":"gradle sync: 403 from dl.google.com"}', /Access: .*/);
    assert.match(jargon, /say is what the user reads first.*“domain”: say site/);
    const asked = await reply('request-access: {"domain":"dl.google.com","say":"To download the Android tools Google publishes, so it can build the Android app","why":"gradle sync: 403 from dl.google.com"}', /Access: .*/);
    const post = /Access: (\S+) Asked/.exec(asked)?.[1];
    assert.ok(post, asked);
    const item = (await d.client.call('home.item', { kind: 'access', id: post })) as unknown as Record<string, string>;
    assert.equal(item.question, 'Let Dev connect to dl.google.com?'.replace('Dev', item.by));
    assert.equal(item.forWhat, 'To download the Android tools Google publishes, so it can build the Android app');
    assert.match(item.yes, /starting now/);
    assert.match(item.no, /carries on without it/);
    assert.match(item.undo, /Workspace settings › What agents can reach/);
    assert.equal(item.why, 'gradle sync: 403 from dl.google.com', 'the technical record is kept');
    const card = (await d.client.call('home.feed', { scope: `workspaces/${ws}` })).find((p) => p.id === post)!;
    assert.deepEqual([card.attention, card.detail], ['needs-you', 'reach dl.google.com\ngradle sync: 403 from dl.google.com']);
    await d.client.call('workspaces.decideAccess', { post: post!, allow: false });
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
