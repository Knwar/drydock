// The bridge to Drydock for the views of GitHub and Gitea (calls run with the package's own
// grant), and small helpers. A page sets window.onInit(context) and window.onChanged.
(() => {
  const pending = new Map();
  let next = 1;
  window.call = (method, params) => {
    const id = next++;
    parent.postMessage({ drydock: 'call', id, method, params }, '*');
    return new Promise((resolve, reject) => pending.set(id, { resolve, reject }));
  };
  window.tool = async (name, args) => (await call('tools.call', { tool: `forges.${name}`, args })).result;
  addEventListener('message', (e) => {
    if (e.source !== parent) return;
    const m = e.data;
    if (!m || typeof m.drydock !== 'string') return;
    if (m.drydock === 'init') {
      for (const [k, v] of Object.entries(m.theme || {})) if (v) document.documentElement.style.setProperty(`--${k}`, v);
      window.onInit?.(m.context || {});
    } else if (m.drydock === 'result' || m.drydock === 'error') {
      const p = pending.get(m.id);
      if (!p) return;
      pending.delete(m.id);
      m.drydock === 'result' ? p.resolve(m.result) : p.reject(new Error(m.error.message));
    } else if (m.drydock === 'changed') window.onChanged?.(m.change || {});
  });
  const root = () => document.getElementById('root');
  new ResizeObserver(() => parent.postMessage({ drydock: 'height', px: Math.ceil(root().getBoundingClientRect().height) + 6 }, '*')).observe(document.getElementById('root'));
  window.el = (tag, attrs = {}, ...kids) => {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) k.startsWith('on') ? n.addEventListener(k.slice(2), v) : v !== null && v !== undefined && v !== false && n.setAttribute(k, v === true ? '' : v);
    for (const k of kids.flat()) if (k !== null && k !== undefined && k !== false) n.append(k);
    return n;
  };
})();
