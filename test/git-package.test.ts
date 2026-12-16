// GitHub and Gitea (docs/git-plan.md step 5), against a fake of each server:
// two workspaces, one on github.com and one on a Gitea server, each found from
// its remote (pushes go to bare repositories through git's pushInsteadOf).
// Nothing is pushed where a workspace does not allow it; where it does, a card's
// version is pushed and its pull request opened on its own server; CI set to
// block holds landing while it runs, fails or cannot be read; landed, main is
// never pushed and the pull request stays open to be merged on the server. Against the fake agent.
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
let d: Proc;
let dev: string;

/** A fake server: what it was asked, the CI it reports, its pull requests. GitHub's API at its root; Gitea's under /api/v1. */
interface Fake {
  server: Server;
  url: string;
  calls: { method: string; path: string; body: any; auth: string }[];
  ci: unknown;
  prs: Map<number, { state: string; merged: boolean; head?: string; title?: string; base?: string }>;
  broken: boolean;
}
function fake(kind: 'github' | 'gitea', repo: string): Promise<Fake> {
  const f: Fake = { server: null as never, url: '', calls: [], ci: null, prs: new Map(), broken: false };
  const root = kind === 'github' ? '' : '/api/v1';
  const auth = kind === 'github' ? 'Bearer ghp_test' : 'token gt_test';
  f.server = createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      const body = raw ? JSON.parse(raw) : null;
      const send = (status: number, out: unknown) => (res.writeHead(status, { 'content-type': 'application/json' }), res.end(JSON.stringify(out)));
      // the repositories you can reach: GitHub's /user/repos, Gitea's /repos/search
      if (req.url!.startsWith(`${root}/user/repos`) || req.url!.startsWith(`${root}/repos/search`)) {
        f.calls.push({ method: req.method!, path: req.url!, body, auth: String(req.headers.authorization) });
        if (req.headers.authorization !== auth) return send(401, { message: 'Bad credentials' });
        const list = [{ name: repo.split('/')[1], full_name: repo, description: `The ${repo} repository`, private: true, clone_url: `${f.url}/${repo}.git`, ssh_url: `git@example:${repo}.git`, updated_at: '2026-11-01T00:00:00Z' }, { name: 'other', full_name: 'acme/other', description: null, private: false, clone_url: `${f.url}/acme/other.git`, ssh_url: 'git@example:acme/other.git', updated_at: '2026-10-01T00:00:00Z' }];
        return send(200, kind === 'github' ? list : { ok: true, data: list });
      }
      // the repository itself: its default branch
      if (req.url === `${root}/repos/${repo}` && req.method === 'GET') {
        if (req.headers.authorization !== auth) return send(401, { message: 'Bad credentials' });
        return send(200, { full_name: repo, default_branch: 'main' });
      }
      if (!req.url!.startsWith(`${root}/repos/${repo}/`)) return send(404, { message: `not here: ${req.url}` });
      const path = req.url!.slice(root.length + `/repos/${repo}`.length);
      f.calls.push({ method: req.method!, path, body, auth: String(req.headers.authorization) });
      if (req.headers.authorization !== auth) return send(401, { message: 'Bad credentials' });
      let m: RegExpExecArray | null;
      if (req.method === 'POST' && path === '/pulls') {
        const number = f.prs.size + 1;
        f.prs.set(number, { state: 'open', merged: false, head: body.head, title: body.title, base: body.base });
        return send(201, { number, html_url: `${f.url}/${repo}/pulls/${number}`, state: 'open', title: body.title, base: { ref: body.base }, head: { ref: body.head } });
      }
      if (req.method === 'GET' && path.startsWith('/pulls?')) {
        const head = new URL(path, 'http://x').searchParams.get('head');
        const list = [...f.prs.entries()].map(([number, p]) => ({ number, html_url: `${f.url}/${repo}/pulls/${number}`, state: p.state, merged: p.merged, title: p.title, base: { ref: p.base }, head: { ref: p.head } }));
        return send(200, head ? list.filter((p) => `${repo.split('/')[0]}:${p.head.ref}` === head) : list);
      }
      if ((m = /^\/pulls\/(\d+)$/.exec(path))) {
        const pr = f.prs.get(Number(m[1]))!;
        if (req.method === 'PATCH' && body.state) pr.state = body.state;
        return send(200, { number: Number(m[1]), state: pr.state, merged: pr.merged });
      }
      if (/^\/pulls\/\d+\/reviews$/.test(path)) return send(200, [{ id: 7, user: { login: 'maya' }, state: 'REQUEST_CHANGES', body: 'One thing' }]);
      if (/^\/pulls\/\d+\/reviews\/7\/comments$/.test(path) && kind === 'gitea') return send(200, [{ user: { login: 'maya' }, path: 'checkout.txt', position: 1, body: 'Rename this' }]);
      if (/^\/pulls\/\d+\/comments$/.test(path) && kind === 'github') return send(200, [{ user: { login: 'maya' }, path: 'checkout.txt', line: 1, body: 'Rename this' }]);
      if (/^\/issues\/\d+\/comments$/.test(path)) return send(201, {});
      if (f.broken) return send(500, { message: 'down' });
      if (/^\/commits\/\w+\/check-runs$/.test(path) && kind === 'github') return send(200, f.ci);
      if (/^\/commits\/\w+\/status$/.test(path) && kind === 'gitea') return send(200, f.ci);
      send(404, { message: `not faked: ${req.method} ${path}` });
    });
  });
  return new Promise((r) => f.server.listen(0, '127.0.0.1', () => ((f.url = `http://127.0.0.1:${(f.server.address() as { port: number }).port}`), r(f))));
}

let gh: Fake;
let gt: Fake;
const ws: Record<'shop' | 'garage', string> = { shop: '', garage: '' };
const bare: Record<'shop' | 'garage', string> = { shop: join(box.dir, 'shop.git'), garage: join(box.dir, 'garage.git') };
const folder = (n: 'shop' | 'garage') => join(box.dir, n);

const git = (dir: string, ...args: string[]) => execFileSync('git', ['-C', dir, '-c', 'user.name=K', '-c', 'user.email=k@x', ...args], { encoding: 'utf8' }).trim();
const feed = async (scope: string) => (await d.client.call('home.feed', { scope, limit: 200 })) as Post[];
const idle = () => until(async () => ((await d.client.call('entities.list', { collection: 'sessions', limit: 500 })).every((s) => ['closed', 'failed', 'ready'].includes(String(s.props.status))) ? true : null), 30_000, 'agents idle');
const tool = async (t: string, args: object) => ((await d.client.call('tools.call', { tool: `git.${t}`, args })) as any).result;
const setOf = async (card: string) => (await d.client.call('entities.query', { collection: 'changesets', where: { scope: `cards/${card}` } })).at(-1)!;
const work = async (where: 'shop' | 'garage', title: string, file: string, phase?: string) => {
  const card = (await d.client.call('entities.save', { collection: 'cards', props: { title, workspace: ws[where], lane: 'queued', ...(phase ? { phase } : {}) } })).id;
  await d.client.call('scopes.assign', { scope: `cards/${card}`, profile: dev, role: 'worker' });
  await d.client.call('scopes.say', { scope: `cards/${card}`, to: dev, text: `write:${file}=${title.replace(/ /g, '_')} submit: ${title}` });
  await until(async () => ((await setOf(card))?.props.status === 'ready' ? true : null), 30_000, `${title} ready`);
  await idle();
  return card;
};

before(async () => {
  gh = await fake('github', 'acme/shop');
  gt = await fake('gitea', 'acme/garage');
  const bin = join(box.dir, 'bin');
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, 'claude'), `#!/bin/sh\ncase "$1" in --version) echo "2.1.314 (Claude Code)";; auth) echo '{"loggedIn":true,"authMethod":"claude.ai","apiProvider":"firstParty","subscriptionType":"max"}';; esac\n`, { mode: 0o755 });
  Object.assign(box.env, { DRYDOCK_WAKE_MS: '300', DRYDOCK_ACP_AGENT: JSON.stringify({ command: process.execPath, args: ['--import', TSX, join(import.meta.dirname, 'fixtures', 'fake-agent.ts')] }) });
  d = await box.start();
  await d.client.call('providers.scan');
  await d.client.call('providers.save', { name: 'openai', kind: 'openai', key: 'sk-test-0000000000' });
  for (const source of ['bundled:board', 'bundled:git']) await d.client.call('packages.enable', { name: (await d.client.call('packages.install', { source })).name });
  // each workspace's remote as its server names it; pushes go to a bare repository instead
  const remotes = { shop: 'https://github.com/acme/shop.git', garage: `${gt.url}/acme/garage.git` };
  for (const n of ['shop', 'garage'] as const) {
    mkdirSync(folder(n), { recursive: true });
    git(box.dir, 'init', '-q', '--bare', bare[n]);
    git(folder(n), 'init', '-q', '-b', 'main');
    writeFileSync(join(folder(n), 'README.md'), `# ${n}\n`);
    git(folder(n), 'add', '-A');
    git(folder(n), 'commit', '-q', '-m', 'Start');
    git(folder(n), 'config', `url.${bare[n]}.pushInsteadOf`, remotes[n]);
    ws[n] = (await d.client.call('workspaces.create', { name: n, folder: { mode: 'existing', path: folder(n) }, pm: false })).id;
    await d.client.call('workspaces.setRemote', { id: ws[n], url: remotes[n] });
    git(folder(n), 'push', '-q', 'origin', 'main');
  }
  await d.client.call('secrets.set', { name: 'github-token', value: 'ghp_test' });
  await d.client.call('secrets.set', { name: 'gitea-token', value: 'gt_test' });
  // the Gitea server is listed once, for every workspace; github.com's API is the fake's
  await tool('settings', { giteaServers: [gt.url], githubApi: gh.url });
  dev = (await d.client.call('profiles.save', { name: 'Ana', soul: 'A developer.', autonomy: 'ask' })).id;
});
after(async () => {
  await d?.kill();
  gh?.server.close();
  gt?.server.close();
  box.cleanup();
});

describe('GitHub and Gitea', () => {
  it('asks to push, to read both tokens and for the internet: the user approves that when turning it on', async () => {
    const caps = (await d.client.call('packages.list')).find((p) => p.name === 'git')!.capabilities as { push: boolean; secrets: string[]; network: string };
    assert.deepEqual([caps.push, [...caps.secrets].sort(), caps.network], [true, ['gitea-token', 'github-token'], 'internet']);
    await assert.rejects(tool('settings', { giteaServers: ['git.example.com'] }), /is not a server address/);
    // its section on Settings › Code hosting: GitHub or Gitea, and a token for it
    const { credentials } = await d.client.call('ui.contributions');
    assert.deepEqual(credentials.map((c) => [c.package, c.title, c.secrets.map((s) => [s.label, s.name])]), [['git', 'Git integration', [['GitHub', 'github-token'], ['Gitea', 'gitea-token']]]]);
  });

  it('offers your repositories to clone a new workspace from: GitHub, and each Gitea server listed', async () => {
    const { repositories } = await d.client.call('ui.contributions');
    assert.deepEqual(repositories, [{ package: 'git', sources: 'git.sources', list: 'git.repos' }]);
    assert.deepEqual(await tool('sources', {}), [{ id: 'github', label: 'GitHub', ready: true }, { id: `gitea:${gt.url}`, label: 'Gitea · 127.0.0.1', ready: true }]);
    const onGitea = await tool('repos', { source: `gitea:${gt.url}` });
    assert.deepEqual(onGitea[0], { name: 'garage', fullName: 'acme/garage', description: 'The acme/garage repository', private: true, httpUrl: `${gt.url}/acme/garage.git`, sshUrl: 'git@example:acme/garage.git', updatedAt: '2026-11-01T00:00:00Z' });
    assert.deepEqual((await tool('repos', { source: 'github', query: 'oth' })).map((r: any) => r.fullName), ['acme/other']);
    await assert.rejects(tool('repos', { source: 'gitea:https://nowhere.example' }), /there is no source/);
    // these were reads, not pull requests
    gh.calls.length = 0;
    gt.calls.length = 0;
  });

  it('where a workspace does not allow pushing, nothing goes anywhere', async () => {
    const card = await work('garage', 'Bookings', 'bookings.txt');
    assert.equal(gh.calls.length + gt.calls.length, 0);
    assert.equal(git(bare.garage, 'branch', '--list', 'drydock/*'), '');
    await d.client.call('changes.approve', { ids: [(await setOf(card)).id] });
    assert.equal(gh.calls.length + gt.calls.length, 0);
  });

  it('on Gitea: pushed, opened with its token; its statuses and review comments shown; CI that runs, fails or cannot be read holds landing; landed, main never pushed, the pull request left open', async () => {
    await d.client.call('workspaces.setGit', { id: ws.garage, push: true });
    await tool('settings', { workspace: ws.garage, ci: 'block' });
    const card = await work('garage', 'Checkout', 'checkout.txt');
    const cs = await setOf(card);
    const opened = await until(() => gt.calls.find((c) => c.method === 'POST' && c.path === '/pulls') ?? null, 10_000, 'opened on Gitea');
    assert.deepEqual([opened.auth, opened.body.title, opened.body.head, opened.body.base], ['token gt_test', 'Checkout', cs.props.branch, 'main']);
    assert.equal(gh.calls.length, 0, 'nothing went to GitHub');
    assert.equal(git(bare.garage, 'rev-parse', String(cs.props.branch)), git(folder('garage'), 'rev-parse', String(cs.props.branch)));
    await until(async () => ((await feed(`cards/${card}`)).some((p) => p.text === `Opened pull request #1 on Gitea: ${gt.url}/acme/garage/pulls/1`) ? true : null), 10_000, 'said in the card’s thread');
    // Gitea's commit statuses, the latest per context, as checks
    gt.ci = { state: 'pending', statuses: [{ id: 1, context: 'ci/build', status: 'failure' }, { id: 2, context: 'ci/build', status: 'pending' }] };
    const st = await tool('status', { changeset: cs.id });
    assert.deepEqual([st.server, st.number, st.checks, st.reviews[0].state, st.comments], ['Gitea', 1, [{ name: 'ci/build', status: 'in_progress', conclusion: null, url: null }], 'request_changes', [{ user: 'maya', path: 'checkout.txt', line: 1, body: 'Rename this', url: null }]]);
    await assert.rejects(d.client.call('changes.approve', { ids: [cs.id] }), /CI is still running on Gitea: ci\/build/);
    gt.ci = { state: 'failure', statuses: [{ id: 3, context: 'ci/build', status: 'error' }] };
    await assert.rejects(d.client.call('changes.approve', { ids: [cs.id] }), /CI failed on Gitea: ci\/build/);
    gt.broken = true;
    await assert.rejects(d.client.call('changes.approve', { ids: [cs.id] }), /CI could not be read from Gitea/);
    assert.equal((await tool('status', { changeset: cs.id })).checks, null, 'the panel says so, and still shows the pull request');
    gt.broken = false;
    gt.ci = { state: 'success', statuses: [{ id: 4, context: 'ci/build', status: 'success' }] };
    await d.client.call('changes.approve', { ids: [cs.id] });
    // Drydock never pushes to main: the pull request stays open, to be merged on the server
    await until(() => gt.calls.find((c) => c.method === 'POST' && /\/issues\/1\/comments$/.test(c.path) && /never pushes to `main`/.test(String(c.body?.body))) ?? null, 10_000, 'told on Gitea');
    assert.equal(gt.prs.get(1)!.state, 'open');
    assert.notEqual(git(bare.garage, 'rev-parse', 'main'), git(folder('garage'), 'rev-parse', 'main'), 'main not pushed');
  });

  it('on GitHub, found from its github.com remote: pushed, opened with its token, its line comments shown, landed, main never pushed', async () => {
    await d.client.call('workspaces.setGit', { id: ws.shop, push: true });
    const card = await work('shop', 'Cart', 'cart.txt');
    const cs = await setOf(card);
    const opened = await until(() => gh.calls.find((c) => c.method === 'POST' && c.path === '/pulls') ?? null, 10_000, 'opened on GitHub');
    assert.deepEqual([opened.auth, opened.body.head], ['Bearer ghp_test', cs.props.branch]);
    gh.ci = { check_runs: [{ name: 'test', status: 'completed', conclusion: 'success' }] };
    const st = await tool('status', { changeset: cs.id });
    assert.deepEqual([st.server, st.checks.map((c: any) => c.conclusion), st.comments[0].line], ['GitHub', ['success'], 1]);
    await d.client.call('changes.approve', { ids: [cs.id] });
    await until(() => gh.calls.find((c) => c.method === 'POST' && /\/issues\/1\/comments$/.test(c.path) && /never pushes to `main`/.test(String(c.body?.body))) ?? null, 10_000, 'told on GitHub');
    assert.equal(gh.prs.get(1)!.state, 'open');
    assert.notEqual(git(bare.shop, 'rev-parse', 'main'), git(folder('shop'), 'rev-parse', 'main'), 'main not pushed');
    assert.equal(gt.prs.size, 1, 'Gitea saw only its own workspace’s pull request');
  });
  it('a branch of your own: its pull request found on the server, or opened there into the default branch; never from main', async () => {
    const remote = 'https://github.com/acme/shop.git';
    let r = await tool('branch_pr', { workspace: ws.shop, branch: 'feature/hours', remote });
    assert.deepEqual([r.server, r.ready, r.repo, r.base, r.pr], ['GitHub', true, 'acme/shop', 'main', null]);
    const pr = await tool('open_pr', { workspace: ws.shop, branch: 'feature/hours', remote, title: 'Opening hours', body: 'Shows them.' });
    assert.deepEqual([pr.title, pr.base, pr.state], ['Opening hours', 'main', 'open']);
    const posted = gh.calls.filter((c) => c.method === 'POST' && c.path === '/pulls').at(-1)!;
    assert.deepEqual([posted.body.head, posted.body.base, posted.auth], ['feature/hours', 'main', 'Bearer ghp_test']);
    r = await tool('branch_pr', { workspace: ws.shop, branch: 'feature/hours', remote });
    assert.equal(r.pr.number, pr.number);
    assert.equal((await tool('open_pr', { workspace: ws.shop, branch: 'feature/hours', remote })).number, pr.number, 'the open one, not a second');
    await assert.rejects(tool('open_pr', { workspace: ws.shop, branch: 'main', remote }), /is the main branch/);
    r = await tool('branch_pr', { workspace: ws.shop, branch: 'x', remote: 'https://example.com/a/b.git' });
    assert.equal(r.ready, false);
  });
  it('a branch for each phase: its cards land on phases/<name>, pushed; one pull request into main when the phase lands; main never pushed', async () => {
    const before = git(bare.shop, 'rev-parse', 'main');
    const opened = gh.calls.filter((c) => c.method === 'POST' && c.path === '/pulls').length;
    const a = await work('shop', 'Menu', 'menu.txt', 'Launch');
    const b = await work('shop', 'Prices', 'prices.txt', 'Launch');
    const [sa, sb] = [await setOf(a), await setOf(b)];
    assert.deepEqual([sa.props.target, sb.props.target], ['phases/launch', 'phases/launch']);
    assert.equal(gh.calls.filter((c) => c.method === 'POST' && c.path === '/pulls').length, opened, 'no pull request for each card');
    await d.client.call('changes.approve', { ids: [sa.id, sb.id] });
    const pr = await until(() => gh.calls.find((c) => c.method === 'POST' && c.path === '/pulls' && c.body.head === 'phases/launch') ?? null, 15_000, 'the phase’s pull request');
    assert.deepEqual([pr.body.base, pr.body.title], ['main', 'Launch']);
    assert.match(pr.body.body, /- \*\*Menu\*\*[\s\S]*- \*\*Prices\*\*/);
    assert.equal(git(bare.shop, 'rev-parse', 'phases/launch'), git(folder('shop'), 'rev-parse', 'phases/launch'), 'the phase branch pushed');
    assert.equal(git(bare.shop, 'rev-parse', 'main'), before, 'main never pushed');
    assert.ok(!git(folder('shop'), 'log', '--format=%s', 'main').includes('Menu'), 'nothing landed on main here either');
    const rec = (await d.client.call('entities.query', { collection: 'git_prs', where: { phase: 'Launch' } }))[0];
    assert.equal(rec.props.state, 'open');
    // the next phase starts on top of this one while its pull request is open
    const c = await work('shop', 'Hours', 'hours2.txt', 'Grow');
    const sc = await setOf(c);
    assert.equal(sc.props.target, 'phases/grow');
    assert.equal(git(folder('shop'), 'merge-base', '--is-ancestor', 'phases/launch', 'phases/grow') === '', true, 'stacked on the open phase');
  });
});
