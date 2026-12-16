// GitHub and Gitea: a workspace's work as pull requests on the server its code
// lives on. Each new version of a change set (a card's work, or a pull request
// started in Drydock) is pushed and its pull request opened or updated; landed in
// Drydock, the target is pushed and the pull request closed with the commit, except
// the main branch, which Drydock never pushes to: its pull request stays open to be
// merged on the server; turned down, closed. Which server is a workspace's own: found from its remote
// (github.com, or a Gitea server listed in the settings) or set for it. Pushing
// uses the core's push capability (this computer's git sign-in, only in
// workspaces that allow it); each server's API, its token secret. Nothing
// happens in a workspace that does not allow pushing, or that is on neither.

type Kind = 'github' | 'gitea';
/** Where a workspace's pull requests go: the server, its API, the repository, and whether CI blocks landing. */
interface Where {
  kind: Kind;
  api: string;
  repo: string;
  ci: 'show' | 'block';
}
interface Check {
  name: string;
  status: string;
  conclusion: string | null;
  url: string | null;
}

const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
const fail = (msg: string): never => {
  throw new Error(msg);
};
const CLOSED = ['applied', 'rejected', 'reverted'];
const NAME: Record<Kind, string> = { github: 'GitHub', gitea: 'Gitea' };
const strip = (url: string) => url.replace(/\/+$/, '');

/** A remote's server and repository: https://host/owner/name(.git), git@host:owner/name(.git), ssh://git@host:port/owner/name(.git). */
export function parseRemote(remote: string): { host: string; repo: string } | null {
  const m = /^(?:https?:\/\/(?:[^@/]+@)?([^/:]+)(?::\d+)?\/|ssh:\/\/(?:[^@/]+@)?([^/:]+)(?::\d+)?\/|[^@\s/]+@([^:/]+):)([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/.exec(remote.trim());
  return m ? { host: (m[1] ?? m[2] ?? m[3]).toLowerCase(), repo: `${m[4]}/${m[5]}` } : null;
}

const hostOf = (url: string) => {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return '';
  }
};

async function global(ctx: any): Promise<{ giteaServers: string[]; githubApi: string }> {
  const g = await ctx.host.get('git_settings', 'global');
  return { giteaServers: ((g?.props.giteaServers as string[] | undefined) ?? []).map(strip), githubApi: strip(str(g?.props.githubApi)) };
}

/** A workspace's settings as saved (what is not set is found from its remote). */
async function saved(ctx: any, workspace: string): Promise<{ kind: Kind | ''; server: string; repo: string; ci: 'show' | 'block' }> {
  const s = await ctx.host.get('git_settings', workspace);
  return { kind: (s?.props.kind as Kind | undefined) ?? '', server: strip(str(s?.props.server)), repo: str(s?.props.repo), ci: s?.props.ci === 'block' ? 'block' : 'show' };
}

/** Where a workspace's pull requests go, given its remote: null when it is on neither GitHub nor a known Gitea server. */
async function whereOf(ctx: any, workspace: string, remote: string): Promise<Where | null> {
  const s = await saved(ctx, workspace);
  const g = await global(ctx);
  const parsed = parseRemote(remote);
  const gitea = parsed ? g.giteaServers.find((x) => hostOf(x) === parsed.host) : undefined;
  const kind: Kind | null = s.kind || (parsed?.host === 'github.com' ? 'github' : gitea ? 'gitea' : null);
  const repo = s.repo || parsed?.repo || '';
  if (!kind || !repo) return null;
  if (kind === 'github') return { kind, api: s.server || g.githubApi || 'https://api.github.com', repo, ci: s.ci };
  const server = s.server || gitea || '';
  if (!server) return null;
  return { kind, api: server.endsWith('/api/v1') ? server : `${server}/api/v1`, repo, ci: s.ci };
}

/** A call to a server's REST API, signed in with its token: GitHub's Bearer, Gitea's token. */
async function call(ctx: any, kind: Kind, api: string, method: string, path: string, body?: unknown): Promise<any> {
  const token = await ctx.host.secret(kind === 'github' ? 'github-token' : 'gitea-token');
  const auth = kind === 'github' ? { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28' } : { authorization: `token ${token}`, accept: 'application/json' };
  const r = await fetch(`${api}${path}`, { method, headers: { ...auth, 'user-agent': 'drydock-git', ...(body ? { 'content-type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
  if (!r.ok) throw new Error(`${NAME[kind]} ${method} ${path}: ${r.status} ${(await r.text()).slice(0, 200)}`);
  return r.status === 204 ? null : r.json();
}

/** CI on a commit, the same shape from both: GitHub's check runs, Gitea's commit statuses (the latest per context). */
async function checksOf(ctx: any, kind: Kind, api: string, repo: string, sha: string): Promise<Check[]> {
  if (kind === 'github') {
    const r = await call(ctx, kind, api, 'GET', `/repos/${repo}/commits/${sha}/check-runs`);
    return (r.check_runs ?? []).map((c: any) => ({ name: String(c.name), status: String(c.status), conclusion: c.conclusion ?? null, url: c.html_url ?? null }));
  }
  const r = await call(ctx, kind, api, 'GET', `/repos/${repo}/commits/${sha}/status`);
  const latest = new Map<string, any>();
  for (const st of r.statuses ?? []) if (!latest.has(st.context) || Number(st.id) > Number(latest.get(st.context).id)) latest.set(st.context, st);
  const CONCLUSION: Record<string, string> = { success: 'success', failure: 'failure', error: 'failure', warning: 'neutral' };
  return [...latest.values()].map((st) => (st.status === 'pending' ? { name: String(st.context), status: 'in_progress', conclusion: null, url: st.target_url || null } : { name: String(st.context), status: 'completed', conclusion: CONCLUSION[st.status] ?? 'neutral', url: st.target_url || null }));
}

/** Review comments on lines: GitHub's on the pull request, Gitea's under each review. */
async function commentsOf(ctx: any, rec: any, reviews: any[]): Promise<{ user: string; path: string | null; line: number | null; body: string; url: string | null }[]> {
  const { kind, api, repo, number } = rec.props;
  const raw = kind === 'github' ? await call(ctx, kind, api, 'GET', `/repos/${repo}/pulls/${number}/comments`) : (await Promise.all(reviews.map((r) => call(ctx, kind, api, 'GET', `/repos/${repo}/pulls/${number}/reviews/${r.id}/comments`)))).flat();
  return (raw ?? []).map((c: any) => ({ user: c.user?.login ?? '', path: c.path ?? null, line: c.line ?? c.position ?? c.original_position ?? null, body: String(c.body ?? ''), url: c.html_url ?? null }));
}

/** A pull request, as the Code tab shows it. */
const prLine = (p: any) => ({ number: Number(p.number), url: String(p.html_url ?? ''), state: p.merged || p.merged_at ? 'merged' : String(p.state ?? 'open'), title: String(p.title ?? ''), base: String(p.base?.ref ?? ''), draft: !!p.draft });

/** A branch's server, its token, and the main branch it would go into; or why there is none. */
async function branchWhere(ctx: any, args: any): Promise<{ where: Where; branch: string; base: string } | { server: string | null; ready: false; reason: string }> {
  const workspace = str(args?.workspace).replace(/^workspaces\//, '');
  const branch = str(args?.branch);
  if (!workspace || !branch) fail('give the workspace and the branch');
  const where = await whereOf(ctx, workspace, str(args?.remote));
  if (!where) return { server: null, ready: false, reason: 'its remote is on neither GitHub nor a Gitea server listed in the git settings' };
  if (!(await hasSecret(ctx, where.kind === 'github' ? 'github-token' : 'gitea-token'))) return { server: NAME[where.kind], ready: false, reason: `add the ${NAME[where.kind]} token under Settings › Code hosting` };
  const repo = await call(ctx, where.kind, where.api, 'GET', `/repos/${where.repo}`);
  return { where, branch, base: String(repo?.default_branch || 'main') };
}

/** A branch's pull request: the open one, else the most recent. */
async function prOf(ctx: any, where: Where, branch: string) {
  const list: any[] =
    where.kind === 'github'
      ? await call(ctx, 'github', where.api, 'GET', `/repos/${where.repo}/pulls?head=${encodeURIComponent(`${where.repo.split('/')[0]}:${branch}`)}&state=all&per_page=20`)
      : ((await call(ctx, 'gitea', where.api, 'GET', `/repos/${where.repo}/pulls?state=all&limit=50`)) ?? []).filter((p: any) => p.head?.ref === branch);
  const mine = (list ?? []).filter((p) => !p.head?.ref || p.head.ref === branch);
  const pick = mine.find((p) => p.state === 'open') ?? mine[0];
  return pick ? prLine(pick) : null;
}

/** A change set that lands on its phase's own branch (phases/<name>). */
const onPhase = (cs: any) => String(cs.props.target ?? '').startsWith('phases/');

/**
 * A phase landed on its own branch: the branch pushed, and its pull request opened
 * on the server into where it started (the main branch, or the last phase's branch
 * while that one is open), with the phase's digest. Once per phase (kept in git_prs).
 */
async function phasePr(ctx: any, cs: any): Promise<void> {
  const workspace = workspaceOf(cs);
  const m = cs.props.milestone as { phase: string; branch: string; into: string; title: string; body: string };
  const id = `phase-${workspace}-${m.phase}`.replace(/[^\w-]+/g, '-');
  if (!workspace || (await ctx.host.get('git_prs', id))) return;
  const pushed = await push(ctx, workspace, m.branch);
  if (!pushed) {
    await ctx.host.post({ scope: String(cs.props.workspace), text: `${m.title} landed on ${m.branch}. It is not pushed, as this workspace does not allow pushing: turn pushing on in its Code tab, and Drydock pushes it and opens its pull request.` }).catch(() => {});
    return;
  }
  const where = await whereOf(ctx, workspace, pushed.remote);
  if (!where) return;
  const open = await prOf(ctx, where, m.branch);
  const pr = open?.state === 'open' ? open : prLine(await call(ctx, where.kind, where.api, 'POST', `/repos/${where.repo}/pulls`, { title: m.title, body: m.body, head: m.branch, base: m.into }));
  await ctx.host.save({ collection: 'git_prs', id, props: { changeset: cs.id, kind: where.kind, api: where.api, repo: where.repo, number: pr.number, url: pr.url, state: 'open', head: pushed.commit, phase: m.phase } });
  await ctx.host.post({ scope: String(cs.props.workspace), text: `${m.title} landed: its pull request is open on ${NAME[where.kind]}, ${m.branch} into ${m.into}: ${pr.url}. Merge it there; Drydock then brings ${m.into} here up to date.` }).catch(() => {});
}

const workspaceOf = (cs: any): string | null => (typeof cs.props.workspace === 'string' ? cs.props.workspace.replace(/^workspaces\//, '') : null);

/** What the change set is called: a pull request's title, or its card's. */
async function titleOf(ctx: any, cs: any): Promise<string> {
  if (cs.props.pr) return String(cs.props.title ?? cs.props.branch);
  const scope = String(cs.props.scope);
  if (scope.startsWith('cards/')) {
    const card = await ctx.host.get('cards', scope.slice('cards/'.length)).catch(() => null);
    if (card?.props.title) return String(card.props.title);
  }
  return String(cs.props.summary ?? cs.props.branch).split('\n')[0].slice(0, 120);
}

/** Push a branch where the workspace allows it: the remote, or null when it does not (or there is none). */
async function push(ctx: any, workspace: string, branch: string): Promise<{ remote: string; commit: string } | null> {
  try {
    return await ctx.host.push({ workspace, branch });
  } catch (e) {
    if (/does not allow pushing|no remote/.test(String((e as Error).message))) return null;
    throw e;
  }
}

/** A new version: its branch pushed, its pull request opened (or its description brought up to date). */
async function publish(ctx: any, cs: any): Promise<void> {
  const workspace = workspaceOf(cs);
  if (!workspace || !cs.props.branch || !cs.props.target) return;
  // a card on its phase's branch: reviewed in Drydock; the phase has one pull request, opened when it lands
  if (onPhase(cs)) return;
  const pushed = await push(ctx, workspace, String(cs.props.branch));
  if (!pushed) return;
  const known = await ctx.host.get('git_prs', cs.id);
  const body = `${String(cs.props.summary ?? '').trim()}\n\n---\nFrom Drydock: ${cs.props.pr ? 'a pull request' : `the card ${cs.props.scope}`}, version ${cs.props.version}.`;
  if (known) {
    await call(ctx, known.props.kind, known.props.api, 'PATCH', `/repos/${known.props.repo}/pulls/${known.props.number}`, { body });
    await ctx.host.save({ collection: 'git_prs', id: cs.id, props: { ...known.props, head: pushed.commit }, ifHash: known.hash });
    return;
  }
  const where = await whereOf(ctx, workspace, pushed.remote);
  if (!where) return;
  const pr = await call(ctx, where.kind, where.api, 'POST', `/repos/${where.repo}/pulls`, { title: await titleOf(ctx, cs), head: String(cs.props.branch), base: String(cs.props.target), body });
  await ctx.host.save({ collection: 'git_prs', id: cs.id, props: { changeset: cs.id, kind: where.kind, api: where.api, repo: where.repo, number: pr.number, url: pr.html_url, state: 'open', head: pushed.commit } });
  await ctx.host.post({ scope: String(cs.props.scope), text: `Opened pull request #${pr.number} on ${NAME[where.kind]}: ${pr.html_url}` }).catch(() => {});
}

/** Landed in Drydock: the target pushed, and the pull request closed with a link to the commit (merged, when the server sees it so); a main branch is never pushed, and its pull request left open. */
async function landed(ctx: any, cs: any): Promise<void> {
  const workspace = workspaceOf(cs);
  // on its phase's branch: the branch goes up with each card (never main)
  if (workspace && onPhase(cs)) {
    await push(ctx, workspace, String(cs.props.target)).catch((e: Error) => ctx.host.post({ scope: String(cs.props.scope), text: `Landed, but ${cs.props.target} was not pushed: ${e.message}` }).catch(() => {}));
    return;
  }
  const known = await ctx.host.get('git_prs', cs.id);
  if (!workspace || !known) return;
  const { kind, api, repo, number } = known.props;
  const commit = String(cs.props.undo?.merge ?? '');
  // Drydock never pushes to the main branch: the pull request stays open, for the user to merge on the server
  let refused = '';
  const pushed = await push(ctx, workspace, String(cs.props.target)).catch((e: Error) => {
    if (/never pushes to/.test(e.message)) {
      refused = e.message;
      return null;
    }
    void ctx.host.post({ scope: String(cs.props.scope), text: `Landed, but ${cs.props.target} was not pushed to ${NAME[kind as Kind]}: ${e.message}` }).catch(() => {});
    return null;
  });
  if (refused) {
    await call(ctx, kind, api, 'POST', `/repos/${repo}/issues/${number}/comments`, { body: `Approved in Drydock (${commit.slice(0, 12)} on \`${cs.props.target}\` there). Drydock never pushes to \`${cs.props.target}\`: merge this pull request to bring it in.` });
    return;
  }
  await call(ctx, kind, api, 'POST', `/repos/${repo}/issues/${number}/comments`, { body: `Landed in Drydock as ${commit.slice(0, 12)} on \`${cs.props.target}\`${pushed ? '' : ' (not pushed yet)'}.` });
  const pr = await call(ctx, kind, api, 'GET', `/repos/${repo}/pulls/${number}`);
  if (!pr.merged && pr.state === 'open') await call(ctx, kind, api, 'PATCH', `/repos/${repo}/pulls/${number}`, { state: 'closed' });
  await ctx.host.save({ collection: 'git_prs', id: cs.id, props: { ...known.props, state: pr.merged ? 'merged' : 'closed' }, ifHash: known.hash });
}

/** Turned down in Drydock: its pull request is closed, saying so. */
async function turnedDown(ctx: any, cs: any): Promise<void> {
  const known = await ctx.host.get('git_prs', cs.id);
  if (!known || known.props.state !== 'open') return;
  const { kind, api, repo, number } = known.props;
  await call(ctx, kind, api, 'POST', `/repos/${repo}/issues/${number}/comments`, { body: 'Turned down in Drydock.' });
  await call(ctx, kind, api, 'PATCH', `/repos/${repo}/pulls/${number}`, { state: 'closed' });
  await ctx.host.save({ collection: 'git_prs', id: cs.id, props: { ...known.props, state: 'closed' }, ifHash: known.hash });
}

const BAD = ['failure', 'cancelled', 'timed_out', 'action_required'];

/** A source's server: GitHub's API, or a listed Gitea server's. */
async function sourceOf(ctx: any, source: string): Promise<{ kind: Kind; api: string; label: string }> {
  const g = await global(ctx);
  if (source === 'github') return { kind: 'github', api: g.githubApi || 'https://api.github.com', label: 'GitHub' };
  const server = strip(source.replace(/^gitea:/, ''));
  if (!source.startsWith('gitea:') || !g.giteaServers.includes(server)) fail(`there is no source ${source}`);
  return { kind: 'gitea', api: `${server}/api/v1`, label: `Gitea · ${hostOf(server)}` };
}

const hasSecret = async (ctx: any, name: string) => {
  try {
    return !!(await ctx.host.secret(name));
  } catch {
    return false;
  }
};

export default {
  hooks: {
    async 'entity.save.after'(event: any, ctx: any) {
      const cs = event.payload.entity;
      const before = event.payload.previous;
      if (cs.collection !== 'changesets' || !cs.props.branch) return;
      try {
        if (CLOSED.includes(String(cs.props.status))) {
          // the last card of a phase on its own branch: the phase's pull request
          if (cs.props.status === 'applied' && cs.props.milestone && !before?.props.milestone) {
            if (before?.props.status !== 'applied') await landed(ctx, cs);
            await phasePr(ctx, cs);
            return;
          }
          if (before?.props.status === cs.props.status) return;
          if (cs.props.status === 'applied') await landed(ctx, cs);
          else if (cs.props.status === 'rejected') await turnedDown(ctx, cs);
          return;
        }
        // a new version: pushed, its pull request opened or updated
        if (Number(cs.props.version) > 0 && Number(before?.props.version ?? 0) !== Number(cs.props.version)) await publish(ctx, cs);
      } catch (e) {
        ctx.log('pull request on the server failed', { changeset: cs.id, error: String((e as Error).message) });
        await ctx.host.post({ scope: String(cs.props.scope), text: String((e as Error).message) }).catch(() => {});
      }
    },

    // with CI set to block, landing waits for the server's checks on the commit last pushed; checks that cannot be read hold it too
    async 'changeset.approve.before'(payload: any, ctx: any) {
      const cs = payload.changeset;
      const workspace = workspaceOf(cs);
      const known = await ctx.host.get('git_prs', cs.id);
      if (!workspace || !known?.props.head || (await saved(ctx, workspace)).ci !== 'block') return;
      const where = NAME[known.props.kind as Kind];
      let checks: Check[];
      try {
        checks = await checksOf(ctx, known.props.kind, known.props.api, known.props.repo, known.props.head);
      } catch (e) {
        return { veto: { code: 'ci-unknown', message: `CI could not be read from ${where} (${String((e as Error).message).slice(0, 160)}): landing waits until it can, or set CI to only show` } };
      }
      const running = checks.filter((c) => c.status !== 'completed');
      const failed = checks.filter((c) => c.conclusion && BAD.includes(c.conclusion));
      if (running.length) return { veto: { code: 'ci-running', message: `CI is still running on ${where}: ${running.map((c) => c.name).join(', ')}` } };
      if (failed.length) return { veto: { code: 'ci-failed', message: `CI failed on ${where}: ${failed.map((c) => c.name).join(', ')}` } };
    },
  },

  tools: {
    /** A branch's pull request on its workspace's server (the open one, else the latest), and the branch it would go into: what the Code tab shows. */
    async branch_pr(args: any, ctx: any) {
      const w = await branchWhere(ctx, args);
      if ('reason' in w) return w;
      return { server: NAME[w.where.kind], ready: true, repo: w.where.repo, base: w.base, pr: await prOf(ctx, w.where, w.branch) };
    },

    /** Open a pull request on the server (GitHub or Gitea) from a branch already pushed into the main branch (or `base`); the open one, if there is one already. */
    async open_pr(args: any, ctx: any) {
      const w = await branchWhere(ctx, args);
      if ('reason' in w) fail(w.reason);
      const { where, branch } = w as Exclude<typeof w, { reason: string }>;
      const base = str(args?.base) || (w as { base: string }).base;
      if (branch === base || /^(main|master)$/.test(branch)) fail(`${branch} is the main branch: a pull request goes from a branch of its own into it. Make a branch, commit there, push it, then open the pull request.`);
      const open = await prOf(ctx, where, branch);
      if (open?.state === 'open') return open;
      const title = str(args?.title) || branch;
      const pr = await call(ctx, where.kind, where.api, 'POST', `/repos/${where.repo}/pulls`, { title, body: str(args?.body), head: branch, base, ...(where.kind === 'github' && args?.draft ? { draft: true } : {}) });
      return prLine(pr);
    },

    /** Where a new workspace can be cloned from: GitHub, and each Gitea server listed; ready when its token is set. */
    async sources(_args: any, ctx: any) {
      const g = await global(ctx);
      const gh = await hasSecret(ctx, 'github-token');
      const gt = await hasSecret(ctx, 'gitea-token');
      const why = (label: string) => `add the ${label} token under Settings › Code hosting`;
      return [
        { id: 'github', label: 'GitHub', ready: gh, ...(gh ? {} : { reason: why('GitHub') }) },
        ...g.giteaServers.map((s) => ({ id: `gitea:${s}`, label: `Gitea · ${hostOf(s)}`, ready: gt, ...(gt ? {} : { reason: why('Gitea') }) })),
      ];
    },

    /** The repositories you can reach on a source, newest first: what the new-workspace form lists to clone from. */
    async repos(args: any, ctx: any) {
      const src = await sourceOf(ctx, str(args?.source));
      const query = str(args?.query).toLowerCase();
      const raw: any[] =
        src.kind === 'github'
          ? await call(ctx, 'github', src.api, 'GET', '/user/repos?per_page=100&sort=updated&affiliation=owner,collaborator,organization_member')
          : ((await call(ctx, 'gitea', src.api, 'GET', `/repos/search?limit=50&sort=updated&order=desc${query ? `&q=${encodeURIComponent(query)}` : ''}`))?.data ?? []);
      return raw
        .filter((r) => !query || String(r.full_name ?? r.name).toLowerCase().includes(query))
        .slice(0, 100)
        .map((r) => ({ name: String(r.name), fullName: String(r.full_name ?? r.name), description: String(r.description ?? ''), private: !!r.private, httpUrl: String(r.clone_url ?? ''), sshUrl: String(r.ssh_url ?? ''), updatedAt: String(r.updated_at ?? '') }));
    },

    /** What the pull-request page shows: the pull request on its server, its CI, its reviews and review comments. */
    async status(args: any, ctx: any) {
      const known = await ctx.host.get('git_prs', str(args?.changeset));
      if (!known) return { onServer: false };
      const { kind, api, repo, number, head } = known.props;
      const [pr, reviews] = await Promise.all([call(ctx, kind, api, 'GET', `/repos/${repo}/pulls/${number}`), call(ctx, kind, api, 'GET', `/repos/${repo}/pulls/${number}/reviews`)]);
      // CI and line comments: shown when they can be read; the pull request shows either way
      const [checks, comments] = await Promise.all([head ? checksOf(ctx, kind, api, repo, head).catch(() => null) : [], commentsOf(ctx, known, reviews ?? []).catch(() => null)]);
      return {
        onServer: true,
        kind,
        server: NAME[kind as Kind],
        number,
        url: known.props.url,
        state: pr.merged ? 'merged' : pr.state,
        checks,
        reviews: (reviews ?? []).filter((r: any) => r.body || !/^COMMENT/.test(String(r.state))).map((r: any) => ({ user: r.user?.login ?? '', state: String(r.state).toLowerCase(), body: String(r.body ?? '') })),
        comments,
      };
    },

    /** The user's settings: a workspace's server, repository and CI gate; or, for all, the Gitea servers known and GitHub Enterprise's API. */
    async settings(args: any, ctx: any) {
      if (ctx.caller?.kind === 'agent') fail('the user sets this up');
      const a = args ?? {};
      if ('giteaServers' in a || 'githubApi' in a) {
        const servers: string[] = Array.isArray(a.giteaServers) ? a.giteaServers.map(str).filter(Boolean).map(strip) : [];
        for (const s of servers) if (!/^https?:\/\/[^/\s]+/.test(s)) fail(`${s} is not a server address (https://git.example.com)`);
        const g = await ctx.host.get('git_settings', 'global');
        await ctx.host.save({ collection: 'git_settings', id: 'global', props: { ...(g?.props ?? {}), ...('giteaServers' in a ? { giteaServers: servers } : {}), ...('githubApi' in a ? { githubApi: strip(str(a.githubApi)) } : {}) }, ...(g ? { ifHash: g.hash } : {}) });
      }
      const workspace = str(a.workspace);
      if (workspace) {
        if (a.repo && !/^[\w.-]+\/[\w.-]+$/.test(str(a.repo))) fail('the repository is owner/name, e.g. acme/shop');
        if (a.server && !/^https?:\/\/[^/\s]+/.test(str(a.server))) fail('the server is an address, e.g. https://git.example.com');
        const cur = await ctx.host.get('git_settings', workspace);
        const props = { ...(cur?.props ?? {}), ...('kind' in a ? { kind: a.kind || undefined } : {}), ...('server' in a ? { server: strip(str(a.server)) } : {}), ...('repo' in a ? { repo: str(a.repo) } : {}), ...(a.ci ? { ci: a.ci } : {}) };
        await ctx.host.save({ collection: 'git_settings', id: workspace, props, ...(cur ? { ifHash: cur.hash } : {}) });
      }
      return { ...(workspace ? await saved(ctx, workspace) : {}), ...(await global(ctx)) };
    },
  },
};
