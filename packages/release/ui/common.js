// The bridge to Drydock for Release's pages (every call runs with this package's own grant).
// Each page sets window.onInit (params, context), window.onChanged and window.onTheme.
(() => {
  const pending = new Map();
  let next = 1;
  window.theme = {};
  window.scheme = 'dark';
  window.call = (method, params) => {
    const id = next++;
    parent.postMessage({ drydock: 'call', id, method, params }, '*');
    return new Promise((resolve, reject) => pending.set(id, { resolve, reject }));
  };
  window.tool = async (name, args) => (await call('tools.call', { tool: `release.${name}`, args })).result;
  const setTheme = (m) => {
    window.theme = m.theme || {};
    window.scheme = m.scheme || 'dark';
    for (const [k, v] of Object.entries(window.theme)) if (v) document.documentElement.style.setProperty(`--${k}`, v);
    document.documentElement.dataset.theme = window.scheme;
  };
  addEventListener('message', (e) => {
    if (e.source !== parent) return;
    const m = e.data;
    if (!m || typeof m.drydock !== 'string') return;
    if (m.drydock === 'init') {
      setTheme(m);
      window.onInit?.(m.params || [], m.context || {});
    } else if (m.drydock === 'theme') {
      setTheme(m);
      window.onTheme?.();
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
  window.go = (page, params) => parent.postMessage({ drydock: 'navigate', page, params }, '*');
  /** One of this package's workspace tabs, in this workspace (param reaches it as context.open). */
  window.goTab = (tab, param) => parent.postMessage({ drydock: 'navigate', tab, params: param ? [param] : [] }, '*');
  window.download = (name, data, type) => parent.postMessage({ drydock: 'download', name, data, type }, '*');

  window.el = (tag, attrs = {}, ...kids) => {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
      else if (k === 'value') n.value = v ?? '';
      else if (v !== undefined && v !== false && v !== null) n.setAttribute(k, v === true ? '' : v);
    }
    for (const k of kids.flat()) if (k !== null && k !== undefined && k !== false) n.append(k);
    return n;
  };

  /** A file of the package's folder as a data: URL (cached by path and modified time). */
  const images = new Map();
  window.imageUrl = async (ws, f) => {
    const key = `${f.path}@${f.modifiedAt}`;
    if (images.has(key)) return images.get(key);
    const r = await call('packageFiles.read', { workspace: ws, path: f.path });
    const url = `data:image/${/\.jpe?g$/i.test(f.path) ? 'jpeg' : 'png'};base64,${r.data}`;
    images.set(key, url);
    return url;
  };
  /** An <img> that fills in when its file is read. */
  window.thumb = (ws, f, cls = 'thumb') => {
    const img = el('img', { class: cls, alt: f.path.split('/').pop(), loading: 'lazy' });
    imageUrl(ws, f).then((u) => (img.src = u)).catch(() => img.classList.add('broken'));
    return img;
  };
})();
