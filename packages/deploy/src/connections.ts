// Connections: an account or server of a provider, attached in Settings ›
// Deployment providers (docs/deploy-plan.md 5.8). The record holds what is
// not secret (label, account, region, how the key is held, when it expires);
// the keys are write-only secrets deploy:conn:<id>:<field>, set from the page
// and used by the provider through Drydock, never read back.
import { fail, now, str, userOnly } from './util.js';

const slug = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32) || 'connection';

export const connSecret = (id: string, field: string) => `deploy:conn:${id}:${field}`;

/** A connection as its provider is given it: the record, and the names of its keys ({{secret:…}}). */
export const forProvider = (c: any) => c && { ...c, secrets: Object.fromEntries((c.fields ?? []).filter((f: any) => f.secret).map((f: any) => [f.name, connSecret(c.id, f.name)])) };

export const tools = {
  /** The connections, each with the environments using it and its last check; never a key. */
  'deploy.connections': async (_args: any, ctx: any) => {
    const conns = await ctx.host.list('deploy_connections', { limit: 1000 });
    const envs = await ctx.host.list('environments', { limit: 1000 });
    const out = [];
    for (const c of conns) {
      const set = new Set((await ctx.host.secrets.names(`deploy:conn:${c.id}:`)).map((x: any) => x.name.split(':').pop()));
      out.push({ id: c.id, ...c.props, keysSet: [...set], usedBy: envs.filter((e: any) => e.props.connection === c.id).map((e: any) => ({ workspace: e.props.workspace, env: e.props.key, name: e.props.name })) });
    }
    return out;
  },

  /** Attach an account or server (the user only): its keys are set next from the page, then it is checked. */
  'deploy.add_connection': async (args: any, ctx: any) => {
    userOnly(ctx, 'attach a provider');
    const provider = str(args?.provider, 'provider');
    const label = str(args?.label, 'label');
    const describe: any = await ctx.host.call(`${provider}.describe`, {});
    if (!describe.connection) fail(`${provider} needs no connection`);
    const id = `${slug(provider.replace(/^deploy-/, ''))}-${slug(label)}`;
    if (await ctx.host.get('deploy_connections', id)) fail(`${label} is attached already`);
    const fields = (describe.fields ?? []).map((f: any) => ({ name: f.name, label: f.label, secret: Boolean(f.secret) }));
    const values: Record<string, string> = {};
    for (const f of describe.fields ?? []) if (!f.secret && args?.values?.[f.name] !== undefined) values[f.name] = String(args.values[f.name]);
    // another API than the provider's own (a pretend one in tests): its keys still go only to the domains its manifest lists
    if (typeof args?.values?.api === 'string') values.api = args.values.api;
    const props = { provider, label, heldBy: args?.heldBy ?? 'stored', ...(args?.reference ? { reference: true } : {}), values, fields, workspaces: Array.isArray(args?.workspaces) ? args.workspaces : [], ...(args?.expires ? { expires: String(args.expires) } : {}), createdAt: now() };
    await ctx.host.save({ collection: 'deploy_connections', id, props });
    return { id, ...props, secretPrefix: `deploy:conn:${id}:` };
  },

  'deploy.update_connection': async (args: any, ctx: any) => {
    userOnly(ctx, 'change a connection');
    const c = await ctx.host.get('deploy_connections', str(args?.id, 'id'));
    if (!c) fail('there is no such connection');
    const props = { ...c.props };
    for (const k of ['label', 'heldBy', 'expires', 'workspaces']) if (args?.[k] !== undefined) props[k] = args[k];
    if (args?.values) props.values = { ...props.values, ...args.values };
    await ctx.host.save({ collection: 'deploy_connections', id: c.id, props });
    return { id: c.id, ...props };
  },

  /** Detach: refused while environments use it; its keys go with it. */
  'deploy.remove_connection': async (args: any, ctx: any) => {
    userOnly(ctx, 'remove a connection');
    const c = await ctx.host.get('deploy_connections', str(args?.id, 'id'));
    if (!c) fail('there is no such connection');
    const used = (await ctx.host.list('environments', { limit: 1000 })).filter((e: any) => e.props.connection === c.id);
    if (used.length) fail(`${used.map((e: any) => e.props.name).join(', ')} ${used.length > 1 ? 'use' : 'uses'} it: move ${used.length > 1 ? 'them' : 'it'} to another connection, or destroy ${used.length > 1 ? 'them' : 'it'}, first`);
    for (const s of await ctx.host.secrets.names(`deploy:conn:${c.id}:`)) await ctx.host.secrets.remove(s.name);
    await ctx.host.delete('deploy_connections', c.id);
    return { removed: true };
  },

  /** Ask the provider whether the connection works: the account, what it may do, what's missing. */
  'deploy.check_connection': async (args: any, ctx: any) => {
    const c = await ctx.host.get('deploy_connections', str(args?.id, 'id'));
    if (!c) fail('there is no such connection');
    let check: any;
    try {
      check = await ctx.host.call(`${c.props.provider}.check`, { connection: forProvider({ id: c.id, ...c.props }) }, { timeoutMs: 60_000 });
    } catch (e) {
      check = { ok: false, problems: [(e as Error).message] };
    }
    const lastCheck = { at: now(), ok: Boolean(check.ok), account: check.account ?? null, allows: check.allows ?? [], problems: check.problems ?? [], ...(check.expires ? { expires: check.expires } : {}), ...(check.details ? { details: check.details } : {}) };
    await ctx.host.save({ collection: 'deploy_connections', id: c.id, props: { ...c.props, lastCheck, ...(check.account ? { account: check.account } : {}), ...(check.expires ? { expires: check.expires } : {}) } });
    return lastCheck;
  },
};
