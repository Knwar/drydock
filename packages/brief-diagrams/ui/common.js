// The bridge to Drydock for Visual brief's pages (every call runs with this
// package's own grant), and how a diagram is shown: recoloured from the style
// guide's fixed light palette to the user's theme, in a frame with an empty
// sandbox (no script runs in it) inside this page (which reaches nothing).
// Each page sets window.onInit (params, context), window.onChanged and
// window.onTheme.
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
  window.tool = async (name, args) => (await call('tools.call', { tool: `brief-diagrams.${name}`, args })).result;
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

  window.el = (tag, attrs = {}, ...kids) => {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
      else if (v !== undefined && v !== false && v !== null) n.setAttribute(k, v === true ? '' : v);
    }
    for (const k of kids.flat()) if (k !== null && k !== undefined && k !== false) n.append(k);
    return n;
  };

  // ── colours ──

  /** [r, g, b] of a CSS colour in #rgb, #rrggbb, rgb() or rgba(); null for anything else. */
  const rgbOf = (c) => {
    c = String(c || '').trim();
    let m = /^#([0-9a-f]{3})$/i.exec(c);
    if (m) return m[1].split('').map((h) => parseInt(h + h, 16));
    m = /^#([0-9a-f]{6})([0-9a-f]{2})?$/i.exec(c);
    if (m) return [0, 2, 4].map((i) => parseInt(m[1].slice(i, i + 2), 16));
    m = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)/i.exec(c);
    return m ? [m[1], m[2], m[3]].map((x) => Math.round(Number(x))) : null;
  };
  const hex = (rgb) => `#${rgb.map((x) => x.toString(16).padStart(2, '0')).join('')}`;
  /** How colourful: 0 for a grey. */
  const chroma = (rgb) => (Math.max(...rgb) - Math.min(...rgb)) / 255;

  /**
   * The style guide's light palette (references/style-guide.md) → this theme. Every diagram is drawn in
   * those exact values, so each maps to the token that plays its role here. A theme whose accent is a grey
   * (Drydock's own) keeps a warm focal colour, readable on its background, so the one focal part still stands out.
   */
  window.paletteMap = () => {
    const t = window.theme;
    const dark = window.scheme === 'dark';
    const pick = (k, fallback) => (rgbOf(t[k]) ? hex(rgbOf(t[k])) : fallback);
    const accent = rgbOf(t.accent);
    const focal = accent && chroma(accent) > 0.25 ? hex(accent) : dark ? '#f08a59' : '#bf4520';
    return {
      '#f5f5f5': pick('surface', '#f5f5f5'),
      '#ececec': pick('side', '#ececec'),
      '#2d3142': pick('text', '#2d3142'),
      '#111111': pick('accent-ink', '#111111'),
      '#4f5d75': pick('muted', '#4f5d75'),
      '#5a6580': pick('muted', '#5a6580'),
      '#bfc0c0': pick('border2', '#bfc0c0'),
      '#bf4520': focal,
      '#2e5aa8': pick('link', '#2e5aa8'),
      // translucent ink (rules, hairlines) and the accent tint keep their opacity
      'rgb(45,49,66)': (rgbOf(t.text) ?? [45, 49, 66]).join(','),
      'rgb(191,69,32)': rgbOf(focal).join(','),
    };
  };

  /** A drawing in this theme: its palette swapped, its fonts the theme's. */
  window.recolour = (html) => {
    const map = window.paletteMap();
    let out = html.replace(/#(?:f5f5f5|ececec|2d3142|111111|111|4f5d75|5a6580|bfc0c0|bf4520|2e5aa8)\b/gi, (c) => {
      const k = c.toLowerCase() === '#111' ? '#111111' : c.toLowerCase();
      return map[k] ?? c;
    });
    // white is the "backend" box fill (style guide): the theme's page background, so its ink text stays readable; white text stays white
    const raised = rgbOf(window.theme.bg) ? hex(rgbOf(window.theme.bg)) : '#ffffff';
    out = out.replace(/<(?!\/|text\b|tspan\b)[a-z][^>]*>/gi, (tag) => tag.replace(/(fill\s*[=:]\s*["']?)(?:#ffffff|#fff|white)\b/gi, `$1${raised}`));
    out = out.replace(/rgba\(\s*45\s*,\s*49\s*,\s*66\s*,/gi, `rgba(${map['rgb(45,49,66)']},`).replace(/rgba\(\s*191\s*,\s*69\s*,\s*32\s*,/gi, `rgba(${map['rgb(191,69,32)']},`);
    return out;
  };

  /** The page around the drawing: fitted to its frame, the eyebrow and title hidden when the card shows them. */
  const fitCss = (inline) => {
    const t = window.theme;
    const font = t.font || "system-ui, sans-serif";
    const mono = t.mono || "ui-monospace, monospace";
    const allMono = /mono/i.test(font);
    return `<style data-drydock>
:root { --font-sans: ${font}; --font-mono: ${mono};${allMono ? ` --font-serif: ${mono};` : ''} }
html, body { margin: 0 !important; }
body { min-height: 0 !important; display: block !important; padding: ${inline ? '18px 20px' : '28px 32px'} !important; }
.frame { max-width: none !important; width: 100% !important; }
.diagram-container { overflow: visible !important; }
svg { min-width: 0 !important; width: 100% !important; height: auto !important; }
${inline ? '.eyebrow, h1 { display: none !important; }' : ''}
</style>`;
  };

  /** The drawing's own width and height (its viewBox), for sizing its frame. */
  const viewBoxOf = (html) => {
    const m = /<svg\b[^>]*viewBox\s*=\s*["']\s*-?[\d.]+[\s,]+-?[\d.]+[\s,]+([\d.]+)[\s,]+([\d.]+)/i.exec(html);
    return m ? { w: Number(m[1]), h: Number(m[2]) } : { w: 960, h: 600 };
  };

  /** Show a drawing in `box`: a frame that runs nothing, sized to the drawing (inline) or filling the box. */
  window.showDiagram = (box, html, { inline = true, label = 'Diagram' } = {}) => {
    const doc = recolour(html).replace(/<head(\s[^>]*)?>/i, (h) => `${h}${fitCss(inline)}`);
    const frame = el('iframe', { sandbox: '', title: label, referrerpolicy: 'no-referrer', class: 'diagram-frame' });
    frame.srcdoc = /<head[\s>]/i.test(doc) ? doc : fitCss(inline) + doc;
    box.replaceChildren(frame);
    const vb = viewBoxOf(html);
    const size = () => {
      const w = box.clientWidth || 800;
      const pad = inline ? 40 : 56;
      const head = inline ? 0 : 110;
      frame.style.height = `${Math.ceil(((w - pad) * vb.h) / vb.w + pad + head + 24)}px`;
    };
    size();
    new ResizeObserver(size).observe(box);
  };

  window.day = (iso) => (iso ? new Date(iso).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) : '');
})();
