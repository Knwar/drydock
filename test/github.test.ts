// The GitHub package (docs/git-plan.md step 5), against a fake GitHub API and a
// bare repository as the remote: nothing is pushed where the workspace does not
// allow it; where it does, a card's version is pushed and its pull request
// opened; with CI set to block, landing waits for it; landed, the target is
// pushed and the pull request closed with the commit. Against the fake agent.
import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import type { Post } from '@drydock/sdk';
import { Sandbox, until, type Proc } from './helpers.js';

const box = new Sandbox();
const TSX = createRequire(import.meta.url).resolve('tsx');
const repo = join(box.dir, 'shop');
const remote = join(box.dir, 'remote.git');
let d: Proc;
let ws: string;
let dev: string;
let server: Server;
let api: string;

// the fake GitHub: what it was asked, and the CI it reports
const calls: { method: string; path: string; body: any }[] = [];
let ci: { name: string; status: string; conclusion: string | null }[] = [];
const prs = new Map<number, { state: string; merged: boolean }>();

const git = (dir: string, ...args: string[]) => execFileSync('git', ['-C', dir, '-c', 'user.name=K', '-c', 'user.email=k@x', ...args], { encoding: 'utf8' }).trim();
const feed = async (scope: string) => (await d.client.call('home.feed', { scope, limit: 200 })) as Post[];
const idle = () => until(async () => ((await d.client.call('entities.list', { collection: 'sessions', limit: 500 })).every((s) => ['closed', 'failed', 'ready'].includes(String(s.props.status))) ? true : null), 30_000, 'agents idle');
const tool = async (t: string, args: object) => ((await d.client.call('tools.call', { tool: `github.${t}`, args })) as any).result;
const setOf = async (card: string) => (await d.client.call('entities.query', { collection: 'changesets', where: { scope: `cards/${card}` } })).at(-1)!;
const work = async (title: string, file: string) => {
  const card = (await d.client.call('entities.save', { collection: 'cards', props: { title, workspace: ws, lane: 'queued' } })).id;
  await d.client.call('scopes.assign', { scope: `cards/${card}`, profile: dev, role: 'worker' });
  await d.client.call('scopes.say', { scope: `cards/${card}`, to: dev, text: `write:${file}=${title.replace(/ /g, '_')} submit: ${title}` });
  await until(async () => ((await setOf(card))?.props.status === 'ready' ? true : null), 30_000, `${title} ready`);
  await idle();
  return card;
};

before(async () => {
  server = createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      const body = raw ? JSON.parse(raw) : null;
      const path = req.url!;
      calls.push({ method: req.method!, path, body });
      const send = (status: number, out: unknown) => (res.writeHead(status, { 'content-type': 'application/json' }), res.end(JSON.stringify(out)));
      if (req.headers.authorization !== 'Bearer ghp_test') return send(401, { message: 'Bad credentials' });
      let m: RegExpExecArray | null;
      if (req.method === 'POST' && path === '/repos/acme/shop/pulls') {
        const number = prs.size + 1;
        prs.set(number, { state: 'open', merged: false });
        return send(201, { number, html_url: `https://github.com/acme/shop/pull/${number}`, state: 'open' });
      }
      if ((m = /^\/repos\/acme\/shop\/pulls\/(\d+)$/.exec(path))) {
        const pr = prs.get(Number(m[1]))!;
        if (req.method === 'PATCH' && body.state) pr.state = body.state;
        return send(200, { number: Number(m[1]), state: pr.state, merged: pr.merged });
      }
      if (/^\/repos\/acme\/shop\/pulls\/\d+\/(comments|reviews)$/.test(path)) return send(200, path.endsWith('reviews') ? [{ user: { login: 'maya' }, state: 'APPROVED', body: 'Ship it' }] : []);
      if (/^\/repos\/acme\/shop\/issues\/\d+\/comments$/.test(path)) return send(201, {});
      if (/^\/repos\/acme\/shop\/commits\/\w+\/check-runs$/.test(path)) return send(200, { check_runs: ci.map((c) => ({ ...c, html_url: null })) });
      send(404, { message: `not faked: ${req.method} ${path}` });
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  api = `http://127.0.0.1:${(server.address() as { port: number }).port}`;

  mkdirSync(repo, { recursive: true });
  git(box.dir, 'init', '-q', '--bare', remote);
  git(repo, 'init', '-q', '-b', 'main');
  writeFileSync(join(repo, 'README.md'), '# Shop\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'Start');
  const bin = join(box.dir, 'bin');
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, 'claude'), `#!/bin/sh\ncase "$1" in --version) echo "2.1.314 (Claude Code)";; auth) echo '{"loggedIn":true,"authMethod":"claude.ai","apiProvider":"firstParty","subscriptionType":"max"}';; esac\n`, { mode: 0o755 });
  Object.assign(box.env, { DRYDOCK_WAKE_MS: '300', DRYDOCK_ACP_AGENT: JSON.stringify({ command: process.execPath, args: ['--import', TSX, join(import.meta.dirname, 'fixtures', 'fake-agent.ts')] }) });
  d = await box.start();
  await d.client.call('providers.scan');
  await d.client.call('providers.save', { name: 'openai', kind: 'openai', key: 'sk-test-0000000000' });
  for (const source of ['bundled:board', 'bundled:github']) await d.client.call('packages.enable', { name: (await d.client.call('packages.install', { source })).name });
  ws = (await d.client.call('workspaces.create', { name: 'Shop', folder: { mode: 'existing', path: repo }, pm: false })).id;
  await d.client.call('workspaces.setRemote', { id: ws, url: remote });
  git(repo, 'push', '-q', 'origin', 'main');
  await d.client.call('secrets.set', { name: 'github-token', value: 'ghp_test' });
  await tool('settings', { apiUrl: api });
  await tool('settings', { workspace: ws, repo: 'acme/shop', ci: 'block' });
  dev = (await d.client.call('profiles.save', { name: 'Ana', soul: 'A developer.', autonomy: 'ask' })).id;
});
after(async () => {
  await d?.kill();
  server?.close();
  box.cleanup();
});

describe('GitHub', () => {
  it('asks to push, to read its token and for the internet: the user approves that when turning it on', async () => {
    const pkg = (await d.client.call('packages.list')).find((p) => p.name === 'github')!;
    const caps = pkg.capabilities as { push: boolean; secrets: string[]; network: string };
    assert.deepEqual([caps.push, caps.secrets, caps.network], [true, ['github-token'], 'internet']);
  });

  it('where the workspace does not allow pushing, nothing goes to GitHub', async () => {
    const card = await work('Cart', 'cart.txt');
    assert.equal(calls.length, 0);
    assert.equal(git(remote, 'branch', '--list', 'drydock/*'), '', 'no branch on the remote');
    await d.client.call('changes.approve', { ids: [(await setOf(card)).id] });
    assert.equal(calls.length, 0);
  });

  it('where it does: the version is pushed and its pull request opened; CI holds landing; landed, the target is pushed and the pull request closed', async () => {
    await d.client.call('workspaces.setGit', { id: ws, push: true });
    const card = await work('Checkout', 'checkout.txt');
    const cs = await setOf(card);
    const opened = await until(() => calls.find((c) => c.method === 'POST' && c.path === '/repos/acme/shop/pulls') ?? null, 10_000, 'the pull request opened');
    assert.deepEqual([opened.body.title, opened.body.head, opened.body.base], ['Checkout', cs.props.branch, 'main']);
    assert.match(opened.body.body, /^Checkout\n\n---\nFrom Drydock: the card cards\/\w+, version 1\.$/);
    assert.equal(git(remote, 'rev-parse', String(cs.props.branch)), git(repo, 'rev-parse', String(cs.props.branch)), 'the branch is on the remote');
    await until(async () => ((await feed(`cards/${card}`)).some((p) => p.text === 'Opened pull request #1 on GitHub: https://github.com/acme/shop/pull/1') ? true : null), 10_000, 'said in the card’s thread');
    // the pull-request page's panel
    ci = [{ name: 'test', status: 'in_progress', conclusion: null }];
    const status = await tool('status', { changeset: cs.id });
    assert.deepEqual([status.number, status.state, status.checks.map((c: any) => c.name), status.reviews[0]], [1, 'open', ['test'], { user: 'maya', state: 'approved', body: 'Ship it' }]);
    // CI blocks landing while it runs, and when it fails
    await assert.rejects(d.client.call('changes.approve', { ids: [cs.id] }), /CI is still running on GitHub: test/);
    ci = [{ name: 'test', status: 'completed', conclusion: 'failure' }];
    await assert.rejects(d.client.call('changes.approve', { ids: [cs.id] }), /CI failed on GitHub: test/);
    ci = [{ name: 'test', status: 'completed', conclusion: 'success' }];
    await d.client.call('changes.approve', { ids: [cs.id] });
    await until(() => (prs.get(1)!.state === 'closed' ? true : null), 10_000, 'the pull request closed');
    assert.equal(git(remote, 'rev-parse', 'main'), git(repo, 'rev-parse', 'main'), 'main pushed');
    assert.match(calls.find((c) => /\/issues\/1\/comments$/.test(c.path))!.body.body, /^Landed in Drydock as \w{12} on `main`\.$/);
    assert.equal((await d.client.call('entities.get', { collection: 'github_prs', id: cs.id }))!.props.state, 'closed');
  });
});
