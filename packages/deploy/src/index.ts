// The deploy package: run profiles (D2), environments, deployments and the
// Deployment centre. See docs/deploy-plan.md.
import { tools as connTools } from './connections.js';
import { tools as deployTools } from './deploys.js';
import { tools as envTools } from './envs.js';
import { tools as profileTools } from './profiles.js';

/** The collections this package keeps: the user's, agents only read them. */
const OWN = new Set(['run_profiles', 'environments', 'releases', 'deployments', 'incidents', 'deploy_connections']);

export default {
  hooks: {
    'entity.save.before': (p: any) => (OWN.has(p.input?.collection) && p.caller?.kind === 'agent' ? { veto: { code: 'deploy-only-you', message: 'deployments are changed by you, through Deploy: agents may read them and propose a deploy' } } : undefined),
    'entity.delete.before': (p: any) => (OWN.has(p.entity?.collection) && p.caller?.kind === 'agent' ? { veto: { code: 'deploy-only-you', message: 'deployments are changed by you, through Deploy' } } : undefined),
  },
  tools: {
    ...profileTools,
    ...envTools,
    ...deployTools,
    ...connTools,
  },
};
