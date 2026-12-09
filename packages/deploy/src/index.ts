// The deploy package: run profiles (D2), environments, deployments and the
// Deployment centre. See docs/deploy-plan.md.
import { tools as connTools } from './connections.js';
import { tools as deployTools } from './deploys.js';
import { tools as envTools } from './envs.js';
import { tools as profileTools } from './profiles.js';
import { tools as watchTools } from './watch.js';

/** The collections this package keeps: the user's, agents only read them. */
const OWN = new Set(['run_profiles', 'environments', 'releases', 'deployments', 'incidents', 'checks', 'deploy_connections']);

export default {
  hooks: {
    /** The PM knows its workspace's environments: a line each. */
    async 'agent.run.before'(payload: any, ctx: any) {
      const session = await ctx.host.get('sessions', payload.session.id);
      const scope = String(session?.props.scope ?? '');
      if (!scope.startsWith('workspaces/')) return;
      const envs = await ctx.host.query('environments', { workspace: scope.slice('workspaces/'.length) }, { limit: 50 });
      if (!envs.length) return;
      const lines = envs.map((e: any) => {
        const p = e.props;
        const live = p.liveCommit ? ` ${String(p.liveCommit).slice(0, 7)}${p.liveMessage ? ` (${p.liveMessage})` : ''}` : '';
        return `- ${p.name}: ${p.status}${live}${p.url ? ` at ${p.url}` : ''}${p.status === 'down' && p.incidentSince ? `, down since ${p.incidentSince}` : ''}${p.proposal ? `, a deploy proposed: ${p.proposal.why}` : ''}`;
      });
      const text = `Environments:\n${lines.join('\n')}\nYou may read them (deploy.status, deploy.logs), start or stop Local (deploy.local), and propose a deploy to a server (deploy.propose) for the user to decide. You never deploy to a server yourself.`;
      return { value: { ...payload, context: [...payload.context, { source: 'deploy', text }] } };
    },
    /** What needs the user in a workspace: an environment down, a deploy that failed. */
    async 'workspace.status'(payload: any, ctx: any) {
      const ws = String(payload.workspace);
      const items: any[] = [];
      for (const e of await ctx.host.query('environments', { workspace: ws }, { limit: 100 })) {
        const at = { href: `p/deploy/env/${ws}/${e.props.key}`, source: 'deploy' };
        if (e.props.status === 'down') items.push({ text: `${e.props.name} is down${e.props.lastError ? `: ${String(e.props.lastError).split('\n')[0].slice(0, 120)}` : ''}`, waiting: 'you', kind: 'deploy', subject: e.id, since: e.props.incidentSince ?? undefined, ...at });
        else if (e.props.status === 'failed' && e.props.key !== 'local') items.push({ text: `The last deploy to ${e.props.name} failed`, waiting: 'you', kind: 'deploy', subject: e.id, ...at });
        if (e.props.proposal) items.push({ text: `An agent proposes deploying to ${e.props.name}: ${String(e.props.proposal.why ?? '').slice(0, 160)}`, waiting: 'you', kind: 'deploy', subject: e.id, since: e.props.proposal.at, ...at });
      }
      if (!items.length) return;
      return { value: { ...payload, items: [...payload.items, ...items] } };
    },
    'entity.save.before': (p: any) => (OWN.has(p.input?.collection) && p.caller?.kind === 'agent' ? { veto: { code: 'deploy-only-you', message: 'deployments are changed by you, through Deploy: agents may read them and propose a deploy' } } : undefined),
    'entity.delete.before': (p: any) => (OWN.has(p.entity?.collection) && p.caller?.kind === 'agent' ? { veto: { code: 'deploy-only-you', message: 'deployments are changed by you, through Deploy' } } : undefined),
  },
  tools: {
    ...profileTools,
    ...envTools,
    ...deployTools,
    ...connTools,
    ...watchTools,
  },
};
