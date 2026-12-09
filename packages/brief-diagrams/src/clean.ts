// What a model returns, made safe to keep and show: one HTML document with
// inline SVG and nothing that runs or reaches out. Scripts, frames, embeds,
// forms, links to stylesheets, event handlers, javascript: and remote URLs,
// CSS imports and remote url()s are removed. This is the first wall; the
// second is where it is shown: a frame with no scripts, inside a package page
// that cannot reach the network.

export const MAX_HTML = 600_000;

export class DrawingError extends Error {}

/** The HTML document in a model's reply: a fenced block, a whole document, or a bare <svg> put in the template. */
export function extractHtml(reply: string, template: string): string {
  const fenced = /```(?:html)?\s*\n([\s\S]*?)\n```/i.exec(reply);
  const text = fenced && /<svg\b/i.test(fenced[1]) ? fenced[1] : reply;
  const doc = /<!DOCTYPE html[\s\S]*?<\/html\s*>/i.exec(text) ?? /<html\b[\s\S]*?<\/html\s*>/i.exec(text);
  if (doc && /<svg\b/i.test(doc[0])) return doc[0];
  const svg = /<svg\b[\s\S]*?<\/svg\s*>/i.exec(text);
  if (svg) return template.replace(/<svg\b[\s\S]*?<\/svg\s*>/i, () => svg[0]);
  throw new DrawingError('the model did not return a diagram (no <svg> in its reply)');
}

/** Remove what could run or reach out. Returns the clean document and what was removed, by kind. */
export function clean(html: string): { html: string; removed: string[] } {
  if (html.length > MAX_HTML) throw new DrawingError(`the diagram is ${Math.round(html.length / 1000)} KB, over the ${MAX_HTML / 1000} KB a Brief diagram may be`);
  const removed = new Set<string>();
  const drop = (kind: string) => () => (removed.add(kind), '');
  let out = html;
  // whole elements, with what is inside them
  out = out.replace(/<(script|iframe|object|embed|noscript|template|audio|video|form|foreignObject)\b[\s\S]*?<\/\1\s*>/gi, (_m, t: string) => (removed.add(t.toLowerCase()), ''));
  // and any of them left open or self-closed, plus links, metas and bases
  out = out.replace(/<\/?(script|iframe|object|embed|noscript|template|audio|video|form|input|button|textarea|select|foreignObject|link|meta|base|frame|frameset|portal)\b(?:[^>"']|"[^"]*"|'[^']*')*>/gi, (_m, t: string) => (removed.add(t.toLowerCase()), ''));
  // event handlers
  out = out.replace(/\s+on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, drop('event handlers'));
  // links and sources that leave the page: only #anchors stay
  out = out.replace(/\s+((?:xlink:)?href|src|action|formaction|poster|srcset)\s*=\s*("([^"]*)"|'([^']*)'|[^\s>]+)/gi, (m, _a, _v, dq?: string, sq?: string) => {
    const v = (dq ?? sq ?? m.split('=').slice(1).join('=')).trim();
    if (v.startsWith('#')) return m;
    removed.add('outside links');
    return '';
  });
  // CSS: imports, remote url()s, old IE expressions
  const css = (s: string) =>
    s
      .replace(/@import\b[^;]*;?/gi, drop('CSS imports'))
      .replace(/url\(\s*(['"]?)(.*?)\1\s*\)/gi, (m, _q, u: string) => (u.startsWith('#') || /^data:image\/(png|gif|jpeg|webp);/i.test(u) ? m : (removed.add('outside links'), 'none')))
      .replace(/expression\s*\(/gi, drop('CSS expressions'))
      .replace(/(?:-moz-)?binding\s*:/gi, drop('CSS bindings'));
  out = out.replace(/(<style\b[^>]*>)([\s\S]*?)(<\/style\s*>)/gi, (_m, a: string, body: string, b: string) => a + css(body) + b);
  out = out.replace(/(\sstyle\s*=\s*)("([^"]*)"|'([^']*)')/gi, (_m, a: string, _v, dq?: string, sq?: string) => `${a}"${css(dq ?? sq ?? '').replace(/"/g, '&quot;')}"`);
  // anything that still names a remote place in an attribute value
  out = out.replace(/\s+[\w:-]+\s*=\s*("\s*(?:javascript|vbscript):[^"]*"|'\s*(?:javascript|vbscript):[^']*')/gi, drop('outside links'));
  if (!/<svg\b[\s\S]*<\/svg\s*>/i.test(out)) throw new DrawingError('nothing of the diagram was left after removing what is not allowed');
  return { html: out, removed: [...removed] };
}
