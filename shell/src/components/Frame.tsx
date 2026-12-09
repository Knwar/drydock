// A package's own HTML, in a sandboxed iframe with an opaque origin: it can
// reach neither the API nor the shell directly. It talks through this bridge,
// which makes each call with the package's own grant. Protocol (docs/packages.md):
//
//   shell → frame  { drydock: 'init', params, context, scheme, theme }
//                  { drydock: 'changed', change }      something changed; reload what you show
//                  { drydock: 'result', id, result } | { drydock: 'error', id, error }
//   frame → shell  { drydock: 'call', id, method, params }
//                  { drydock: 'navigate', page, params }
//                  { drydock: 'navigate', tab, params }  one of its own workspace tabs, in the frame's workspace (params[0] → context.open)
//                  { drydock: 'height', px }           fit the frame to the content
//                  { drydock: 'newWorkspace', draft, then }  open the new-workspace form filled in; then call the tool with its id
//                  { drydock: 'open', url }            open a web address (http or https) in a new tab: a preview, a deployed site
//                  { drydock: 'download', name, data, type }  save a file it made (base64, up to 50 MB) through the browser's download
//                  { drydock: 'presence', id }         prove the user is here with their passkey → { drydock: 'presence', id, token | error } (token null: none set up)
//                  { drydock: 'passkey', id, name }    add a passkey → { drydock: 'passkey', id, ok | error }
import { useEffect, useRef, useState } from 'react';
import { onChange } from '../lib/api';
import { addPasskey, provePresence } from '../lib/passkey';
import { setPendingWorkspace } from '../lib/pending';
import { go } from '../lib/router';
import { useAppearance } from '../lib/appearance';
import { clientFor, findPage, inSlot, pageRoute, useUi } from '../lib/ui';

/** The design tokens a frame gets, so it can look like the shell. */
const TOKENS = ['bg', 'side', 'surface', 'border', 'border2', 'text', 'text2', 'muted', 'accent', 'accent-ink', 'hover', 'ring', 'link', 'shadow', 'g-fg', 'g-bg', 'a-fg', 'a-bg', 'r-fg', 'r-bg', 'font', 'mono', 'radius', 'switch-on'];

function theme(): Record<string, string> {
  const style = getComputedStyle(document.documentElement);
  return Object.fromEntries(TOKENS.map((t) => [t, style.getPropertyValue(`--${t}`).trim()]));
}

export function Frame({ pkg, source, params, context, fill = false }: { pkg: string; source: string; params: string[]; context: Record<string, unknown>; fill?: boolean }) {
  const ref = useRef<HTMLIFrameElement>(null);
  const ui = useUi();
  const uiRef = useRef(ui.data);
  uiRef.current = ui.data;
  const [height, setHeight] = useState(480);
  const init = useRef({ params, context });
  init.current = { params, context };
  const look = useAppearance();
  const lookKey = `${look.scheme}:${JSON.stringify(look.tokens)}:${look.corners}`;
  // a new look (theme, light or dark, accent): pages that listen redraw in it
  useEffect(() => {
    ref.current?.contentWindow?.postMessage({ drydock: 'theme', scheme: document.documentElement.dataset.theme ?? 'dark', theme: theme() }, '*');
  }, [lookKey]);

  useEffect(() => {
    const frame = ref.current!;
    const post = (msg: object) => frame.contentWindow?.postMessage({ drydock: true, ...msg }, '*');
    const onMessage = async (e: MessageEvent) => {
      if (e.source !== frame.contentWindow) return; // only this frame's messages
      const m = e.data;
      if (!m || typeof m !== 'object' || typeof m.drydock !== 'string') return;
      if (m.drydock === 'call' && typeof m.method === 'string') {
        try {
          const result = await clientFor(pkg).call(m.method, m.params ?? {});
          post({ drydock: 'result', id: m.id, result });
        } catch (err: any) {
          post({ drydock: 'error', id: m.id, error: { code: err?.code ?? -32603, message: String(err?.message ?? err), data: err?.data } });
        }
      } else if (m.drydock === 'navigate' && typeof m.tab === 'string' && typeof init.current.context.workspace === 'string') {
        // one of the package's own workspace tabs, in the frame's workspace; its first param reaches the tab as context.open
        const tab = inSlot(uiRef.current, 'workspace.tabs').find((i) => i.package === pkg && i.id === m.tab);
        const open = Array.isArray(m.params) && typeof m.params[0] === 'string' ? [m.params[0]] : [];
        if (tab) go('workspaces', init.current.context.workspace, `${pkg}.${tab.id}`, ...open);
      } else if (m.drydock === 'navigate' && typeof m.page === 'string') {
        const page = findPage(uiRef.current, m.page, pkg);
        if (page) go(...pageRoute(page.package, page.id, Array.isArray(m.params) ? m.params.map(String) : []));
      } else if ((m.drydock === 'presence' || m.drydock === 'passkey') && typeof m.id === 'number') {
        try {
          if (m.drydock === 'presence') post({ drydock: 'presence', id: m.id, token: await provePresence() });
          else post({ drydock: 'passkey', id: m.id, ok: (await addPasskey(String(m.name ?? 'Passkey').slice(0, 80)), true) });
        } catch (err: any) {
          post({ drydock: m.drydock, id: m.id, error: String(err?.message ?? err) });
        }
      } else if (m.drydock === 'download' && typeof m.name === 'string' && typeof m.data === 'string' && m.data.length <= 70_000_000) {
        // a package page can't download from its sandboxed frame: the shell saves what it hands over, under a plain name
        try {
          const bytes = Uint8Array.from(atob(m.data), (c) => c.charCodeAt(0));
          const type = typeof m.type === 'string' && /^[\w.+-]+\/[\w.+-]+$/.test(m.type) ? m.type : 'application/octet-stream';
          const url = URL.createObjectURL(new Blob([bytes], { type }));
          const a = document.createElement('a');
          a.href = url;
          a.download = m.name.replace(/[^\w .@+-]+/g, '_').replace(/^\.+/, '').slice(0, 120) || 'download';
          a.click();
          setTimeout(() => URL.revokeObjectURL(url), 10_000);
        } catch {
          // not base64: nothing to save
        }
      } else if (m.drydock === 'open' && typeof m.url === 'string' && /^https?:\/\/[^\s]+$/.test(m.url)) {
        window.open(m.url, '_blank', 'noopener,noreferrer');
      } else if (m.drydock === 'height' && typeof m.px === 'number') {
        setHeight(Math.max(200, Math.min(m.px, 4000)));
      } else if (m.drydock === 'newWorkspace' && m.draft && typeof m.draft === 'object') {
        const d = m.draft as Record<string, unknown>;
        const str = (v: unknown) => (typeof v === 'string' ? v.slice(0, 20_000) : undefined);
        const then = m.then && typeof m.then.tool === 'string' ? { tool: m.then.tool as string, args: (m.then.args && typeof m.then.args === 'object' ? m.then.args : {}) as Record<string, unknown> } : undefined;
        setPendingWorkspace({ pkg, draft: { name: str(d.name), description: str(d.description), context: str(d.context) }, then });
        go('workspaces', 'new');
      }
    };
    const onLoad = () => post({ drydock: 'init', ...init.current, scheme: document.documentElement.dataset.theme ?? 'dark', theme: theme() });
    window.addEventListener('message', onMessage);
    frame.addEventListener('load', onLoad);
    const off = onChange((change) => post({ drydock: 'changed', change }));
    return () => {
      window.removeEventListener('message', onMessage);
      frame.removeEventListener('load', onLoad);
      off();
    };
  }, [pkg, source]);

  return (
    <iframe
      ref={ref}
      title={`${pkg} view`}
      src={`/pkg/${encodeURIComponent(pkg)}/${source.split('/').map(encodeURIComponent).join('/')}`}
      sandbox="allow-scripts allow-forms"
      style={{ width: '100%', height: fill ? '100%' : height, border: 0, display: 'block', background: 'transparent' }}
    />
  );
}
