// The bridge to Drydock for Plan's pages (every call runs with Plan's own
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
  window.tool = async (name, args) => (await call('tools.call', { tool: `plan.${name}`, args })).result;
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
  window.STATUS = { planned: 'planned', ready: 'ready to start', active: 'under way', review: 'being reviewed', done: 'done' };
})();

// The sizing form (Settings › Planning, and a workspace's own on its Plan tab).
window.sizingForm = (s, save) => {
  const SIZES = ['XS', 'S', 'M', 'L', 'XL'];
  const pts = Object.fromEntries(SIZES.map((k) => [k, el('input', { class: 'input', type: 'number', min: '1', max: '100', value: String(s.scale[k]), style: 'width:64px', 'aria-label': `Points for ${k}` })]));
  const max = el('select', { class: 'input', 'aria-label': 'Largest card' }, ...SIZES.map((k) => el('option', { value: k, selected: k === s.maxCard ? true : undefined }, k)));
  const cap = el('input', { class: 'input', type: 'number', min: '1', value: String(s.phaseCap), style: 'width:80px', 'aria-label': 'Phase size cap in points' });
  const par = el('input', { type: 'checkbox', checked: s.parallel ? true : undefined, id: 'par' });
  const ask = el('input', { type: 'checkbox', checked: s.askToStart ? true : undefined, id: 'ask' });
  return el('div', { class: 'stack', style: 'gap:12px' },
    el('div', { class: 'stack', style: 'gap:4px' }, el('b', {}, 'Sizes and their points'), el('div', { class: 'muted', style: 'font-size:13px' }, 'Each card is sized by effort and risk (how much changes, how unknown it is, how much review it needs), not by time.'),
      el('div', { class: 'row' }, ...SIZES.map((k) => el('label', { class: 'row', style: 'gap:4px' }, el('span', { class: 'size' }, k), pts[k])))),
    el('label', { class: 'row' }, el('b', {}, 'Largest card'), max, el('span', { class: 'muted', style: 'font-size:13px' }, 'Anything bigger must be split, by the PM or a team.')),
    el('label', { class: 'row' }, el('b', {}, 'Phase size cap'), cap, el('span', { class: 'muted' }, 'points'), el('span', { class: 'muted', style: 'font-size:13px' }, 'A phase over it must be split into two.')),
    el('label', { class: 'row' }, par, el('span', {}, 'Phases with nothing between them run in parallel')),
    el('label', { class: 'row' }, ask, el('span', {}, 'Ask me before each later phase starts'), el('span', { class: 'muted', style: 'font-size:13px' }, 'Off: once you approve a plan, each phase starts when the one before is done.')),
    el('div', { class: 'row' }, el('button', { class: 'btn primary', onclick: async (e) => { e.target.disabled = true; try { await save({ scale: Object.fromEntries(SIZES.map((k) => [k, Number(pts[k].value)])), maxCard: max.value, phaseCap: Number(cap.value), parallel: par.checked, askToStart: ask.checked }); toastOk('Saved.'); } catch (err) { toast(err.message); } finally { e.target.disabled = false; } } }, 'Save')));
};
window.toastOk = (msg) => {
  const t = el('span', { class: 'muted' }, msg);
  document.body.append(t);
  setTimeout(() => t.remove(), 2000);
};
