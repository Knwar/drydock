// The layout check: a TypeScript port of part of diagram-design's
// scripts/verify_geometry.py (MIT, Cathryn Lavery). It reads a diagram's SVG
// and reports, in words an agent can act on without the picture:
//   - two boxes (nodes) that partly overlap (one fully inside another is a
//     nested box, and fine);
//   - an arrow label's mask partly under a box drawn after it (the box paints
//     over the label);
//   - a slanted straight connector segment (connectors bend at right angles);
//   - a connector running through a box it neither starts nor ends at;
//   - text outside the viewBox.
// Shapes follow the templates: a node is a stroked <rect> at least 60x40; a
// label mask a <rect> 20-200 wide and 8-14 tall; a connector a <line> or
// <path> with an arrow marker. Only translate() transforms are followed: an
// element under any other transform is skipped, never guessed at.

export interface Finding {
  rule: 'overlap' | 'mask' | 'slant' | 'through' | 'outside';
  message: string;
}

interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}
interface Rect extends Box {
  order: number;
  stroked: boolean;
  line: number;
}
interface Text extends Box {
  order: number;
  text: string;
  ax: number;
  ay: number;
  line: number;
}
interface Connector {
  order: number;
  /** a loop's radial write-back spoke (class="spoke"): slanted on purpose */
  spoke: boolean;
  points: [number, number][][];
  line: number;
}

const num = (v: string | undefined, d = 0) => {
  const n = v === undefined ? NaN : parseFloat(v);
  return Number.isFinite(n) ? n : d;
};

function attrs(src: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of src.matchAll(/([^\s"'>/=]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g)) out[m[1].toLowerCase()] = m[2] ?? m[3] ?? m[4] ?? '';
  return out;
}

/** translate(x[, y]) as an offset; null for any other transform (the element is skipped). */
function offsetOf(t: string | undefined): [number, number] | null {
  if (!t || !t.trim()) return [0, 0];
  const m = /^\s*translate\(\s*(-?[\d.]+(?:e-?\d+)?)(?:[\s,]+(-?[\d.]+(?:e-?\d+)?))?\s*\)\s*$/i.exec(t);
  return m ? [num(m[1]), num(m[2])] : null;
}

/** A path's straight runs, as polylines; curves and arcs keep their ends (a rounded corner joins two right-angle runs). */
function pathPolylines(d: string): [number, number][][] {
  const out: [number, number][][] = [];
  let cur: [number, number][] = [];
  let x = 0;
  let y = 0;
  let sx = 0;
  let sy = 0;
  const tokens = d.match(/[MmLlHhVvCcSsQqTtAaZz]|-?(?:\d+\.?\d*|\.\d+)(?:e-?\d+)?/g) ?? [];
  let i = 0;
  let cmd = '';
  const n = () => num(tokens[i++]);
  const push = () => cur.push([x, y]);
  while (i < tokens.length) {
    const was = i;
    if (/^[A-Za-z]$/.test(tokens[i])) cmd = tokens[i++];
    const rel = cmd === cmd.toLowerCase();
    switch (cmd.toUpperCase()) {
      case 'M':
        if (cur.length > 1) out.push(cur);
        x = (rel ? x : 0) + n();
        y = (rel ? y : 0) + n();
        sx = x;
        sy = y;
        cur = [[x, y]];
        cmd = rel ? 'l' : 'L';
        break;
      case 'L':
        x = (rel ? x : 0) + n();
        y = (rel ? y : 0) + n();
        push();
        break;
      case 'H':
        x = (rel ? x : 0) + n();
        push();
        break;
      case 'V':
        y = (rel ? y : 0) + n();
        push();
        break;
      case 'Z':
        x = sx;
        y = sy;
        push();
        break;
      default: {
        // a curve: its end point closes this run, and the next run starts there
        const count = { C: 6, S: 4, Q: 4, T: 2, A: 7 }[cmd.toUpperCase() as 'C'] ?? 2;
        const vals: number[] = [];
        for (let k = 0; k < count; k++) vals.push(n());
        x = (rel ? x : 0) + vals[count - 2];
        y = (rel ? y : 0) + vals[count - 1];
        if (cur.length > 1) out.push(cur);
        cur = [[x, y]];
      }
    }
    if (i === was) i++; // nothing read (a stray number after Z): move on, never loop
  }
  if (cur.length > 1) out.push(cur);
  return out;
}

/** Text anchor and font size set by class in the page's <style> (`.node-title { text-anchor: middle; font-size: 11px }`). */
function classStyles(html: string): Map<string, { anchor?: string; size?: number }> {
  const out = new Map<string, { anchor?: string; size?: number }>();
  for (const block of html.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style\s*>/gi))
    for (const rule of block[1].replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      const anchor = /text-anchor\s*:\s*([a-z]+)/i.exec(rule[2])?.[1];
      const size = /font-size\s*:\s*([\d.]+)px/i.exec(rule[2])?.[1] ?? /(?:^|;)\s*font\s*:[^;]*?([\d.]+)px/i.exec(rule[2])?.[1];
      if (!anchor && !size) continue;
      for (const sel of rule[1].split(',')) {
        const m = /^\s*(?:text|tspan)?\.([\w-]+)\s*$/.exec(sel);
        if (!m) continue;
        const cur = out.get(m[1]) ?? {};
        out.set(m[1], { anchor: anchor ?? cur.anchor, size: size ? Number(size) : cur.size });
      }
    }
  return out;
}

/** The SVG's boxes, labels, texts and connectors, in paint order, with translate() offsets applied. */
export function readSvg(html: string) {
  const classes = classStyles(html);
  const start = html.search(/<svg\b/i);
  const end = html.search(/<\/svg\s*>/i);
  const svg = start >= 0 ? html.slice(start, end > start ? end : undefined) : '';
  const lineAt = (i: number) => html.slice(0, start + i).split('\n').length;
  const vbm = /viewBox\s*=\s*["']\s*(-?[\d.]+)[\s,]+(-?[\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)/i.exec(svg);
  const viewBox = vbm ? { x: num(vbm[1]), y: num(vbm[2]), w: num(vbm[3]), h: num(vbm[4]) } : null;
  const rects: Rect[] = [];
  const texts: Text[] = [];
  const connectors: Connector[] = [];
  const stack: ([number, number] | null)[] = [];
  /** text-anchor set on enclosing groups, innermost last */
  const anchors: (string | undefined)[] = [];
  let order = 0;
  let openText: { at: [number, number]; a: Record<string, string>; cls: { anchor?: string; size?: number }; text: string; line: number; size: number } | null = null;
  let skipDepth = 0; // inside <defs>, <marker>, <style>, <title>, <desc>, <symbol>, <clipPath>, <mask>, <pattern>
  const tag = /<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<(\/?)([a-zA-Z][\w:-]*)((?:[^>"']|"[^"]*"|'[^']*')*?)(\/?)>|([^<]+)/g;
  const offset = (): [number, number] | null => {
    let ox = 0;
    let oy = 0;
    for (const s of stack) {
      if (!s) return null;
      ox += s[0];
      oy += s[1];
    }
    return [ox, oy];
  };
  for (const m of svg.matchAll(tag)) {
    if (m[5] !== undefined) {
      if (openText && !skipDepth) openText.text += m[5];
      continue;
    }
    if (!m[2]) continue;
    const closing = m[1] === '/';
    const name = m[2].toLowerCase();
    const self = m[4] === '/';
    const skipping = ['defs', 'marker', 'style', 'title', 'desc', 'symbol', 'clippath', 'mask', 'pattern', 'lineargradient', 'radialgradient', 'filter'].includes(name);
    if (closing) {
      if (skipping) skipDepth = Math.max(0, skipDepth - 1);
      else if (name === 'g' || name === 'svg' || name === 'a') (stack.pop(), anchors.pop());
      else if (name === 'text' && openText) {
        const t = openText;
        openText = null;
        const text = t.text.replace(/\s+/g, ' ').trim();
        if (text && t.at) {
          // a short estimate (0.5em a character): only text clearly outside is reported, never a guess at the edge
          const w = text.length * t.size * 0.5;
          const anchor = (t.a['text-anchor'] ?? t.cls.anchor ?? '').toLowerCase();
          const x = t.at[0] - (anchor === 'middle' ? w / 2 : anchor === 'end' ? w : 0);
          texts.push({ order: order++, text, ax: t.at[0], ay: t.at[1], x, y: t.at[1] - t.size * 0.8, w, h: t.size, line: t.line });
        }
      }
      continue;
    }
    if (skipping) {
      if (!self) skipDepth++;
      continue;
    }
    if (skipDepth) continue;
    const a = attrs(m[3]);
    const own = offsetOf(a.transform);
    if (name === 'g' || name === 'svg' || name === 'a') {
      if (!self) {
        stack.push(name === 'svg' ? [0, 0] : own);
        anchors.push(a['text-anchor'] ?? classes.get((a.class ?? '').split(/\s+/).find((c) => classes.get(c)?.anchor) ?? '')?.anchor);
      }
      continue;
    }
    const base = offset();
    if (!base || !own) continue; // under a transform this check does not follow
    const ox = base[0] + own[0];
    const oy = base[1] + own[1];
    const line = lineAt(m.index ?? 0);
    const marked = Boolean(a['marker-end'] || a['marker-start'] || a['marker-mid']);
    if (name === 'rect') {
      const stroke = (a.stroke ?? '').toLowerCase();
      rects.push({ order: order++, x: num(a.x) + ox, y: num(a.y) + oy, w: num(a.width), h: num(a.height), stroked: !!stroke && stroke !== 'none' && num(a['stroke-width'], 1) > 0, line });
    } else if (name === 'text' && !self) {
      const style = a.style ?? '';
      const fromStyle = /font-size\s*:\s*([\d.]+)/i.exec(style)?.[1];
      const cls = (a.class ?? '').split(/\s+/).reduce((acc, c) => ({ ...acc, ...Object.fromEntries(Object.entries(classes.get(c) ?? {}).filter(([, v]) => v !== undefined)) }), {} as { anchor?: string; size?: number });
      const anchorStyle = /text-anchor\s*:\s*([a-z]+)/i.exec(style)?.[1];
      const inherited = [...anchors].reverse().find(Boolean);
      openText = { at: [num(a.x) + ox, num(a.y) + oy], a, cls: { ...(inherited ? { anchor: inherited } : {}), ...cls, ...(anchorStyle ? { anchor: anchorStyle } : {}) }, text: '', line, size: num(a['font-size'] ?? fromStyle, cls.size ?? 12) };
    } else if (name === 'tspan' && openText && openText.text.trim() === '' && a.x !== undefined) {
      openText.at = [num(a.x) + ox, num(a.y, openText.at[1] - oy) + oy];
    } else if (name === 'line' && marked) {
      connectors.push({ order: order++, spoke: /\bspoke\b/.test(a.class ?? ''), points: [[[num(a.x1) + ox, num(a.y1) + oy], [num(a.x2) + ox, num(a.y2) + oy]]], line });
    } else if (name === 'path' && marked && a.d) {
      connectors.push({ order: order++, spoke: /\bspoke\b/.test(a.class ?? ''), points: pathPolylines(a.d).map((pl) => pl.map(([x, y]) => [x + ox, y + oy] as [number, number])), line });
    }
  }
  return { viewBox, rects, texts, connectors };
}

const inside = (a: Box, b: Box, tol = 0.5) => a.x >= b.x - tol && a.y >= b.y - tol && a.x + a.w <= b.x + b.w + tol && a.y + a.h <= b.y + b.h + tol;
const overlap = (a: Box, b: Box) => ({ w: Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x), h: Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y) });
const round = (n: number) => Math.round(n);

/** Whether segment p→q passes through the inside of box b (its border shrunk by 2px). */
function crosses(p: [number, number], q: [number, number], b: Box): boolean {
  const x0 = b.x + 2;
  const y0 = b.y + 2;
  const x1 = b.x + b.w - 2;
  const y1 = b.y + b.h - 2;
  if (x1 <= x0 || y1 <= y0) return false;
  // Liang-Barsky clip
  let t0 = 0;
  let t1 = 1;
  const dx = q[0] - p[0];
  const dy = q[1] - p[1];
  for (const [pp, qq] of [[-dx, p[0] - x0], [dx, x1 - p[0]], [-dy, p[1] - y0], [dy, y1 - p[1]]] as [number, number][]) {
    if (pp === 0) {
      if (qq < 0) return false;
    } else {
      const r = qq / pp;
      if (pp < 0) t0 = Math.max(t0, r);
      else t1 = Math.min(t1, r);
      if (t0 > t1) return false;
    }
  }
  return t1 - t0 > 1e-6;
}
const near = (pt: [number, number], b: Box, d = 6) => pt[0] >= b.x - d && pt[0] <= b.x + b.w + d && pt[1] >= b.y - d && pt[1] <= b.y + b.h + d;

/** Check a diagram's layout. At most `max` findings, the worst kinds first. */
export function checkLayout(html: string, max = 20): Finding[] {
  const { viewBox, rects, texts, connectors } = readSvg(html);
  const nodes = rects.filter((r) => r.stroked && r.w >= 60 && r.h >= 40);
  const masks = rects.filter((r) => r.w >= 20 && r.w <= 200 && r.h >= 8 && r.h <= 14);
  // a node's name: the first text whose anchor sits inside it, and not inside a smaller node within it
  const nameOf = (b: Rect) => {
    const t = texts.find((t) => t.ax >= b.x && t.ax <= b.x + b.w && t.ay >= b.y && t.ay <= b.y + b.h && !nodes.some((n) => n !== b && n.w * n.h < b.w * b.h && inside(n, b) && t.ax >= n.x && t.ax <= n.x + n.w && t.ay >= n.y && t.ay <= n.y + n.h));
    return t ? `'${t.text.slice(0, 40)}'` : `the box at ${round(b.x)},${round(b.y)}`;
  };
  const maskName = (m: Rect) => {
    const t = texts.find((t) => t.ax >= m.x - 2 && t.ax <= m.x + m.w + 2 && t.ay >= m.y - 2 && t.ay <= m.y + m.h + 4);
    return t ? `the label '${t.text.slice(0, 40)}'` : `the label at ${round(m.x)},${round(m.y)}`;
  };
  const out: Finding[] = [];
  for (let i = 0; i < nodes.length; i++)
    for (let j = i + 1; j < nodes.length; j++) {
      const a = nodes[i];
      const b = nodes[j];
      const o = overlap(a, b);
      if (o.w <= 1 || o.h <= 1 || inside(a, b) || inside(b, a)) continue;
      const along = o.w <= o.h ? `right ${round(o.w + 16)}px (to x=${round(b.x + o.w + 16)})` : `down ${round(o.h + 16)}px (to y=${round(b.y + o.h + 16)})`;
      out.push({ rule: 'overlap', message: `${nameOf(a)} (line ${a.line}) and ${nameOf(b)} (line ${b.line}) overlap by ${round(o.w)}x${round(o.h)}px: move ${nameOf(b)} ${along}, with its text and connectors, or make them smaller.` });
    }
  for (const m of masks)
    for (const n of nodes) {
      if (n.order < m.order || n === m || inside(m, n)) continue;
      const o = overlap(m, n);
      if (o.w <= 0.5 || o.h <= 0.5) continue;
      out.push({ rule: 'mask', message: `${maskName(m)} (line ${m.line}) sits ${round(o.w)}x${round(o.h)}px under ${nameOf(n)}, which is drawn after it and covers it: move the label clear of the box (at least 6px), or along its connector.` });
    }
  for (const c of connectors) {
    const all = c.points.flat();
    const ends = [all[0], all[all.length - 1]].filter(Boolean) as [number, number][];
    let slanted = false;
    for (const pl of c.points)
      for (let k = 1; k < pl.length; k++) {
        const [p, q] = [pl[k - 1], pl[k]];
        if (!slanted && !c.spoke && Math.abs(q[0] - p[0]) > 1 && Math.abs(q[1] - p[1]) > 1) {
          slanted = true;
          out.push({ rule: 'slant', message: `The connector on line ${c.line} has a slanted segment from ${round(p[0])},${round(p[1])} to ${round(q[0])},${round(q[1])}: route it with horizontal and vertical runs and rounded corners.` });
        }
      }
    const hit = new Set<Rect>();
    for (const pl of c.points)
      for (let k = 1; k < pl.length; k++)
        for (const n of nodes) {
          if (hit.has(n) || ends.some((e) => near(e, n))) continue;
          if (crosses(pl[k - 1], pl[k], n)) hit.add(n);
        }
    for (const n of hit) out.push({ rule: 'through', message: `The connector on line ${c.line} runs through ${nameOf(n)}, which it neither starts nor ends at: route it around the box, or move the box out of its way.` });
  }
  if (viewBox)
    for (const t of texts) {
      const right = t.x + t.w - (viewBox.x + viewBox.w);
      const left = viewBox.x - t.x;
      const below = t.y + t.h - (viewBox.y + viewBox.h);
      const above = viewBox.y - t.y;
      const worst = Math.max(right, left, below, above);
      if (worst <= 12) continue;
      const where = worst === right ? `past the right edge by ${round(right)}px` : worst === left ? `past the left edge by ${round(left)}px` : worst === below ? `below the bottom by ${round(below)}px` : `above the top by ${round(above)}px`;
      out.push({ rule: 'outside', message: `The text '${t.text.slice(0, 40)}' (line ${t.line}) runs ${where} of the viewBox: move it in, shorten it, or widen the viewBox.` });
    }
  const rank = { overlap: 0, through: 1, mask: 2, outside: 3, slant: 4 };
  return out.sort((a, b) => rank[a.rule] - rank[b.rule]).slice(0, max);
}
