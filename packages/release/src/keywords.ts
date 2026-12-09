// Keyword coverage (docs/release-requirements.md §6.4): each keyword idea the developer kept, where the
// App Store would already find it (the name, the subtitle, the keyword field: Apple indexes all three),
// the bytes it would cost in the 100-byte keyword field, and a popularity number when the user pastes one
// from a tool of their own. Nothing is looked up anywhere.

export type Where = 'name' | 'subtitle' | 'keywords' | 'nowhere';
export interface Coverage { idea: string; where: Where; bytes: number; popularity: number | null }

const words = (t: string) => t.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
const singular = (w: string) => (/[^s]s$/.test(w) ? w.slice(0, -1) : w);

/** The ideas from the keyword-ideas text: one a line or a comma, list marks and notes after a dash dropped. */
export function ideasOf(text: string | undefined): string[] {
  if (!text) return [];
  const out: string[] = [];
  for (const raw of text.split(/[\n,]/)) {
    const idea = raw.replace(/^\s*(?:[-*•]|\d+[.)])\s*/, '').split(/\s[–—-]\s|:\s|\(/)[0].trim().toLowerCase();
    if (idea && idea.length <= 60 && !out.includes(idea)) out.push(idea);
  }
  return out.slice(0, 60);
}

/** Where each idea is covered; an idea counts as covered where all its words are (plurals match singulars). */
export function coverage(ideas: string[], f: { name?: string; subtitle?: string; keywords?: string }, popularity: Record<string, number> = {}): Coverage[] {
  const sets = {
    name: new Set(words(f.name ?? '').map(singular)),
    subtitle: new Set(words(f.subtitle ?? '').map(singular)),
    keywords: new Set(words(f.keywords ?? '').map(singular)),
  };
  return ideas.map((idea) => {
    const ws = words(idea).map(singular);
    const where: Where = (['name', 'subtitle', 'keywords'] as const).find((k) => ws.length && ws.every((w) => sets[k].has(w) || sets.name.has(w) || (k !== 'name' && sets.subtitle.has(w)))) ?? 'nowhere';
    // what adding it would cost: its words not indexed yet, with a comma each
    const missing = words(idea).filter((w) => !sets.name.has(singular(w)) && !sets.subtitle.has(singular(w)) && !sets.keywords.has(singular(w)));
    const bytes = missing.reduce((n, w) => n + Buffer.byteLength(w, 'utf8') + 1, 0);
    const p = popularity[idea];
    return { idea, where, bytes, popularity: typeof p === 'number' && Number.isFinite(p) ? p : null };
  });
}

/** Pasted popularity: "word: 45" or "word, 45" or "word<TAB>45" a line, as keyword tools export them. */
export function parsePopularity(text: string): Record<string, number> {
  const out: Record<string, number> = {};
  for (const line of text.split('\n')) {
    const m = /^\s*(.+?)\s*(?:[:,\t;]|\s{2,})\s*(\d+(?:\.\d+)?)\s*$/.exec(line);
    if (m) out[m[1].toLowerCase()] = Number(m[2]);
  }
  return out;
}
