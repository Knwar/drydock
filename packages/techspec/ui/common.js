// The bridge to Drydock for Tech spec's pages (every call runs with its own
// grant), the shared look, and small helpers. Each page sets window.onInit
// (with the shell's params and context) and window.onChanged.
(() => {
  const pending = new Map();
  let next = 1;
  window.call = (method, params) => {
    const id = next++;
    parent.postMessage({ drydock: 'call', id, method, params }, '*');
    return new Promise((resolve, reject) => pending.set(id, { resolve, reject }));
  };
  window.tool = async (name, args) => (await call('tools.call', { tool: `techspec.${name}`, args })).result;
  addEventListener('message', (e) => {
    if (e.source !== parent) return;
    const m = e.data;
    if (!m || typeof m.drydock !== 'string') return;
    if (m.drydock === 'init') {
      for (const [k, v] of Object.entries(m.theme || {})) if (v) document.documentElement.style.setProperty(`--${k}`, v);
      window.onInit?.(m.params || [], m.context || {});
    } else if (m.drydock === 'result' || m.drydock === 'error') {
      const p = pending.get(m.id);
      if (!p) return;
      pending.delete(m.id);
      m.drydock === 'result' ? p.resolve(m.result) : p.reject(new Error(m.error.message));
    } else if (m.drydock === 'changed') {
      window.onChanged?.(m.change || {});
    }
  });
  // its content's height (the page's own scrollHeight is never less than the frame, so a frame could only grow)
  const fit = () => { const b = document.body; const m = parseFloat(getComputedStyle(b).marginTop) + parseFloat(getComputedStyle(b).marginBottom); parent.postMessage({ drydock: 'height', px: Math.ceil(b.getBoundingClientRect().height + m) + 4 }, '*'); };
  new ResizeObserver(fit).observe(document.body);

  window.el = (tag, attrs = {}, ...kids) => {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
      else if (v !== undefined && v !== false && v !== null) n.setAttribute(k, v === true ? '' : v);
    }
    for (const k of kids.flat()) if (k !== null && k !== undefined && k !== false) n.append(k);
    return n;
  };
  window.toast = (msg) => {
    let t = document.getElementById('toast');
    if (!t) document.body.append((t = el('div', { id: 'toast', class: 'toast', role: 'alert' })));
    t.textContent = msg;
    t.hidden = false;
    clearTimeout(window.toast.timer);
    window.toast.timer = setTimeout(() => (t.hidden = true), 5000);
  };
})();

window.STATUS = { draft: 'being written', checking: 'with a fresh reader', checked: 'back with its author after a fresh reading', reader_failed: 'waiting for you: its fresh reader could not run', in_review: 'with the reviewer', changes: 'sent back for changes', awaiting_user: 'waiting for you', approved: 'approved', dropped: 'dropped' };
window.PILL = { draft: '', checking: '', checked: '', reader_failed: 'a', in_review: 'a', changes: 'a', awaiting_user: 'a', approved: 'g', dropped: '' };
window.go = (page, params) => parent.postMessage({ drydock: 'navigate', page, params }, '*');
