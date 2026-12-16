// The command guard and auto mode, through the fake agent asking to run
// commands in a workspace's chat: packages answer first (shellguard refuses
// any rm -rf), the guard refuses what is never right and brings what is risky
// to the user with its reason, and auto mode runs the rest without asking.
import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { existsSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import type { Post } from '@drydock/sdk';
import { Sandbox, until, type Proc } from './helpers.js';

const box = new Sandbox();
const TSX = createRequire(import.meta.url).resolve('tsx');
let d: Proc;
let ws: string;

const feed = async () => (await d.client.call('home.feed', { scope: `workspaces/${ws}`, limit: 300 })) as Post[];
const quiet = async () => (await d.client.call('entities.list', { collection: 'sessions', limit: 500 })).every((s) => ['closed', 'failed', 'ready'].includes(String(s.props.status)));
// idle twice, apart: a run is ready for a moment before it reflects on a refusal (agents.ts), and that moment is not idle
const idle = () => until(async () => ((await quiet()) && (await new Promise((r) => setTimeout(r, 500))) === undefined && (await quiet()) ? true : null), 30_000, 'agents idle');
/** Ask the PM to run a command; what the fake agent says came back (allow, reject), or the card that asks the user. */
async function run(command: string): Promise<{ said: string } | { card: Post }> {
  const before = (await feed()).length;
  await d.client.call('workspaces.send', { id: ws, text: `run-command: ${command}` });
  return until(async () => {
    const posts = (await feed()).slice(before);
    const card = posts.find((p) => p.card?.kind === 'approval');
    if (card) return { card };
    const said = posts.find((p) => /Command: (allow|reject|cancelled)/.test(p.text ?? ''));
    return said ? { said: /Command: (\w+)/.exec(said.text!)![1] } : null;
  }, 20_000, `an answer to ${command}`);
}
const transcriptOf = async () => {
  const s = (await d.client.call('entities.list', { collection: 'sessions', limit: 500 })).filter((x) => x.props.scope === `workspaces/${ws}`).sort((a, b) => b.updatedAt - a.updatedAt)[0];
  return (await d.client.call('agents.transcript', { session: s.id, after: 0 })).entries.filter((e) => e.kind === 'permission').map((e) => e.text ?? '');
};
async function reject(card: Post) {
  const session = card.follows!.slice('sessions/'.length);
  await d.client.call('agents.permit', { session, request: (card.card!.data as { request: string }).request, optionId: 'reject' });
  await idle();
}

before(async () => {
  const bin = join(box.dir, 'bin');
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, 'claude'), `#!/bin/sh\ncase "$1" in --version) echo "2.1.314 (Claude Code)";; auth) echo '{"loggedIn":true,"authMethod":"claude.ai","apiProvider":"firstParty","subscriptionType":"max"}';; esac\n`, { mode: 0o755 });
  // keys' variables the daemon has, which its agents must not get
  Object.assign(box.env, { SSH_AUTH_SOCK: join(box.dir, 'agent.sock'), BW_SESSION: 'pretend-bw-session', OP_SESSION_me: 'x', AWS_SECRET_ACCESS_KEY: 'pretend-aws-secret' });
  Object.assign(box.env, { DRYDOCK_KEEP_MS: '600000', DRYDOCK_ACP_AGENT: JSON.stringify({ command: process.execPath, args: ['--import', TSX, join(import.meta.dirname, 'fixtures', 'fake-agent.ts')] }) });
  d = await box.start();
  box.install('shellguard');
  await d.stop();
  d = await box.start();
  await d.client.call('providers.scan');
  ws = (await d.client.call('workspaces.create', { name: 'Yard', folder: { mode: 'new', path: join(box.dir, 'yard') } })).id;
  await idle();
});
after(async () => {
  await d?.kill();
  box.cleanup();
});

describe('the command guard', () => {
  it('a package refuses first: shellguard refuses rm -rf, whatever else would allow it', async () => {
    assert.deepEqual(await run('rm -rf build'), { said: 'reject' });
    assert.ok((await transcriptOf()).some((t) => /refused \(refused by shellguard: no rm -rf/.test(t)));
    await idle();
  });

  it('refuses what is never right for an agent, and says why in the run', async () => {
    assert.deepEqual(await run('mkfs.ext4 /dev/sda1'), { said: 'reject' });
    assert.ok((await transcriptOf()).some((t) => /refused \(the command guard: it would erase a disk\)/.test(t)));
    await idle();
  });

  it('brings what is risky to the user with its reason on the card', async () => {
    const out = await run('git push --force origin feature');
    assert.ok('card' in out, 'asked');
    assert.match(String((out.card.card!.data as { guard?: string }).guard), /force-pushes/);
    assert.match(out.card.summary ?? '', /asks your permission to overwrite or delete work in the project’s online copy \(such as GitHub\)\. Work others sent there can be lost for good$/, 'in everyday words, with what could go wrong');
    assert.match(out.card.detail ?? '', /git push --force origin feature/, 'the exact command is in the detail');
    await reject(out.card);
  });
});

describe('auto mode', () => {
  it('off: what the agent’s autonomy does not cover comes to the user', async () => {
    const out = await run('npm install left-pad');
    assert.ok('card' in out);
    await reject(out.card);
  });

  it('on: it runs without asking, the chat says so, and the run records why', async () => {
    const saved = await d.client.call('workspaces.setAuto', { id: ws, on: true });
    assert.equal(saved.props.auto, true);
    assert.ok((await feed()).some((p) => /Auto mode is on/.test(p.text ?? '')));
    assert.deepEqual(await run('npm install left-pad'), { said: 'allow' });
    assert.ok((await transcriptOf()).some((t) => /npm install left-pad: allowed \(auto mode\)/.test(t)));
    await idle();
  });

  it('on: the risky still asks, and the refused is still refused', async () => {
    const push = await run('git push --force origin feature');
    assert.ok('card' in push, 'a force-push still comes to the user');
    await reject(push.card);
    assert.deepEqual(await run('dd if=/dev/zero of=/dev/disk2'), { said: 'reject' });
    await idle();
  });

  it('a workspace’s allowlist lets a named command through; nothing lets a refusal through', async () => {
    await d.client.call('workspaces.setGuardAllow', { id: ws, allow: ['git push origin feature', 'dd if=/dev/zero of=/dev/disk2'] });
    assert.deepEqual(await run('git push origin feature'), { said: 'allow' });
    await idle();
    assert.deepEqual(await run('dd if=/dev/zero of=/dev/disk2'), { said: 'reject' });
    await idle();
  });

  it('off again: it asks again', async () => {
    await d.client.call('workspaces.setAuto', { id: ws, on: false });
    const out = await run('npm install left-pad');
    assert.ok('card' in out);
    await reject(out.card);
  });
});

describe('inside its own workspace an agent does not ask; outside it, it does', () => {
  let dock: string;
  let pier: string;
  let folder: string;
  const dockFeed = async () => (await d.client.call('home.feed', { scope: `workspaces/${dock}`, limit: 300 })) as Post[];
  /** Say something to the PM (or wake an agent on the workspace): what the fake agent said came back (Tool, Edit, Called), or the card that asks the user, which is turned down. */
  async function attempt(text: string, to?: string): Promise<string> {
    const before = (await dockFeed()).length;
    if (to) await d.client.call('scopes.say', { scope: `workspaces/${dock}`, text, to });
    else await d.client.call('workspaces.send', { id: dock, text });
    const out = await until(async () => {
      const posts = (await dockFeed()).slice(before);
      const card = posts.find((p) => p.card?.kind === 'approval');
      if (card) return { card };
      const said = posts.map((p) => [...(p.text ?? '').matchAll(/(?:^|\n)(?:Tool|Edit|Called): (.+)/g)].at(-1)?.[1]).find(Boolean);
      return said ? { said } : null;
    }, 20_000, `an answer to ${text}`);
    if ('said' in out) {
      await idle();
      return out.said!;
    }
    await reject(out.card);
    return 'asked';
  }

  before(async () => {
    for (const source of ['bundled:board', 'bundled:plan', 'bundled:techspec']) await d.client.call('packages.enable', { name: (await d.client.call('packages.install', { source })).name });
    // waking a team member is an automated run: it needs a second provider
    await d.client.call('providers.save', { name: 'openai', kind: 'openai', key: 'sk-test-0000000000' });
    folder = join(box.dir, 'dock');
    dock = (await d.client.call('workspaces.create', { name: 'Dock', folder: { mode: 'new', path: folder } })).id;
    pier = (await d.client.call('workspaces.create', { name: 'Pier', folder: { mode: 'new', path: join(box.dir, 'pier') } })).id;
    await idle();
  });

  it('the PM uses its workspace’s package tools without a card; naming another workspace asks', async () => {
    assert.equal(await attempt(`use-tool: mcp__drydock__techspec_settings {"workspace":"${dock}"}`), 'allow');
    assert.equal(await attempt('use-tool: mcp__drydock__techspec_settings {"workspace":"Dock"}'), 'allow', 'by its name, as agents write it');
    assert.equal(await attempt('use-tool: mcp__drydock__techspec_settings {}'), 'allow', 'left out: its own');
    assert.equal(await attempt(`use-tool: mcp__drydock__techspec_settings {"workspace":"${pier}"}`), 'asked');
    assert.equal(await attempt('use-tool: mcp__drydock__techspec_settings'), 'asked', 'arguments it cannot see: it asks');
  });

  it('a team member breaks down its workspace’s card without a card; another workspace’s card asks', async () => {
    const member = (await d.client.call('profiles.save', { name: 'Lead dev', soul: 'Leads.' })).id;
    await d.client.call('scopes.assign', { scope: `workspaces/${dock}`, profile: member, role: 'senior' });
    const mine = await d.client.call('entities.save', { collection: 'cards', props: { title: 'Mine', workspace: dock, lane: 'queued' } });
    const theirs = await d.client.call('entities.save', { collection: 'cards', props: { title: 'Theirs', workspace: pier, lane: 'queued' } });
    assert.equal(await attempt(`use-tool: mcp__drydock__plan_split_card {"card":"${mine.id}"}`, member), 'allow');
    assert.equal(await attempt(`use-tool: mcp__drydock__plan_split_card {"card":"${theirs.id}"}`, member), 'asked');
  });

  it('a file edit inside the workspace’s folder does not ask; one outside does', async () => {
    assert.equal(await attempt(`edit-file: ${join(folder, 'README.md')}`), 'allow');
    assert.equal(await attempt('edit-file: notes/todo.md'), 'allow', 'relative to where it works');
    assert.equal(await attempt(`edit-file: ${join(box.dir, 'pier', 'README.md')}`), 'asked');
    assert.equal(await attempt(`edit-file: ${join(folder, '..', 'elsewhere.md')}`), 'asked');
  });

  it('the folder spelled with other capitals is still its folder, where the disk ignores case', async (t) => {
    if (!existsSync(join(box.dir, 'DOCK'))) return t.skip('this disk minds case');
    assert.equal(await attempt(`edit-file: ${join(box.dir, 'DOCK', 'README.md')}`), 'allow');
  });

  it('a task the PM hands on goes on a card of its own, in progress, and is worked on that card’s branch of the project', async () => {
    await d.client.call('profiles.save', { name: 'Helper', soul: 'Does small jobs.', autonomy: 'ask' });
    const before = (await dockFeed()).length;
    await d.client.call('workspaces.send', { id: dock, text: 'delegate: check the README' });
    const card = await until(async () => (await dockFeed()).slice(before).find((p) => p.card?.kind === 'task') ?? null, 20_000, 'the task card');
    const rec = (await d.client.call('entities.get', { collection: 'sessions', id: card.follows!.slice('sessions/'.length) }))!.props;
    const scope = String(rec.scope);
    assert.match(scope, /^cards\//);
    const made = (await d.client.call('entities.get', { collection: 'cards', id: scope.slice('cards/'.length) }))!.props;
    assert.deepEqual([made.title, made.workspace, made.lane, made.size, made.adhoc], ['check the README', dock, 'in_progress', 'S', true]);
    // a worktree of the project on the card's own branch: never the library's folder, never your checkout
    assert.equal(execFileSync('git', ['-C', String(rec.cwd), 'rev-parse', '--abbrev-ref', 'HEAD'], { encoding: 'utf8' }).trim(), `drydock/${scope.replace('/', '-')}`);
    assert.equal(realpathSync(execFileSync('git', ['-C', String(rec.cwd), 'rev-parse', '--git-common-dir'], { encoding: 'utf8' }).trim()), realpathSync(join(folder, '.git')));
    await idle();
  });

  it('another MCP server’s tool still asks, whatever its arguments', async () => {
    assert.equal(await attempt(`use-tool: mcp__github__create_issue {"workspace":"${dock}"}`), 'asked');
  });

  it('a decision that is the user’s stays the user’s: the card stays, and the tool refuses an agent', async () => {
    assert.equal(await attempt('use-tool: mcp__drydock__techspec_approve {"spec":"x"}'), 'asked');
    assert.equal(await attempt('use-tool: mcp__drydock__plan_approve {}'), 'asked');
    assert.match(await attempt(`call-tool: techspec.settings {"workspace":"${dock}","required":false}`), /the user decides this, not an agent/);
    assert.equal(((await d.client.call('tools.call', { tool: 'techspec.settings', args: { workspace: dock } })).result as { required: boolean }).required, true, 'still on');
  });

  it('a risky command still asks', async () => {
    const before = (await dockFeed()).length;
    await d.client.call('workspaces.send', { id: dock, text: 'run-command: git push --force origin feature' });
    const card = await until(async () => (await dockFeed()).slice(before).find((p) => p.card?.kind === 'approval') ?? null, 20_000, 'asked');
    assert.match(String((card.card!.data as { guard?: string }).guard), /force-pushes/);
    await reject(card);
  });

  it('a read-only agent stays read-only inside its workspace', async () => {
    const reader = (await d.client.call('profiles.save', { name: 'Auditor', soul: 'Reads.', autonomy: 'read-only' })).id;
    await d.client.call('scopes.assign', { scope: `workspaces/${dock}`, profile: reader, role: 'worker' });
    assert.equal(await attempt(`edit-file: ${join(folder, 'README.md')}`, reader), 'reject');
    assert.equal(await attempt(`use-tool: mcp__drydock__techspec_settings {"workspace":"${dock}"}`, reader), 'reject');
  });
});

describe('keys out of an agent’s reach (docs/deploy-plan.md 11.2)', () => {
  /** What the fake agent said back to a message, by a line it starts with. */
  async function says(text: string, prefix: string): Promise<string> {
    const before = (await feed()).length;
    await d.client.call('workspaces.send', { id: ws, text });
    const post = await until(async () => (await feed()).slice(before).find((p) => (p.text ?? '').includes(prefix)), 20_000, prefix);
    await idle();
    return /: (\w+)/.exec(post.text!.slice(post.text!.indexOf(prefix)))![1];
  }

  it('its environment has no ssh-agent and no password manager session', async () => {
    assert.equal(await says('say-env: SSH_AUTH_SOCK', 'Env SSH_AUTH_SOCK'), 'unset');
    assert.equal(await says('say-env: BW_SESSION', 'Env BW_SESSION'), 'unset');
    assert.equal(await says('say-env: OP_SESSION_me', 'Env OP_SESSION_me'), 'unset');
    assert.equal(await says('say-env: AWS_SECRET_ACCESS_KEY', 'Env AWS_SECRET_ACCESS_KEY'), 'unset');
    assert.equal(await says('say-env: PATH', 'Env PATH'), 'set');
  });

  it('the keychain is refused outright, and reading Drydock’s token asks you first', async () => {
    const keychain = await run('security find-generic-password -s Drydock -a secrets-key -w');
    assert.deepEqual(keychain, { said: 'reject' });
    const token = await run('cat ~/.drydock/token');
    assert.ok('card' in token, 'it asks');
    await reject((token as { card: Post }).card);
  });
});
