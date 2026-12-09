// A Brief read as its parts (docs/workspaces-plan.md W2): its title, the
// sections under its headings, the open questions, and which sections changed
// since the user last read it. The Brief itself stays one Markdown file; this
// is only how the page lays it out.

export interface BriefSection {
  heading: string;
  body: string;
  /** a short fingerprint of heading and body, to tell a changed section */
  key: string;
  kind: 'questions' | 'scope' | 'out' | 'plain';
}

export interface ParsedBrief {
  title: string | null;
  /** text before the first section */
  intro: string;
  sections: BriefSection[];
}

/** A small, stable fingerprint (FNV-1a): enough to tell whether a section's text changed. */
export function fingerprint(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(36);
}

const HEADING = /^(#{1,4})\s+(.+?)\s*#*\s*$/;

function kindOf(heading: string): BriefSection['kind'] {
  const h = heading.toLowerCase();
  if (/open questions?|questions? (still )?open|unknowns?/.test(h)) return 'questions';
  if (/out of scope|not in scope|non-goals?/.test(h)) return 'out';
  if (/^(the )?scope\b|in scope/.test(h)) return 'scope';
  return 'plain';
}

/**
 * Split a Brief into sections. A single top heading (`# Name`) is its title;
 * sections are the headings of the level used most below it (`##` as the PM
 * writes them). Headings inside fenced code are text.
 */
export function parseBrief(text: string): ParsedBrief {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const heads: { line: number; level: number; text: string }[] = [];
  let fenced = false;
  lines.forEach((l, i) => {
    if (/^\s*(```|~~~)/.test(l)) fenced = !fenced;
    const m = !fenced && HEADING.exec(l);
    if (m) heads.push({ line: i, level: m[1].length, text: m[2] });
  });
  let title: string | null = null;
  let from = 0;
  const ones = heads.filter((h) => h.level === 1);
  if (ones.length === 1 && heads[0] === ones[0]) {
    title = ones[0].text;
    from = ones[0].line + 1;
  }
  const rest = heads.filter((h) => h.line >= from);
  const counts = new Map<number, number>();
  for (const h of rest) counts.set(h.level, (counts.get(h.level) ?? 0) + 1);
  // the shallowest level that is used for more than one heading (or the only one there is)
  const levels = [...counts.keys()].sort((a, b) => a - b);
  const level = levels.find((l) => counts.get(l)! > 1) ?? levels[0];
  const cuts = rest.filter((h) => h.level === level);
  const body = (a: number, b: number) => lines.slice(a, b).join('\n').trim();
  const sections = cuts.map((h, i) => {
    const text = body(h.line + 1, cuts[i + 1]?.line ?? lines.length);
    return { heading: h.text, body: text, key: fingerprint(`${h.text}\n${text}`), kind: kindOf(h.text) };
  });
  return { title, intro: body(from, cuts[0]?.line ?? lines.length), sections };
}

/** The questions in an open-questions section: its list items, or its paragraphs. */
export function questionsOf(body: string): string[] {
  const items = body.split('\n').filter((l) => /^\s*([-*+]|\d+[.)])\s+/.test(l)).map((l) => l.replace(/^\s*([-*+]|\d+[.)])\s+/, '').trim());
  if (items.length) return items.filter(Boolean);
  return body.split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean);
}

/** What the user read last time, kept on this device: each section's fingerprint by heading. */
export interface ReadMark {
  at: string;
  sections: Record<string, string>;
}

export function markOf(p: ParsedBrief, at = new Date().toISOString()): ReadMark {
  return { at, sections: Object.fromEntries(p.sections.map((s) => [s.heading, s.key])) };
}

/** Each section that is new or changed since `mark` (none without a mark: a first reading has nothing to compare). */
export function changedSince(p: ParsedBrief, mark: ReadMark | null): Map<string, 'new' | 'changed'> {
  const out = new Map<string, 'new' | 'changed'>();
  if (!mark) return out;
  for (const s of p.sections) {
    const before = mark.sections[s.heading];
    if (before === undefined) out.set(s.heading, 'new');
    else if (before !== s.key) out.set(s.heading, 'changed');
  }
  return out;
}
