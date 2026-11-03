// The UI registry: every slot and what packages placed in it, live. The
// shell renders the core slots (shell.*); a package's own slots are rendered
// wherever its views put a tabs or slot component.
import { createClient, type Client, type Result } from '@drydock/sdk';
import { api, useQuery } from './api';

export type Ui = Result<'ui.contributions'>;
export type Item = Ui['items'][number];

export function useUi() {
  return useQuery(() => api.call('ui.contributions'), []);
}

export const inSlot = (ui: Ui | undefined, slot: string) => (ui?.items ?? []).filter((i) => i.slot === slot);

/** "<id>" of `from`, or "<package>/<id>": the page contribution it names. */
export function findPage(ui: Ui | undefined, ref: string, from: string): Item | undefined {
  const [pkg, id] = ref.includes('/') ? ref.split('/', 2) : [from, ref];
  return inSlot(ui, 'shell.pages').find((i) => i.package === pkg && i.id === id);
}

export const pageRoute = (pkg: string, id: string, params: string[] = []) => ['p', pkg, id, ...params];

const clients = new Map<string, Client>();
/** A client that calls the API with a package's own grant (for that package's views). */
export function clientFor(pkg: string): Client {
  let c = clients.get(pkg);
  if (!c) clients.set(pkg, (c = createClient(location.origin, undefined, { asPackage: pkg })));
  return c;
}
