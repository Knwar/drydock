// The bridge to Drydock: this page is sandboxed (an opaque origin), so every
// call goes to the shell, which makes it with the package's own grant.
type Pending = { resolve: (v: any) => void; reject: (e: Error) => void };
const pending = new Map<number, Pending>();
let next = 1;

export interface Init {
  params: string[];
  scheme: 'dark' | 'light';
  theme: Record<string, string>;
}

const listeners = new Set<(change: { collection?: string; id?: string }) => void>();
let resolveInit: (i: Init) => void;
export const ready = new Promise<Init>((r) => (resolveInit = r));

addEventListener('message', (e) => {
  if (e.source !== parent) return;
  const m = e.data;
  if (!m || typeof m.drydock !== 'string') return;
  if (m.drydock === 'init') {
    for (const [k, v] of Object.entries(m.theme ?? {})) if (v) document.documentElement.style.setProperty(`--${k}`, String(v));
    resolveInit({ params: m.params ?? [], scheme: m.scheme === 'light' ? 'light' : 'dark', theme: m.theme ?? {} });
  } else if (m.drydock === 'result' || m.drydock === 'error') {
    const p = pending.get(m.id);
    if (!p) return;
    pending.delete(m.id);
    if (m.drydock === 'result') p.resolve(m.result);
    else p.reject(new Error(m.error?.message ?? 'failed'));
  } else if (m.drydock === 'changed') {
    for (const l of listeners) l(m.change ?? {});
  }
});

export function call<T = any>(method: string, params: object): Promise<T> {
  const id = next++;
  parent.postMessage({ drydock: 'call', id, method, params }, '*');
  return new Promise((resolve, reject) => pending.set(id, { resolve, reject }));
}

export const tool = <T = any>(name: string, args: object) => call<{ result: T }>('tools.call', { tool: name, args }).then((r) => r.result);

export function onChanged(fn: (change: { collection?: string; id?: string }) => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** Open the new-workspace form filled in; once it is made, the tool is called with its id. */
export const newWorkspace = (draft: { name: string; description?: string; context: string }, then: { tool: string; args: object }) => parent.postMessage({ drydock: 'newWorkspace', draft, then }, '*');
