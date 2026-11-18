// Deploy's views: the bridge to Drydock (each call runs with the deploy
// package's own grant, for the user who is clicking) and small helpers.
(() => {
  const pending = new Map();
  let next = 1;
  let onInit = () => {};
  let onChanged = () => {};
  let timer = null;
  const call = (method, params = {}) => {
    const id = next++;
    parent.postMessage({ drydock: 'call', id, method, params }, '*');
    return new Promise((resolve, reject) => pending.set(id, { resolve, reject }));
  };
  addEventListener('message', (e) => {
    if (e.source !== parent) return;
    const m = e.data;
    if (!m || typeof m.drydock !== 'string') return;
    if (m.drydock === 'init') {
      for (const [k, v] of Object.entries(m.theme || {})) if (v) document.documentElement.style.setProperty(`--${k}`, v);
      document.documentElement.dataset.scheme = m.scheme === 'light' ? 'light' : 'dark';
      onInit({ params: m.params || [], context: m.context || {} });
    } else if (m.drydock === 'result' || m.drydock === 'error') {
      const p = pending.get(m.id);
      if (!p) return;
      pending.delete(m.id);
      if (m.drydock === 'result') p.resolve(m.result);
      else {
        const err = new Error(m.error.message);
        err.code = m.error.code;
        err.data = m.error.data;
        p.reject(err);
      }
    } else if (m.drydock === 'changed') {
      clearTimeout(timer);
      timer = setTimeout(() => onChanged(m.change || {}), 150);
    }
  });
  const fit = () => parent.postMessage({ drydock: 'height', px: document.documentElement.scrollHeight + 8 }, '*');
  new ResizeObserver(fit).observe(document.body);

  /** An element: h('div', { class: 'x', onclick }, 'text', child…). Text is always text, never HTML. */
  const h = (tag, attrs = {}, ...kids) => {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v === false || v === null || v === undefined) continue;
      if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
      else if (k === 'class') el.className = v;
      else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
      else if (k === 'value') el.value = v;
      else if (k === 'checked') el.checked = Boolean(v);
      else el.setAttribute(k, v === true ? '' : String(v));
    }
    for (const kid of kids.flat(Infinity)) if (kid !== null && kid !== undefined && kid !== false) el.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
    return el;
  };
  const ago = (iso) => {
    if (!iso) return '';
    const s = Math.round((Date.now() - Date.parse(iso)) / 1000);
    if (s < 60) return 'just now';
    if (s < 3600) return `${Math.floor(s / 60)} min ago`;
    if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
    return `${Math.floor(s / 86400)} d ago`;
  };
  const dur = (ms) => (ms == null ? '' : ms < 1000 ? `${ms} ms` : ms < 60000 ? `${Math.round(ms / 1000)} s` : `${Math.floor(ms / 60000)} min ${Math.round((ms % 60000) / 1000)} s`);
  let toastTimer = null;
  const toast = (text, bad = false) => {
    let t = document.getElementById('toast');
    if (!t) document.body.append((t = h('div', { id: 'toast', class: 'toast', role: 'status' })));
    t.textContent = text;
    t.className = `toast${bad ? ' bad' : ''}`;
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => (t.hidden = true), bad ? 6000 : 3000);
  };
  const tool = async (name, args = {}, callId) => (await call('tools.call', { tool: name, args, ...(callId ? { call: callId } : {}) })).result;
  /** Run a tool from a button: busy while it runs, its error as a toast. */
  const act = async (btn, fn) => {
    if (btn) btn.disabled = true;
    try {
      return await fn();
    } catch (e) {
      toast(e.message.replace(/^.*?: (?=[a-z])/, ''), true);
      return undefined;
    } finally {
      if (btn) btn.disabled = false;
    }
  };
  /** The status word and its colour (docs/deploy-plan.md 7.2). */
  const STATUS = { live: ['Live', 'g'], degraded: ['Degraded', 'a'], down: ['Down', 'r'], deploying: ['Deploying', 'b'], failed: ['Failed', 'r'], stopped: ['Stopped', ''], unwatched: ['Not watched', ''], starting: ['Starting', 'b'], new: ['Not deployed', ''] };
  const status = (s) => {
    const [word, c] = STATUS[s] || [s || 'Unknown', ''];
    return h('span', { class: `pill ${c}` }, h('span', { class: `dot ${c}` }), word);
  };
  const navigate = (page, params = []) => parent.postMessage({ drydock: 'navigate', page, params }, '*');
  const open = (url) => parent.postMessage({ drydock: 'open', url }, '*');
  window.Deploy = { call, tool, act, h, ago, dur, toast, status, navigate, open, start(init, changed) { onInit = init; onChanged = changed || (() => {}); } };
})();
