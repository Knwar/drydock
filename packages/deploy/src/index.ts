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
    /** What needs the user in a workspace: an environment down, a deploy that failed. */
    async 'workspace.status'(payload: any, ctx: any) {
      const ws = String(payload.workspace);
      const items: any[] = [];
      for (const e of await ctx.host.query('environments', { workspace: ws }, { limit: 100 })) {
        const at = { href: `p/deploy/env/${ws}/${e.props.key}`, source: 'deploy' };
        if (e.props.status === 'down') items.push({ text: `${e.props.name} is down${e.props.lastError ? `: ${String(e.props.lastError).split('\n')[0].slice(0, 120)}` : ''}`, waiting: 'you', since: e.props.incidentSince ?? undefined, ...at });
        else if (e.props.status === 'failed' && e.props.key !== 'local') items.push({ text: `The last deploy to ${e.props.name} failed`, waiting: 'you', ...at });
        if (e.props.proposal) items.push({ text: `An agent proposes deploying to ${e.props.name}: ${String(e.props.proposal.why ?? '').slice(0, 160)}`, waiting: 'you', since: e.props.proposal.at, ...at });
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
