// Small helpers the deploy package's tools share.

export const fail = (message: string): never => {
  throw new Error(message);
};

/** The user, from the shell or one of this package's views. Agents and other packages are refused. */
export const isUser = (ctx: any) => ctx.caller?.kind === 'user' || ctx.caller?.kind === 'local';
export const userOnly = (ctx: any, what: string) => {
  if (!isUser(ctx)) fail(`only you ${what}: agents may propose it`);
};
/**
 * A protected action (docs/deploy-plan.md 11.3 L4): with a passkey set up, the
 * user proves they are there with it; without one, they type the name. `always`:
 * the name is typed even with a passkey (destroying something).
 */
export function confirmProtected(ctx: any, name: string, typed: unknown, what: string, always = false) {
  // something the user turned on for it (auto-deploy), when they typed the name
  if (ctx.caller?.standing) return;
  const presence = ctx.caller?.presence;
  const named = String(typed ?? '').trim().toLowerCase() === String(name).toLowerCase();
  if (presence === 'none') fail(`confirm it is you with your passkey to ${what}`);
  if ((presence !== 'verified' || always) && !named) fail(`${name} is protected: type its name to ${what}`);
}

export const isAgent = (ctx: any) => ctx.caller?.kind === 'agent';

export const str = (v: unknown, what: string): string => (typeof v === 'string' && v.trim() ? v.trim() : fail(`${what} is required`));

/** A workspace record, or a clear failure. */
export async function workspaceOf(ctx: any, id: unknown): Promise<any> {
  const w = await ctx.host.get('workspaces', str(id, 'workspace'));
  if (!w) fail(`there is no workspace ${String(id)}`);
  if (typeof w.props.folder !== 'string') fail(`${w.props.name} has no folder on this machine`);
  return w;
}

/** Where a workspace's records go (its folder). */
export const scopeOf = (workspace: string) => `workspaces/${workspace}`;

export const now = () => new Date().toISOString();

/** A shell line, run with /bin/sh in the project's folder. */
export const sh = (line: string) => ['/bin/sh', '-c', line];
