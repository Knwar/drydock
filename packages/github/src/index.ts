// GitHub: a workspace's work as pull requests on GitHub. Each new version of a
// change set (a card's work, or a pull request started in Drydock) is pushed and
// its GitHub pull request opened or updated; landed in Drydock, the target is
// pushed and the GitHub pull request closed with the commit; turned down, closed.
// Pushing uses the core's push capability (this computer's git sign-in, only in
// workspaces that allow it); the API, the github-token secret. Nothing happens in
// a workspace that does not allow pushing, or without the token.

const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
const fail = (msg: string): never => {
  throw new Error(msg);
};
const CLOSED = ['applied', 'rejected', 'reverted'];

/** owner/name from a github.com remote (https or ssh), else null. */
export function repoOf(remote: string): string | null {
  const m = /github\.com[:/]([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/.exec(remote);
  return m ? `${m[1]}/${m[2]}` : null;
}

async function settings(ctx: any, workspace: string | null): Promise<{ repo: string | null; ci: 'show' | 'block'; apiUrl: string }> {
  const ws = workspace ? await ctx.host.get('github_settings', workspace) : null;
  const api = await ctx.host.get('github_settings', 'api');
  return { repo: str(ws?.props.repo) || null, ci: ws?.props.ci === 'block' ? 'block' : 'show', apiUrl: str(api?.props.apiUrl).replace(/\/$/, '') || 'https://api.github.com' };
}

/** GitHub's REST API, signed in with the github-token secret. */
async function gh(ctx: any, method: string, path: string, body?: unknown): Promise<any> {
  const { apiUrl } = await settings(ctx, null);
  const token = await ctx.host.secret('github-token');
  const r = await fetch(`${apiUrl}${path}`, {
    method,
    headers: { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28', 'user-agent': 'drydock-github', ...(body ? { 'content-type': 'application/json' } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  if (!r.ok) throw new Error(`GitHub ${method} ${path}: ${r.status} ${(await r.text()).slice(0, 200)}`);
  return r.status === 204 ? null : r.json();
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
    const msg = String((e as Error).message);
    if (/does not allow pushing|no remote/.test(msg)) return null;
    throw e;
  }
}

/** A new version: its branch pushed, its pull request opened (or its description brought up to date). */
async function publish(ctx: any, cs: any): Promise<void> {
  const workspace = workspaceOf(cs);
  if (!workspace || !cs.props.branch || !cs.props.target) return;
  const pushed = await push(ctx, workspace, String(cs.props.branch));
  if (!pushed) return;
  const s = await settings(ctx, workspace);
  const repo = s.repo ?? repoOf(pushed.remote);
  if (!repo) return;
  const body = `${String(cs.props.summary ?? '').trim()}\n\n---\nFrom Drydock: ${cs.props.pr ? 'a pull request' : `the card ${cs.props.scope}`}, version ${cs.props.version}.`;
  const known = await ctx.host.get('github_prs', cs.id);
  if (known) {
    await gh(ctx, 'PATCH', `/repos/${repo}/pulls/${known.props.number}`, { body });
    await ctx.host.save({ collection: 'github_prs', id: cs.id, props: { ...known.props, head: pushed.commit }, ifHash: known.hash });
    return;
  }
  const pr = await gh(ctx, 'POST', `/repos/${repo}/pulls`, { title: await titleOf(ctx, cs), head: String(cs.props.branch), base: String(cs.props.target), body });
  await ctx.host.save({ collection: 'github_prs', id: cs.id, props: { changeset: cs.id, repo, number: pr.number, url: pr.html_url, state: 'open', head: pushed.commit } });
  await ctx.host.post({ scope: String(cs.props.scope), text: `Opened pull request #${pr.number} on GitHub: ${pr.html_url}` }).catch(() => {});
}

/** Landed in Drydock: the target pushed, and the GitHub pull request closed with a link to the commit (merged, when GitHub sees it so). */
async function landed(ctx: any, cs: any): Promise<void> {
  const workspace = workspaceOf(cs);
  const known = await ctx.host.get('github_prs', cs.id);
  if (!workspace || !known) return;
  const commit = String(cs.props.undo?.merge ?? '');
  const pushed = await push(ctx, workspace, String(cs.props.target)).catch((e: Error) => {
    void ctx.host.post({ scope: String(cs.props.scope), text: `Landed, but ${cs.props.target} was not pushed to GitHub: ${e.message}` }).catch(() => {});
    return null;
  });
  const repo = known.props.repo;
  await gh(ctx, 'POST', `/repos/${repo}/issues/${known.props.number}/comments`, { body: `Landed in Drydock as ${commit.slice(0, 12)} on \`${cs.props.target}\`${pushed ? '' : ' (not pushed yet)'}.` });
  const pr = await gh(ctx, 'GET', `/repos/${repo}/pulls/${known.props.number}`);
  if (!pr.merged && pr.state === 'open') await gh(ctx, 'PATCH', `/repos/${repo}/pulls/${known.props.number}`, { state: 'closed' });
  await ctx.host.save({ collection: 'github_prs', id: cs.id, props: { ...known.props, state: pr.merged ? 'merged' : 'closed' }, ifHash: known.hash });
}

/** Turned down in Drydock: its GitHub pull request is closed, saying so. */
async function turnedDown(ctx: any, cs: any): Promise<void> {
  const known = await ctx.host.get('github_prs', cs.id);
  if (!known || known.props.state !== 'open') return;
  await gh(ctx, 'POST', `/repos/${known.props.repo}/issues/${known.props.number}/comments`, { body: 'Turned down in Drydock.' });
  await gh(ctx, 'PATCH', `/repos/${known.props.repo}/pulls/${known.props.number}`, { state: 'closed' });
  await ctx.host.save({ collection: 'github_prs', id: cs.id, props: { ...known.props, state: 'closed' }, ifHash: known.hash });
}

/** CI on the commit last pushed: each check's name, status and conclusion. */
async function checksOf(ctx: any, repo: string, sha: string): Promise<{ name: string; status: string; conclusion: string | null; url: string | null }[]> {
  const r = await gh(ctx, 'GET', `/repos/${repo}/commits/${sha}/check-runs`);
  return (r.check_runs ?? []).map((c: any) => ({ name: String(c.name), status: String(c.status), conclusion: c.conclusion ?? null, url: c.html_url ?? null }));
}

const BAD = ['failure', 'cancelled', 'timed_out', 'action_required'];

export default {
  hooks: {
    async 'entity.save.after'(event: any, ctx: any) {
      const cs = event.payload.entity;
      const before = event.payload.previous;
      if (cs.collection !== 'changesets' || !cs.props.branch) return;
      try {
        if (CLOSED.includes(String(cs.props.status))) {
          if (before?.props.status === cs.props.status) return;
          if (cs.props.status === 'applied') await landed(ctx, cs);
          else if (cs.props.status === 'rejected') await turnedDown(ctx, cs);
          return;
        }
        // a new version: pushed, its pull request opened or updated
        if (Number(cs.props.version) > 0 && Number(before?.props.version ?? 0) !== Number(cs.props.version)) await publish(ctx, cs);
      } catch (e) {
        ctx.log('GitHub failed', { changeset: cs.id, error: String((e as Error).message) });
        await ctx.host.post({ scope: String(cs.props.scope), text: `GitHub: ${(e as Error).message}` }).catch(() => {});
      }
    },

    // with CI set to block, landing waits for GitHub's checks on the commit last pushed
    async 'changeset.approve.before'(payload: any, ctx: any) {
      const cs = payload.changeset;
      const workspace = workspaceOf(cs);
      const known = await ctx.host.get('github_prs', cs.id);
      if (!workspace || !known?.props.head || (await settings(ctx, workspace)).ci !== 'block') return;
      const checks = await checksOf(ctx, known.props.repo, known.props.head);
      const running = checks.filter((c) => c.status !== 'completed');
      const failed = checks.filter((c) => c.conclusion && BAD.includes(c.conclusion));
      if (running.length) return { veto: { code: 'ci-running', message: `CI is still running on GitHub: ${running.map((c) => c.name).join(', ')}` } };
      if (failed.length) return { veto: { code: 'ci-failed', message: `CI failed on GitHub: ${failed.map((c) => c.name).join(', ')}` } };
    },
  },

  tools: {
    /** What the pull-request page shows: the GitHub pull request, its CI, its review comments. */
    async status(args: any, ctx: any) {
      const known = await ctx.host.get('github_prs', str(args?.changeset));
      if (!known) return { onGitHub: false };
      const { repo, number, head } = known.props;
      const [pr, comments, reviews] = await Promise.all([gh(ctx, 'GET', `/repos/${repo}/pulls/${number}`), gh(ctx, 'GET', `/repos/${repo}/pulls/${number}/comments`), gh(ctx, 'GET', `/repos/${repo}/pulls/${number}/reviews`)]);
      return {
        onGitHub: true,
        number,
        url: known.props.url,
        state: pr.merged ? 'merged' : pr.state,
        checks: head ? await checksOf(ctx, repo, head) : [],
        reviews: (reviews ?? []).filter((r: any) => r.state !== 'COMMENTED' || r.body).map((r: any) => ({ user: r.user?.login ?? '', state: String(r.state).toLowerCase(), body: String(r.body ?? '') })),
        comments: (comments ?? []).map((c: any) => ({ user: c.user?.login ?? '', path: c.path ?? null, line: c.line ?? null, body: String(c.body ?? ''), url: c.html_url ?? null })),
      };
    },

    /** The user's settings: a workspace's repository and CI gate, or the API's address. */
    async settings(args: any, ctx: any) {
      if (ctx.caller?.kind === 'agent') fail('the user sets GitHub up');
      const workspace = str(args?.workspace);
      if ('apiUrl' in (args ?? {})) {
        const api = await ctx.host.get('github_settings', 'api');
        await ctx.host.save({ collection: 'github_settings', id: 'api', props: { ...(api?.props ?? {}), apiUrl: str(args.apiUrl) }, ...(api ? { ifHash: api.hash } : {}) });
      }
      if (workspace) {
        const repo = str(args?.repo);
        if (repo && !/^[\w.-]+\/[\w.-]+$/.test(repo)) fail('the repository is owner/name, e.g. acme/shop');
        const cur = await ctx.host.get('github_settings', workspace);
        await ctx.host.save({ collection: 'github_settings', id: workspace, props: { ...(cur?.props ?? {}), ...('repo' in args ? { repo } : {}), ...(args.ci ? { ci: args.ci } : {}) }, ...(cur ? { ifHash: cur.hash } : {}) });
      }
      return settings(ctx, workspace || null);
    },
  },
};
